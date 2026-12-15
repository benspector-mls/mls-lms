import "server-only";

import { truncateAtHunkBoundary } from "../diff/patch";
import { getInstallationOctokit } from "./app-client";

export type PullRequestFileChange = {
  path: string;
  kind: "added" | "modified" | "removed" | "renamed";
  /** Set only when kind is "renamed". */
  previousPath?: string;
};

/**
 * The first commit behind `head`, which is the template snapshot this student received.
 *
 * A student repository is created by `POST /repos/{template_owner}/{template_repo}/generate`,
 * which copies the template's files as they were at that moment into one new commit and leaves the
 * template's own history behind. Every later commit in the repository descends from that one, so
 * the oldest commit reachable from any of the student's commits is the template they started from.
 *
 * GitHub lists commits newest first, so the first commit is the last one listed. One request for a
 * history of up to 100 commits, which covers nearly every assignment repository.
 */
async function findFirstCommit(
  installationId: number,
  params: { owner: string; repo: string; head: string },
): Promise<string> {
  const octokit = await getInstallationOctokit(installationId);
  const commits = await octokit.paginate("GET /repos/{owner}/{repo}/commits", {
    owner: params.owner,
    repo: params.repo,
    sha: params.head,
    per_page: 100,
  });
  return commits[commits.length - 1].sha;
}

/**
 * Returns every file a submission changes, with what happened to it.
 *
 * This is the tamper report for protected paths. It is measured from the first commit of the
 * student's repository to `head`, so it is measured against the template snapshot *that student
 * received*.
 *
 * Two consequences follow. It reports exactly the files that student changed. And
 * because it never examines the current template, a bug an instructor fixes in
 * the template mid-cohort cannot appear in any student's work — so the
 * template can be corrected freely without making anyone look dishonest.
 *
 * Measured from the first commit rather than read from the pull request, because a pull request
 * is measured from where its branch left the default branch. A student who merges a pull request
 * and opens another, or who commits to the default branch before branching, moves that point past
 * the template, and the pull request then lists only the work done after it.
 */
export async function getPullRequestFileChanges(
  installationId: number,
  params: { owner: string; repo: string; head: string },
): Promise<PullRequestFileChange[]> {
  const diff = await getPullRequestDiff(installationId, params);

  return diff.files.map((file) => ({
    path: file.path,
    kind: file.kind,
    ...(file.previousPath ? { previousPath: file.previousPath } : {}),
  }));
}

/**
 * Returns just the paths of every file a submission changes.
 *
 * Used by section classification, which only needs to know which paths are
 * present. Use getPullRequestFileChanges when what happened to a file matters.
 */
export async function getPullRequestFiles(
  installationId: number,
  params: { owner: string; repo: string; head: string },
): Promise<string[]> {
  const changes = await getPullRequestFileChanges(installationId, params);
  return changes.map((change) => change.path);
}

/**
 * How many pull requests into `main` this repository has merged.
 *
 * A student is expected to open one pull request and leave it open until the feedback is
 * released, so any number above zero means they merged work before it was reviewed.
 */
export async function countMergedPullRequests(
  installationId: number,
  params: { owner: string; repo: string },
): Promise<number> {
  const octokit = await getInstallationOctokit(installationId);
  const closed = await octokit.paginate("GET /repos/{owner}/{repo}/pulls", {
    owner: params.owner,
    repo: params.repo,
    state: "closed",
    base: "main",
    per_page: 100,
  });
  return closed.filter((pull) => pull.merged_at !== null).length;
}

/**
 * Posts a comment on a pull request, or edits an existing one when
 * `existingCommentId` is supplied. Editing matters on resubmission, so a student
 * sees one updated review rather than a growing list of them.
 *
 * Not used in Phase 1. The approval action uses it in Phase 3.
 */
