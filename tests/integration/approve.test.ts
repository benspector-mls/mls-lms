/**
 * Releasing a grade: the moment a draft stops being a suggestion and becomes the student's grade.
 *
 * Run with `npm run test:integration`, or `npm run test:integration:supabase` against the
 * development Supabase project.
 *
 * The case worth reading is the one about a report whose text contradicts its score. An instructor
 * can revise the prose and the number independently, and the one edit that must never go out is a
 * report saying one figure while the gradebook records another — the student reads the prose and
 * every other part of the system reads the column.
 *
 * The longest group is the hand-graded lifecycle, and it is long on purpose. Every part of it is a
 * seam rather than a function: an instructor authors a Google Drive assignment, a fellow accepts and
 * hands it in, triage decides it is waiting on a person, an instructor opens an empty draft and
 * writes into it, releasing it records the grade, and a correction opens a second round beside the
 * first. None of that can be established in pieces — the failure it exists to catch is a finished
 * hand-graded submission that still reads as outstanding work, which only appears once the whole
 * sequence has run.
 *
 * **Nothing here reaches GitHub, a sandbox, or a model.** That is a property of the subject rather
 * than a compromise: a Google Drive assignment generates no repository, so there is nowhere to post
 * a comment and nothing to run tests against, and `claimRun` is exercised as the single statement it
 * is rather than by generating a report around it.
 *
 * Carries the 42 assertions of `verify:approve` that need a database. Its other 28 were pure
 * functions and are already covered by `tests/lib/grade/delivery.test.ts`,
 * `tests/lib/grade/triage.test.ts`, and `tests/lib/assignments/sections.test.ts`, which need nothing
 * and run on every save.
 *
 * **The script ran 62 of its 70.** Three of its checks looked for an already-released draft and an
 * unapproved draft describing the commit its pull request is at, and quietly did nothing when the
 * database held neither; five more stood down for want of a submission with a commit on it. All
 * eight are built here, so all eight always run.
 *
 * Two checks are stronger than the script's. "Not outstanding on the triage screen" and "nor in the
 * gradebook" both passed against an empty answer, which is also what a broken query returns — so a
 * second fellow hands the same assignment in and is never graded, and the released submission has to
 * be absent from a pile that demonstrably still holds somebody.
 */
import { db } from "@/lib/prisma";
import { approveDraft, ApprovalError } from "@/lib/grade/approve";
import { claimRun, CLAIM_EXPIRY_MS, ReportGenerationError } from "@/lib/grade/generate-report";
import {
  DRAFT_GENERATION_LIMIT,
  DRAFT_GENERATION_PER_SUBMISSION_LIMIT,
} from "@/lib/audit/rate-limit";
import { postOrUpdatePrComment } from "@/lib/github/prs";
import { notifyFeedbackReleased } from "@/lib/notifications/slack";
import { createCallerFactory } from "@/trpc/init";
import { appRouter } from "@/trpc/routers/_app";

import {
  makeAssignment,
  makeCourse,
  makeProgram,
  makeSubmission,
  makeUnit,
  makeWorld,
  type World,
} from "./fixtures";
import { withRollback, type Tx } from "./transaction";

/*
  Saving a Drive assignment reads its template from Google to check that the template is shared
  by link. The fixture's template id is made up, so Google would answer that it is not shared and
  the save would be refused. Answered here as though the template were shared.
*/
jest.mock("../../lib/google/docs", () => ({
  ...jest.requireActual("../../lib/google/docs"),
  exportPublicText: jest.fn(async () => "Template text"),
}));

/*
  Releasing work that has a pull request posts or edits a comment on GitHub and sends a Slack
  message. Only the group that replaces a review reaches either, because every other group here
  grades work with no pull request. Both are answered here: the comment as though GitHub accepted it,
  keeping the id of the comment that was edited, and the message as sent.
*/
jest.mock("../../lib/github/prs", () => ({
  ...jest.requireActual("../../lib/github/prs"),
  postOrUpdatePrComment: jest.fn(
    async (
      _installationId: number,
      params: { existingCommentId?: number; issueNumber: number },
    ) => ({
      id: params.existingCommentId ?? 999,
      issue_url: `https://api.github.com/repos/marcy-fixtures/replace-review/issues/${params.issueNumber}`,
    }),
  ),
}));
jest.mock("../../lib/github/app-client", () => ({
  ...jest.requireActual("../../lib/github/app-client"),
  getConfiguredInstallationId: () => 1,
}));
jest.mock("../../lib/notifications/slack", () => ({
  ...jest.requireActual("../../lib/notifications/slack"),
  notifyFeedbackReleased: jest.fn(async () => {}),
}));

const factory = createCallerFactory(appRouter);

/** The procedures as one person would reach them, bound to this group's transaction. */
const createCaller = (tx: Tx, userId: string) => factory({ db: tx, user: { id: userId } } as never);

/**
 * What a call refused with, as a string to compare against.
 *
 * The literal `"accepted"` is what comes back when the call did *not* refuse, which is what makes a
 * missing guard a visible failure rather than a passing test.
 */
async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return "accepted";
  } catch (err) {
    const code = (err as { code?: string })?.code;
    return typeof code === "string" ? code : (err as Error).name;
  }
}

/** A commit, long enough to be sliced for a message the way a real one is. */
const HEAD_SHA = "1111111111111111111111111111111111111111";

describe("a draft that has already been released", () => {
  const tx = withRollback();
  let world: World;
  let draftId: string;

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      pointValue: 20,
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      graded: { score: 17, possible: 20, isComplete: true },
    });
    const draft = await tx().gradingDraft.create({
      data: {
        submissionId: submission.id,
        status: "APPROVED",
        approvedAt: new Date("2026-02-01T12:00:00Z"),
        approvedById: world.instructorId,
        sections: {
          create: [
            { sectionType: "Overall", reportMarkdown: "Good.", scoreEarned: 17, scorePossible: 20 },
          ],
        },
      },
      select: { id: true },
    });
    draftId = draft.id;
  });

  /*
    Approving twice would post the same feedback to the pull request a second time. Comments
    accumulate by design, so a duplicate is not overwritten by the next approval — it sits in the
    history looking like a second round of review that never happened.
  */
  it("approving an already-approved draft is refused", async () => {
    await expect(
      approveDraft({
        draftId,
        approvedByProfileId: world.instructorId,
        client: tx(),
      }),
    ).rejects.toBeInstanceOf(ApprovalError);
  });
});

/**
 * The case the whole two-column design exists for.
 *
 * An instructor can revise the report text and the score independently, and a report that states
 * one figure while the recorded score is another hands the student and the gradebook different
 * answers. Refused rather than silently reconciled, because only the instructor knows which of the
 * two they meant.
 *
 * The draft has to describe the commit the pull request is currently at, or approval refuses for
 * staleness before it ever reaches the comparison being exercised here.
 */
describe("a report whose text contradicts the recorded score", () => {
  const tx = withRollback();
  let world: World;
  let draftId: string;
  let sectionId: string;

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      pointValue: 20,
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    await tx().submission.update({ where: { id: submission.id }, data: { headSha: HEAD_SHA } });

    const draft = await tx().gradingDraft.create({
      data: {
        submissionId: submission.id,
        headSha: HEAD_SHA,
        status: "READY",
        sections: {
          create: [
            {
              sectionType: "short_response",
              reportMarkdown: "## Short Response Score: 17/20 = 85%\n\nClear throughout.",
              scoreEarned: 17,
              scorePossible: 20,
            },
          ],
        },
      },
      select: { id: true, sections: { select: { id: true } } },
    });
    draftId = draft.id;
    sectionId = draft.sections[0]!.id;
  });

  it("cannot be approved", async () => {
    // The score stays at 17 while the revised prose claims 1, which is the edit an instructor makes
    // by rewriting a paragraph and forgetting the number beside it.
    await createCaller(tx(), world.instructorId).gradingDrafts.updateSection({
      sectionId,
      reportMarkdown: "## Short Response Score: 1/20 = 5%\n\nRevised.",
      scoreEarned: 17,
    });

    await expect(
      approveDraft({ draftId, approvedByProfileId: world.instructorId, client: tx() }),
    ).rejects.toThrow(/report says 1\//);
  });

  /*
    Passing null for both fields is how the interface offers a way back to what the model wrote. The
    two `edited*` columns are cleared, and so are the two that record who revised it — a section
    restored to the model's version must not go on claiming it was revised.
  */
  it("and discarding the edit restores the model's version", async () => {
    await createCaller(tx(), world.instructorId).gradingDrafts.updateSection({
      sectionId,
      reportMarkdown: null,
      scoreEarned: null,
    });

    const restored = await tx().gradingDraftSection.findUnique({
      where: { id: sectionId },
      select: {
        editedReportMarkdown: true,
        editedScoreEarned: true,
        editedAt: true,
        editedById: true,
      },
    });

    expect(restored).toEqual({
      editedReportMarkdown: null,
      editedScoreEarned: null,
      editedAt: null,
      editedById: null,
    });
  });
});

