import "server-only";

import { randomUUID } from "node:crypto";

import { db, type Tx } from "../prisma";
import { declaredUnits, hasUnconvertedSections, type DeclaredUnit } from "../assignments/spec";
import { getConfiguredInstallationId, installationIdForOwner } from "../github/app-client";
import { splitRepoFullName } from "../github/archives";
import { fetchRepoFile } from "../github/files";
import {
  compareCommits,
  countMergedPullRequests,
  getPullRequestFileChanges,
} from "../github/prs";
import type { GradingDraft } from "../generated/prisma/client";
import { testDisplay, testMatches } from "../assignments/test-names";
import type { NormalizedTest } from "../sandbox/parsers";
import { NO_RUNNER, resolveRunner } from "../sandbox/presets";
import { runTestsForSubmission } from "../sandbox/run-tests";
import { GradingAssetsError, loadGradingAssets } from "./assets";
import {
  promptExclusionReason,
  resolveTestEvidence,
  selectGradedFiles,
  summarizeExclusions,
  TEST_EVIDENCE_FLAG,
  TEST_MATCH_MISSING_FLAG,
  withinTotalBytes,
} from "./classify";
import { crossCheck, type Facts } from "./cross-check";
import { effectiveSection } from "./delivery";
import { MAX_REPO_BYTES, MAX_REPO_FILES } from "./document-parts";
import {
  buildSystemPrompt,
  buildUserPrompt,
  type PreviousReview,
  type PromptSection,
} from "./prompts";
import { getReportGenerator, ProviderError } from "./provider";
import { composeRound } from "./report-text";
import { ReportValidationError } from "./schema";

/**
 * Generating a grading draft for one submission.
 *
 * The stages: load the submission and its most recent test run if one exists,
 * classify which sections the pull request contains, fetch the answer keys and rubric
 * for each, generate a report per section, cross-check it, and record the draft.
 *
 * No test execution happens here. Where it happened at all, it happened already and
 * its results are read from the database — which is what allows a report to be
 * regenerated without paying for another sandbox run.
 *
 * Nothing is posted to GitHub. The output is a draft with a status, and an instructor
 * decides what becomes of it.
 */

export class ReportGenerationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportGenerationError";
  }
}

/** How much of a file to fetch. A minified bundle is not worth reading. */
const MAX_FETCHED_FILE_BYTES = 200_000;

/**
 * Takes the run, or refuses because somebody else already has it.
 *
 * **One statement, which is what makes this a claim rather than a hope.** Reading for an
 * in-flight draft and then creating one is a check-then-act with a window minutes wide: two
 * requests both see nothing, both create a `GENERATING` row, and the submission is graded twice
 * — two sandboxes, two model calls, two drafts, and only the later one is ever read. That went
 * unnoticed while a person could press the button only once at a time. It stopped being
 * theoretical the moment one press could stand for twenty.
 *
 * `INSERT … SELECT … WHERE NOT EXISTS` decides and writes in the same statement, so there is no
 * window at all. The same reasoning as `modules.reorder`, which reaches for raw SQL to get
 * atomicity rather than opening a transaction: a single statement is atomic by definition and
 * composes with whatever is above it, where an interactive transaction would refuse to nest
 * inside the one the check scripts already hold.
 *
 * **Scoped to the commit, not the submission.** A draft generating against an older commit does
 * not describe this code, so it is not this run's business — the same rule every other reader
 * applies through `draftIsStale`. `IS NOT DISTINCT FROM` rather than `=` because `head_sha` is
 * null for hand-graded work with no commit at all, and `NULL = NULL` is not true.
 *
 * **A claim expires, and that is not a detail.** A run that dies without finishing — a crash, a
 * deploy mid-run — leaves its row `GENERATING` with nothing to move it on, and nothing in the
 * interface clears one. Without an expiry that row would block this submission's report forever,
 * which is a worse failure than the one being prevented. So a claim older than
 * `CLAIM_EXPIRY_MS` is treated as abandoned and may be taken.
 *
 * Fifteen minutes is deliberately far past any honest run. The sandbox is capped at 120 seconds
 * and each section's model call has been measured at 27 to 40, against a function limit of 300 —
 * so a live run cannot reach five minutes, let alone fifteen. The margin is what makes expiry
 * safe: it can only ever release a run that is genuinely gone.
 *
 * **The boundary is computed by the database rather than by this process**, which is what makes
 * the comparison mean fifteen minutes rather than fifteen minutes plus whatever the two clocks
 * disagree by. It also avoids a trap in how a JavaScript `Date` reaches a raw query: it arrives as
 * a timestamp carrying no zone, so Postgres reads it in the session's own time zone. Against a
 * session set to UTC that is right by luck; against one set to anything else — a local Postgres
 * takes the operating system's zone — every live claim read as abandoned and the whole guard was
 * silently off. Both sides of the comparison now come from `now()`, so neither question arises.
 *
 * **What this deliberately does not protect**, so the limit is known rather than assumed. The
 * claim is taken here, late — after the test run and the GitHub reads, immediately before the
 * model calls. Two genuinely simultaneous attempts on one submission therefore both pay for a
 * sandbox, and only then does one discover it lost. Claiming earlier would save that, at the cost
 * of restructuring which failures throw and which become a `FAILED` draft. It is not worth it:
 * what the late claim still prevents is the *model* calls, which are the expensive half by an
 * order of magnitude and the half that writes a report.
 *
 * Note also what it does not fix and is not new. A stuck `GENERATING` row still reads as the
 * `generating` bucket, which triage excludes from outstanding work — so the submission is
 * invisible to a batch until somebody opens it and presses the button. That was true before this
 * function existed; the expiry means pressing the button then works rather than refusing.
 *
 * Exported, and taking a client rather than reaching for one, so a check script can drive it
 * against real rows inside a transaction it then rolls back. That is what `Tx` is for, and it is
 * the only way to check a statement whose whole point is what two callers do at once.
 */
