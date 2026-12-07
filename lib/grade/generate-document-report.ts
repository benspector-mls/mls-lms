import "server-only";

import { db } from "../prisma";
import { declaredUnits, readSections } from "../assignments/spec";
import { parseDriveDocUrl } from "../drive/embed";
import type { GradingDraft } from "../generated/prisma/client";
import { getConfiguredInstallationId } from "../github/app-client";
import {
  fetchRepoFile,
  MAX_FETCHED_FILE_BYTES,
  readBranchChanges,
  readLastPushedAt,
  readRepoSnapshot,
  RepoSnapshotError,
  type BranchChanges,
} from "../github/files";
import { exportPrivateDocMarkdown, exportPublicDoc, GoogleDocError } from "../google/docs";
import { readSubmissionUpload } from "../uploads/storage";
import { GradingAssetsError, loadGradingAssets } from "./assets";
import { crossCheck } from "./cross-check";
import {
  isGithubUrl,
  MAX_REPO_BYTES,
  MAX_REPO_FILES,
  parseGithubRepoUrl,
  partFromUpload,
  selectRepoFiles,
  withinTotal,
  type DocumentPart,
  type Refusal,
} from "./document-parts";
import { claimRun, previousReviewFor, ReportGenerationError } from "./generate-report";
import { buildDocumentUserPrompt, buildSystemPrompt } from "./prompts";
import { getReportGenerator, ProviderError, type Attachment } from "./provider";
import { ReportValidationError } from "./schema";

/**
 * Generating a grading draft for a submission with no repository.
 *
 * **Its own function rather than a branch of `generateReportForSubmission`**, because the two
 * share a shape and almost no steps. That one runs tests, reads a pull request's changed files,
 * classifies them into sections and diffs against the previous review's commit. This one reads
 * the links and files the fellow attached — a Google Doc as markdown, a Slides deck or a PDF as
 * a document the model is handed, an image as an image, a public GitHub repository as its files
 * and commit history at its newest commit, or at the last commit before the hand-in when the
 * instructor chooses that instead — and grades the whole against the one
 * rubric the assignment's document section names. What they share is reached through the same
 * functions: the claim, the assets, the system prompt, the cross-check, the composed report.
 *
 * **A document that cannot be read is told to the instructor, not swallowed.** A Word file, a
 * Sheet, a link to Canva: each is recorded as refused by name, the model is told what it was not
 * shown, and the draft carries the list in `errorDetail`. A submission with nothing readable at
 * all fails, with each refusal named, because a report on nothing is a score on nothing.
 */

const SECTION_TYPE = "document";

/**
 * Which state of a linked repository the model reads: as it stood when the fellow handed it in,
 * or as it stands now. As it stands now is the default, which matches a pull request, graded at its
 * newest commit. The instructor can choose the hand-in instead when the repository was pushed to
 * after it (`pushesAfterHandIn`). Every other kind of hand-in is read as it is now either way.
 */
export type GradeAsOf = "HAND_IN" | "LATEST";

/**
 * When a linked repository counts as handed in: the later of when the link was attached and when
 * the work was last declared ready, because declaring it ready again moves `lastActivityAt` and
 * leaves the link as it was, so a resubmission is graded at the commit the fellow resubmitted.
 */
function handInTime(lastActivityAt: Date | null, linkAttachedAt: Date): Date {
  return lastActivityAt && lastActivityAt > linkAttachedAt ? lastActivityAt : linkAttachedAt;
}

