import { TRPCError } from "@trpc/server";
import { z } from "zod";

import {
  declaredUnits,
  hasUnconvertedSections,
  inDeclaredOrder,
  isManualOnly,
} from "@/lib/assignments/spec";
import {
  assertWithinRate,
  DRAFT_GENERATION_LIMIT,
  DRAFT_GENERATION_PER_SUBMISSION_LIMIT,
} from "@/lib/audit/rate-limit";
import { auditActor, recordEvent } from "@/lib/audit/record";
import { Prisma } from "@/lib/generated/prisma/client";
import {
  approveDraft,
  ApprovalError,
  deliveryOutcome,
  effectiveSection,
  retryComment,
  roundFeedbackMarkdown,
} from "@/lib/grade/approve";
import { meetsCompletionThreshold } from "@/lib/status";
import { sharedAfterGrade } from "@/lib/submissions/team";
import { teachableSubmission } from "@/lib/courses/scope";
import { inTransaction } from "@/lib/prisma";
import { GradingAssetsError } from "@/lib/grade/assets";
import { generateReportFor } from "@/lib/grade/generate";
import { pushesAfterHandIn } from "@/lib/grade/generate-document-report";
import { NO_RULE_SET_MESSAGE } from "@/lib/rubrics/versions";
import { ReportGenerationError } from "@/lib/grade/generate-report";
import { ProviderError } from "@/lib/grade/provider";
import { roundPoints } from "@/lib/grade/report-text";
import { ReportValidationError } from "@/lib/grade/schema";
import { createTRPCRouter, instructorProcedure } from "../init";

/**
 * AI grading drafts, instructor-only.
 *
 * Generating a draft posts nothing and records no grade — a draft is a proposal with a
 * status. `approve` is the one procedure here that changes a student's grade and puts
 * text in front of them, and it is deliberately a separate, explicit action.
 */

/**
 * A stable order for a round's section rows, so a section the assignment no longer declares —
 * which `inDeclaredOrder` sorts to the end — sits in the same place on every read rather than
 * wherever Postgres happened to store it.
 *
 * Typed and named rather than written inline, because `draftFields` below is `as const` and a
 * readonly tuple is not something Prisma will accept.
 */
const sectionFetchOrder: Prisma.GradingDraftSectionOrderByWithRelationInput[] = [
  { createdAt: "asc" },
  { id: "asc" },
];

/** Columns safe to send to the browser. Keeps future additions opt-in. */
const draftFields = {
  id: true,
  headSha: true,
  status: true,
  errorDetail: true,
  modelMetadata: true,
  createdAt: true,
  // An approved draft is a round of feedback the student has actually received, not a
  // discarded proposal. The interface keeps them apart on this.
  approvedAt: true,
  // Who released it, said on the released card and in the feedback history — the answer to
  // "who told the student this", which is the question a released round prompts.
  approvedBy: { select: { displayName: true } },
  postedPrCommentId: true,
  // The round's own summary and what the run told the instructor about the whole round. Null
  // and empty on a round written before these belonged to the round, whose sections carry them.
  summaryMarkdown: true,
  editedSummaryMarkdown: true,
  flags: true,
  instructorNotes: true,
  confidence: true,
  submissionProcessNote: true,
  sections: {
    orderBy: sectionFetchOrder,
    select: {
      id: true,
      sectionKey: true,
      label: true,
      heading: true,
      sectionType: true,
      reportMarkdown: true,
      scoreEarned: true,
      scorePossible: true,
      modelReasoning: true,
      // What a section written before sections were scored units carries of its own: its flags
      // and notes, which the review screen shows beside such a section.
      flags: true,
      instructorNotes: true,
      confidence: true,
      submissionProcessNote: true,
      // Both versions travel to the browser. The interface edits the effective text but
      // has to be able to say what the model wrote and offer a way back to it.
      editedReportMarkdown: true,
      editedScoreEarned: true,
      editedAt: true,
      /*
        Which text this section was scored against, by name and version, for the model bar.
        Null for a section written by hand and for one graded before rubrics had versions.
      */
      rubricVersionId: true,
      ruleSetVersionId: true,
      rubricVersion: {
        select: {
          number: true,
          rubric: { select: { name: true, currentVersionId: true, createdById: true } },
        },
      },
      ruleSetVersion: {
        select: { number: true, ruleSet: { select: { name: true, currentVersionId: true } } },
      },
    },
  },
} as const;

/**
 * What opening a hand-graded round hands back: the round, and the sections it just created.
 *
 * The sections are the point of it. The review screen has the score and the feedback typed into
 * it before the round exists, and it writes them onto the sections the moment they do, matching
 * each one up by its own label — so a round returned without its sections would leave an
 * instructor's first sentence with nowhere to go.
 */
const openedManualDraft = {
  id: true,
  sections: { select: { id: true, sectionKey: true, sectionType: true } },
} as const;

/**
 * Refuses a draft on one member's copy of their team's grade.
 *
 * Drafts hang off the row holding the work, so every procedure that *creates* one has to say so —
 * generating a report, opening a hand-graded round, and correcting a released grade. Without it an
 * instructor arriving from a mirror's gradebook cell opens a blank second round nobody will ever
 * release, and `approveDraft` then refuses it with a message about a different screen.
 *
 * One function rather than three copies of the sentence, for the reason `lib/courses/membership.ts`
 * gives about its own pair: the risk is not writing it differently, it is not noticing there was
 * something to write.
 */