/**
 * A model-generated report, edited question by question.
 *
 * The score an instructor types on a question is the only number they change. Saving it has to
 * move the title's total and the recorded score with it, because those are the two places the old
 * single block of text made them edit by hand — and forgetting one was how a report came to state
 * a different score than the gradebook.
 */
describe("a round edited section by section", () => {
  const tx = withRollback();
  let world: World;
  let draftId: string;
  let sectionId: string;

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      pointValue: 6,
      sections: [
        {
          grading: "ai",
          key: "q1",
          label: "Question 1: Scope",
          pointValue: 3,
        },
        {
          grading: "ai",
          key: "writing",
          label: "Writing Quality",
          pointValue: 3,
        },
      ],
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    const draft = await tx().gradingDraft.create({
      data: {
        submissionId: submission.id,
        status: "READY",
        summaryMarkdown: "Nice work on this.",
        sections: {
          create: [
            {
              sectionKey: "q1",
              label: "Question 1: Scope",
              sectionType: "short_response",
              reportMarkdown: "- Accuracy: block scope is never named.",
              scoreEarned: 2,
              scorePossible: 3,
              modelReasoning: "Correct example, missing term.",
            },
            {
              sectionKey: "writing",
              label: "Writing Quality",
              sectionType: "short_response_writing",
              reportMarkdown: "- Praise: clear throughout.",
              scoreEarned: 3,
              scorePossible: 3,
            },
          ],
        },
      },
      select: { id: true, sections: { where: { sectionKey: "q1" }, select: { id: true } } },
    });
    draftId = draft.id;
    sectionId = draft.sections[0]!.id;
  });

  it("stores a section's edited score and feedback beside the model's", async () => {
    await createCaller(tx(), world.instructorId).gradingDrafts.updateSection({
      sectionId,
      reportMarkdown: "- Praise: you name block scope.",
      scoreEarned: 3,
    });

    const saved = await tx().gradingDraftSection.findUniqueOrThrow({
      where: { id: sectionId },
      select: {
        reportMarkdown: true,
        scoreEarned: true,
        editedReportMarkdown: true,
        editedScoreEarned: true,
        modelReasoning: true,
      },
    });
    expect(saved).toEqual({
      reportMarkdown: "- Accuracy: block scope is never named.",
      scoreEarned: 2,
      editedReportMarkdown: "- Praise: you name block scope.",
      editedScoreEarned: 3,
      // The model's reasoning is kept, so the review screen still shows it.
      modelReasoning: "Correct example, missing term.",
    });
  });

  it("refuses a section scored above its own points", async () => {
    expect(
      await refusal(() =>
        createCaller(tx(), world.instructorId).gradingDrafts.updateSection({
          sectionId,
          reportMarkdown: null,
          scoreEarned: 4,
        }),
      ),
    ).toBe("BAD_REQUEST");
  });

  it("stores an edited summary beside the model's, and null restores it", async () => {
    const caller = createCaller(tx(), world.instructorId);
    await caller.gradingDrafts.updateSummary({ draftId, summaryMarkdown: "Good work on this." });
    expect(
      await tx().gradingDraft.findUniqueOrThrow({
        where: { id: draftId },
        select: { summaryMarkdown: true, editedSummaryMarkdown: true },
      }),
    ).toEqual({
      summaryMarkdown: "Nice work on this.",
      editedSummaryMarkdown: "Good work on this.",
    });

    await caller.gradingDrafts.updateSummary({ draftId, summaryMarkdown: null });
    expect(
      (
        await tx().gradingDraft.findUniqueOrThrow({
          where: { id: draftId },
          select: { editedSummaryMarkdown: true },
        })
      ).editedSummaryMarkdown,
    ).toBeNull();
  });

  it("discarding a section's edit restores the model's version", async () => {
    await createCaller(tx(), world.instructorId).gradingDrafts.updateSection({
      sectionId,
      reportMarkdown: null,
      scoreEarned: null,
    });

    const restored = await tx().gradingDraftSection.findUniqueOrThrow({
      where: { id: sectionId },
      select: { editedReportMarkdown: true, editedScoreEarned: true, editedAt: true },
    });
    expect(restored).toEqual({
      editedReportMarkdown: null,
      editedScoreEarned: null,
      editedAt: null,
    });
  });

  it("releases the round as one document composed from the summary and the sections", async () => {
    const released = await createCaller(tx(), world.instructorId).gradingDrafts.approve({
      draftId,
    });
    expect([released.finalScore, released.finalScorePossible]).toEqual([5, 6]);

    const submission = await tx().submission.findUniqueOrThrow({
      where: { id: released.submissionId },
      select: { feedbackMarkdown: true },
    });
    expect(submission.feedbackMarkdown).toBe(
      [
        "# Score Report: 5/6 = 83%",
        "",
        "Nice work on this.",
        "",
        "---",
        "",
        "**Question 1: Scope: 2/3**",
        "",
        "- Accuracy: block scope is never named.",
        "",
        "**Writing Quality: 3/3**",
        "",
        "- Praise: clear throughout.",
      ].join("\n"),
    );
  });
});

/*
  A report generated again opens a new draft beside the old one. Approving one of them closes the
  other, so no draft is left waiting under a released review. A run still generating is not yet a
  review anybody could choose, and is left alone.
*/
describe("approving one of two waiting drafts", () => {
  const tx = withRollback();

  it("marks the other waiting draft superseded and leaves a generating run alone", async () => {
    const world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      pointValue: 3,
      sections: [{ grading: "ai", key: "q1", label: "Question 1: Scope", pointValue: 3 }],
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    const draftWith = (status: "READY" | "GENERATING", createdAt: Date) =>
      tx().gradingDraft.create({
        data: {
          submissionId: submission.id,
          status,
          createdAt,
          summaryMarkdown: "Nice work on this.",
          sections:
            status === "READY"
              ? {
                  create: [
                    {
                      sectionKey: "q1",
                      label: "Question 1: Scope",
                      sectionType: "short_response",
                      reportMarkdown: "- Praise: you name block scope.",
                      scoreEarned: 3,
                      scorePossible: 3,
                    },
                  ],
                }
              : undefined,
        },
        select: { id: true },
      });
    const older = await draftWith("READY", new Date("2026-10-01T12:00:00Z"));
    const newer = await draftWith("READY", new Date("2026-10-02T12:00:00Z"));
    const running = await draftWith("GENERATING", new Date("2026-10-03T12:00:00Z"));

    await createCaller(tx(), world.instructorId).gradingDrafts.approve({ draftId: newer.id });

    const statusOf = async (id: string) =>
      (await tx().gradingDraft.findUniqueOrThrow({ where: { id }, select: { status: true } }))
        .status;
    expect(await statusOf(newer.id)).toBe("APPROVED");
    expect(await statusOf(older.id)).toBe("SUPERSEDED");
    expect(await statusOf(running.id)).toBe("GENERATING");
  });
});

/**
 * A Google Drive assignment from authoring to a released grade, and then to a correction.
 *
 * Three hundred seconds rather than the default, because this is three rounds of grading driven
 * through the real procedures and the gradebook read in the middle of it is a broad query.
 */