export const CLAIM_EXPIRY_MS = 15 * 60 * 1000;

export async function claimRun(
  db: Tx,
  submissionId: string,
  headSha: string | null,
): Promise<GradingDraft> {
  const id = randomUUID();

  const claimed = await db.$executeRaw`
    INSERT INTO grading_drafts (id, submission_id, head_sha, status, created_at, updated_at)
    SELECT ${id}::uuid, ${submissionId}::uuid, ${headSha}, 'GENERATING', now(), now()
     WHERE NOT EXISTS (
       SELECT 1
         FROM grading_drafts
        WHERE submission_id = ${submissionId}::uuid
          AND status = 'GENERATING'
          AND head_sha IS NOT DISTINCT FROM ${headSha}
          AND created_at > now() - make_interval(secs => ${CLAIM_EXPIRY_MS / 1000})
     )
  `;

  if (claimed === 0) {
    throw new ReportGenerationError(
      "A report for this submission is already being generated. Wait for it to finish — it " +
        "takes a couple of minutes.",
    );
  }

  // Read back rather than returning a hand-built object, so the caller gets the row as the
  // database actually wrote it — including the defaults this insert did not name.
  return db.gradingDraft.findUniqueOrThrow({ where: { id } });
}

export async function generateReportForSubmission(submissionId: string): Promise<GradingDraft> {
  const submission = await db.submission.findUnique({
    where: { id: submissionId },
    select: {
      id: true,
      repoFullName: true,
      headSha: true,
      prNumber: true,
      headBranch: true,
      student: { select: { githubUsername: true } },
      /*
        Whether this row is one member's copy of their team's grade, and — when it is the team's
        own row — who else the report is addressed to.

        Handles only, deliberately. The report is posted as a pull request comment and rendered on
        every member's page, so putting display names into model-written prose that gets published
        is a new class of mistake for no benefit.
      */
      teamSubmissionId: true,
      team: { select: { name: true } },
      mirrors: { select: { student: { select: { githubUsername: true } } } },
      assignment: {
        select: {
          title: true,
          scoredSections: true,
          rubricId: true,
          kind: true,
          // The program, for the rule set every rubric follows unless it names its own.
          course: { select: { programId: true } },
          templateRepo: true,
          instructionsPath: true,
          instructionsCommitSha: true,
          gradedPaths: true,
          gradesCreatedFiles: true,
          answerKeyRepo: true,
          answerKeyDir: true,
          assignmentRepoName: true,
          githubOrg: true,
          pointValue: true,
          // Read so the run below can be started when one is missing.
          runnerPreset: true,
          runnerConfig: true,
        },
      },
    },
  });

  if (!submission) throw new ReportGenerationError(`No submission ${submissionId}.`);

  /*
    One member's copy of their team's grade, refused before the pull request check below.

    Order matters here rather than being tidy. A mirror carries no repository and no pull request,
    so the check below would catch it and say "no pull request yet" — which sends an instructor
    looking for one that will never exist, on a row that is not where the work is. Said properly,
    the message names where to go instead.
  */
  if (submission.teamSubmissionId !== null) {
    throw new ReportGenerationError(
      `Submission ${submissionId} is one member's copy of their team's work, so it is not what ` +
        `gets graded. Generate the report on the team's own submission.`,
    );
  }

  if (!submission.repoFullName || !submission.headSha || submission.prNumber === null) {
    throw new ReportGenerationError(
      `Submission ${submissionId} has no pull request yet, so there is nothing to grade.`,
    );
  }

  /*
    An assignment saved before `scored_sections` existed declares nothing a review could be keyed
    by, so nothing is written until `convert:sections` has given it a declaration.
  */
  if (hasUnconvertedSections(submission.assignment.scoredSections)) {
    throw new ReportGenerationError(
      `This assignment's sections have not been converted to scored units yet. Run ` +
        `convert:sections, then generate again.`,
    );
  }

  const declared = declaredUnits(submission.assignment.scoredSections);
  if (declared.length === 0) {
    throw new ReportGenerationError(
      `Assignment "${submission.assignment.title}" declares no sections, so there is nothing ` +
        `to score. Open the assignment and add its sections.`,
    );
  }

  /*
    Every section of an assignment is graded the same way, so an assignment graded by hand has no
    section for the model, and an instructor scores it in the review screen.
  */
  const units = declared.filter((unit) => unit.grading === "ai");
  if (units.length === 0) {
    throw new ReportGenerationError(
      `Every section of "${submission.assignment.title}" is graded by hand, so there is ` +
        `no report to generate. Score it in the review screen instead.`,
    );
  }

  const rubricId = submission.assignment.rubricId;
  if (rubricId === null) {
    throw new ReportGenerationError(
      `"${submission.assignment.title}" names no rubric, so there is nothing to grade it ` +
        `against. Open the assignment and choose one.`,
    );
  }

  if (submission.assignment.gradedPaths.length === 0 && !submission.assignment.gradesCreatedFiles) {
    throw new ReportGenerationError(
      `"${submission.assignment.title}" grades no file, so there is nothing to read. Open the ` +
        `assignment and check its files under Files graded.`,
    );
  }

  const installationId = getConfiguredInstallationId();
  const studentRepo = splitRepoFullName(submission.repoFullName);

  // ---- Run the tests first, if this assignment has any and none have run ----
  //
  // Grading an assignment with a runnable suite against no results produced a report
  // that rested on reading the code, plus a note telling the instructor to run the tests
  // and generate again. That is two deliberate actions to reach the state the first one
  // should have produced, and the intermediate report is worth nothing — nobody wants
  // the version written without the evidence.
  //
  // Failures here are swallowed on purpose. Test results are evidence, not a gate: a
  // sandbox that will not start is not a reason to refuse to grade, and the section
  // below already records "graded without test results" as a reason for an instructor
  // to look. That note is now truthful about having tried.
  const runner = (() => {
    try {
      return resolveRunner(submission.assignment);
    } catch {
      // A misconfigured preset. Reported by testRuns.listForSubmission where it can be
      // fixed; here it simply means there is nothing to run.
      return null;
    }
  })();

  if (runner) {
    const existing = await db.testRun.findFirst({
      where: { submissionId: submission.id, headSha: submission.headSha, status: "COMPLETED" },
      select: { id: true },
    });

    if (!existing) {
      try {
        await runTestsForSubmission(submission.id, { trigger: "MANUAL" });
      } catch (err) {
        console.warn(
          `generate-report: could not run tests for ${submission.id} before grading — ` +
            `continuing without them. ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // ---- The most recent run, if there is one --------------------------------
  //
  // Keyed on the commit being graded, not merely the submission: a run against an
  // older commit describes different code and must not be presented as evidence
  // about this one.
  const testRun = await db.testRun.findFirst({
    where: { submissionId: submission.id, headSha: submission.headSha, status: "COMPLETED" },
    orderBy: { startedAt: "desc" },
    select: { id: true, results: true, tamperedPaths: true, passRate: true },
  });

  const allTests: NormalizedTest[] = Array.isArray(testRun?.results)
    ? (testRun.results as unknown as NormalizedTest[])
    : [];
  const tamperedPaths = Array.isArray(testRun?.tamperedPaths)
    ? (testRun.tamperedPaths as unknown as { path: string; kind: string }[])
    : [];

  // ---- The review the student last received, if this is a resubmission ----
  //
  // Every released round, oldest first: the ordering the student's Feedback tab and the comment
  // thread both number from, so "Review 2" here is the "Review 2" the student sees.
  //
  // The latest round counts as the previous review only when it graded a different commit. When
  // it graded this one, the run is a regeneration of work that round already described, and the
  // prompt is built exactly as for a first submission. A round with no commit at all — written by
  // hand before the pull request existed — counts as different, since the student read it and it
  // describes none of this code.
  const releasedRounds = await db.gradingDraft.findMany({
    where: { submissionId: submission.id, status: "APPROVED" },
    orderBy: { approvedAt: "asc" },
    select: {
      id: true,
      headSha: true,
      summaryMarkdown: true,
      editedSummaryMarkdown: true,
      sections: {
        // The order the round was written in, which is the order it was read in.
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          sectionKey: true,
          label: true,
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
    latestRound && latestRound.headSha !== submission.headSha
      ? { ...latestRound, number: releasedRounds.length }
      : null;

  // ---- What the pull request contains -------------------------------------
  //
  // Chosen from the assignment's Files graded before anything reads a file. The prompt
  // exclusions apply first, to checked and created files alike. A student can commit a file git
  // was told to ignore, and some of those must never be sent — a `.env` would put the student's
  // own secrets into a third party's logs, which is not recoverable afterwards, and a
  // committed dependency tree can exceed the context window on its own.
  const {
    graded: gradedFilePaths,
    removed: removedPaths,
    excluded: excludedPaths,
    notGraded: notGradedPaths,
  } = selectGradedFiles({
    changes: await getPullRequestFileChanges(installationId, {
      ...studentRepo,
      head: submission.headSha,
    }),
    gradedPaths: submission.assignment.gradedPaths,
    gradesCreatedFiles: submission.assignment.gradesCreatedFiles,
  });

  // For the submission process note: a student is told to leave their pull request open until the
  // feedback is released, and each section's prompt is told when they merged instead.
  const mergedPullRequests = await countMergedPullRequests(installationId, studentRepo);

  if (excludedPaths.length > 0) {
    console.warn(
      `generate-report: withheld ${excludedPaths.length} committed path(s) from the prompt ` +
        `for ${submission.id} — ` +
        excludedPaths
          .slice(0, 10)
          .map((e) => `${e.path} (${e.reason})`)
          .join(", "),
    );
  }

  // ---- What changed since the previous review -------------------------------
  //
  // A failure here is not a reason to refuse grading. A force push can remove the commit the
  // previous review described, and GitHub then cannot compare against it; the report is still
  // written with the previous review in view, and the instructor is told the diff was missing.
  const reviewReasons: string[] = [];
  let changesSincePrevious: Awaited<ReturnType<typeof compareCommits>>["files"] | null = null;

  if (previousRound?.headSha) {
    try {
      const comparison = await compareCommits(installationId, {
        ...studentRepo,
        base: previousRound.headSha,
        head: submission.headSha,
      });
      changesSincePrevious = comparison.files;
    } catch (err) {
      console.warn(
        `generate-report: could not compare ${submission.id} against its previous review — ` +
          `continuing without the diff. ${err instanceof Error ? err.message : String(err)}`,
      );
      reviewReasons.push(
        `Review ${previousRound.number} was written against ` +
          `${previousRound.headSha.slice(0, 7)}, which GitHub could not compare against the ` +
          `current commit. Graded with the previous review in view but without a diff of what ` +
          `changed.`,
      );
    }
  }

  if (gradedFilePaths.length === 0) {
    const changed = [...removedPaths.map((path) => `${path} (deleted)`), ...notGradedPaths];
    const listed =
      changed.length > 0
        ? ` It changes: ${changed.slice(0, 20).join(", ")}` +
          `${changed.length > 20 ? `, and ${changed.length - 20} more` : ""}.`
        : "";
    const withheld =
      excludedPaths.length > 0
        ? ` ${excludedPaths.length} committed path(s) were withheld from the prompt: ` +
          `${excludedPaths
            .slice(0, 20)
            .map((e) => `${e.path} (${e.reason})`)
            .join(", ")}.`
        : "";

    throw new ReportGenerationError(
      `The pull request changes none of the files this assignment grades.${listed}${withheld}`,
    );
  }

  if (removedPaths.length > 0) {
    reviewReasons.push(
      `Deleted by the pull request, so not read: ${removedPaths.join(", ")}. The assignment ` +
        `grades ${removedPaths.length === 1 ? "this file" : "these files"}.`,
    );
  }

  const draft = await claimRun(db, submission.id, submission.headSha);

  try {
    const generator = await getReportGenerator();
    let answerKeyCommitSha: string | null = null;

    // The skills each section is tagged with, by name, so the prompt can say what a section is
    // evidence of. One read for the whole round.
    const skillIds = [...new Set(units.flatMap((unit) => unit.skillIds))];
    const skillName = new Map(
      skillIds.length === 0
        ? []
        : (
            await db.skill.findMany({
              where: { id: { in: skillIds } },
              select: { id: true, name: true },
            })
          ).map((skill) => [skill.id, skill.name]),
    );

    const roundFlags = new Set<string>();

    const assets = await loadGradingAssets({
      rubricId,
      programId: submission.assignment.course.programId,
      answerKeyRepo: submission.assignment.answerKeyRepo,
      answerKeyDir: submission.assignment.answerKeyDir,
    });
    answerKeyCommitSha = assets.answerKeyCommitSha ?? answerKeyCommitSha;

    /*
      The test run the review is read against, or why there is none. An assignment with a test
      runner expects a run: the whole run is given to the model and to the cross-check, and each
      section that chose tests is also told which of the run's tests are its own. An assignment
      with no runner has nothing to run, which is ordinary for written and frontend work.
    */
    const testEvidence = resolveTestEvidence(
      submission.assignment.runnerPreset !== NO_RUNNER,
      allTests,
    );
    const testResults = testEvidence.kind === "results" ? testEvidence.results : null;
    roundFlags.add(TEST_EVIDENCE_FLAG[testEvidence.kind]);

    if (testEvidence.kind === "run-missing") {
      reviewReasons.push(
        `Graded without test results. This assignment has a test runner and the submission ` +
          `has no completed run at ${submission.headSha.slice(0, 7)}. Run the tests and ` +
          `regenerate.`,
      );
    }

    const promptSections: PromptSection[] = units.map((unit) => {
      const own = testResults === null ? null : testsOf(unit, testResults.tests);
      if (own !== null && own.length === 0) {
        roundFlags.add(TEST_MATCH_MISSING_FLAG);
        reviewReasons.push(
          `${unit.label}: none of its chosen tests (${unit.tests.map(testDisplay).join(", ")}) ` +
            `were among the ${allTests.length} tests in the run, so it was graded without ` +
            `tests of its own. Either the suite changed or the choice is wrong.`,
        );
      }
      return {
        key: unit.key,
        label: unit.label,
        heading: unit.heading,
        pointValue: unit.pointValue,
        skills: unit.skillIds.flatMap((id) => skillName.get(id) ?? []),
        tests: own,
      };
    });

    // Every file is one request to GitHub, so only the first eighty are asked for. Checked
    // files come first in the list, which means the files left out are ones the fellow created.
    const requestedPaths = gradedFilePaths.slice(0, MAX_REPO_FILES);
    const fetchedFiles = await fetchChangedFiles(installationId, {
      ...studentRepo,
      ref: submission.headSha,
      paths: requestedPaths,
    });

    // A graded file GitHub did not return, or one over the size limit, is named to the
    // instructor, because the model would otherwise report its work as missing with no reason
    // given.
    const fetchedPaths = new Set(fetchedFiles.map((file) => file.path));
    const unreadPaths = requestedPaths.filter((path) => !fetchedPaths.has(path));
    if (unreadPaths.length > 0) {
      reviewReasons.push(
        `Not read, because GitHub did not return them or they are larger than ` +
          `${MAX_FETCHED_FILE_BYTES / 1000} KB: ${unreadPaths.join(", ")}.`,
      );
    }

    // A file holding a null character is not text, so it is named to the instructor and left
    // out of the prompt, the check the non-repository grader uses.
    const { kept: studentFiles, omitted: overTotalPaths } = withinTotalBytes(
      fetchedFiles.filter((file) => !file.content.includes("\u0000")),
      MAX_REPO_BYTES,
    );
    const binaryPaths = fetchedFiles
      .filter((file) => file.content.includes("\u0000"))
      .map((file) => file.path);
    if (binaryPaths.length > 0) {
      reviewReasons.push(`Not read, because they are not text files: ${binaryPaths.join(", ")}.`);
    }
    const overLimitPaths = [...overTotalPaths, ...gradedFilePaths.slice(MAX_REPO_FILES)];
    if (overLimitPaths.length > 0) {
      reviewReasons.push(
        `Not read, because only ${MAX_REPO_FILES} files and ${MAX_REPO_BYTES / 1000} KB of a ` +
          `pull request are read: ${overLimitPaths.slice(0, 20).join(", ")}` +
          `${overLimitPaths.length > 20 ? `, and ${overLimitPaths.length - 20} more` : ""}.`,
      );
    }

    const sentPaths = new Set(studentFiles.map((file) => file.path));
    const checkedPaths = new Set(submission.assignment.gradedPaths);

    // Nothing to send means nothing to score, and a model asked anyway returns a report that
    // reads as work not done. The reasons above say why each file was not read.
    if (studentFiles.length === 0) {
      throw new ReportGenerationError(
        `None of the graded files the pull request changes could be read. ` +
          reviewReasons.join(" "),
      );
    }

    // The round the student last received, as they read it, matched section by section by key.
    const previous = previousRound ? previousReviewFor(previousRound, units) : null;
    const previousReview: PreviousReview | null = previous
      ? {
          ...previous,
          /*
            Only the files this review reads, because the comparison's file list is independent
            of the pull request's. A committed `.env` withheld there, or a test file the
            assignment does not grade, would otherwise reach the model here as a patch.
          */
          changes:
            changesSincePrevious === null
              ? null
              : changesSincePrevious
                  .filter(
                    (file) =>
                      sentPaths.has(file.path) ||
                      // A deleted file has no patch, only its path, and the model has to be
                      // told of it or it keeps the earlier score for work that is gone.
                      (file.kind === "removed" &&
                        promptExclusionReason(file.path) === null &&
                        (checkedPaths.has(file.path) || submission.assignment.gradesCreatedFiles)),
                  )
                  .map((file) => ({ path: file.path, kind: file.kind, patch: file.patch })),
        }
      : null;

    /*
      The instructions come from the template at the commit the assignment recorded, so every
      fellow is graded against the same text whatever their own copy of the file says. The
      fellow's copy reaches the model only as their work, when the path is checked under Files
      graded.
    */
    const instructions = await readInstructions(submission.assignment);
    if (instructions.problem !== null) reviewReasons.push(instructions.problem);

    const response = await generator.generate({
      system: buildSystemPrompt({ assets }),
      user: buildUserPrompt({
        assets,
        context: {
          /*
            Everybody the report is written to: this row's own student, and every teammate who
            holds a mirror of it. One entry for work a student did alone, which reads exactly as
            it did before, so existing reports stay comparable.
          */
          addressees: [
            { githubUsername: submission.student.githubUsername },
            ...submission.mirrors.map((mirror) => ({
              githubUsername: mirror.student.githubUsername,
            })),
          ],
          teamName: submission.team?.name ?? null,
          assignmentTitle: submission.assignment.title,
          sections: promptSections,
          instructions: instructions.content,
          studentFiles,
          testResults,
          tamperedPaths,
          headBranch: submission.headBranch,
          mergedPullRequests,
          previousReview,
        },
      }),
    });

    const usageTotals = {
      promptTokens: response.usage.promptTokens,
      completionTokens: response.usage.completionTokens,
      cachedPromptTokens: response.usage.cachedPromptTokens ?? 0,
      cacheWriteTokens: response.usage.cacheWriteTokens ?? 0,
    };

    const facts: Facts = {
      tests: testResults?.tests ?? null,
      tamperedPaths,
      sections: units.map((unit) => ({
        key: unit.key,
        label: unit.label,
        pointValue: unit.pointValue,
        tests: unit.tests,
      })),
    };
    const check = crossCheck(response.output, facts);

    /*
      One row per declared section, in declared order, whatever the model returned. A section
      the model scored takes its score, feedback and reasoning; one it left out is written with
      no score, which the cross-check has already named and approval refuses until an
      instructor fills it in. A key the model invented is named by the cross-check and written
      nowhere.
    */
    const scored = new Map(response.output.sections.map((entry) => [entry.key, entry]));
    for (const unit of units) {
      const entry = scored.get(unit.key);
      await db.gradingDraftSection.create({
        data: {
          gradingDraftId: draft.id,
          sectionKey: unit.key,
          label: unit.label,
          heading: unit.heading,
          skillIds: unit.skillIds,
          sectionType: unit.grading,
          reportMarkdown: entry?.feedbackMarkdown ?? null,
          scoreEarned: entry?.scoreEarned ?? null,
          scorePossible: unit.pointValue,
          modelReasoning: entry?.modelReasoning ?? null,
          rubricVersionId: assets.rubricVersionId,
          ruleSetVersionId: assets.ruleSetVersionId,
        },
      });
    }

    for (const flag of response.output.flags) roundFlags.add(flag);
    for (const finding of check.findings) {
      roundFlags.add(finding.code);
      reviewReasons.push(finding.detail);
    }
    const processNote = response.output.submissionProcessNote?.trim() || null;

    /*
      The process note is written onto the end of the stored summary, so the student reads it at
      the top of the report. Joining it here rather than inside `composeRound` means every later
      reassembly — an instructor's edit, the review screen's preview — carries it without being
      handed it, and an instructor can edit or delete it in the summary like any other sentence.
    */
    let summaryMarkdown = response.output.summaryMarkdown.trim();
    if (processNote) summaryMarkdown = `${summaryMarkdown}\n\n${processNote}`.trim();

    /*
      One ready state, whatever the cross-check found.

      A draft used to be written as `NEEDS_MANUAL_REVIEW` when the cross-check found something
      and `READY` otherwise, and the pair said the wrong thing: every report is reviewed before
      anybody sees it, so "ready for review" against "needs manual review" read as a claim about
      whether a human was required rather than about what the pipeline noticed. The distinction
      that matters is carried by `errorDetail` and by each section's flags, which name the
      specific thing to look at — information the status only ever summarized into a boolean.

      `NEEDS_MANUAL_REVIEW` remains in `GradingDraftStatus` and nothing writes it. Rows from
      before this decision keep it and are presented as ready, which is what they always were.
    */
    return await db.gradingDraft.update({
      where: { id: draft.id },
      data: {
        status: "READY",
        summaryMarkdown,
        flags: [...roundFlags],
        instructorNotes: response.output.instructorNotes,
        confidence: response.output.confidence === "low" ? "LOW" : "HIGH",
        submissionProcessNote: processNote,
        errorDetail: reviewReasons.length > 0 ? reviewReasons.join("\n") : null,
        modelMetadata: {
          provider: generator.name,
          promptVersion: PROMPT_VERSION,
          // The rubric and the rule set are recorded on each section by version. The answer
          // keys come from a repository with its own history, so their commit is recorded
          // here — null when the section named no keys.
          answerKeyRepo: submission.assignment.answerKeyRepo,
          answerKeyCommitSha,
          usage: usageTotals,
          sectionsGraded: units.map((unit) => unit.key),
          // What the model was given as the fellow's work, and the instructions it was read
          // against, so a report traces to both.
          filesGraded: studentFiles.map((file) => file.path),
          instructions:
            instructions.content === null
              ? null
              : {
                  path: submission.assignment.instructionsPath,
                  commitSha: submission.assignment.instructionsCommitSha,
                },
          testRunId: testRun?.id ?? null,
          // The round this report was written with in view, so a report on a resubmission traces
          // to the review it was told about. Null on a first submission and on a regeneration.
          previousRound: previousRound
            ? { id: previousRound.id, headSha: previousRound.headSha }
            : null,
          // Null when nothing was withheld, which is the ordinary case. Recorded rather
          // than only logged so that a report whose prompt was missing files the student
          // did commit says so, and a committed `.env` is traceable after the fact — a
          // student whose secret was committed needs to be told to replace it.
          excludedFromPrompt: summarizeExclusions(excludedPaths),
        },
      },
    });
  } catch (err) {
    // A failure to produce a report is never a score. FAILED with the reason
    // attached, so an instructor knows to grade it by hand rather than seeing a
    // fabricated number.
    const detail =
      err instanceof ProviderError ||
      err instanceof ReportValidationError ||
      err instanceof GradingAssetsError
        ? `${err.name}: ${err.message}`
        : err instanceof Error
          ? `${err.name}: ${err.message}`
          : String(err);

    return await db.gradingDraft.update({
      where: { id: draft.id },
      data: { status: "FAILED", errorDetail: detail },
    });
  }
}

/**
 * Bumped whenever the prompt builders change in a way that could alter output.
 * Recorded on every draft, so a report can be traced to the prompt that produced it.
 */
/*
  Bumped when the prompt changes in a way that changes what comes back, so a stored report can be
  traced to the wording that produced it. `2026-10-10.1` asks for a summary and one row per scored
  item, each carrying its own feedback, in place of a whole report written as one block of text.
  `2026-10-12.1` reads the rubric, its guidance and the rule set from database rows rather than
  from the grading-guides repository; the text is the same, and the rows' versions on each section
  are what now trace a report to it.
  `2026-10-29.1` describes the summary as three beats ending in one focus, and stops the report
  from mentioning commented-out code. `2026-11-02.1` hands the model the assignment's declared
  sections by key and asks for a score, feedback and reasoning per key, in place of rows the model
  discovered for itself. `2026-12-07.1` grades the whole assignment in one call against the
  assignment's one rubric, with every changed file and the whole test run in view.
  `2026-12-08.1` sends only the changed files the assignment checks under Files graded, and reads
  the instructions from the template at the commit the assignment recorded, in place of the
  README in the fellow's repository. `2026-12-09.1` tells the model that the application writes each
  section as a bold line holding its label and score, in place of a heading. `2026-12-10.1` names
  every skill a section is tagged with, in place of one.
*/
const PROMPT_VERSION = "2026-12-10.1";

/**
 * The names of the run's tests that one section chose, or null for a section that chose none
 * and so is read against the whole suite. Empty means none of its choices was in the run, which
 * the caller names for the instructor.
 */
function testsOf(unit: DeclaredUnit, tests: NormalizedTest[]): string[] | null {
  if (unit.tests.length === 0) return null;
  return tests
    .filter((test) => unit.tests.some((choice) => testMatches(choice, test)))
    .map((test) => (test.suite ? `${test.suite} › ${test.name}` : test.name));
}

/**
 * The previous round as the student read it, restricted to the sections this call fills: its
 * summary and the matching sections composed as one report, with their total.
 *
 * A round written before keys holds one section per type with its text whole; such a section is
 * reproduced as it was. `changes` is filled in by the caller.
 */
export function previousReviewFor(
  round: {
    number: number;
    headSha: string | null;
    summaryMarkdown: string | null;
    editedSummaryMarkdown: string | null;
    sections: {
      sectionKey: string | null;
      label: string | null;
      sectionType: string;
      reportMarkdown: string | null;
      scoreEarned: number | null;
      scorePossible: number | null;
      editedReportMarkdown: string | null;
      editedScoreEarned: number | null;
    }[];
  },
  callUnits: DeclaredUnit[],
): PreviousReview | null {
  // A section from before reviews carried keys has no key to match, and the whole of such a
  // review is the previous review, because one call now grades the whole assignment.
  const keys = new Set(callUnits.map((unit) => unit.key));
  const own = round.sections
    .map(effectiveSection)
    .filter((section) => section.sectionKey === null || keys.has(section.sectionKey));
  if (own.length === 0) return null;

  const keyed = own.every((section) => section.sectionKey !== null);
  const earned = own.reduce((sum, section) => sum + (section.scoreEarned ?? 0), 0);
  const possible = own.reduce((sum, section) => sum + (section.scorePossible ?? 0), 0);
  const reportMarkdown = keyed
    ? composeRound({
        summaryMarkdown: round.editedSummaryMarkdown ?? round.summaryMarkdown ?? "",
        sections: own.map((section) => {
          const unit = callUnits.find((candidate) => candidate.key === section.sectionKey);
          return {
            label: section.label ?? unit?.label ?? section.sectionType,
            heading: unit?.heading ?? null,
            scoreEarned: section.scoreEarned,
            scorePossible: section.scorePossible ?? 0,
            feedbackMarkdown: section.reportMarkdown ?? "",
          };
        }),
      })
    : own
        .map((section) => section.reportMarkdown?.trim())
        .filter((text): text is string => Boolean(text))
        .join("\n\n---\n\n");

  return {
    number: round.number,
    headSha: round.headSha,
    reportMarkdown,
    scoreEarned: earned,
    scorePossible: possible,
    changes: null,
  };
}

/**
 * The assignment's instructions file, read from the template at the recorded commit.
 *
 * `problem` is a sentence for the instructor when the assignment names a file that could not be
 * read, because the review was then written without instructions. An assignment that names no
 * instructions file has neither.
 */
async function readInstructions(assignment: {
  templateRepo: string | null;
  instructionsPath: string | null;
  instructionsCommitSha: string | null;
}): Promise<{ content: string | null; problem: string | null }> {
  const { templateRepo, instructionsPath: path, instructionsCommitSha: commitSha } = assignment;
  if (templateRepo === null || path === null) return { content: null, problem: null };

  if (commitSha === null) {
    return {
      content: null,
      problem:
        `Graded without the assignment instructions. The assignment names ${path} and has no ` +
        `template commit recorded for it. Open the assignment and save it, then regenerate.`,
    };
  }

  // A template that cannot be reached is reported like a file that cannot be read, because
  // instructions are context for the review and their absence is no reason to refuse grading.
  let content: string | null = null;
  try {
    const template = splitRepoFullName(templateRepo);
    const installationId = await installationIdForOwner(template.owner);
    if (installationId !== null) {
      content = await fetchRepoFile(installationId, { ...template, ref: commitSha, path });
    }
  } catch (err) {
    console.warn(
      `generate-report: could not reach ${templateRepo} for its instructions. ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (content !== null) return { content, problem: null };

  return {
    content: null,
    problem:
      `Graded without the assignment instructions. ${path} could not be read from ` +
      `${templateRepo} at commit ${commitSha.slice(0, 7)}. Open the assignment and choose the ` +
      `instructions file again, then regenerate.`,
  };
}

/** Returns null when the file does not exist, which is an ordinary outcome. */
async function fetchFile(
  installationId: number,
  params: { owner: string; repo: string; ref: string; path: string },
): Promise<string | null> {
  const { getInstallationOctokit } = await import("../github/app-client");
  const octokit = await getInstallationOctokit(installationId);
  try {
    const { data } = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", {
      owner: params.owner,
      repo: params.repo,
      path: params.path,
      ref: params.ref,
    });
    if (!("content" in data) || typeof data.content !== "string") return null;
    if (typeof data.size === "number" && data.size > MAX_FETCHED_FILE_BYTES) return null;
    return Buffer.from(data.content, "base64").toString("utf-8");
  } catch {
    return null;
  }
}

async function fetchChangedFiles(
  installationId: number,
  params: { owner: string; repo: string; ref: string; paths: string[] },
): Promise<{ path: string; content: string }[]> {
  const files = await Promise.all(
    params.paths.map(async (path) => {
      const content = await fetchFile(installationId, { ...params, path });
      return content === null ? null : { path, content };
    }),
  );
  return files.filter((file): file is { path: string; content: string } => file !== null);
}