export async function generateDocumentReportForSubmission(
  submissionId: string,
  options: { asOf: GradeAsOf } = { asOf: "LATEST" },
): Promise<GradingDraft> {
  const submission = await db.submission.findUnique({
    where: { id: submissionId },
    select: {
      id: true,
      lastActivityAt: true,
      teamSubmissionId: true,
      student: { select: { githubUsername: true } },
      team: { select: { name: true } },
      mirrors: { select: { student: { select: { githubUsername: true } } } },
      artifacts: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          kind: true,
          url: true,
          createdAt: true,
          uploadPath: true,
          uploadFilename: true,
          uploadContentType: true,
        },
      },
      assignment: {
        select: {
          title: true,
          kind: true,
          sections: true,
          submissionInstructions: true,
          exemplarDocUrl: true,
          answerKeyDocUrl: true,
          course: { select: { programId: true } },
        },
      },
    },
  });

  if (!submission) throw new ReportGenerationError(`No submission ${submissionId}.`);

  if (submission.teamSubmissionId !== null) {
    throw new ReportGenerationError(
      `Submission ${submissionId} is one member's copy of their team's work, so it is not what ` +
        `gets graded. Generate the report on the team's own submission.`,
    );
  }
  if (submission.assignment.kind === "REPO") {
    throw new ReportGenerationError(
      `Submission ${submissionId} is a repository assignment, which is graded from its pull request.`,
    );
  }

  const sections = readSections(submission.assignment.sections);
  const section = sections.find(
    (candidate) => candidate.grading === "ai" && candidate.type === SECTION_TYPE,
  );
  if (!section) {
    throw new ReportGenerationError(
      `Every section of "${submission.assignment.title}" is graded by hand, so there is no ` +
        `report to generate. Score it in the review screen instead.`,
    );
  }
  /*
    The sections the model fills: every declared unit graded by the model. An assignment saved
    with the one document section declares one unit, keyed by its type.
  */
  const units = declaredUnits(submission.assignment.sections).filter(
    (unit) => unit.type !== "manual",
  );
  const rubricId = section.rubricId;
  if (units.length === 0 || typeof rubricId !== "string") {
    throw new ReportGenerationError(
      `The section of "${submission.assignment.title}" the model grades names no point value ` +
        `or no rubric. Open the assignment and save it again.`,
    );
  }

  if (submission.artifacts.length === 0) {
    throw new ReportGenerationError(
      `Submission ${submissionId} has nothing handed in yet, so there is nothing to grade.`,
    );
  }

  // ---- What was handed in, as parts the prompt can carry ----------------------------------
  const parts: DocumentPart[] = [];
  const refused: Refusal[] = [];
  const repositories: RepositoryRead[] = [];

  for (const artifact of submission.artifacts) {
    if (artifact.kind === "LINK") {
      const label = artifact.url ?? `link ${artifact.id}`;

      const repoRef = artifact.url ? parseGithubRepoUrl(artifact.url) : null;
      if (repoRef) {
        // The same repository attached twice would be sent twice under identical labels.
        if (repositories.some((read) => read.repository === `${repoRef.owner}/${repoRef.repo}`)) {
          continue;
        }
        const handedInAt = handInTime(submission.lastActivityAt, artifact.createdAt);
        try {
          const read = await readRepository(
            repoRef,
            handedInAt,
            options.asOf === "LATEST" ? new Date() : null,
          );
          parts.push(...read.parts);
          refused.push(...read.refused);
          repositories.push(read.record);
        } catch (err) {
          if (err instanceof RepoSnapshotError) {
            refused.push({ label, reason: err.message });
          } else {
            // GitHub being unreachable or limiting requests says nothing about the fellow's work,
            // and grading without the repository would score its absence. Fail before a draft
            // exists so pressing Generate again is the whole fix.
            throw new ReportGenerationError(
              `GitHub could not be read for ${label}: ` +
                `${err instanceof Error ? err.message : String(err)}. Try again in a few minutes.`,
            );
          }
        }
        continue;
      }
      if (artifact.url && isGithubUrl(artifact.url)) {
        refused.push({
          label,
          reason: "a GitHub link that names no repository; the link has to include the repository",
        });
        continue;
      }

      const ref = artifact.url ? parseDriveDocUrl(artifact.url) : null;
      if (!ref) {
        refused.push({ label, reason: "not a Google Doc, Slides deck or Drive file" });
        continue;
      }
      try {
        const exported = await exportPublicDoc(ref);
        parts.push(
          exported.kind === "text"
            ? { label, kind: "text", text: exported.text }
            : { label, kind: exported.kind, mediaType: exported.mediaType, data: exported.data },
        );
      } catch (err) {
        refused.push({
          label,
          reason: err instanceof GoogleDocError ? err.message : String(err),
        });
      }
      continue;
    }

    if (!artifact.uploadPath || !artifact.uploadFilename) {
      refused.push({ label: `file ${artifact.id}`, reason: "the upload has no stored object" });
      continue;
    }
    try {
      const part = partFromUpload({
        filename: artifact.uploadFilename,
        contentType: artifact.uploadContentType,
        bytes: await readSubmissionUpload(artifact.uploadPath),
      });
      if ("refused" in part) refused.push(part.refused);
      else parts.push(part);
    } catch (err) {
      refused.push({
        label: artifact.uploadFilename,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (parts.length === 0) {
    throw new ReportGenerationError(
      `Nothing the student handed in could be read: ` +
        refused.map((item) => `${item.label} (${item.reason})`).join("; ") +
        `. Grade this one by hand.`,
    );
  }
  if (!withinTotal(parts)) {
    throw new ReportGenerationError(
      "The files handed in are together larger than one request may carry. Grade this one by hand.",
    );
  }

  // ---- The review the student last received, if this is a resubmission ------------------
  //
  // A round counts as the previous review when it was released before the latest hand-in: the
  // student read it, then handed in again. A regeneration with no hand-in since the last release
  // is graded as a first submission, as the repository path does for a round at the same commit.
  const releasedRounds = await db.gradingDraft.findMany({
    where: { submissionId: submission.id, status: "APPROVED" },
    orderBy: { approvedAt: "asc" },
    select: {
      id: true,
      createdAt: true,
      summaryMarkdown: true,
      editedSummaryMarkdown: true,
      sections: {
        where: { sectionType: SECTION_TYPE },
        orderBy: { createdAt: "asc" },
        select: {
          sectionKey: true,
          label: true,
          heading: true,
          sectionType: true,
          reportMarkdown: true,
          scoreEarned: true,
          scorePossible: true,
          editedReportMarkdown: true,
          editedScoreEarned: true,
        },
      },
    },
  });
  const latestRound = releasedRounds.at(-1);
  const previousRound =
    latestRound &&
    submission.lastActivityAt !== null &&
    latestRound.createdAt < submission.lastActivityAt
      ? { ...latestRound, number: releasedRounds.length }
      : null;

  const draft = await claimRun(db, submission.id, null);
  const reviewReasons: string[] = [];

  try {
    const assets = await loadGradingAssets({
      rubricId,
      programId: submission.assignment.course.programId,
      answerKeyRepo: null,
      answerKeyDir: null,
    });

    // ---- The two reference documents, each tolerated when it has gone away ----------------
    //
    // Both were readable when the assignment was saved; one unshared since is an instructor's
    // doing, told to them here rather than a failed run. The prompt already lowers confidence
    // when it has no reference.
    let exemplar: { text: string; sha: string } | null = null;
    let answerKey: { text: string; sha: string; revision: string | null } | null = null;

    if (submission.assignment.exemplarDocUrl) {
      const ref = parseDriveDocUrl(submission.assignment.exemplarDocUrl);
      try {
        const exported = ref ? await exportPublicDoc(ref) : null;
        if (exported?.kind === "text") {
          exemplar = { text: exported.text, sha: exported.contentSha256 };
        } else {
          reviewReasons.push(
            "The exemplar could not be read as text, so the model was not shown it.",
          );
        }
      } catch (err) {
        reviewReasons.push(
          `The exemplar could not be read, so the model was not shown it: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (submission.assignment.answerKeyDocUrl) {
      const ref = parseDriveDocUrl(submission.assignment.answerKeyDocUrl);
      try {
        if (!ref) throw new GoogleDocError("not a Google Doc link");
        const exported = await exportPrivateDocMarkdown(ref.fileId);
        answerKey = {
          text: exported.markdown,
          sha: exported.contentSha256,
          revision: exported.headRevisionId,
        };
      } catch (err) {
        reviewReasons.push(
          `The answer key could not be read, so the model graded without it: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // No commits to compare, so no diff: the model judges what changed by reading the previous
    // review against the work above.
    const previousReview = previousRound
      ? previousReviewFor({ ...previousRound, headSha: null }, units, [SECTION_TYPE])
      : null;

    const attachments: Attachment[] = parts.flatMap((part) =>
      part.kind === "text"
        ? []
        : [{ label: part.label, mediaType: part.mediaType, data: part.data }],
    );

    const generator = await getReportGenerator();
    const response = await generator.generate({
      system: buildSystemPrompt({ assets }),
      user: buildDocumentUserPrompt({
        context: {
          addressees: [
            { githubUsername: submission.student.githubUsername },
            ...submission.mirrors.map((mirror) => ({
              githubUsername: mirror.student.githubUsername,
            })),
          ],
          teamName: submission.team?.name ?? null,
          assignmentTitle: submission.assignment.title,
          sections: units.map((unit) => ({
            key: unit.key,
            label: unit.label,
            heading: unit.heading,
            pointValue: unit.pointValue,
            skill: null,
            tests: null,
          })),
          instructions: submission.assignment.submissionInstructions,
          exemplar: exemplar?.text ?? null,
          answerKey: answerKey?.text ?? null,
          parts: parts.map((part) =>
            part.kind === "text"
              ? { label: part.label, kind: "text", text: part.text }
              : { label: part.label, kind: part.kind },
          ),
          refused,
          previousReview,
        },
      }),
      attachments,
    });

    const check = crossCheck(response.output, {
      tests: null,
      tamperedPaths: [],
      sections: units.map((unit) => ({
        key: unit.key,
        label: unit.label,
        type: unit.type,
        pointValue: unit.pointValue,
      })),
    });

    // One row per declared section, in declared order, as the repository grader writes them. A
    // section the model left out is written with no score, which the cross-check has named.
    const scored = new Map(response.output.sections.map((entry) => [entry.key, entry]));
    for (const unit of units) {
      const entry = scored.get(unit.key);
      await db.gradingDraftSection.create({
        data: {
          gradingDraftId: draft.id,
          sectionKey: unit.key,
          label: unit.label,
          heading: unit.heading,
          skillId: unit.skillId,
          sectionType: unit.type,
          reportMarkdown: entry?.feedbackMarkdown ?? null,
          scoreEarned: entry?.scoreEarned ?? null,
          scorePossible: unit.pointValue,
          modelReasoning: entry?.modelReasoning ?? null,
          rubricVersionId: assets.rubricVersionId,
          ruleSetVersionId: assets.ruleSetVersionId,
        },
      });
    }

    for (const finding of check.findings) {
      reviewReasons.push(`${SECTION_TYPE}: ${finding.detail}`);
    }
    if (refused.length > 0) {
      reviewReasons.push(
        `Not read by the model: ` +
          refused.map((item) => `${item.label} (${item.reason})`).join("; ") +
          ".",
      );
    }

    return await db.gradingDraft.update({
      where: { id: draft.id },
      data: {
        status: "READY",
        summaryMarkdown: response.output.summaryMarkdown.trim(),
        flags: [...new Set([...response.output.flags, ...check.findings.map((f) => f.code)])],
        instructorNotes: response.output.instructorNotes,
        confidence: response.output.confidence === "low" ? "LOW" : "HIGH",
        submissionProcessNote: response.output.submissionProcessNote?.trim() || null,
        errorDetail: reviewReasons.length > 0 ? reviewReasons.join("\n") : null,
        modelMetadata: {
          provider: generator.name,
          promptVersion: PROMPT_VERSION,
          usage: {
            promptTokens: response.usage.promptTokens,
            completionTokens: response.usage.completionTokens,
            cachedPromptTokens: response.usage.cachedPromptTokens ?? 0,
            cacheWriteTokens: response.usage.cacheWriteTokens ?? 0,
          },
          sectionsGraded: [SECTION_TYPE],
          // What the model was shown, by content hash, so a report traces to the exact text of
          // a document that may have been edited since.
          exemplar: exemplar ? { contentSha256: exemplar.sha } : null,
          answerKeyDoc: answerKey
            ? { headRevisionId: answerKey.revision, contentSha256: answerKey.sha }
            : null,
          artifacts: [
            ...parts.map((part) => ({ label: part.label, read: true, kind: part.kind })),
            ...refused.map((item) => ({ label: item.label, read: false, reason: item.reason })),
          ],
          // The commit each repository was read at. The link alone cannot say, because the
          // repository has kept changing since.
          repositories,
          previousRound: previousRound ? { id: previousRound.id } : null,
        },
      },
    });
  } catch (err) {
    const detail =
      err instanceof ProviderError ||
      err instanceof ReportValidationError ||
      err instanceof GradingAssetsError ||
      err instanceof Error
        ? `${err.name}: ${err.message}`
        : String(err);

    return await db.gradingDraft.update({
      where: { id: draft.id },
      data: { status: "FAILED", errorDetail: detail },
    });
  }
}

/** What `modelMetadata` records about one repository the model was shown. */
type RepositoryRead = {
  repository: string;
  branch: string;
  commitSha: string;
  filesSent: number;
  /** Each other branch whose own work was sent, at its last commit before `readUpTo`. */
  otherBranches: { branch: string; commitSha: string; filesSent: number }[];
  handedInAt: string;
  /** The time the repository was read as of: the moment of grading, or the hand-in when the
   * instructor chose to grade the work as handed in. */
  readUpTo: string;
};

/**
 * At most this many branches besides the default one are read: the ones with the most recent
 * commits, which are the likeliest to hold the work being graded. The rest are named as unread.
 */
const MAX_OTHER_BRANCHES = 3;

/**
 * A repository a fellow handed in by link, as the parts a prompt can carry.
 *
 * One text part per file, labeled with its path, so the model reads `menu.py` as `menu.py`. Then
 * one more part holding the branch names and the commit list, because a rubric may score how the
 * work was made (small, frequent commits; a branch kept apart from the one that is always
 * working), and the files at one commit cannot show that.
 *
 * Work left on another branch is read as well, because a fellow who never merged that branch would
 * otherwise be scored as never having done the work. Each such branch contributes only the files
 * its own commits add or change, labeled with the branch name (`owner/repo [menu]/menu.py`) so
 * that two versions of one file stay apart, and its commits join the history part.
 *
 * `latest` is the moment of grading, to read the work as it stands now, and null when the
 * instructor chose to read it as it stood at the hand-in. Every branch is read up to the same
 * moment.
 */
async function readRepository(
  ref: { owner: string; repo: string },
  handedInAt: Date,
  latest: Date | null,
): Promise<{ parts: DocumentPart[]; refused: Refusal[]; record: RepositoryRead }> {
  const installationId = getConfiguredInstallationId();
  const readUpTo = latest ?? handedInAt;
  // The latest work is each branch's newest commit, with no date cutoff: a commit's date is written
  // by the fellow's own machine, and a clock running fast would otherwise hide a commit dated after
  // the moment of grading.
  const before = latest ? null : handedInAt;
  const snapshot = await readRepoSnapshot(installationId, { ...ref, before });
  const name = `${ref.owner}/${ref.repo}`;

  const refused: Refusal[] = [];
  if (snapshot.truncated) {
    refused.push({ label: name, reason: "GitHub listed only part of the repository's files" });
  }

  // ---- The other branches, each as the work it adds to the default branch -----------------
  const ahead: BranchChanges[] = [];
  const unchanged: string[] = [];
  // Branches a bot made, such as Dependabot's dependency updates, hold no work of the fellow's and
  // would otherwise take the places of the fellow's own branches when they are more recent.
  const otherNames = snapshot.branches.filter(
    (branch) =>
      branch !== snapshot.branch &&
      !branch.startsWith("dependabot/") &&
      !branch.startsWith("renovate/"),
  );
  // Ten branches at a time, for the reason given below. Each branch's own requests run one after
  // another, so ten branches are ten requests at once.
  for (let start = 0; start < otherNames.length; start += 10) {
    const batch = otherNames.slice(start, start + 10);
    await Promise.all(
      batch.map(async (branch) => {
        try {
          const changes = await readBranchChanges(installationId, {
            ...ref,
            branch,
            baseSha: snapshot.commitSha,
            baseFiles: snapshot.files,
            before,
          });
          if (changes) ahead.push(changes);
          else unchanged.push(branch);
        } catch (err) {
          // Only a branch GitHub cannot compare is named as unread. Any other failure, such as
          // GitHub limiting requests, is thrown, for the same reason as for the default branch:
          // the branch may hold all of the fellow's work, and grading without it would score
          // that work as missing.
          if (!(err instanceof RepoSnapshotError)) throw err;
          refused.push({ label: `${name} [${branch}]`, reason: err.message });
        }
      }),
    );
  }
  ahead.sort((a, b) => b.committedAt.localeCompare(a.committedAt));
  const branchesRead = ahead.slice(0, MAX_OTHER_BRANCHES);
  for (const skipped of ahead.slice(MAX_OTHER_BRANCHES)) {
    refused.push({
      label: `${name} [${skipped.branch}]`,
      reason: `only the ${MAX_OTHER_BRANCHES} branches with the most recent commits are read`,
    });
  }
  for (const changes of branchesRead) {
    if (changes.truncated) {
      refused.push({
        label: `${name} [${changes.branch}]`,
        reason: "GitHub listed only part of the branch's changed files",
      });
    }
  }

  // ---- Which files to download: the default branch's, then each branch's own ---------------
  //
  // One allowance for the whole repository, spent on the default branch first. Each branch having
  // its own would let one repository send four times what it could before, and a request larger
  // than the model accepts fails the draft.
  const room = { files: MAX_REPO_FILES, bytes: MAX_REPO_BYTES };
  const sources = [
    { prefix: name, sha: snapshot.commitSha, files: snapshot.files },
    ...branchesRead.map((changes) => ({
      prefix: `${name} [${changes.branch}]`,
      sha: changes.commitSha,
      files: changes.changed,
    })),
  ];
  const wanted: { prefix: string; sha: string; path: string }[] = [];
  for (const source of sources) {
    const selection = selectRepoFiles(source.files, MAX_FETCHED_FILE_BYTES, room);
    room.files -= selection.kept.length;
    room.bytes -= selection.bytes;
    refused.push(
      ...selection.refused.map((item) => ({ ...item, label: `${source.prefix}/${item.label}` })),
    );
    for (const path of selection.kept) {
      wanted.push({ prefix: source.prefix, sha: source.sha, path });
    }
  }

  // Ten at a time, because GitHub answers a burst of simultaneous requests by refusing them, and
  // a batch of submissions graded together would otherwise send hundreds at once.
  const contents: (string | null)[] = [];
  for (let start = 0; start < wanted.length; start += 10) {
    const batch = wanted.slice(start, start + 10);
    contents.push(
      ...(await Promise.all(
        batch.map((file) =>
          fetchRepoFile(installationId, { ...ref, ref: file.sha, path: file.path }),
        ),
      )),
    );
  }
  // `fetchRepoFile` answers every failure with null. One missing file is a file; every file
  // missing is GitHub refusing the requests, and grading would score an empty repository.
  if (contents.length > 0 && contents.every((text) => text === null)) {
    throw new Error(`GitHub returned none of the ${contents.length} files it listed`);
  }

  const parts: DocumentPart[] = [];
  const filesSent = new Map<string, number>();
  wanted.forEach((file, index) => {
    const text = contents[index];
    const label = `${file.prefix}/${file.path}`;
    if (text === null) {
      refused.push({ label, reason: "GitHub did not return the file" });
    } else if (text.includes("\u0000")) {
      // An image or other binary file decodes to text full of NUL characters, which the model
      // would read as noise rather than as the file.
      refused.push({ label, reason: "not a text file" });
    } else {
      parts.push({ label, kind: "text", text });
      filesSent.set(file.prefix, (filesSent.get(file.prefix) ?? 0) + 1);
    }
  });

  const handedIn = handedInAt.toISOString().replace("T", " ").slice(0, 16);
  const cutoff = latest ? "this report was generated" : "the hand-in";
  const commitLine = (commit: { sha: string; date: string; message: string }) =>
    `- ${commit.date.replace("T", " ").slice(0, 16)} UTC ${commit.sha.slice(0, 7)} ${commit.message}`;
  const historyLines = [
    `Branches in the repository now, which may include ones created after the hand-in: ` +
      `${snapshot.branches.join(", ")}.`,
    ``,
    latest
      ? `The files labeled ${name}/ are from commit ${snapshot.commitSha.slice(0, 7)}, the last ` +
        `commit on ${snapshot.branch} when this report was generated at ` +
        `${latest.toISOString().replace("T", " ").slice(0, 16)} UTC. The work was handed in ` +
        `earlier, at ${handedIn} UTC. The work is graded as it stands now, including any ` +
        `commits made after the hand-in.`
      : `The files labeled ${name}/ are from commit ${snapshot.commitSha.slice(0, 7)}, the last ` +
        `commit on ${snapshot.branch} before the work was handed in at ${handedIn} UTC.`,
    ``,
    `Commits on ${snapshot.branch} up to that commit, newest first` +
      (snapshot.commits.length === 100 ? " (the most recent 100 only)" : "") +
      `:`,
    ...snapshot.commits.map(commitLine),
  ];
  for (const changes of branchesRead) {
    historyLines.push(
      ``,
      `The files labeled ${name} [${changes.branch}]/ are from commit ` +
        `${changes.commitSha.slice(0, 7)}, the last commit on ${changes.branch} before ` +
        `${cutoff}. They are only the files that the commits on ${changes.branch} listed below ` +
        `add or change.`,
    );
    if (changes.removed.length > 0) {
      historyLines.push(`Files those commits delete: ${changes.removed.join(", ")}.`);
    }
    historyLines.push(
      ``,
      `Commits on ${changes.branch} that ${snapshot.branch} does not have, newest first` +
        (changes.commits.length < changes.aheadBy
          ? ` (${changes.commits.length} of ${changes.aheadBy})`
          : "") +
        `:`,
      ...changes.commits.map(commitLine),
    );
  }
  if (unchanged.length > 0) {
    historyLines.push(
      ``,
      `Branches with no work from before ${cutoff} that ${snapshot.branch} lacks: ` +
        `${unchanged.sort().join(", ")}.`,
    );
  }
  parts.push({
    label: `${name}: commit history and branches`,
    kind: "text",
    text: historyLines.join("\n"),
  });

  return {
    parts,
    refused,
    record: {
      repository: name,
      branch: snapshot.branch,
      commitSha: snapshot.commitSha,
      filesSent: filesSent.get(name) ?? 0,
      otherBranches: branchesRead.map((changes) => ({
        branch: changes.branch,
        commitSha: changes.commitSha,
        filesSent: filesSent.get(`${name} [${changes.branch}]`) ?? 0,
      })),
      handedInAt: handedInAt.toISOString(),
      readUpTo: readUpTo.toISOString(),
    },
  };
}

/** A linked repository pushed to after it was handed in. */
export type PushAfterHandIn = { repository: string; handedInAt: Date; lastPushedAt: Date };

/**
 * The repositories a fellow linked and then pushed to after handing them in, so the instructor can
 * choose which state of the work to grade before a report is written.
 *
 * Empty for a repository assignment, which is graded from its pull request, and for a team
 * member's copy of the team's grade, which holds no links of its own. One request to GitHub per
 * linked repository. A repository GitHub will not describe is left out here, because the grader
 * reports it by name when it runs.
 *
 * Because "as handed in" reads commits by the date written into them, a commit made before the
 * hand-in and pushed after it is reported here and is still graded as handed in.
 */
export async function pushesAfterHandIn(submissionId: string): Promise<PushAfterHandIn[]> {
  const submission = await db.submission.findUnique({
    where: { id: submissionId },
    select: {
      lastActivityAt: true,
      assignment: { select: { kind: true } },
      artifacts: {
        where: { kind: "LINK" },
        orderBy: { createdAt: "asc" },
        select: { url: true, createdAt: true },
      },
    },
  });
  if (!submission || submission.assignment.kind === "REPO") return [];

  // The first link to each repository, the same one the grader reads it by.
  const links = new Map<string, { owner: string; repo: string; handedInAt: Date }>();
  for (const artifact of submission.artifacts) {
    const ref = artifact.url ? parseGithubRepoUrl(artifact.url) : null;
    const name = ref ? `${ref.owner}/${ref.repo}` : null;
    if (ref && name && !links.has(name)) {
      links.set(name, {
        ...ref,
        handedInAt: handInTime(submission.lastActivityAt, artifact.createdAt),
      });
    }
  }
  if (links.size === 0) return [];

  const installationId = getConfiguredInstallationId();
  const pushes: PushAfterHandIn[] = [];
  for (const [repository, link] of links) {
    // One repository GitHub refuses to describe, or a limit on requests, leaves out that
    // repository only, so the notice still reaches the instructor for the others.
    let lastPushedAt: Date | null = null;
    try {
      lastPushedAt = await readLastPushedAt(installationId, link);
    } catch {
      continue;
    }
    if (lastPushedAt && lastPushedAt > link.handedInAt) {
      pushes.push({ repository, handedInAt: link.handedInAt, lastPushedAt });
    }
  }
  return pushes;
}

/**
 * The document prompt's own version, recorded on every draft it writes. Separate from the
 * repository prompt's because the two change independently.
 */
// `document-2026-11-16.1` can carry a GitHub repository's files and its commit history.
// `document-2026-12-01.1` also carries the work on up to three branches the default branch lacks.
// `document-2026-12-01.2` can read a repository as it stands now, and says so, when asked to.
// `document-2026-12-03.1` reads a repository as it stands now unless asked for the hand-in.
const PROMPT_VERSION = "document-2026-12-04.1";