describe("a hand-graded assignment, from authoring to a released grade", () => {
  const tx = withRollback(300_000);

  let world: World;
  const asInstructor = () => createCaller(tx(), world.instructorId);
  const asStudent = () => createCaller(tx(), world.students[0]!.studentId);

  let assignmentId: string;
  let assignmentPointValue: number;
  /** The fellow whose work this group follows all the way to a corrected grade. */
  let submissionId: string;
  /**
   * A second fellow who hands the same assignment in and is never graded.
   *
   * Their row is what makes "this submission is not in the pile" mean something: an empty pile
   * satisfies that claim for the opposite reason, and a query that returned nothing at all would
   * pass every one of the checks below without the comparison it is supposed to make.
   */
  let ungradedSubmissionId: string;

  let openedDraftId: string;
  let blankSectionId: string;
  let correctionDraftId: string;
  let correctionSectionId: string;
  let spareDraftId: string;

  beforeAll(async () => {
    world = await makeWorld(tx(), { students: 2 });
  });

  describe("authored, published, accepted, handed in", () => {
    let accepted: Awaited<ReturnType<ReturnType<typeof asStudent>["assignments"]["accept"]>>;
    let submitted: Awaited<ReturnType<ReturnType<typeof asStudent>["submissions"]["addLink"]>>;

    beforeAll(async () => {
      const created = await asInstructor().assignments.create({
        courseId: world.courseId,
        draft: {
          kind: "GOOGLE_DRIVE",
          title: "Reflection (integration)",
          courseUnitId: world.unitId,
          dueAt: null,
          templateDriveUrl: "https://docs.google.com/document/d/1AbC_dEF-123/view",
          submissionInstructions: "Take a copy, write your reflection, submit the link.",
          sections: [{ grading: "manual", key: "s1", label: "Reflection", pointValue: 20 }],
        },
      });
      assignmentId = created.assignment.id;
      assignmentPointValue = created.assignment.pointValue;

      await asInstructor().assignments.publish({ assignmentId });

      accepted = await asStudent().assignments.accept({ assignmentId });
      submitted = await asStudent().submissions.addLink({
        assignmentId,
        url: "https://docs.google.com/document/d/student-copy-1/edit",
      });
      submissionId = submitted.id;

      const other = createCaller(tx(), world.students[1]!.studentId);
      await other.assignments.accept({ assignmentId });
      const otherSubmitted = await other.submissions.addLink({
        assignmentId,
        url: "https://docs.google.com/document/d/student-copy-2/edit",
      });
      ungradedSubmissionId = otherSubmitted.id;
    });

    it("a Google Drive assignment can be authored", () => {
      expect(assignmentPointValue).toBe(20);
    });

    /*
      Accepting is recording that the fellow started, and nothing more. No repository is generated
      and no GitHub call is made, which is why this whole file runs with no network at all.

      Where the fellow is sent is deliberately not asserted here. The copy prompt is built in the
      browser out of the template URL the assignment already carries, so that the control can be a
      real link rather than a script-opened window; `verify:authoring` is what checks that
      substitution, over seven URL shapes rather than this one.
    */
    it("accepting a Drive assignment records it and creates no repository", () => {
      expect([accepted.submission.repoFullName, accepted.submission.status]).toEqual([
        null,
        "ACCEPTED",
      ]);
    });

    it("handing it in is what enters the queue", () => {
      expect([submitted.status, submitted.submittedAt !== null]).toEqual(["SUBMITTED", true]);
    });
  });

  describe("triage says a person has to grade it", () => {
    it("the queue knows this assignment is graded by hand", async () => {
      const queued = await asInstructor().submissions.listForAssignment({ assignmentId });
      expect(queued.assignment.manualOnly).toBe(true);
    });

    /*
      The same pile of work as `needs_report`, distinguished because the action differs and only one
      of the two exists: `needs_report` offers a button that must not appear on an assignment
      nothing can generate a report for.
    */
    it("handed-in hand-graded work needs a grade, not a report", async () => {
      const queued = await asInstructor().submissions.listForAssignment({ assignmentId });
      expect(queued.submissions.find((entry) => entry.id === submissionId)?.bucket).toBe(
        "needs_manual_grade",
      );
    });
  });

  describe("an empty draft, refused until it is filled in", () => {
    let againId: string;
    let blank: Awaited<ReturnType<ReturnType<typeof asInstructor>["gradingDrafts"]["get"]>>;

    beforeAll(async () => {
      const opened = await asInstructor().gradingDrafts.startManual({ submissionId });
      openedDraftId = opened.id;
      // Pressing the button twice must not leave two blank drafts, one of which the instructor's
      // writing is not in.
      againId = (await asInstructor().gradingDrafts.startManual({ submissionId })).id;

      blank = await asInstructor().gradingDrafts.get({ draftId: openedDraftId });
      blankSectionId = blank.sections[0]!.id;
    });

    it("no report can be generated for it", async () => {
      const drafts = await asInstructor().gradingDrafts.listForSubmission({ submissionId });
      expect([drafts.canGenerate, drafts.canGradeByHand, drafts.manualOnly]).toEqual([
        false,
        true,
        true,
      ]);
    });

    it("starting twice opens the same draft", () => {
      expect(againId).toBe(openedDraftId);
    });

    it("the draft has one blank section per declared section, keyed and labelled", () => {
      expect(
        blank.sections.map((section) => [
          section.sectionKey,
          section.label,
          section.sectionType,
          section.scoreEarned,
          section.scorePossible,
          section.reportMarkdown,
        ]),
      ).toEqual([["s1", "Reflection", "manual", null, 20, null]]);
      expect(blank.summaryMarkdown).toBe("");
    });

    it("and no model wrote it", () => {
      expect(blank.modelMetadata).toBeNull();
    });

    /*
      Releasing a blank section would record a real zero for work nobody assessed and show the
      student an empty report. The two are indistinguishable once written.
    */
    it("approving a blank draft is refused", async () => {
      await expect(
        asInstructor().gradingDrafts.approve({ draftId: openedDraftId }),
      ).rejects.toThrow(/has no score/);
    });
  });

  describe("written, released", () => {
    let released: Awaited<ReturnType<ReturnType<typeof asInstructor>["gradingDrafts"]["approve"]>>;

    beforeAll(async () => {
      await asInstructor().gradingDrafts.updateSection({
        sectionId: blankSectionId,
        reportMarkdown: "## Reflection Score: 17/20 = 85%\n\nClear and specific throughout.",
        scoreEarned: 17,
      });
      released = await asInstructor().gradingDrafts.approve({ draftId: openedDraftId });
    });

    it("releasing records the grade", () => {
      expect([released.finalScore, released.finalScorePossible, released.isComplete]).toEqual([
        17,
        20,
        true,
      ]);
    });

    /*
      The point of the whole exercise. There is no pull request, so there was never a comment to
      post: `not_applicable` rather than a failed delivery, and no error message attached to a step
      that was never owed.
    */
    it("delivery is not applicable rather than failed", () => {
      expect([released.delivery, released.commentError]).toEqual(["not_applicable", null]);
    });

    it("the review screen reports it the same way", async () => {
      const afterRelease = await asInstructor().gradingDrafts.listForSubmission({ submissionId });
      expect(afterRelease.grade?.delivery).toBe("not_applicable");
    });

    /*
      And it is finished everywhere. This is the bug the deliverability test in
      `undeliveredApprovalWhere` exists to prevent: without it every hand-graded submission sits in
      `comment_not_posted` forever — in triage, in the queue, and in the gradebook alike — and
      nothing an instructor can do clears it.
    */
    it("a released hand-graded submission is in no bucket", async () => {
      const afterQueue = await asInstructor().submissions.listForAssignment({ assignmentId });
      expect(afterQueue.submissions.map((entry) => [entry.id, entry.bucket])).toContainEqual([
        submissionId,
        null,
      ]);
    });

    it("...and is not outstanding on the triage screen", async () => {
      const triage = await asInstructor().submissions.triage({ courseId: world.courseId });
      const ids = triage.submissions.map((entry) => entry.id);
      expect(ids).toContain(ungradedSubmissionId);
      expect(ids).not.toContain(submissionId);
    });

    it("...nor in the gradebook", async () => {
      const gradebook = await asInstructor().courses.gradebook({ courseId: world.courseId });
      expect(gradebook.cells.map((cell) => [cell.id, cell.bucket])).toContainEqual([
        submissionId,
        null,
      ]);
    });

    // The fellow reads the feedback from their own screen, with no comment involved.
    it("the student sees the released grade", async () => {
      const forStudent = await asStudent().assignments.listForCourse({ courseId: world.courseId });
      const mine = forStudent.find((entry) => entry.id === assignmentId);
      expect([mine?.submissions[0]?.finalScore, mine?.submissions[0]?.isComplete]).toEqual([
        17,
        true,
      ]);
    });
  });

  /**
   * Correcting a grade that has already gone out.
   *
   * The instructor's own mistake, with no new work from the fellow. There was previously no way to
   * act on it at all: editing an approved draft is refused, and the only other round was the one a
   * resubmission started — so a wrong grade waited on the student to do something about it, which
   * is the wrong person entirely.
   */
  describe("correcting a grade that has already gone out", () => {
    let sameCorrectionId: string;
    let prefilled: Awaited<ReturnType<ReturnType<typeof asInstructor>["gradingDrafts"]["get"]>>;

    beforeAll(async () => {
      correctionDraftId = (await asInstructor().gradingDrafts.reviseReleased({ submissionId })).id;
      sameCorrectionId = (await asInstructor().gradingDrafts.reviseReleased({ submissionId })).id;

      prefilled = await asInstructor().gradingDrafts.get({ draftId: correctionDraftId });
      correctionSectionId = prefilled.sections[0]!.id;
    });

    it("a correction is a new round, not the released one", () => {
      expect(correctionDraftId).not.toBe(openedDraftId);
    });

    it("opening one twice opens the same round", () => {
      expect(sameCorrectionId).toBe(correctionDraftId);
    });

    it("it opens holding the score that was sent, so one number is one edit", () => {
      expect(
        prefilled.sections.map((section) => [
          section.sectionKey,
          section.label,
          section.scoreEarned,
          section.scorePossible,
        ]),
      ).toEqual([["s1", "Reflection", 17, 20]]);
    });

    it("...and the text, rather than making the instructor retype the report", () => {
      expect(prefilled.sections[0]!.reportMarkdown).toContain("Clear and specific throughout.");
    });

    // The copied round is a person's work, whatever wrote the one before it.
    it("...and no model is credited with it", () => {
      expect(prefilled.modelMetadata).toBeNull();
    });

    it("an open correction is work waiting on the instructor", async () => {
      const correcting = await asInstructor().submissions.listForAssignment({ assignmentId });
      expect(correcting.submissions.find((entry) => entry.id === submissionId)?.bucket).toBe(
        "draft_ready",
      );
    });

    /*
      The score an instructor types on the section is the only number they change: the comment's
      heading for the section and the title's total are composed from it on release, so a changed
      score cannot leave the text stating the old one.
    */
    it("refuses an edit shaped for the previous release rather than reading it as a discard", async () => {
      await expect(
        asInstructor().gradingDrafts.updateSection({
          sectionId: correctionSectionId,
          reportMarkdown: null,
          scoreEarned: null,
          parts: { summaryMarkdown: "", rows: [] },
        }),
      ).rejects.toThrow(/Reload the page/);
    });

    it("releasing the correction records the new score, and composes the comment from it", async () => {
      await asInstructor().gradingDrafts.updateSection({
        sectionId: correctionSectionId,
        reportMarkdown: "Better than I first credited.",
        scoreEarned: 19,
      });

      const corrected = await asInstructor().gradingDrafts.approve({ draftId: correctionDraftId });
      expect(corrected.finalScore).toBe(19);
      const released = await tx().submission.findUniqueOrThrow({
        where: { id: submissionId },
        select: { feedbackMarkdown: true },
      });
      expect(released.feedbackMarkdown).toContain("# Score Report: 19/20 = 95%");
      expect(released.feedbackMarkdown).toContain(
        "**Reflection: 19/20**\n\nBetter than I first credited.",
      );
    });

    it("both rounds are on record rather than one being rewritten", async () => {
      const bothRounds = await asInstructor().gradingDrafts.listForSubmission({ submissionId });
      expect(bothRounds.drafts.map((entry) => entry.status)).toEqual(["APPROVED", "APPROVED"]);
    });

    it("and the grade on the submission is the corrected one", async () => {
      const bothRounds = await asInstructor().gradingDrafts.listForSubmission({ submissionId });
      expect(bothRounds.grade?.finalScore).toBe(19);
    });
  });

  /**
   * A round opened and then not wanted.
   *
   * The way back out. Without it, opening a correction on a grade that turns out to be right leaves
   * a finished submission reading as work forever, and the only exit is approving something — which
   * sends the fellow a second comment for no reason.
   */
  describe("a round opened and then not wanted", () => {
    let discardedStatus: string;
    let discardedAgainStatus: string;

    beforeAll(async () => {
      spareDraftId = (await asInstructor().gradingDrafts.reviseReleased({ submissionId })).id;
      discardedStatus = (await asInstructor().gradingDrafts.discard({ draftId: spareDraftId }))
        .status;
      discardedAgainStatus = (await asInstructor().gradingDrafts.discard({ draftId: spareDraftId }))
        .status;
    });

    it("a round can be discarded without releasing it", () => {
      expect(discardedStatus).toBe("SUPERSEDED");
    });

    // Pressing the button twice is not an error, and the second press wants the same outcome.
    it("discarding it twice is not an error", () => {
      expect(discardedAgainStatus).toBe("SUPERSEDED");
    });

    it("a submission whose open round was discarded is finished again", async () => {
      const afterAside = await asInstructor().submissions.listForAssignment({ assignmentId });
      expect(afterAside.submissions.map((entry) => [entry.id, entry.bucket])).toContainEqual([
        submissionId,
        null,
      ]);
    });

    it("a discarded round cannot be released", async () => {
      await expect(asInstructor().gradingDrafts.approve({ draftId: spareDraftId })).rejects.toThrow(
        /was discarded and cannot be released/,
      );
    });

    // A round the fellow has read is not something this can unsay.
    it("a released round cannot be discarded", async () => {
      const code = await refusal(() =>
        asInstructor().gradingDrafts.discard({ draftId: correctionDraftId }),
      );
      expect(code).toBe("BAD_REQUEST");
    });

    /*
      Nor can a run that is still writing. `generateReportForSubmission` sets the round it claimed to
      READY when it finishes, so discarding one mid-run would not stick — the round would rise again
      as work waiting on somebody, minutes after being dismissed. The row is made directly rather
      than by running the pipeline, which is a sandbox, a model call and a couple of minutes to
      observe a guard that reads one column.
    */
    it("a run still in flight cannot be discarded", async () => {
      const inFlight = await tx().gradingDraft.create({
        data: { submissionId, status: "GENERATING" },
        select: { id: true },
      });

      const code = await refusal(() =>
        asInstructor().gradingDrafts.discard({ draftId: inFlight.id }),
      );
      expect(code).toBe("CONFLICT");
    });
  });
});

