import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { teachableSubmission } from "@/lib/courses/scope";
import { languageForPath, type DiffLanguage } from "@/lib/diff/languages";
import { promptExclusionReason } from "@/lib/grade/classify";
import { getConfiguredInstallationId } from "@/lib/github/app-client";
import { splitRepoFullName } from "@/lib/github/archives";
import { fetchRepoFile } from "@/lib/github/files";
import {
  compareCommits,
  countMergedPullRequests,
  getPullRequestDiff,
  type PatchAbsence,
} from "@/lib/github/prs";
import type { Db } from "@/lib/prisma";
import { createTRPCRouter, instructorProcedure } from "../init";

/**
 * What a pull request holds, for the column beside the grade.
 *
 * Its own router rather than another procedure on `submissions`, which is a thousand lines about
 * rows in this database. This one is about a third-party API with its own ceilings and its own
 * failure modes — the argument `test-runs.ts` makes in its own header. Named for pull requests
 * rather than for diffs so that the next question of one, a whole file's contents at a commit, has
 * an obvious home.
 *
 * Every procedure here reads across students, so each one checks that the caller teaches the
 * course rather than relying on `instructorProcedure` alone.
 */

/**
 * The most patch text one response will carry.
 *
 * A ceiling on the payload, applied after the ordering below, so what it cuts is bulk.
 *
 * **Around a hundred times what a real submission sends.** Measured across every pull request in
 * the development database, the largest diff came to 8.5kB of patch across five files. So this is
 * a backstop against the accident — a committed dependency tree — rather than a budget ordinary
 * work is spent against, and being far above the real figure is the right side to be wrong on: a
 * ceiling that cut a genuine submission would hide a student's work with a sentence about size.
 * `verify:pr-diff` prints the real total on every run.
 */
const MAX_TOTAL_PATCH_BYTES = 800_000;