export async function postOrUpdatePrComment(
  installationId: number,
  params: {
    owner: string;
    repo: string;
    issueNumber: number;
    body: string;
    existingCommentId?: number;
  },
) {
  const octokit = await getInstallationOctokit(installationId);

  if (params.existingCommentId) {
    const { data } = await octokit.request(
      "PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}",
      {
        owner: params.owner,
        repo: params.repo,
        comment_id: params.existingCommentId,
        body: params.body,
      },
    );
    return data;
  }

  const { data } = await octokit.request(
    "POST /repos/{owner}/{repo}/issues/{issue_number}/comments",
    {
      owner: params.owner,
      repo: params.repo,
      issue_number: params.issueNumber,
      body: params.body,
    },
  );
  return data;
}

/**
 * The largest patch this application will hand to a browser for one file.
 *
 * The same order as `MAX_FETCHED_FILE_BYTES` in `files.ts` and tighter, because dozens of these
 * travel in one response where that one is a single file. Cut at a hunk boundary rather than at a
 * byte, so the parser never sees a header promising more lines than follow.
 *
 * **Roughly thirty times the largest patch any real submission has produced.** Across every pull
 * request in the development database the biggest single file's diff was 2.9kB, so this is not a
 * limit ordinary work approaches — it is there for the one accident that produces a large one, a
 * committed `node_modules` or lockfile, where the alternative is handing a browser megabytes of
 * text nobody will read. `verify:pr-diff` prints the real figure on every run, which is how a
 * later reader can tell whether that is still true.
 */
const MAX_PATCH_BYTES = 96_000;

/** Why a file has no patch. Never an error; both cases are ordinary. */
export type PatchAbsence = "no-content-change" | "binary-or-too-large";

export type PullRequestFileDiff = {
  path: string;
  kind: PullRequestFileChange["kind"];
  /** Set only when kind is "renamed", matching PullRequestFileChange. */
  previousPath?: string;
  additions: number;
  deletions: number;
  /**
   * The unified diff for this file, or null when there is none to show.
   *
   * Begins at the first `@@`: GitHub's per-file patch carries no `--- a/x` or `+++ b/x` header,
   * which is why `parseUnifiedPatch` must not special-case those prefixes.
   */
  patch: string | null;
  /** Why `patch` is null, or null when it is not. */
  patchAbsence: PatchAbsence | null;
  /** True when this application cut the patch, rather than GitHub omitting it. */
  truncated: boolean;
  /** The file on GitHub at the head commit, for the link out. */
  blobUrl: string;
};

export type PullRequestDiff = {
  files: PullRequestFileDiff[];
  totalAdditions: number;
  totalDeletions: number;
  /**
   * True when GitHub's 300-file ceiling for a comparison may have cut the list.
   *
   * Inferred from the count, because the endpoint does not say so. No assignment repository
   * approaches it, and it is reported rather than assumed away, because a committed dependency
   * tree is the one way a student reaches it by accident.
   */
  githubCapReached: boolean;
};

/**
 * Every file a submission changes, with the change itself.
 *
 * Measured from the first commit of the student's repository to `head`, for the reasons
 * `getPullRequestFileChanges` gives. GitHub lists at most 300 files for a comparison, as
 * `compareCommits` describes, and `githubCapReached` reports when that limit may have cut the
 * list.
 */
export async function getPullRequestDiff(
  installationId: number,
  params: { owner: string; repo: string; head: string },
): Promise<PullRequestDiff> {
  const firstCommit = await findFirstCommit(installationId, params);
  const comparison = await compareCommits(installationId, {
    owner: params.owner,
    repo: params.repo,
    base: firstCommit,
    head: params.head,
  });

  return {
    files: comparison.files,
    totalAdditions: comparison.totalAdditions,
    totalDeletions: comparison.totalDeletions,
    githubCapReached: comparison.githubCapReached,
  };
}

/**
 * The fields of GitHub's `diff-entry` that the mapping below reads. The pull request files
 * endpoint and the comparison endpoint both return this shape for each file.
 */