/**
 * That a rolled-back transaction really leaves nothing behind.
 *
 * The property every other group in every one of these files rests on, and the only one that cannot
 * be established from inside such a transaction — the assertion has to be made after the rollback,
 * by a reader that was never in it. So this group opens its own transaction rather than using
 * `withRollback`, and counts afterwards through the ordinary client.
 */
describe("what a rolled-back transaction leaves behind", () => {
  it("nothing", async () => {
    const title = `Integration Approve Rollback ${crypto.randomUUID()}`;

    await db
      .$transaction(
        async (tx) => {
          const program = await makeProgram(tx);
          const course = await makeCourse(tx, { programId: program.id });
          const unit = await makeUnit(tx, { courseId: course.id });
          await makeAssignment(tx, { courseId: course.id, courseUnitId: unit.id, title });
          throw new Error("ROLLBACK");
        },
        { timeout: 60_000, maxWait: 30_000 },
      )
      .catch((err: unknown) => {
        if (!(err instanceof Error) || err.message !== "ROLLBACK") throw err;
      });

    expect(await db.assignment.count({ where: { title } })).toBe(0);
  });
});

/**
 * Two attempts to grade one submission produce one run, not two.
 *
 * **The only group here about what two callers do at once**, which is why it drives `claimRun`
 * directly rather than the procedure above it. Going through `gradingDrafts.generate` would mean
 * actually generating a report — a sandbox, a model call, and a couple of minutes — to observe a
 * decision made in a single statement before any of that.
 *
 * What it is guarding is money. Before this existed, `generateReportForSubmission` created its draft
 * unconditionally, so two instructors on one queue — or one instructor pressing a batch button twice
 * — graded every submission twice over, and only the later report was ever read.
 *
 * The script skipped this whole group whenever the database held no submission with a commit on it,
 * which on a database built from the migrations is every run. The submission is made here instead.
 */
describe("two attempts to grade one submission", () => {
  const tx = withRollback();
  let submissionId: string;
  let firstDraftId: string;

  beforeAll(async () => {
    const world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    submissionId = submission.id;
    // A commit, because the interesting comparison is against `head_sha`. The null case is checked
    // below on the same row, since it is the one a plain `=` gets wrong.
    await tx().submission.update({ where: { id: submissionId }, data: { headSha: HEAD_SHA } });
  });

  it("a run can be claimed", async () => {
    const first = await claimRun(tx(), submissionId, HEAD_SHA);
    firstDraftId = first.id;
    expect(first.status).toBe("GENERATING");
  });

  it("...and not claimed again while it is in flight", async () => {
    await expect(claimRun(tx(), submissionId, HEAD_SHA)).rejects.toBeInstanceOf(
      ReportGenerationError,
    );
  });

  // A different commit is different work. Blocking it would refuse to grade a resubmission while
  // the previous commit's run was still going.
  it("...while another commit is a separate run", async () => {
    const other = await claimRun(tx(), submissionId, "0000000000000000000000000000000000000000");
    expect(other.status).toBe("GENERATING");
  });

  /*
    The null-commit case, which is hand-graded work with nothing to compare against. `=` would make
    every one of these claimable forever, because NULL = NULL is not true — so a Google Doc
    submission would be gradable twice at once, and this is the check that says otherwise.
  */
  it("a run with no commit is claimed once too", async () => {
    await claimRun(tx(), submissionId, null);
    await expect(claimRun(tx(), submissionId, null)).rejects.toBeInstanceOf(ReportGenerationError);
  });

  /*
    An abandoned claim is takeable, or a crashed run would block its submission forever — and
    nothing in the interface clears a stuck GENERATING row.
  */
  it("an abandoned claim can be taken", async () => {
    /*
      Aged by the database's own clock rather than by handing it a `Date` from this process. The
      expiry `claimRun` applies is measured against `now()`, so "longer ago than the expiry" has to
      be said in those terms — a timestamp computed here would additionally be asserting that the
      two clocks agree, and would be off by the session's time zone offset besides.
    */
    await tx().$executeRaw`
      UPDATE grading_drafts
         SET created_at = now() - make_interval(secs => ${(CLAIM_EXPIRY_MS + 60_000) / 1000})
       WHERE id = ${firstDraftId}::uuid`;

    const afterExpiry = await claimRun(tx(), submissionId, HEAD_SHA);
    expect(afterExpiry.status).toBe("GENERATING");
  });
});

/**
 * The ceiling on generating one submission, which is what lets the limit grow with the roster.
 *
 * Reached through the procedure rather than by calling the limiter directly, because what is being
 * checked is that the procedure counts against the submission and not only against the person.
 * Nothing is generated: a submission with no pull request is refused by `generateReportForSubmission`
 * before any sandbox or model call, so `PRECONDITION_FAILED` is what "the limiter let it through"
 * looks like here, and `TOO_MANY_REQUESTS` is what it looks like when it did not.
 */