/** Columns safe to send to the browser. Keeps future additions opt-in. */
type DiffFile = {
  path: string;
  previousPath: string | null;
  kind: "added" | "modified" | "removed" | "renamed";
  additions: number;
  deletions: number;
  patch: string | null;
  patchAbsence: PatchAbsence | null;
  truncated: boolean;
  blobUrl: string;
  /** Why this file is bulk rather than student work, or null. A label, never a filter. */
  bulkReason: string | null;
  /** Which grammar the browser should load, or null for plain monospace. */
  language: DiffLanguage | null;
};

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export const pullRequestsRouter = createTRPCRouter({
  /**
   * The diff of one submission's pull request, as text for the browser to parse.
   *
   * A query rather than a mutation: it reads, it is idempotent, and only a query gets the
   * `enabled` gate and the thirty-second `staleTime` that stop an instructor clicking between two
   * students in the queue from fetching the same diff twice.
   *
   * **Nothing is stored.** A `TestRun` row exists because a sandbox costs money and its result is
   * evidence attached to a grade that has to outlive the grading. A diff is a projection of
   * GitHub's own data at a commit, and GitHub is the system of record — it is already the link in
   * this screen's header. A cache row would need a `(submissionId, headSha)` key, a migration, an
   * eviction story for a force-push, and a column holding most of a megabyte of text per commit,
   * to buy a fraction of a second on a second open.
   *
   * **No rate limit and no audit event, and both are deliberate.** `assertWithinRate` exists to
   * stop a loop that spends real money at Anthropic and E2B; this is one authenticated GET against
   * an endpoint the grading pipeline already calls on every draft generation, on the read path of
   * a screen an instructor opens dozens of times an hour — a ceiling here would fire during
   * ordinary work. An audit row per diff view would also inflate any rate window later counted out
   * of that table, which is what `assertWithinRate` is built on. What would change both answers is
   * prefetching diffs across a whole queue, which nothing does.
   *
   * **Two starting points.** Without `sinceDraftId` the diff runs from the first commit of the
   * student's repository, which is the template snapshot they received, to the current commit. It
   * is not the pull request's own diff, because a student who merged an earlier pull request has a
   * pull request that lists only the work done after that merge. On a resubmission the diff from
   * the template holds the first
   * attempt's work as well as the new changes, and an instructor cannot tell which lines answer
   * the feedback. So the review screen passes the review before the round on screen, and the diff
   * then runs from the commit that review graded to the current commit: only what the student
   * changed after being given that feedback.
   */
  diffForSubmission: instructorProcedure
    .input(
      z.object({
        submissionId: z.string().uuid(),
        /** A released review of this submission. The diff starts at the commit it graded. */
        sinceDraftId: z.string().uuid().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const submission = await teachableSubmission(ctx, input.submissionId, {
        id: true,
        repoFullName: true,
        repoUrl: true,
        prNumber: true,
        prUrl: true,
        headSha: true,
      });

      /*
        A precondition rather than a state to render. The review screen decides whether to show
        this panel at all from `prNumber`, before asking, so a submission with no repository or no
        pull request never reaches here — and returning those as data would put two branches in
        the panel that nothing can reach. The same reasoning `testRuns.start` gives for an
        assignment with no tests: reaching this means a caller went around the gate.
      */
      if (!submission.repoFullName || submission.prNumber === null || !submission.headSha) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This submission has no pull request yet, so there is no diff to read. The student " +
            "has to accept the assignment and push a branch first.",
        });
      }

      const { owner, repo } = splitRepoFullName(submission.repoFullName);
      const [diff, mergedPullRequests] = await Promise.all([
        input.sinceDraftId
          ? diffSinceReview(ctx.db, {
              submissionId: submission.id,
              draftId: input.sinceDraftId,
              headSha: submission.headSha,
              owner,
              repo,
            })
          : getPullRequestDiff(getConfiguredInstallationId(), {
              owner,
              repo,
              head: submission.headSha,
            }).then((fromTemplate) => ({ baseSha: null, comparisonUrl: null, ...fromTemplate })),
        countMergedPullRequests(getConfiguredInstallationId(), { owner, repo }),
      ]);

      const labelled = diff.files.map((file) => ({
        file,
        bulkReason: promptExclusionReason(file.path),
      }));

      /*
        **The ordering is the substance, not the ceiling.** A committed `package-lock.json` is one
        file with forty thousand changed lines; in GitHub's own order it would take the whole
        allowance and push the three files the student actually wrote off the end of the list. So
        student work sorts first, then bulk, then whatever has no patch to show — and the ceiling
        below then cuts from the end, which is bulk.

        `promptExclusionReason` is asked here as a *label and a sort key only*. It decides what must
        never be sent to a third party, and an instructor is the opposite case: a committed `.env`
        is exactly what they need to see, because they are the person who tells the student to
        rotate the key. So nothing is withheld — it is ordered, named, and collapsed.

        `sort` is stable, so GitHub's own order (which is path order) survives inside each group.
      */
      const ordered = labelled.sort((a, b) => rank(a) - rank(b));

      const kept: DiffFile[] = [];
      let bytes = 0;
      let omittedFiles = 0;

      for (const [index, entry] of ordered.entries()) {
        const size = byteLength(entry.file.patch ?? "");
        // `kept.length > 0` so that a first file larger than the whole allowance is still sent —
        // its own per-file ceiling has already cut it, and an empty panel explains nothing.
        if (kept.length > 0 && bytes + size > MAX_TOTAL_PATCH_BYTES) {
          omittedFiles = ordered.length - index;
          break;
        }
        bytes += size;
        kept.push({
          path: entry.file.path,
          previousPath: entry.file.previousPath ?? null,
          kind: entry.file.kind,
          additions: entry.file.additions,
          deletions: entry.file.deletions,
          patch: entry.file.patch,
          patchAbsence: entry.file.patchAbsence,
          truncated: entry.file.truncated,
          blobUrl: entry.file.blobUrl,
          bulkReason: entry.bulkReason,
          /*
            Resolved here even though `languageForPath` is pure and the browser could ask it. The
            grammar loaders are keyed by the same union, so naming the language on this side means
            the browser never receives one it has no loader for.
          */
          language: languageForPath(entry.file.path),
        });
      }

      return {
        submissionId: submission.id,
        prNumber: submission.prNumber,
        prUrl: submission.prUrl,
        repoUrl: submission.repoUrl,
        headSha: submission.headSha,
        /** The commit the diff starts from, or null when it starts from the template. */
        baseSha: diff.baseSha,
        /** The same comparison on GitHub, or null when the diff is the pull request's own. */
        comparisonUrl: diff.comparisonUrl,
        files: kept,
        totals: {
          files: diff.files.length,
          additions: diff.totalAdditions,
          deletions: diff.totalDeletions,
        },
        /** Changed files not in `files`, because the ceiling cut them. */
        omittedFiles,
        githubCapReached: diff.githubCapReached,
        /** Pull requests this student merged into `main`, which they are told to leave open. */
        mergedPullRequests,
      };
    }),

  /**
   * One file of a submission's pull request, whole, at the commit the diff describes.
   *
   * For the rendered preview of a Markdown file. The diff carries only the changed lines and a few
   * around each change, so a short response answered inside the template's own file cannot be
   * rendered from it; the preview needs the whole text, and shades the blocks the diff added.
   *
   * Read at `headSha`, which the webhook rewrites on every push, so the text and the diff's line
   * numbers describe the same commit — the same assumption the diff panel makes when it prints
   * that commit as the diff's own. Nothing is stored and nothing is rate limited, for the reasons
   * `diffForSubmission` gives: one authenticated GET, asked for only when a preview is open.
   */
  fileAtHead: instructorProcedure
    .input(z.object({ submissionId: z.string().uuid(), path: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const submission = await teachableSubmission(ctx, input.submissionId, {
        id: true,
        repoFullName: true,
        prNumber: true,
        headSha: true,
      });

      // A precondition for the reason `diffForSubmission` gives: the preview is reached only from
      // a file of a diff, and a diff exists only where these do.
      if (!submission.repoFullName || submission.prNumber === null || !submission.headSha) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This submission has no pull request commit yet, so there is no file to read. The " +
            "student has to accept the assignment and push a branch first.",
        });
      }

      const { owner, repo } = splitRepoFullName(submission.repoFullName);
      const text = await fetchRepoFile(getConfiguredInstallationId(), {
        owner,
        repo,
        ref: submission.headSha,
        path: input.path,
      });

      /*
        `fetchRepoFile` answers null for a file that is missing, larger than it will fetch, or
        unreachable, and does not say which. All three leave the instructor in the same place, with
        the diff one click away and the file one link away on GitHub.
      */
      if (text === null) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "GitHub did not return this file at the submitted commit, which happens with very " +
            "large files. The diff still shows the changes, and the link beside the file opens " +
            "it on GitHub.",
        });
      }

      return { text };
    }),
});