function refuseIfMirror(submission: { teamSubmissionId: string | null }, act: string): void {
  if (submission.teamSubmissionId === null) return;

  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      `This submission is one member's copy of their team's grade, so it is not where the work ` +
      `is ${act}. Open the team's own submission instead.`,
  });
}

export const gradingDraftsRouter = createTRPCRouter({
  /**
   * Generates a draft, awaited inside the request.
   *
   * Takes tens of seconds and is deliberately synchronous for this phase, for the
   * same reason test runs are: a stack trace in the terminal beats debugging through
   * a queue. Automatic triggering is Phase 4 and calls the same function.
   */
  generate: instructorProcedure
    .input(
      z.object({
        submissionId: z.string().uuid(),
        /**
         * Which state of a linked repository to grade, chosen when it was pushed to after the
         * hand-in (`pushesAfterHandIn`). Without a choice, the latest work is graded, as a pull
         * request is.
         */
        asOf: z.enum(["HAND_IN", "LATEST"]).default("LATEST"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const submission = await teachableSubmission(ctx, input.submissionId, {
        id: true,
        headSha: true,
        prNumber: true,
        repoFullName: true,
        teamSubmissionId: true,
        assignment: { select: { id: true, title: true, courseId: true, scoredSections: true } },
      });

      /*
        Before the rate limit, deliberately. `generateReportForSubmission` refuses a mirror too,
        but reaching it would already have spent an attempt against the caller's limit — and what
        that limit counts is spending, so a refusal that costs nothing must not count.
      */
      refuseIfMirror(submission, "graded");

      const actor = auditActor(ctx);

      /*
        The ceiling on this one submission is checked first, because its refusal names the mistake
        — "ten times on this submission" points at the stuck screen — where the per-person ceiling
        can only report a total. Both are explained beside their constants.
      */
      await assertWithinRate(ctx.db, {
        actorId: actor.id,
        action: "DRAFT_GENERATED",
        limit: DRAFT_GENERATION_PER_SUBMISSION_LIMIT,
        subject: { id: submission.id, noun: "this submission" },
        whatTheyDid: "generate another draft",
      });
      await assertWithinRate(ctx.db, {
        actorId: actor.id,
        action: "DRAFT_GENERATED",
        limit: DRAFT_GENERATION_LIMIT,
        whatTheyDid: "generate another draft",
      });

      /*
        Recorded before the call rather than after, and that ordering is the limit.

        Counting only successful generations would let a failing loop run without bound: every
        attempt spends the model call, and a run that throws after the tokens are gone has cost
        exactly as much as one that returned. What is being limited is spending, so what is
        counted is attempts.
      */
      await recordEvent(ctx.db, {
        action: "DRAFT_GENERATED",
        actor,
        subject: { id: submission.id, label: submission.assignment.title },
        course: { id: submission.assignment.courseId },
      });

      try {
        return await generateReportFor(submission.id, { asOf: input.asOf });
      } catch (err) {
        // Preconditions rather than server errors: the submission is not ready, or
        // the assignment is not configured. Both are fixable and neither is a bug.
        if (err instanceof ReportGenerationError) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: err.message });
        }
        // A rubric with no version yet, a program with no rule set, or a renamed
        // rubric heading. An operator problem, and the message says which.
        if (err instanceof GradingAssetsError) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: err.message });
        }
        // Reached only when the failure happened before a draft row existed;
        // afterwards these are recorded on the row as FAILED instead of thrown.
        if (err instanceof ProviderError || err instanceof ReportValidationError) {
          throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: err.message });
        }
        throw err;
      }
    }),

  /**
   * Opens an empty draft for an instructor to write into.
   *
   * The whole of hand grading. A manual grade is not a separate screen or a separate record —
   * it is a `GradingDraft` whose sections start blank and whose `modelMetadata` is null,
   * edited through the same editor and released through the same `approve`. Everything
   * downstream of approval already works without caring where the text came from: the
   * gradebook, the student's feedback screen, the score history, and the feedback rounds a
   * resubmission accumulates.
   *
   * One row per section the assignment declares, so the point total the instructor scores out
   * of is the assignment's own rather than a number typed twice.
   *
   * **Open on an assignment the pipeline grades, too.** An instructor who would rather write the
   * report than read the model's — or who has read the model's and discarded it — gets the same
   * blank draft, with one section per AI section keyed by its type. Approval does not ask who
   * wrote a draft, so nothing after this point changes.
   */
  startManual: instructorProcedure
    .input(z.object({ submissionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const submission = await teachableSubmission(ctx, input.submissionId, {
        id: true,
        headSha: true,
        prNumber: true,
        repoFullName: true,
        teamSubmissionId: true,
        assignment: { select: { id: true, title: true, courseId: true, scoredSections: true } },
      });

      refuseIfMirror(submission, "graded");

      if (hasUnconvertedSections(submission.assignment.scoredSections)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This assignment's sections have not been converted to scored units yet. Run convert:sections, then try again.",
        });
      }
      const sections = declaredUnits(submission.assignment.scoredSections);

      if (sections.length === 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "None of this assignment's sections carries both a name and a point value, so " +
            "there is nothing to score out of. Correct the assignment's sections first.",
        });
      }

      /*
        An existing draft is returned rather than a second one created. Pressing the button
        twice is the ordinary way this happens — the first press is slow enough to look like
        nothing happened — and two blank drafts for one submission would leave an instructor
        choosing between identical empty forms, one of which their edits are not in.
      */
      const open = await ctx.db.gradingDraft.findFirst({
        where: {
          submissionId: submission.id,
          status: "READY",
          approvedAt: null,
          // `DbNull` rather than `null`: on a nullable Json column, Prisma needs to be told
          // whether it is matching a SQL NULL or the JSON value `null`, and this column being
          // absent is the SQL one.
          modelMetadata: { equals: Prisma.DbNull },
        },
        orderBy: { createdAt: "desc" },
        select: openedManualDraft,
      });

      if (open) return open;

      /*
        Any other unreleased round — a generated report, or one still being generated — is
        refused rather than written beside. Two rounds waiting on one submission leave an
        instructor approving one while the other sits underneath as work still to do, and the
        screen only offers this where no round is open, so reaching here means a double click or
        a tab left open across a generation. Discarding the report is the way through.
      */
      const generated = await ctx.db.gradingDraft.findFirst({
        where: {
          submissionId: submission.id,
          approvedAt: null,
          status: { in: ["GENERATING", "READY", "NEEDS_MANUAL_REVIEW"] },
        },
        select: { id: true },
      });

      if (generated) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "A generated report is already open for this submission. Discard it first, then " +
            "write your own.",
        });
      }

      return ctx.db.gradingDraft.create({
        data: {
          submissionId: submission.id,
          /*
            The commit the work was at when grading started, and null when there is no commit
            — a document or an upload. Recorded rather than left null for a repository
            assignment graded by hand, because everything that later asks "has this been
            revised since it was graded" compares the two, and a null here would make a
            hand-graded repository submission permanently unable to answer it.
          */
          headSha: submission.headSha,
          // READY, because it is: there is nothing to wait for and nothing to check. The
          // status describes whether the draft can be reviewed, not whether it is finished —
          // an unscored section is refused at approval, which is where it matters.
          status: "READY",
          // Null is what marks this as hand-written rather than generated. The review screen
          // reads it to decide whether to show what a model claimed.
          modelMetadata: undefined,
          // Empty rather than null: the summary belongs to the round, and the instructor
          // writes it in the box the review screen draws above the sections.
          summaryMarkdown: "",
          sections: {
            create: sections.map((section) => ({
              sectionKey: section.key,
              label: section.label,
              heading: section.heading,
              skillIds: section.skillIds,
              sectionType: section.grading,
              reportMarkdown: null,
              scoreEarned: null,
              scorePossible: section.pointValue,
            })),
          },
        },
        select: openedManualDraft,
      });
    }),

  /**
   * Opens a correction to a grade that has already gone out.
   *
   * An instructor who mistypes a score, or reads a sentence back and would put it differently,
   * previously had no way to act on it: `updateSection` refuses to touch an approved draft, and
   * the only route to another round was the student handing work in again. So a wrong grade
   * stayed wrong until the student did something about it, which is the wrong person entirely.
   *
   * **A new round rather than an edit of the released one.** What the student was told is a
   * matter of record — on a repository it is a comment on their pull request, which cannot be
   * unsaid — so a correction is added beside the first round rather than over it, and releasing
   * it posts its own comment. That is the same rule `updateSection` enforces and the same reason:
   * changing the record of what somebody was told, without changing what they saw, leaves the
   * two disagreeing and nobody able to tell which happened.
   *
   * **Pre-filled with what was sent, which is the whole point.** The alternative — the blank
   * draft `startManual` opens — means retyping a whole report to change one number, and an
   * instructor who does that is being asked to rewrite work they already did. The copied values
   * are the *effective* ones, so a section the instructor already edited is carried forward as
   * they left it rather than as the model first wrote it.
   *
   * The model's own artifacts are deliberately not copied. Rubric rows, flags, confidence, and
   * instructor notes describe a run that produced the previous round; attaching them to a round
   * a person wrote by hand would credit the model with a judgment it did not make. `modelMetadata`
   * is null for the same reason, which is also what the review screen reads to know no model
   * wrote this.
   */
  reviseReleased: instructorProcedure
    .input(z.object({ submissionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const submission = await teachableSubmission(ctx, input.submissionId, {
        id: true,
        headSha: true,
        teamSubmissionId: true,
      });

      refuseIfMirror(submission, "corrected");

      /*
        An unapproved draft already is the round in progress, so it is returned rather than a
        second one created — the reason `startManual` does the same. Pressing this twice is the
        ordinary way it happens, and two drafts for one submission leaves an instructor choosing
        between forms, one of which their writing is not in.
      */
      const open = await ctx.db.gradingDraft.findFirst({
        where: {
          submissionId: submission.id,
          approvedAt: null,
          status: { in: ["GENERATING", "READY", "NEEDS_MANUAL_REVIEW"] },
        },
        orderBy: { createdAt: "desc" },
        select: openedManualDraft,
      });

      if (open) return open;

      const released = await ctx.db.gradingDraft.findFirst({
        where: { submissionId: submission.id, status: "APPROVED" },
        orderBy: { approvedAt: "desc" },
        select: {
          summaryMarkdown: true,
          editedSummaryMarkdown: true,
          sections: {
            // Deterministic, so the corrected round reads in the order the released one did.
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              sectionKey: true,
              label: true,
              heading: true,
              skillIds: true,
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

      if (!released) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Nothing has been released for this submission yet, so there is no grade to " +
            "correct. Grade it the ordinary way.",
        });
      }

      return ctx.db.gradingDraft.create({
        data: {
          submissionId: submission.id,
          /*
            The commit the work is at now, not the one the released round described. This round
            is a judgment about the code that is there, and everything that later asks "has this
            been revised since it was graded" compares against what approval records from here.
          */
          headSha: submission.headSha,
          status: "READY",
          // Null marks this as written by a person rather than a model — see the note above.
          modelMetadata: undefined,
          // The summary as the student read it, which the correction opens holding.
          summaryMarkdown: released.editedSummaryMarkdown ?? released.summaryMarkdown,
          sections: {
            create: released.sections.map((section) => {
              // The instructor's edit where they made one, the model's output where they did not.
              // The same function approval uses to decide what to post, so a correction starts
              // from exactly the text and score the student received.
              const sent = effectiveSection(section);

              return {
                sectionKey: sent.sectionKey,
                label: sent.label,
                heading: section.heading,
                skillIds: section.skillIds,
                sectionType: sent.sectionType,
                reportMarkdown: sent.reportMarkdown,
                scoreEarned: sent.scoreEarned,
                scorePossible: sent.scorePossible,
              };
            }),
          },
        },
        // The same shape opening a hand grade returns, for the same reason: the review screen
        // draws the correction before this round exists and writes edits onto the sections the
        // moment they do, matching each one up by its own label.
        select: openedManualDraft,
      });
    }),

  /**
   * Starts a hand-written round again at the commit the work is at now, carrying its text.
   *
   * A round describes one commit, and approval refuses it once the student has pushed past that
   * commit. For a generated report the way through is generating again. For a round a person
   * wrote, the only way through was discarding it and opening a blank one — which threw away every
   * word the instructor had written, when most of a report usually survives a small push.
   *
   * **The old round is superseded and a new one created, in one transaction.** The text moves; the
   * record of which commit it was first written against stays on the old row. Doing the two apart
   * could leave either two open rounds or none holding the instructor's writing.
   *
   * Copies the effective values, as `reviseReleased` does, so what the instructor sees in the new
   * round is exactly what they were looking at in the old one.
   *
   * Three refusals: a round that is not open, a round a model wrote — whose way through is
   * generating again — and a round that is not out of date, which wants editing rather than this.
   */
  restartFromText: instructorProcedure
    .input(z.object({ draftId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const draft = await ctx.db.gradingDraft.findUnique({
        where: { id: input.draftId },
        select: {
          id: true,
          submissionId: true,
          status: true,
          approvedAt: true,
          headSha: true,
          modelMetadata: true,
          summaryMarkdown: true,
          editedSummaryMarkdown: true,
          sections: {
            // Deterministic, so the new round's rows are written in the order the old one's were.
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              sectionKey: true,
              label: true,
              heading: true,
              skillIds: true,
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

      if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found." });

      const submission = await teachableSubmission(ctx, draft.submissionId, {
        id: true,
        headSha: true,
        teamSubmissionId: true,
      });

      refuseIfMirror(submission, "graded");

      if (draft.approvedAt !== null || !["READY", "NEEDS_MANUAL_REVIEW"].includes(draft.status)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This round is no longer open, so there is nothing to start again from.",
        });
      }

      if (draft.modelMetadata !== null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A model wrote this report. Generate a new report so it describes the newer commit.",
        });
      }

      // The same comparison approval refuses on, so this is offered exactly where approval is not.
      const stale =
        submission.headSha !== null &&
        draft.headSha !== null &&
        draft.headSha !== submission.headSha;

      if (!stale) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This round already describes the code that is there, so edit it rather than " +
            "starting again.",
        });
      }

      return inTransaction(ctx.db, async (tx) => {
        /*
          Guarded on the status read above, so a round discarded or released in another tab since
          then is not superseded a second time and copied from — the count says whether this
          request is the one that moved it.
        */
        const moved = await tx.gradingDraft.updateMany({
          where: { id: draft.id, status: draft.status, approvedAt: null },
          data: { status: "SUPERSEDED" },
        });

        if (moved.count === 0) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This round changed while you were starting again. Reload and try once more.",
          });
        }

        return tx.gradingDraft.create({
          data: {
            submissionId: submission.id,
            // The commit the work is at now, which is what makes the new round releasable.
            headSha: submission.headSha,
            status: "READY",
            // Null, because a person wrote this — the same marker every hand-written round carries.
            modelMetadata: undefined,
            summaryMarkdown: draft.editedSummaryMarkdown ?? draft.summaryMarkdown,
            sections: {
              create: draft.sections.map((section) => {
                const sent = effectiveSection(section);

                return {
                  sectionKey: sent.sectionKey,
                  label: sent.label,
                  heading: section.heading,
                  skillIds: section.skillIds,
                  sectionType: sent.sectionType,
                  reportMarkdown: sent.reportMarkdown,
                  scoreEarned: sent.scoreEarned,
                  scorePossible: sent.scorePossible,
                };
              }),
            },
          },
          select: openedManualDraft,
        });
      });
    }),

  /**
   * Discards an unreleased round without sending it.
   *
   * The way back out. Opening a correction, or generating a report and deciding not to use it,
   * otherwise left a submission with an unapproved draft on top of it — which reads as work
   * waiting in triage, in the grading queue, and on the review screen, where the released grade
   * it hides is the thing an instructor actually wanted to see. There was no way to say "never
   * mind": the only exit was approving something, and approving a correction nobody needed posts
   * a second comment to a student for no reason.
   *
   * `SUPERSEDED` rather than deleted, and the status is chosen rather than invented: everything
   * already reads it as history rather than as a state to act on. Approval refuses it,
   * `draftStatusAddsSomething` keeps it off the submission's badge, `triageBucket` falls through
   * it to the submission's own status, and every "most recent round" query excludes it — so a
   * discarded round leaves a released grade reading exactly as it did before the correction was
   * opened, and shows up nowhere an instructor looks.
   *
   * **The row stays, and deleting it would cost two things.** A generated report spent real
   * tokens whether or not anyone kept it, and `scripts/cost.ts` prices every draft from the usage
   * it stored — dismissed runs are precisely the ones worth seeing there, being the ones that
   * produced nothing usable. And a report an instructor rejected outright is the strongest
   * evidence the grading is off; keeping only the accepted ones would leave any later judgment
   * of quality reading from a sample that cannot disagree with itself.
   *
   * Two refusals. An approved round is feedback a student has read, and removing it is
   * `deleteReleased`'s job, because removing it also has to decide what becomes of the grade. A
   * run still in flight cannot be discarded either — see below.
   */
  discard: instructorProcedure
    .input(z.object({ draftId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const draft = await ctx.db.gradingDraft.findUnique({
        where: { id: input.draftId },
        select: { id: true, submissionId: true, status: true, approvedAt: true },
      });

      if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found." });

      // Authorization lives on the submission, so it is checked there rather than duplicated
      // here — the same arrangement as `get` and `updateSection`.
      await teachableSubmission(ctx, draft.submissionId, { id: true });

      if (draft.approvedAt !== null || draft.status === "APPROVED") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This feedback has already been released, so it cannot be discarded — the student " +
            "has read it. Open a correction if the grade needs changing.",
        });
      }

      /*
        A run still writing to this row cannot be discarded, because discarding it would not
        stick: `generateReportForSubmission` sets the round it claimed to READY when it finishes,
        which would raise a discarded round from the dead as work waiting on somebody. Refused
        rather than raced, and refused with the wait it needs — the run is a minute or two, and
        discarding afterwards does what was meant.
      */
      if (draft.status === "GENERATING") {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "A report is still being generated for this submission. Wait for it to finish — " +
            "a couple of minutes — and discard it then.",
        });
      }

      // Already discarded. Returned rather than refused, because pressing the button twice is
      // not an error and the second press wants the same outcome as the first.
      if (draft.status === "SUPERSEDED") return { id: draft.id, status: draft.status };

      return ctx.db.gradingDraft.update({
        where: { id: draft.id },
        data: { status: "SUPERSEDED" },
        select: { id: true, status: true },
      });
    }),

  /**
   * Deletes a released round, so that neither the fellow nor any instructor sees it again.
   *
   * For feedback that should not have gone out: released by mistake, released and then corrected
   * by a later round, or released while trying the system out. A comment already posted to a pull
   * request and a Slack message already sent stay where they are, because this changes only what
   * the application holds.
   *
   * **The row is deleted rather than hidden.** Every reader of released rounds asks for
   * `status: "APPROVED"`, so a deleted row disappears from all of them at once, where a hidden one
   * would have to be excluded by each. The sections go with it by cascade. A thread comment that
   * answered this round keeps its words and loses only the label naming the round, because the
   * database refuses to delete a round that a comment still names.
   *
   * **What becomes of the grade depends on which round goes.** The submission's grade columns are
   * a copy of the newest released round, so deleting an older round changes nothing a fellow or the
   * gradebook reads. Deleting the newest round leaves those columns describing a round that no
   * longer exists, so they are rewritten:
   *
   * - When an older round remains, its score and text become the grade again, and the instructor
   *   chooses the status. `GRADED` takes the work out of the grading queue. `RESUBMITTED` keeps the
   *   older grade on record and puts the work back in the queue, which is right when the deleted
   *   round was the only grade the newest work had.
   * - When no round remains, the grade is cleared and the work is `SUBMITTED`, back in the queue.
   *   The app does not record what status the work had before its first grade, so `SUBMITTED` is
   *   the one status that matches a hand-in with no grade.
   *
   * Every teammate's copy is rewritten with the row holding the work, for the reason `approveDraft`
   * writes them together: a team whose members read different grades for one piece of work.
   */
  deleteReleased: instructorProcedure
    .input(
      z.object({
        draftId: z.string().uuid(),
        /**
         * Where the work stands afterwards. Required when deleting the newest of two or more
         * released rounds, and ignored otherwise, because in every other case there is only one
         * correct status.
         */
        status: z.enum(["GRADED", "RESUBMITTED"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const draft = await ctx.db.gradingDraft.findUnique({
        where: { id: input.draftId },
        select: { id: true, submissionId: true, status: true },
      });

      if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Round not found." });

      // Authorization lives on the submission, as it does for `discard`.
      const submission = await teachableSubmission(ctx, draft.submissionId, {
        id: true,
        teamSubmissionId: true,
        assignment: { select: { completionThreshold: true, scoredSections: true } },
      });

      refuseIfMirror(submission, "graded");

      if (draft.status !== "APPROVED") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This round was never released, so there is nothing to delete. Discard it instead.",
        });
      }

      return inTransaction(ctx.db, async (tx) => {
        /*
          Every released round, newest first, read inside the transaction so that a round deleted
          or released in another tab since the read above is counted as it now stands.
        */
        const released = await tx.gradingDraft.findMany({
          where: { submissionId: submission.id, status: "APPROVED" },
          orderBy: [{ approvedAt: "desc" }, { createdAt: "desc" }],
          select: {
            id: true,
            headSha: true,
            approvedAt: true,
            approvedById: true,
            createdAt: true,
            summaryMarkdown: true,
            editedSummaryMarkdown: true,
            sections: {
              orderBy: sectionFetchOrder,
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

        if (!released.some((round) => round.id === draft.id)) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "This round has already been deleted.",
          });
        }

        const isNewest = released[0]!.id === draft.id;
        const restored = released.find((round) => round.id !== draft.id) ?? null;

        /*
          An open round could be a correction, and `reviseReleased` fills a correction with the
          newest released round's text. Deleting that round while its copy stays open would let
          releasing the copy send the deleted feedback again, so the open round has to be released
          or discarded first.
        */
        if (isNewest) {
          const open = await tx.gradingDraft.count({
            where: {
              submissionId: submission.id,
              approvedAt: null,
              status: { in: ["GENERATING", "READY", "NEEDS_MANUAL_REVIEW"] },
            },
          });
          if (open > 0) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "Another round is open on this submission. Release or discard it first, then " +
                "delete this feedback.",
            });
          }
        }

        if (isNewest && restored && !input.status) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Choose whether the work is graded with the earlier round, or waiting for a new one.",
          });
        }

        await tx.submissionComment.updateMany({
          where: { gradingDraftId: draft.id },
          data: { gradingDraftId: null },
        });
        await tx.gradingDraft.delete({ where: { id: draft.id } });

        if (!isNewest) return { status: null };

        // The refusal above guarantees a chosen status whenever a round is restored.
        const status = restored && input.status ? input.status : "SUBMITTED";
        let grade: Prisma.SubmissionUncheckedUpdateManyInput;

        if (restored) {
          // The grade the restored round would have recorded had it been released today: its own
          // sections in the declared order, judged against the completion threshold as it now is.
          const sections = inDeclaredOrder(
            submission.assignment.scoredSections,
            restored.sections.map(effectiveSection),
          );
          // Rounded as approval rounds it, so the restored grade states the figure its title does.
          const finalScore = roundPoints(
            sections.reduce((total, s) => total + (s.scoreEarned ?? 0), 0),
          );
          const finalScorePossible = roundPoints(
            sections.reduce((total, s) => total + (s.scorePossible ?? 0), 0),
          );

          grade = {
            ...sharedAfterGrade({
              finalScore,
              finalScorePossible,
              isComplete: meetsCompletionThreshold(
                finalScore,
                finalScorePossible,
                submission.assignment.completionThreshold,
              ),
              feedbackMarkdown: roundFeedbackMarkdown({
                summaryMarkdown: restored.editedSummaryMarkdown ?? restored.summaryMarkdown,
                sections,
                declared: submission.assignment.scoredSections,
              }),
              gradedById: restored.approvedById,
              gradedAt: restored.approvedAt ?? restored.createdAt,
              gradedHeadSha: restored.headSha,
            }),
            status,
          };
        } else {
          grade = {
            status,
            finalScore: null,
            finalScorePossible: null,
            isComplete: null,
            feedbackMarkdown: null,
            gradedById: null,
            gradedAt: null,
            gradedHeadSha: null,
            salesforceSyncStatus: "PENDING",
          };
        }

        await tx.submission.update({ where: { id: submission.id }, data: grade });
        await tx.submission.updateMany({
          where: { teamSubmissionId: submission.id },
          data: grade,
        });

        return { status };
      });
    }),

  /**
   * The repositories this submission links to that were pushed to after the hand-in.
   *
   * Its own query rather than a field of `listForSubmission`, because it asks GitHub: every review
   * screen reads that list, and it would otherwise wait on GitHub and fail when GitHub does. A
   * failure here costs only the notice.
   */
  pushesAfterHandIn: instructorProcedure
    .input(z.object({ submissionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const submission = await teachableSubmission(ctx, input.submissionId, { id: true });
      return pushesAfterHandIn(submission.id);
    }),

  /**
   * Every draft for one submission, newest first.
   *
   * An empty array is normal: no assignment has a draft until someone asks for one.
   * `canGenerate` is returned so the interface can explain why the button is absent
   * rather than showing a control that fails.
   */
  listForSubmission: instructorProcedure
    .input(z.object({ submissionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const submission = await teachableSubmission(ctx, input.submissionId, {
        id: true,
        headSha: true,
        prNumber: true,
        repoFullName: true,
        // Whether anything has been handed in, which is what a document assignment grades from.
        _count: { select: { artifacts: true } },
        assignment: {
          select: {
            id: true,
            title: true,
            courseId: true,
            scoredSections: true,
            rubric: { select: { ruleSetId: true } },
            kind: true,
            course: { select: { program: { select: { ruleSetId: true } } } },
          },
        },
      });

      const drafts = await ctx.db.gradingDraft.findMany({
        where: { submissionId: submission.id },
        orderBy: { createdAt: "desc" },
        select: draftFields,
      });

      // Which of the two ways of grading this assignment applies. Answered here rather than
      // by the interface reading `sections` for itself, because it is the same question
      // triage asks to decide the bucket and the two must not disagree — one saying there is
      // a report to generate while the other says the work is waiting on a person.
      const manualOnly = isManualOnly(submission.assignment.scoredSections);
      const handSections = declaredUnits(submission.assignment.scoredSections);

      const graded = await ctx.db.submission.findUnique({
        where: { id: input.submissionId },
        select: {
          status: true,
          finalScore: true,
          finalScorePossible: true,
          isComplete: true,
          gradedAt: true,
          gradedHeadSha: true,
        },
      });

      // Whether the most recent approval's comment actually went out. Read from the
      // draft rather than the submission, because each approval posts its own comment
      // and it is the latest one that could be missing.
      const latestApproval = await ctx.db.gradingDraft.findFirst({
        where: { submissionId: input.submissionId, status: "APPROVED" },
        orderBy: { approvedAt: "desc" },
        select: { id: true, postedPrCommentId: true },
      });

      /*
        Whether the model can be asked for a report at all. A repository assignment needs a pull
        request to read; every other kind needs something handed in. And both need a rule set to
        write in: a program with none is refused here with the same sentence the assignment form
        uses, so an instructor who authored the section before an admin chose one is told whose
        decision it is rather than shown a failed run.
      */
      const fromRepository = submission.assignment.kind === "REPO";
      const nothingToRead = fromRepository
        ? submission.prNumber === null || submission.headSha === null
        : submission._count.artifacts === 0;
      const noRuleSet =
        !manualOnly &&
        submission.assignment.course.program.ruleSetId === null &&
        (submission.assignment.rubric?.ruleSetId ?? null) === null;

      return {
        drafts: drafts.map((draft) => ({
          ...draft,
          sections: inDeclaredOrder(submission.assignment.scoredSections, draft.sections),
          /**
           * Whether the rubric or the rule set this draft was graded against has a newer version.
           *
           * Told rather than acted on: the draft keeps the version it was written against, and
           * the review screen offers to regenerate. A draft with no versions on it — written by
           * hand, or before versions existed — is never out of date by this measure.
           */
          outOfDate: {
            rubric: draft.sections.some(
              (section) =>
                section.rubricVersionId !== null &&
                section.rubricVersion?.rubric.currentVersionId !== section.rubricVersionId,
            ),
            ruleSet: draft.sections.some(
              (section) =>
                section.ruleSetVersionId !== null &&
                section.ruleSetVersion?.ruleSet.currentVersionId !== section.ruleSetVersionId,
            ),
          },
        })),
        /**
         * Whether this assignment is graded by hand rather than by the pipeline, which decides
         * which action the review screen offers. Never both: a report cannot be generated for
         * an assignment with nothing the model can read, and offering the button would promise
         * something that cannot happen.
         */
        manualOnly,
        /** Whether an empty draft can be opened to write a grade into. */
        canGradeByHand: handSections.length > 0,
        /**
         * The sections a person scores when writing the report themselves: the key each is
         * stored under, what it is called, and what it is out of.
         *
         * Sent so the review screen can draw the form before any round exists. Grading by hand
         * means typing into boxes, and the boxes are the assignment's own sections — reading them
         * from a round would mean creating a round first, which is the button this replaces.
         *
         * Filled on an assignment the pipeline grades as well, because an instructor may write
         * that report themselves instead of generating one.
         */
        handSections,
        /**
         * True when there is something to grade. A submission with no pull request,
         * or an assignment with no sections mapping, cannot produce a report — and
         * saying so is more useful than a button that throws.
         */
        canGenerate: !manualOnly && !nothingToRead && !noRuleSet && handSections.length > 0,
        blockedReason: manualOnly
          ? null
          : nothingToRead
            ? fromRepository
              ? "The student has not opened a pull request yet."
              : "The student has not handed anything in yet."
            : hasUnconvertedSections(submission.assignment.scoredSections)
              ? "This assignment's sections have not been converted to scored units yet. Run convert:sections."
              : handSections.length === 0
                ? "This assignment declares no sections, so there is nothing to score."
                : noRuleSet
                  ? NO_RULE_SET_MESSAGE
                  : null,
        /**
         * Whether the draft on top describes the commit that is currently at the head
         * of the pull request. A draft against an older commit is not wrong, but it
         * describes different code and should not be read as current.
         */
        currentHeadSha: submission.headSha,
        /**
         * The grade already on record, if there is one. Lets the review interface show
         * that a submission is settled, and surface a grade whose comment never
         * reached GitHub — which is a recoverable state rather than a failure, but
         * only if somebody can see it.
         */
        grade: graded && {
          ...graded,
          /**
           * What became of the most recent approval's comment, by name. Null when nothing
           * has been approved: there is no comment to have gone out or not.
           *
           * Computed here rather than in the browser, because `deliveryOutcome` is the one
           * authority on the difference between a comment that failed and one there was
           * never anywhere to send — and the interface holds a submission whose null
           * `prNumber` it would otherwise have to interpret for itself.
           */
          delivery: latestApproval ? deliveryOutcome(latestApproval, submission) : null,
        },
      };
    }),

  /** One draft in full. */
  get: instructorProcedure
    .input(z.object({ draftId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const draft = await ctx.db.gradingDraft.findUnique({
        where: { id: input.draftId },
        select: { ...draftFields, submissionId: true },
      });

      if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found." });

      // Authorization lives on the submission, so it is checked there rather than
      // duplicated here. The assignment's own sections come back on the same lookup, because
      // they are the order the round's sections are read in and a second query for one
      // column would be a query for nothing.
      const submission = await teachableSubmission(ctx, draft.submissionId, {
        id: true,
        assignment: { select: { scoredSections: true } },
      });

      return {
        ...draft,
        sections: inDeclaredOrder(submission.assignment.scoredSections, draft.sections),
      };
    }),

  /**
   * Revises one section of a draft before it is approved: its score, its feedback, or both.
   *
   * The edit is stored beside the model's output rather than over it. Overwriting would
   * destroy the only record of what the model actually produced, and that record is
   * what any later judgment about whether the grading is good enough has to rest on.
   *
   * Passing null for a field discards the edit and restores the model's version, which
   * is why the inputs are nullable rather than optional.
   */
  updateSection: instructorProcedure
    .input(
      z.object({
        sectionId: z.string().uuid(),
        /**
         * The feedback as the instructor left it. Null withdraws the edit and restores the
         * model's text; an empty string is an edit that removes the feedback, which a section
         * at full marks often has none of.
         */
        reportMarkdown: z.string().trim().nullable(),
        scoreEarned: z.number().min(0).nullable(),
        /**
         * The row-by-row edit a tab loaded before sections were scored units still sends.
         * Declared so it is not stripped: unknown keys are dropped in parsing, and an old
         * tab's edit would then read as a request to discard the stored edit.
         */
        parts: z.unknown().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.parts !== undefined) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This page is from before an update and its edit cannot be saved as it is. " +
            "Reload the page and make the change again.",
        });
      }
      const section = await ctx.db.gradingDraftSection.findUnique({
        where: { id: input.sectionId },
        select: {
          id: true,
          label: true,
          sectionType: true,
          scorePossible: true,
          gradingDraft: { select: { submissionId: true, approvedAt: true } },
        },
      });
      if (!section) throw new TRPCError({ code: "NOT_FOUND", message: "Section not found." });

      await teachableSubmission(ctx, section.gradingDraft.submissionId, { id: true });

      // An approved draft is a round of feedback the student has already read. Editing
      // it would change the record of what they were told without changing what they
      // saw, so a revision means a new draft and a new comment.
      if (section.gradingDraft.approvedAt !== null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This draft has already been sent to the student. Generate a new report to " +
            "revise the grade — the student keeps both, which is the point of the history.",
        });
      }

      if (
        input.scoreEarned !== null &&
        section.scorePossible !== null &&
        input.scoreEarned > section.scorePossible
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `"${section.label ?? section.sectionType}" is out of ${section.scorePossible} points.`,
        });
      }

      const discarding = input.reportMarkdown === null && input.scoreEarned === null;
      return ctx.db.gradingDraftSection.update({
        where: { id: section.id },
        data: {
          editedReportMarkdown: input.reportMarkdown,
          editedScoreEarned: input.scoreEarned,
          // Cleared alongside the edit, so a section restored to the model's version
          // does not keep claiming it was revised.
          editedAt: discarding ? null : new Date(),
          editedById: discarding ? null : ctx.profile.id,
        },
        select: { id: true, editedAt: true },
      });
    }),

  /**
   * Revises a round's summary before it is approved. Null discards the edit and restores the
   * model's summary, as `updateSection` does for a section.
   */
  updateSummary: instructorProcedure
    .input(z.object({ draftId: z.string().uuid(), summaryMarkdown: z.string().nullable() }))
    .mutation(async ({ ctx, input }) => {
      const draft = await ctx.db.gradingDraft.findUnique({
        where: { id: input.draftId },
        select: { id: true, submissionId: true, approvedAt: true, summaryMarkdown: true },
      });
      if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found." });

      await teachableSubmission(ctx, draft.submissionId, { id: true });

      if (draft.approvedAt !== null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This draft has already been sent to the student. Open a correction to revise it.",
        });
      }
      if (draft.summaryMarkdown === null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This round was written before rounds had a summary of their own, so its sections " +
            "carry the text. Edit them instead.",
        });
      }

      return ctx.db.gradingDraft.update({
        where: { id: draft.id },
        data: { editedSummaryMarkdown: input.summaryMarkdown },
        select: { id: true },
      });
    }),

  /**
   * Approves a draft: records the grade and posts the report to the pull request.
   *
   * The one action in this router that a student can see the effects of, and the only
   * one that writes outside the drafts tables.
   */
  approve: instructorProcedure
    .input(
      z.object({
        draftId: z.string().uuid(),
        /** The newest released round, when the instructor chose to replace it — see `approveDraft`. */
        replacesDraftId: z.string().uuid().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const draft = await ctx.db.gradingDraft.findUnique({
        where: { id: input.draftId },
        select: { submissionId: true },
      });
      if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found." });

      await teachableSubmission(ctx, draft.submissionId, { id: true });

      try {
        return await approveDraft({
          draftId: input.draftId,
          replacesDraftId: input.replacesDraftId,
          approvedByProfileId: ctx.profile.id,
          // The request's own client rather than the module's, which is what lets a caller
          // driving this inside a transaction see its own rows — how the approval path is
          // checked against real data without writing any. In production it is the module's
          // client, and `approveDraft` compares the two by identity rather than asking whether
          // a client was passed, so a real request still gets one transaction around the whole
          // release.
          client: ctx.db,
        });
      } catch (err) {
        if (err instanceof ApprovalError) {
          // The caller can act on every one of these — regenerate a stale draft, fix a
          // point value — so the message is theirs to read rather than a 500.
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),

  /**
   * Posts the comment for an already-approved grade.
   *
   * The grade and the comment are written separately on purpose, so a GitHub outage
   * during approval leaves a recorded grade and an unposted comment. This is the way
   * out of that state that does not involve approving twice.
   */
  retryComment: instructorProcedure
    .input(z.object({ submissionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await teachableSubmission(ctx, input.submissionId, { id: true });

      try {
        return await retryComment(input.submissionId);
      } catch (err) {
        if (err instanceof ApprovalError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),
});