describe("generating one submission too many times in an hour", () => {
  const tx = withRollback();
  let world: World;
  let submissionId: string;
  let otherSubmissionId: string;

  const generate = (id: string) =>
    refusal(() =>
      createCaller(tx(), world.instructorId).gradingDrafts.generate({ submissionId: id }),
    );

  /** Earlier attempts, as the procedure records them: one event per attempt, on the submission. */
  const alreadyGenerated = (subjectId: string | null, times: number) =>
    tx().auditEvent.createMany({
      data: Array.from({ length: times }, () => ({
        action: "DRAFT_GENERATED" as const,
        actorId: world.instructorId,
        actorLabel: "instructor",
        subjectId,
      })),
    });

  beforeAll(async () => {
    world = await makeWorld(tx());
    const [one, other] = await Promise.all(
      [1, 2].map(async () => {
        const assignment = await makeAssignment(tx(), {
          courseId: world.courseId,
          courseUnitId: world.unitId,
        });
        return makeSubmission(tx(), {
          assignmentId: assignment.id,
          studentId: world.student.studentId,
          status: "SUBMITTED",
        });
      }),
    );
    submissionId = one.id;
    otherSubmissionId = other.id;
  });

  it("attempts on another submission do not count against this one", async () => {
    await alreadyGenerated(otherSubmissionId, DRAFT_GENERATION_PER_SUBMISSION_LIMIT.max);
    expect(await generate(submissionId)).toBe("PRECONDITION_FAILED");
  });

  it("...and the attempt just made on this one is refused once it reaches the ceiling", async () => {
    const already = await tx().auditEvent.count({
      where: { action: "DRAFT_GENERATED", actorId: world.instructorId, subjectId: submissionId },
    });
    expect(already).toBe(1);
    await alreadyGenerated(submissionId, DRAFT_GENERATION_PER_SUBMISSION_LIMIT.max - already);
    expect(await generate(submissionId)).toBe("TOO_MANY_REQUESTS");
  });

  // The per-person ceiling is about money, so it counts every submission: a fresh one is refused
  // once the person's total for the hour is reached, however few times that one was tried.
  it("the per-person ceiling counts attempts on every submission", async () => {
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
    });
    const fresh = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    await alreadyGenerated(null, DRAFT_GENERATION_LIMIT.max);
    expect(await generate(fresh.id)).toBe("TOO_MANY_REQUESTS");
  });
});

/**
 * The order a round's sections are read in, which is the assignment's and not the database's.
 *
 * `grading_draft_sections` carries no order of its own, and saving an edit rewrites the row, which
 * under Postgres moves it within an unordered scan. So an instructor who wrote four sections in
 * order, opened the round, and edited the first two found the review screen listing them 3, 4, 1,
 * 2 — and the comment posted to the student was built from the same unordered read.
 *
 * The sort itself is a pure function, checked over its awkward inputs in
 * `tests/lib/assignments/sections.test.ts`. What needs a database is whether the procedures apply
 * it, and the way to hold that here is to make the assignment's order and the stored order
 * genuinely disagree: the round is opened, and the assignment's sections are then reordered. A
 * procedure reading rows in whatever order they were written returns the old order and fails; one
 * reading the assignment returns the new one. Reproducing the heap movement itself is not
 * something a test can ask Postgres for.
 */
describe("a round whose sections are stored in one order and declared in another", () => {
  const tx = withRollback();

  const TASKS = [
    "Task 1: Vending Machine",
    "Task 2: Favorite App",
    "Task 3: Scratch Tutorials",
    "Task 4: Conditional Statements",
  ];
  /** The same four, as an instructor might drag them into a different order afterwards. */
  const REORDERED = [TASKS[2]!, TASKS[3]!, TASKS[0]!, TASKS[1]!];

  const declare = (labels: string[]) =>
    labels.map((label) => ({
      grading: "manual",
      key: label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      label,
      pointValue: 1,
    }));

  let world: World;
  const asInstructor = () => createCaller(tx(), world.instructorId);

  let assignmentId: string;
  let submissionId: string;
  let draftId: string;
  /** The sections as the round was opened, which is also the order its rows were written in. */
  let opened: (string | null)[];

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      sections: declare(TASKS),
    });
    assignmentId = assignment.id;

    const submission = await makeSubmission(tx(), {
      assignmentId,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    submissionId = submission.id;

    draftId = (await asInstructor().gradingDrafts.startManual({ submissionId })).id;
    opened = (await asInstructor().gradingDrafts.get({ draftId })).sections.map(
      (section) => section.label,
    );

    /*
      One section written into, because that is the act that moved a row. It also has to leave the
      order alone, which is what the second check below says.
    */
    const third = (await asInstructor().gradingDrafts.get({ draftId })).sections.find(
      (section) => section.label === TASKS[2],
    );
    await asInstructor().gradingDrafts.updateSection({
      sectionId: third!.id,
      reportMarkdown: "Nice observation that a vending machine needs some setting up first.",
      scoreEarned: 1,
    });
  });

  it("a round opens with its sections in the assignment's order", () => {
    expect(opened).toEqual(TASKS);
  });

  it("...and writing into one leaves them where they were", async () => {
    const afterEdit = await asInstructor().gradingDrafts.get({ draftId });
    expect(afterEdit.sections.map((section) => section.label)).toEqual(TASKS);
  });

  describe("the assignment's sections reordered under a round that already exists", () => {
    beforeAll(async () => {
      await tx().assignment.update({
        where: { id: assignmentId },
        data: { scoredSections: declare(REORDERED) },
      });
    });

    it("the review screen follows the assignment", async () => {
      const draft = await asInstructor().gradingDrafts.get({ draftId });
      expect(draft.sections.map((section) => section.label)).toEqual(REORDERED);
    });

    it("and so does the list the grading queue reads", async () => {
      const listed = await asInstructor().gradingDrafts.listForSubmission({ submissionId });
      expect(listed.drafts[0]!.sections.map((section) => section.label)).toEqual(REORDERED);
    });

    /*
      The fellow's page reads released rounds through its own query, which once returned the rows
      in whatever order Postgres held them, so the section written into came last.
    */
    it("and so does the fellow's own page, once the round is released", async () => {
      const draft = await asInstructor().gradingDrafts.get({ draftId });
      for (const section of draft.sections) {
        if (section.label === TASKS[2]) continue;
        await asInstructor().gradingDrafts.updateSection({
          sectionId: section.id,
          reportMarkdown: null,
          scoreEarned: 1,
        });
      }
      await approveDraft({ draftId, approvedByProfileId: world.instructorId, client: tx() });

      const assignments = await createCaller(
        tx(),
        world.student.studentId,
      ).assignments.listForCourse({ courseId: world.courseId });
      const round = assignments.find((row) => row.id === assignmentId)!.submissions[0]!
        .gradingDrafts[0]!;
      expect(round.sections.map((section) => section.label)).toEqual(REORDERED);
    });
  });
});

/**
 * A score typed into the summary.
 *
 * The summary is where an instructor writes about the whole submission, so a score line there
 * reads as the grade, beside the title that states the total. It has to agree with the sections,
 * and the total it is compared against is rounded by the rule the title uses.
 */
describe("a summary that states a score", () => {
  const tx = withRollback();
  let world: World;
  let draftId: string;
  const asInstructor = () => createCaller(tx(), world.instructorId);

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      sections: [
        { grading: "manual", key: "part-1", label: "Part 1", pointValue: 1 },
        { grading: "manual", key: "part-2", label: "Part 2", pointValue: 1 },
      ],
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    draftId = (await asInstructor().gradingDrafts.startManual({ submissionId: submission.id })).id;

    // 0.1 + 0.2 is 0.30000000000000004 in floating point, which is what the rounding is for.
    const draft = await asInstructor().gradingDrafts.get({ draftId });
    const scores: Record<string, number> = { "Part 1": 0.1, "Part 2": 0.2 };
    for (const section of draft.sections) {
      await asInstructor().gradingDrafts.updateSection({
        sectionId: section.id,
        reportMarkdown: null,
        scoreEarned: scores[section.label!]!,
      });
    }
  });

  it("cannot be approved when the score disagrees with the sections", async () => {
    await asInstructor().gradingDrafts.updateSummary({
      draftId,
      summaryMarkdown: "## Score: 2/2\n\nGood work.",
    });
    await expect(
      approveDraft({ draftId, approvedByProfileId: world.instructorId, client: tx() }),
    ).rejects.toThrow(/summary says 2\/2 but the sections add up to 0.3\/2/);
  });

  it("is approved when it agrees, and the recorded score is rounded as the title is", async () => {
    await asInstructor().gradingDrafts.updateSummary({
      draftId,
      summaryMarkdown: "## Score: 0.3/2\n\nGood work.",
    });
    await approveDraft({ draftId, approvedByProfileId: world.instructorId, client: tx() });

    const submission = await tx().submission.findFirstOrThrow({
      where: { studentId: world.student.studentId },
      select: { finalScore: true, finalScorePossible: true },
    });
    expect(submission).toEqual({ finalScore: 0.3, finalScorePossible: 2 });
  });
});