/**
 * What changed between the commit a released review graded and the current commit.
 *
 * The review is looked up within this submission and must be released, so a draft id from another
 * submission, or a discarded draft, cannot set the starting point. A review with no commit was
 * written by hand before the pull request existed, and so there is no commit to start from.
 *
 * GitHub refuses to compare when a force push has removed the reviewed commit, and a rewritten
 * history makes the comparison start before the review. Both are reported as errors naming the
 * way through, because the template diff is still one click away.
 */
async function diffSinceReview(
  db: Db,
  params: {
    submissionId: string;
    draftId: string;
    headSha: string | null;
    owner: string;
    repo: string;
  },
) {
  const review = await db.gradingDraft.findFirst({
    where: { id: params.draftId, submissionId: params.submissionId, status: "APPROVED" },
    select: { headSha: true },
  });

  if (!review?.headSha || !params.headSha) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "That review did not grade a commit of this pull request, so there is nothing to " +
        "measure the changes from. Choose Since the template to see the whole pull request.",
    });
  }

  let comparison: Awaited<ReturnType<typeof compareCommits>>;
  try {
    comparison = await compareCommits(getConfiguredInstallationId(), {
      owner: params.owner,
      repo: params.repo,
      base: review.headSha,
      head: params.headSha,
    });
  } catch (err) {
    // A missing commit is a 404 and an unrelated one a 422. Anything else, such as GitHub failing
    // for a moment, is not about the commit, so it goes up as it came and the browser retries it.
    const status = (err as { status?: number }).status;
    if (status !== 404 && status !== 422) throw err;
    console.warn(
      `pullRequests.diffForSubmission: could not compare ${review.headSha.slice(0, 7)} with ` +
        `${params.headSha.slice(0, 7)} for ${params.submissionId}. ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        `GitHub could not compare commit ${review.headSha.slice(0, 7)}, which that review ` +
        "graded, with the current commit. This happens when a force push removed the earlier " +
        "commit. Choose Since the template to see the whole pull request.",
    });
  }

  /*
    GitHub compares from the last commit the two share. After an amend or a rebase and a force
    push, that commit is older than the reviewed one, so the files would include work from before
    the review while the panel called them changes since it. Refused rather than shown.
  */
  if (comparison.status !== "ahead" && comparison.status !== "identical") {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        `The current commit does not build on commit ${review.headSha.slice(0, 7)}, which that ` +
        "review graded, because the history was rewritten after the review. A comparison " +
        "would mix in work from before it. Choose Since the template to see the whole pull " +
        "request.",
    });
  }

  return { baseSha: review.headSha, comparisonUrl: comparison.htmlUrl, ...comparison };
}

/** Student work first, then bulk, then anything with no patch to read. */
function rank(entry: { file: { patch: string | null }; bulkReason: string | null }): number {
  if (entry.file.patch === null) return 2;
  return entry.bulkReason ? 1 : 0;
}