type DiffEntry = {
  filename: string;
  status: string;
  previous_filename?: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  blob_url?: string | null;
};

/**
 * One file of a diff as this application represents it, with the patch cut to `MAX_PATCH_BYTES`.
 *
 * Shared by `getPullRequestDiff` and `compareCommits`, so the two cannot disagree about what a
 * missing patch means or where a long one is cut.
 */
function toFileDiff(file: DiffEntry): PullRequestFileDiff {
  const kind =
    file.status === "added" || file.status === "removed" || file.status === "renamed"
      ? file.status
      : ("modified" as const);

  /*
    GitHub omits `patch` for a binary file, for a diff it considers very large, and for a rename
    or mode change with no content difference — and it does not say which. So the reason is
    inferred, and this is a heuristic rather than something reported: nothing changed means there
    is genuinely nothing to show, and anything else means GitHub declined to send it. The two are
    different sentences on screen, and reversing them would tell an instructor that a renamed
    file is unreadable.
  */
  const raw = file.patch ?? null;
  if (raw === null) {
    return {
      path: file.filename,
      kind,
      ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
      additions: file.additions,
      deletions: file.deletions,
      patch: null,
      patchAbsence: file.changes === 0 ? "no-content-change" : "binary-or-too-large",
      truncated: false,
      blobUrl: file.blob_url ?? "",
    };
  }

  const cut = truncateAtHunkBoundary(raw, MAX_PATCH_BYTES);
  return {
    path: file.filename,
    kind,
    ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
    additions: file.additions,
    deletions: file.deletions,
    patch: cut,
    patchAbsence: null,
    truncated: cut !== raw,
    blobUrl: file.blob_url ?? "",
  };
}

/**
 * A comparison of two commits: the same diff a pull request gives, plus how the two are related.
 *
 * `status` is GitHub's word for that relation. "ahead" and "identical" mean the head builds on the
 * base, so the files below are exactly what changed after it. "diverged" means the history was
 * rewritten after the base, by an amend or a rebase and a force push; the files are then measured
 * from an older common ancestor and include work from before the base. "behind" means the head is
 * an earlier commit than the base.
 */
export type CommitComparison = PullRequestDiff & {
  status: string;
  /** The comparison on GitHub, which lists every file this diff holds. */
  htmlUrl: string;
};

/**
 * Every file that differs between two commits of one repository, with the change itself.
 *
 * Used when grading a resubmission, to show the model what a student changed since the commit
 * their previous review described, and on the review screen, to show an instructor the same
 * thing. The pull request diff cannot answer that question, because it is measured from the
 * template snapshot and so contains the first submission's work as well.
 *
 * Three dots rather than two, so the comparison runs from the merge base. A student who rebased
 * their branch still gets a diff of their own changes rather than of the rebase.
 *
 * GitHub returns at most 300 files for a comparison and does not paginate them. No assignment
 * repository approaches that. A student who committed a dependency tree between the two commits
 * could, and the comparison would then omit some files they changed; the model still has the
 * full current files, so the cost is a less precise account of what changed, not a wrong grade.
 *
 * Throws when GitHub cannot compare the two, which happens when a force push removed the earlier
 * commit. The caller decides what that means.
 */
export async function compareCommits(
  installationId: number,
  params: { owner: string; repo: string; base: string; head: string },
): Promise<CommitComparison> {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.request("GET /repos/{owner}/{repo}/compare/{basehead}", {
    owner: params.owner,
    repo: params.repo,
    basehead: `${params.base}...${params.head}`,
  });

  const files = (data.files ?? []).map(toFileDiff);
  return {
    status: data.status,
    htmlUrl: data.html_url,
    files,
    totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
    totalDeletions: files.reduce((sum, file) => sum + file.deletions, 0),
    githubCapReached: files.length >= 300,
  };
}