/**
 * An instructor writing the report on an assignment the pipeline grades.
 *
 * The blank round is the one hand grading uses, opened against the assignment's AI sections and
 * keyed by their types, so it sorts and reads as a generated round does. What needs a database is
 * the refusal: a generated report already open blocks the blank one, because two rounds waiting on
 * one submission leave the instructor's writing or the model's underneath as work still to do.
 *
 * No model is called. The generated report is a row written directly, with the `modelMetadata` a
 * real run would carry, which is all `startManual` reads to tell the two apart.
 */
describe("a report written by hand on an assignment the pipeline grades", () => {
  const tx = withRollback();

  let world: World;
  const asInstructor = () => createCaller(tx(), world.instructorId);

  let assignmentId: string;
  let submissionId: string;
  let generatedId: string;
  let refusedWhileOpen: string;
  let openedId: string;
  let againId: string;
  let blank: Awaited<ReturnType<ReturnType<typeof asInstructor>["gradingDrafts"]["get"]>>;

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      kind: "REPO",
      pointValue: 30,
      sections: [
        {
          grading: "ai",
          key: "code",
          label: "Coding",
          pointValue: 20,
        },
        {
          grading: "ai",
          key: "sr",
          label: "Short Response",
          pointValue: 10,
        },
      ],
    });
    assignmentId = assignment.id;
    const submission = await makeSubmission(tx(), {
      assignmentId,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    submissionId = submission.id;

    const generated = await tx().gradingDraft.create({
      data: {
        submissionId,
        status: "READY",
        modelMetadata: { model: "integration-fixture" },
        sections: {
          create: [
            {
              sectionType: "coding_algorithm",
              reportMarkdown: "The model's reading.",
              scoreEarned: 12,
              scorePossible: 20,
            },
          ],
        },
      },
      select: { id: true },
    });
    generatedId = generated.id;

    refusedWhileOpen = await refusal(() =>
      asInstructor().gradingDrafts.startManual({ submissionId }),
    );

    await asInstructor().gradingDrafts.discard({ draftId: generatedId });

    openedId = (await asInstructor().gradingDrafts.startManual({ submissionId })).id;
    againId = (await asInstructor().gradingDrafts.startManual({ submissionId })).id;
    blank = await asInstructor().gradingDrafts.get({ draftId: openedId });
  });

  it("the review screen is sent the AI sections to write into", async () => {
    const listed = await asInstructor().gradingDrafts.listForSubmission({ submissionId });
    expect([
      listed.manualOnly,
      listed.canGradeByHand,
      listed.handSections.map((unit) => [unit.key, unit.label, unit.grading, unit.pointValue]),
    ]).toEqual([
      false,
      true,
      [
        ["code", "Coding", "ai", 20],
        ["sr", "Short Response", "ai", 10],
      ],
    ]);
  });

  it("a blank round is refused while a generated report is open", () => {
    expect(refusedWhileOpen).toBe("CONFLICT");
  });

  it("once the report is discarded, the blank round has one section per AI section", () => {
    expect(
      blank.sections.map((section) => [
        section.sectionKey,
        section.scoreEarned,
        section.scorePossible,
        section.reportMarkdown,
      ]),
    ).toEqual([
      ["code", null, 20, null],
      ["sr", null, 10, null],
    ]);
  });

  it("...and no model wrote it", () => {
    expect(blank.modelMetadata).toBeNull();
  });

  it("starting twice opens the same round", () => {
    expect(againId).toBe(openedId);
  });

  it("while it is being written, it is a report waiting for review", async () => {
    const queued = await asInstructor().submissions.listForAssignment({ assignmentId });
    expect(queued.submissions.find((entry) => entry.id === submissionId)?.bucket).toBe(
      "draft_ready",
    );
  });

  describe("written, released", () => {
    let released: Awaited<ReturnType<ReturnType<typeof asInstructor>["gradingDrafts"]["approve"]>>;

    beforeAll(async () => {
      const [coding, short] = blank.sections;
      await asInstructor().gradingDrafts.updateSection({
        sectionId: coding!.id,
        reportMarkdown: "Handles every case the prompt names.",
        scoreEarned: 18,
      });
      await asInstructor().gradingDrafts.updateSection({
        sectionId: short!.id,
        reportMarkdown: "A clear explanation of the trade-off.",
        scoreEarned: 8,
      });
      released = await asInstructor().gradingDrafts.approve({ draftId: openedId });
    });

    it("releasing records the grade out of the assignment's own total", () => {
      expect([released.finalScore, released.finalScorePossible, released.isComplete]).toEqual([
        26,
        30,
        true,
      ]);
    });

    it("the discarded report stays on record and out of the way", async () => {
      const listed = await asInstructor().gradingDrafts.listForSubmission({ submissionId });
      expect(listed.drafts.map((draft) => [draft.id, draft.status])).toEqual([
        [openedId, "APPROVED"],
        [generatedId, "SUPERSEDED"],
      ]);
    });
  });
});

/**
 * Starting a hand-written round again after the student pushes past the commit it describes.
 *
 * Approval refuses the old round, so before this the instructor's only way through was discarding
 * it and retyping. What needs a database is that the move is whole: the old round superseded, the
 * new one at the current commit holding exactly what the instructor wrote, and only the new one
 * releasable. No pull request is opened, so nothing is posted anywhere.
 */
describe("a hand-written round started again on a newer commit", () => {
  const tx = withRollback();

  const NEWER_SHA = "2222222222222222222222222222222222222222";

  let world: World;
  const asInstructor = () => createCaller(tx(), world.instructorId);

  let submissionId: string;
  let oldId: string;
  let refusedBeforePush: string;
  let refusedApproval: string;
  let refusedForModel: string;
  let restartedId: string;

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      kind: "REPO",
      pointValue: 20,
      sections: [
        {
          grading: "ai",
          key: "code",
          label: "Coding",
          pointValue: 20,
        },
      ],
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      status: "SUBMITTED",
    });
    submissionId = submission.id;
    await tx().submission.update({ where: { id: submissionId }, data: { headSha: HEAD_SHA } });

    const opened = await asInstructor().gradingDrafts.startManual({ submissionId });
    oldId = opened.id;
    await asInstructor().gradingDrafts.updateSection({
      sectionId: opened.sections[0]!.id,
      reportMarkdown: "Handles the empty input and the long one.",
      scoreEarned: 16,
    });

    refusedBeforePush = await refusal(() =>
      asInstructor().gradingDrafts.restartFromText({ draftId: oldId }),
    );

    // The student pushes again.
    await tx().submission.update({ where: { id: submissionId }, data: { headSha: NEWER_SHA } });

    refusedApproval = await refusal(() => asInstructor().gradingDrafts.approve({ draftId: oldId }));

    restartedId = (await asInstructor().gradingDrafts.restartFromText({ draftId: oldId })).id;
  });

  it("is refused while the round still describes the code that is there", () => {
    expect(refusedBeforePush).toBe("BAD_REQUEST");
  });

  it("the old round cannot be released once the student has pushed past it", () => {
    expect(refusedApproval).toBe("BAD_REQUEST");
  });

  it("the new round is at the current commit and holds what the instructor wrote", async () => {
    const restarted = await asInstructor().gradingDrafts.get({ draftId: restartedId });
    expect([
      restarted.headSha,
      restarted.modelMetadata,
      restarted.sections.map((section) => [
        section.sectionKey,
        section.reportMarkdown,
        section.scoreEarned,
        section.scorePossible,
      ]),
    ]).toEqual([NEWER_SHA, null, [["code", "Handles the empty input and the long one.", 16, 20]]]);
  });

  it("the old round is kept, superseded", async () => {
    const listed = await asInstructor().gradingDrafts.listForSubmission({ submissionId });
    expect(listed.drafts.map((draft) => [draft.id, draft.status])).toEqual([
      [restartedId, "READY"],
      [oldId, "SUPERSEDED"],
    ]);
  });

  it("starting again from the superseded round is refused", async () => {
    expect(
      await refusal(() => asInstructor().gradingDrafts.restartFromText({ draftId: oldId })),
    ).toBe("BAD_REQUEST");
  });

  it("the new round can be released", async () => {
    const released = await asInstructor().gradingDrafts.approve({ draftId: restartedId });
    expect([released.finalScore, released.finalScorePossible]).toEqual([16, 20]);
  });

  describe("a report a model wrote", () => {
    beforeAll(async () => {
      const generated = await tx().gradingDraft.create({
        data: {
          submissionId,
          headSha: HEAD_SHA,
          status: "READY",
          modelMetadata: { model: "integration-fixture" },
          sections: {
            create: [
              {
                sectionType: "coding_algorithm",
                reportMarkdown: "The model's reading.",
                scoreEarned: 12,
                scorePossible: 20,
              },
            ],
          },
        },
        select: { id: true },
      });

      refusedForModel = await refusal(() =>
        asInstructor().gradingDrafts.restartFromText({ draftId: generated.id }),
      );
    });

    it("is refused, because its way through is generating again", () => {
      expect(refusedForModel).toBe("BAD_REQUEST");
    });
  });
});

/**
 * Hands in a self-directed assignment as the fellow, ready for an instructor to grade by hand.
 *
 * Self-directed and handed in by link, because that kind needs no GitHub, no sandbox and no
 * model, and `makeAssignment` gives it one hand-graded section worth 10 points.
 */
async function handedIn(tx: Tx, world: World) {
  const assignment = await makeAssignment(tx, {
    courseId: world.courseId,
    courseUnitId: world.unitId,
  });
  const submitted = await createCaller(tx, world.student.studentId).submissions.addLink({
    assignmentId: assignment.id,
    url: "https://example.com/work",
  });
  return { assignmentId: assignment.id, submissionId: submitted.id };
}

/**
 * Writes and releases one round: the first through `startManual`, every later one as a correction
 * through `reviseReleased`. Returns the released round's id.
 *
 * The report states no score, so the check comparing a report's stated score with the recorded one
 * has nothing to compare.
 */
async function releaseRound(
  tx: Tx,
  world: World,
  submissionId: string,
  round: { first: boolean; score: number; report: string },
) {
  const asInstructor = createCaller(tx, world.instructorId);
  const opened = round.first
    ? await asInstructor.gradingDrafts.startManual({ submissionId })
    : await asInstructor.gradingDrafts.reviseReleased({ submissionId });

  const sections = await tx.gradingDraftSection.findMany({
    where: { gradingDraftId: opened.id },
    select: { id: true },
  });
  for (const section of sections) {
    await asInstructor.gradingDrafts.updateSection({
      sectionId: section.id,
      scoreEarned: round.score,
      reportMarkdown: round.report,
    });
  }

  await asInstructor.gradingDrafts.approve({ draftId: opened.id });
  return opened.id;
}

/** The grade columns of one submission, in a shape the checks can compare. */
async function gradeOf(tx: Tx, submissionId: string) {
  return tx.submission.findUniqueOrThrow({
    where: { id: submissionId },
    select: {
      status: true,
      finalScore: true,
      finalScorePossible: true,
      isComplete: true,
      feedbackMarkdown: true,
      gradedAt: true,
    },
  });
}

/**
 * Deleting the only released round.
 *
 * The case of feedback released by mistake on work that had no grade before: deleting the round has
 * to leave the work exactly where an instructor would find ungraded work, or it stays out of the
 * queue with nothing on record.
 */
describe("deleting the only released round", () => {
  const tx = withRollback();
  let world: World;
  let assignmentId: string;
  let submissionId: string;
  let roundId: string;
  let commentId: string;
  let result: { status: string | null };

  const asInstructor = () => createCaller(tx(), world.instructorId);

  beforeAll(async () => {
    world = await makeWorld(tx());
    ({ assignmentId, submissionId } = await handedIn(tx(), world));
    roundId = await releaseRound(tx(), world, submissionId, {
      first: true,
      score: 8,
      report: "Released by mistake.",
    });

    // A fellow's reply naming the round, which the database would refuse to leave pointing at a
    // round that no longer exists.
    const comment = await createCaller(tx(), world.student.studentId).submissionComments.post({
      assignmentId,
      body: "Thanks for the feedback.",
      gradingDraftId: roundId,
    });
    commentId = comment.lastCommentId!;

    result = await asInstructor().gradingDrafts.deleteReleased({ draftId: roundId });
  });

  it("the work is handed in and ungraded again", async () => {
    expect(await gradeOf(tx(), submissionId)).toEqual({
      status: "SUBMITTED",
      finalScore: null,
      finalScorePossible: null,
      isComplete: null,
      feedbackMarkdown: null,
      gradedAt: null,
    });
  });

  it("the procedure reports the status it set", () => {
    expect(result.status).toBe("SUBMITTED");
  });

  it("the round is gone", async () => {
    expect(await tx().gradingDraft.count({ where: { id: roundId } })).toBe(0);
  });

  it("the work is back in the grading queue", async () => {
    const queued = await asInstructor().submissions.listForAssignment({ assignmentId });
    expect(queued.submissions.find((entry) => entry.id === submissionId)?.bucket).toBe(
      "needs_manual_grade",
    );
  });

  it("the fellow's reply stays in the thread, no longer naming the round", async () => {
    const comment = await tx().submissionComment.findUniqueOrThrow({
      where: { id: commentId },
      select: { body: true, gradingDraftId: true },
    });
    expect(comment).toEqual({ body: "Thanks for the feedback.", gradingDraftId: null });
  });

  it("the fellow no longer sees a grade", async () => {
    const forStudent = await createCaller(tx(), world.student.studentId).assignments.listForCourse({
      courseId: world.courseId,
    });
    const mine = forStudent.find((entry) => entry.id === assignmentId);
    expect([mine?.submissions[0]?.finalScore, mine?.submissions[0]?.gradingDrafts]).toEqual([
      null,
      [],
    ]);
  });

  it("deleting it a second time is refused", async () => {
    const code = await refusal(() =>
      asInstructor().gradingDrafts.deleteReleased({ draftId: roundId }),
    );
    expect(code).toBe("NOT_FOUND");
  });
});

/**
 * Deleting the older of two released rounds.
 *
 * The case of a wrong round already corrected by a later one. The grade is the later round, so it
 * must not move, and no status is asked for.
 */
describe("deleting the older of two released rounds", () => {
  const tx = withRollback();
  let world: World;
  let submissionId: string;
  let olderId: string;
  let newerId: string;
  let result: { status: string | null };

  beforeAll(async () => {
    world = await makeWorld(tx());
    ({ submissionId } = await handedIn(tx(), world));
    olderId = await releaseRound(tx(), world, submissionId, {
      first: true,
      score: 4,
      report: "The wrong round.",
    });
    newerId = await releaseRound(tx(), world, submissionId, {
      first: false,
      score: 9,
      report: "The corrected round.",
    });

    result = await createCaller(tx(), world.instructorId).gradingDrafts.deleteReleased({
      draftId: olderId,
    });
  });

  it("the grade is still the newer round", async () => {
    const grade = await gradeOf(tx(), submissionId);
    expect([grade.status, grade.finalScore, grade.feedbackMarkdown]).toEqual([
      "GRADED",
      9,
      expect.stringContaining("The corrected round."),
    ]);
  });

  it("the procedure reports that no status changed", () => {
    expect(result.status).toBeNull();
  });

  it("only the newer round remains", async () => {
    const rounds = await tx().gradingDraft.findMany({
      where: { submissionId, status: "APPROVED" },
      select: { id: true },
    });
    expect(rounds).toEqual([{ id: newerId }]);
  });
});

/**
 * Deleting the newest of two released rounds.
 *
 * The earlier round becomes the grade again, and the instructor says whether the work is finished
 * with it or waiting for a new round. Each choice runs in its own transaction, because each starts
 * from two released rounds.
 */
describe.each(["GRADED", "RESUBMITTED"] as const)(
  "deleting the newest of two released rounds, choosing %s",
  (status) => {
    const tx = withRollback();
    let world: World;
    let assignmentId: string;
    let submissionId: string;
    let newerId: string;
    let refusedWithoutStatus: string;
    /** The text approval recorded when the earlier round was released. */
    let earlierText: string | null;

    const asInstructor = () => createCaller(tx(), world.instructorId);

    beforeAll(async () => {
      world = await makeWorld(tx());
      ({ assignmentId, submissionId } = await handedIn(tx(), world));
      await releaseRound(tx(), world, submissionId, {
        first: true,
        score: 6,
        report: "The earlier round.",
      });
      earlierText = (await gradeOf(tx(), submissionId)).feedbackMarkdown;
      newerId = await releaseRound(tx(), world, submissionId, {
        first: false,
        score: 10,
        report: "Released by mistake.",
      });

      refusedWithoutStatus = await refusal(() =>
        asInstructor().gradingDrafts.deleteReleased({ draftId: newerId }),
      );
      await asInstructor().gradingDrafts.deleteReleased({ draftId: newerId, status });
    });

    it("is refused until a status is chosen", () => {
      expect(refusedWithoutStatus).toBe("BAD_REQUEST");
    });

    it("the earlier round is the grade again, judged against the threshold", async () => {
      const grade = await gradeOf(tx(), submissionId);
      expect([grade.finalScore, grade.finalScorePossible, grade.isComplete]).toEqual([
        6,
        10,
        false,
      ]);
    });

    it("...with the earlier round's text and release time", async () => {
      const grade = await gradeOf(tx(), submissionId);
      const earlier = await tx().gradingDraft.findFirstOrThrow({
        where: { submissionId, status: "APPROVED" },
        select: { approvedAt: true },
      });
      expect(earlierText).toContain("The earlier round.");
      expect([grade.feedbackMarkdown, grade.gradedAt]).toEqual([earlierText, earlier.approvedAt]);
    });

    it("the status is the one chosen", async () => {
      expect((await gradeOf(tx(), submissionId)).status).toBe(status);
    });

    it("the grading queue holds the work only when Resubmitted was chosen", async () => {
      const queued = await asInstructor().submissions.listForAssignment({ assignmentId });
      const bucket = queued.submissions.find((entry) => entry.id === submissionId)?.bucket;
      expect(bucket === null).toBe(status === "GRADED");
    });
  },
);

describe("deleting a round that was never released", () => {
  const tx = withRollback();

  it("is refused, because discarding is what removes an unreleased round", async () => {
    const world = await makeWorld(tx());
    const { submissionId } = await handedIn(tx(), world);
    const asInstructor = createCaller(tx(), world.instructorId);
    const opened = await asInstructor.gradingDrafts.startManual({ submissionId });

    const code = await refusal(() =>
      asInstructor.gradingDrafts.deleteReleased({ draftId: opened.id }),
    );
    expect(code).toBe("BAD_REQUEST");
  });
});

/*
  A correction opened from a released round holds that round's text. Deleting the round while the
  correction is open would let releasing the correction send the deleted feedback again.
*/
describe("deleting the newest released round while a correction of it is open", () => {
  const tx = withRollback();

  it("is refused until the correction is released or discarded", async () => {
    const world = await makeWorld(tx());
    const { submissionId } = await handedIn(tx(), world);
    const roundId = await releaseRound(tx(), world, submissionId, {
      first: true,
      score: 8,
      report: "Released by mistake.",
    });
    const asInstructor = createCaller(tx(), world.instructorId);
    await asInstructor.gradingDrafts.reviseReleased({ submissionId });

    const code = await refusal(() =>
      asInstructor.gradingDrafts.deleteReleased({ draftId: roundId }),
    );
    expect(code).toBe("PRECONDITION_FAILED");
  });
});

/**
 * Replacing the newest released review instead of adding one beside it.
 *
 * The case is a correction: the instructor released Review 2 with a mistake in it and fixes it. The
 * fellow should read one Review 2, the corrected one, with their reply to it still attached and the
 * pull request comment edited rather than joined by a second one. Review 1 is there so that the
 * refusal to replace an older review has something to refuse.
 */
describe("replacing the newest released review", () => {
  const tx = withRollback();
  let world: World;
  const asInstructor = () => createCaller(tx(), world.instructorId);

  let submissionId: string;
  let reviewOneId: string;
  let reviewTwoId: string;
  let replyId: string;
  let correctionId: string;

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      kind: "REPO",
      pointValue: 20,
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      graded: { score: 17, possible: 20, isComplete: true },
    });
    submissionId = submission.id;
    await tx().submission.update({
      where: { id: submissionId },
      data: { prNumber: 7, repoFullName: "marcy-fixtures/replace-review", headSha: HEAD_SHA },
    });

    const released = (approvedAt: string, postedPrCommentId: bigint, report: string) =>
      tx().gradingDraft.create({
        data: {
          submissionId,
          headSha: HEAD_SHA,
          status: "APPROVED",
          approvedAt: new Date(approvedAt),
          approvedById: world.instructorId,
          postedPrCommentId,
          sections: {
            create: [
              {
                sectionType: "Overall",
                reportMarkdown: report,
                scoreEarned: 17,
                scorePossible: 20,
              },
            ],
          },
        },
        select: { id: true },
      });
    reviewOneId = (await released("2026-02-01T12:00:00Z", BigInt(101), "First look.")).id;
    reviewTwoId = (await released("2026-02-05T12:00:00Z", BigInt(202), "Second look.")).id;

    replyId = (
      await tx().submissionComment.create({
        data: {
          submissionId,
          authorId: world.student.studentId,
          authorRole: "STUDENT",
          body: "Could you look at the second part again?",
          gradingDraftId: reviewTwoId,
        },
        select: { id: true },
      })
    ).id;

    correctionId = (await asInstructor().gradingDrafts.reviseReleased({ submissionId })).id;
    const correction = await asInstructor().gradingDrafts.get({ draftId: correctionId });
    await asInstructor().gradingDrafts.updateSection({
      sectionId: correction.sections[0]!.id,
      reportMarkdown: "Second look, corrected.",
      scoreEarned: 19,
    });

    jest.mocked(postOrUpdatePrComment).mockClear();
    jest.mocked(notifyFeedbackReleased).mockClear();
  });

  /*
    The instructor chose to replace the review they were looking at. A review released since in
    another tab would otherwise be the one deleted, which nobody chose.
  */
  it("refuses to replace a review that is not the newest released one", async () => {
    await expect(
      asInstructor().gradingDrafts.approve({ draftId: correctionId, replacesDraftId: reviewOneId }),
    ).rejects.toThrow(/no longer the newest released review/);

    const correction = await tx().gradingDraft.findUniqueOrThrow({
      where: { id: correctionId },
      select: { status: true },
    });
    expect(correction.status).toBe("READY");
    expect(postOrUpdatePrComment).not.toHaveBeenCalled();
  });

  describe("released as a replacement for Review 2", () => {
    let finalScore: number;

    beforeAll(async () => {
      finalScore = (
        await asInstructor().gradingDrafts.approve({
          draftId: correctionId,
          replacesDraftId: reviewTwoId,
        })
      ).finalScore;
    });

    it("records the corrected grade", () => {
      expect(finalScore).toBe(19);
    });

    it("deletes Review 2, and leaves Review 1 alone", async () => {
      const rounds = await tx().gradingDraft.findMany({
        where: { submissionId, status: "APPROVED" },
        orderBy: { approvedAt: "asc" },
        select: { id: true },
      });
      expect(rounds.map((round) => round.id)).toEqual([reviewOneId, correctionId]);
    });

    it("moves the fellow's reply to the round that replaced it", async () => {
      const reply = await tx().submissionComment.findUniqueOrThrow({
        where: { id: replyId },
        select: { gradingDraftId: true },
      });
      expect(reply.gradingDraftId).toBe(correctionId);
    });

    it("edits Review 2's pull request comment rather than posting another", async () => {
      expect(postOrUpdatePrComment).toHaveBeenCalledTimes(1);
      expect(jest.mocked(postOrUpdatePrComment).mock.calls[0]![1]).toMatchObject({
        issueNumber: 7,
        existingCommentId: 202,
      });
      const replacement = await tx().gradingDraft.findUniqueOrThrow({
        where: { id: correctionId },
        select: { postedPrCommentId: true },
      });
      expect(replacement.postedPrCommentId).toBe(BigInt(202));
    });

    // The fellow heard about this review when it was first released.
    it("sends no Slack message", () => {
      expect(notifyFeedbackReleased).not.toHaveBeenCalled();
    });

    // The digest reads this column for feedback released since its last message.
    it("keeps Review 2's release time, so the Slack digest does not announce it", async () => {
      const replacement = await tx().gradingDraft.findUniqueOrThrow({
        where: { id: correctionId },
        select: { approvedAt: true },
      });
      expect(replacement.approvedAt).toEqual(new Date("2026-02-05T12:00:00Z"));
    });
  });
});

/**
 * Replacing a review whose comment is on a pull request the fellow has since closed.
 *
 * Opening a new pull request moves the submission's `prNumber` to it. Editing only the old comment
 * would leave the corrected review where the fellow no longer looks, so it is posted on the new
 * pull request too.
 */
describe("replacing a review after the fellow opened a new pull request", () => {
  const tx = withRollback();
  let world: World;
  const asInstructor = () => createCaller(tx(), world.instructorId);

  let correctionId: string;

  beforeAll(async () => {
    world = await makeWorld(tx());
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      kind: "REPO",
      pointValue: 20,
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: world.student.studentId,
      graded: { score: 17, possible: 20, isComplete: true },
    });
    // Review 1 was posted on pull request 7; the fellow has since opened pull request 9.
    await tx().submission.update({
      where: { id: submission.id },
      data: { prNumber: 9, repoFullName: "marcy-fixtures/replace-review", headSha: HEAD_SHA },
    });
    const reviewOne = await tx().gradingDraft.create({
      data: {
        submissionId: submission.id,
        headSha: HEAD_SHA,
        status: "APPROVED",
        approvedAt: new Date("2026-02-01T12:00:00Z"),
        approvedById: world.instructorId,
        postedPrCommentId: BigInt(303),
        sections: {
          create: [
            {
              sectionType: "Overall",
              reportMarkdown: "First look.",
              scoreEarned: 17,
              scorePossible: 20,
            },
          ],
        },
      },
      select: { id: true },
    });

    correctionId = (
      await asInstructor().gradingDrafts.reviseReleased({ submissionId: submission.id })
    ).id;

    jest.mocked(postOrUpdatePrComment).mockClear();
    // GitHub answers the edit with the comment as it now stands, on pull request 7.
    jest.mocked(postOrUpdatePrComment).mockImplementationOnce(
      async () =>
        ({
          id: 303,
          issue_url: "https://api.github.com/repos/marcy-fixtures/replace-review/issues/7",
        }) as never,
    );

    await asInstructor().gradingDrafts.approve({
      draftId: correctionId,
      replacesDraftId: reviewOne.id,
    });
  });

  it("edits the old comment, then posts the review on the new pull request", () => {
    const calls = jest.mocked(postOrUpdatePrComment).mock.calls.map(([, params]) => params);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ existingCommentId: 303 });
    expect(calls[1]).toMatchObject({ issueNumber: 9, existingCommentId: undefined });
  });

  it("records the new pull request's comment as the review's", async () => {
    const replacement = await tx().gradingDraft.findUniqueOrThrow({
      where: { id: correctionId },
      select: { postedPrCommentId: true },
    });
    expect(replacement.postedPrCommentId).toBe(BigInt(999));
  });
});
