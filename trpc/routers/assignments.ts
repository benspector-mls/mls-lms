import { TRPCError } from "@trpc/server";
import { z } from "zod";

import type { Prisma } from "@/lib/generated/prisma/client";
import { inTransaction, type Db } from "@/lib/prisma";

import {
  acceptableAssignmentSelect,
  acceptDriveAssignment,
  acceptRepoAssignment,
  type Accepted,
} from "@/lib/assignments/accept";
import { detectRunnerPreset, NOT_A_REPOSITORY } from "@/lib/assignments/detect";
import { normalizeRepoRef, repoNameFromRef } from "@/lib/assignments/repo-ref";
import { distributedToStudent } from "@/lib/assignments/scope";
import {
  assertKindImplemented,
  declaredUnits,
  hasUnconvertedSections,
  inDeclaredOrder,
  readSections,
  retiredUnits,
} from "@/lib/assignments/spec";
import {
  adoptSuggestion,
  chooseTestsByReading,
  fillTestGaps,
  placeTestsByReading,
  suggestSections,
  testsByName,
  unplacedTests,
  withinSizeLimit,
  type TestPlacement,
} from "@/lib/assignments/suggest-sections";
import { testKey, testsInFile, type TemplateTest } from "@/lib/assignments/test-names";
import { readTemplateFiles, readTemplateForSkills } from "@/lib/assignments/template-files";
import { readTemplateTestFiles, readTemplateTests } from "@/lib/assignments/template-contents";
import { auditActor, auditEventData } from "@/lib/audit/record";
import {
  hasErrors,
  validateAssignmentDraft,
  type ValidationFinding,
} from "@/lib/assignments/validate";
import { assertActiveStudent, assertCourseMember, assertTeaches } from "@/lib/courses/membership";
import { teachableAssignment } from "@/lib/courses/scope";
import { CATEGORY_META, type CourseUnitCategory } from "@/lib/course-units";
import type { HandInMethod } from "@/lib/generated/prisma/enums";
import { isGithubAppConfigured } from "@/lib/github/app-client";
import { effectiveSection } from "@/lib/grade/approve";
import {
  commentExcerpt,
  isUnread,
  threadSubmissionId,
  type ThreadComment,
  unreadCount,
} from "@/lib/submissions/comments";
import { suggestSkills, type SkillMaterial } from "@/lib/skills/suggest";
import { displayNameOf } from "@/lib/people";
import { meetsCompletionThreshold } from "@/lib/status";
import { effectiveDueAt } from "@/lib/submissions/hand-in";
import { teamForStudent } from "@/lib/submissions/team";
import {
  findAnswerKeyDir,
  listAnswerKeyEntries,
  listAnswerKeys,
  MAX_ANSWER_KEYS,
} from "@/lib/grade/assets";

import {
  courseProcedure,
  createTRPCRouter,
  instructorProcedure,
  profileProcedure,
  studentProcedure,
} from "../init";
import { courseHeaderSelect, courseUnitSummarySelect } from "../selects";

/** Columns of an assignment that are safe to send to any enrolled member. */
const assignmentFields = {
  id: true,
  kind: true,
  title: true,
  /*
    The unit as a row — a module, a project, or an assessment. `answerKeyRepo` is deliberately
    absent: it names a private repository of reference solutions, which is nothing a course page
    needs and the last thing a student should be told.

    Student-facing, because a student's course page groups their work by unit and needs the
    name to head each section and the category to say what kind of thing it is.
  */
  courseUnitId: true,
  courseUnit: { select: courseUnitSummarySelect },
  pointValue: true,
  completionThreshold: true,
  dueAt: true,
  assignmentRepoName: true,
  distributedAt: true,
  courseId: true,
  // All four student-facing. The template document is what Accept sends them to a copy of, the
  // hand-in methods are which forms their screen draws, the accepted types are what the upload
  // control offers and refuses, and the instructions are what the assignment says about turning
  // it in.
  templateDriveUrl: true,
  studentMayMarkDone: true,
  handInMethods: true,
  acceptedFileTypes: true,
  submissionInstructions: true,
  // The two reference documents a non-repository assignment may name; see the form.
  exemplarDocUrl: true,
  answerKeyDocUrl: true,
  /*
    Which teams hand this in, or null for work each student does alone.

    Student-facing as well as read by the form: a student's own page has to say that this is
    handed in with their team and who is on it, and the assignment is what says whether that
    question applies at all.
  */
  teamSetId: true,
  teamSet: { select: { id: true, name: true } },
} as const;

/**
 * What a student sees of the work itself, wherever the row holding it is.
 *
 * Selected twice — once on the student's own row and once through `teamSubmission` — and then
 * flattened, so the panel is handed one shape whether the work is theirs alone or their team's.
 * One definition rather than two, because the failure otherwise is a member of a team seeing less
 * of their own grade than the member who happens to hold the row: no round-by-round feedback, no
 * link to the work, and nothing on the screen to say why.
 */
const studentWorkSelect = {
  repoUrl: true,
  prUrl: true,
  /*
    What the student attached, oldest first. A student should be able to see everything they
    handed in, which is also how they notice they sent the wrong file.

    `uploadPath` is deliberately absent: a download is a signed URL minted per request by
    `submissions.uploadUrl`, and sending the path to a browser would suggest another route to the
    bytes. There is not one — the bucket is private and carries no policies.
  */
  artifacts: {
    orderBy: { createdAt: "asc" as const },
    select: {
      id: true,
      kind: true,
      url: true,
      uploadFilename: true,
      uploadSizeBytes: true,
      createdAt: true,
    },
  },
  headSha: true,
  gradedHeadSha: true,
  /*
    Earlier rounds of feedback, oldest first. A student who resubmits gets a second report
    describing different work rather than an edit of the first, and reading them in order is what
    shows what changed. Collapsed in the interface, and gone only when an instructor deletes one.

    Read through the team's row for a member who does not hold it. Drafts hang off the row holding
    the work, so without this every member but one would see a single undifferentiated block of
    feedback instead of the record — silently, since the block is real and says nothing about
    being incomplete.
  */
  gradingDrafts: {
    where: { status: "APPROVED" as const },
    orderBy: { approvedAt: "asc" as const },
    select: {
      id: true,
      approvedAt: true,
      headSha: true,
      // Both columns, because what the student is owed is the instructor's revision where one
      // exists. They are collapsed below and never leave this procedure separately.
      summaryMarkdown: true,
      editedSummaryMarkdown: true,
      sections: {
        // Stable, so a section the assignment no longer declares — which `inDeclaredOrder` sorts
        // to the end — sits in the same place on every read.
        orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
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
  },
  /*
    Whether an instructor has this open and is writing feedback about it, which is what decides
    whether the student may still replace what they handed in.

    **A count rather than the draft, and a count of exactly the states `assertCanHandIn` refuses
    on**, so the form the screen offers and the mutation behind it cannot disagree about whether
    handing in again is allowed. A student shown an Update box that is then refused has been told
    to do something the server will not accept.

    One number and no statuses. Which state a grading draft is in is not a student's business —
    `STUDENT_STATUS_META` collapses the queue for the same reason — and "somebody is looking at
    this" is the only fact the screen needs.
  */
  _count: {
    select: {
      gradingDrafts: {
        where: {
          approvedAt: null,
          status: { in: ["GENERATING" as const, "READY" as const, "NEEDS_MANUAL_REVIEW" as const] },
        },
      },
    },
  },
} satisfies Prisma.SubmissionSelect;

/** What one reader is owed about one thread they have not finished reading. */
type UnreadSummary = {
  /** How many messages on it are news to them. */
  unreadCount: number;
  /** The newest message on it, whoever wrote it and whether or not it stands. */
  lastCommentId: string;
  /** The newest of the messages that are news, or null when none of them is. */
  newestUnread: { excerpt: string; createdAt: Date } | null;
};

/**
 * What is unread on each of these threads, for one reader.
 *
 * **A separate query, because a select cannot express it.** A `_count` can say how many comments a
 * thread holds, but not how many arrived after *this reader's receipt for this thread* — the cutoff
 * differs on every row. So both are read for the page at once and folded with the same
 * `unreadCount` the thread badges with. The ids must already be resolved through
 * `threadSubmissionId`.
 *
 * **Two different messages leave this, and they answer two different questions.** `lastCommentId` is
 * the newest message on the thread whoever wrote it, because `markRead` names a message rather than
 * sending a clock and a receipt advanced to the newest one leaves nothing behind; advancing past a
 * withdrawn message, or past your own, changes no answer `isUnread` gives. `newestUnread` is the
 * newest message that is *news*, because that is the one a screen quotes and dates — a fellow who
 * marked a conversation unread and then wrote in it would otherwise be shown their own words as the
 * thing waiting to be read.
 *
 * No names, and no body past the first line or so: `commentExcerpt` runs here, so a page of fifty
 * rows carries fifty short strings rather than fifty conversations.
 */
async function summarizeUnread(
  db: Db,
  params: { threadIds: readonly string[]; readerId: string },
): Promise<Map<string, UnreadSummary>> {
  if (params.threadIds.length === 0) return new Map();

  const ids = [...new Set(params.threadIds)];

  const [comments, receipts] = await Promise.all([
    db.submissionComment.findMany({
      where: { submissionId: { in: ids } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        submissionId: true,
        authorId: true,
        authorRole: true,
        body: true,
        createdAt: true,
        deletedAt: true,
      },
    }),
    db.submissionCommentRead.findMany({
      where: { submissionId: { in: ids }, profileId: params.readerId },
      select: { submissionId: true, lastReadAt: true },
    }),
  ]);

  const lastReadOf = new Map(receipts.map((receipt) => [receipt.submissionId, receipt.lastReadAt]));
  const byThread = new Map<string, (ThreadComment & { id: string; body: string })[]>();

  for (const comment of comments) {
    const existing = byThread.get(comment.submissionId);
    if (existing) existing.push(comment);
    else byThread.set(comment.submissionId, [comment]);
  }

  const summaries = new Map<string, UnreadSummary>();

  for (const [threadId, thread] of byThread) {
    const reader = { id: params.readerId, lastReadAt: lastReadOf.get(threadId) ?? null };
    // Oldest first out of the query, so the newest of either kind is the last one found.
    const newest = thread[thread.length - 1];
    const newestUnread = thread.filter((comment) => isUnread(comment, reader)).at(-1);

    summaries.set(threadId, {
      unreadCount: unreadCount(thread, reader),
      lastCommentId: newest.id,
      newestUnread: newestUnread
        ? { excerpt: commentExcerpt(newestUnread.body), createdAt: newestUnread.createdAt }
        : null,
    });
  }

  return summaries;
}

/** Refuses a draft that would not grade correctly, naming the fields. */
function refuseOnErrors(findings: ValidationFinding[]): void {
  if (!hasErrors(findings)) return;
  const errors = findings.filter((finding) => finding.severity === "error");
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      `This assignment cannot be saved as it stands:\n` +
      errors.map((finding) => `  ${finding.path}: ${finding.message}`).join("\n"),
    cause: findings,
  });
}

/**
 * The template commit an assignment's instructions are read at, decided when it is saved.
 *
 * Every fellow on an assignment is graded against the same instructions, so the commit moves
 * only when the instructor moves it. A commit the draft names that the stored assignment does
 * not hold is the instructor's choice, made with "Update to the template's latest commit". The
 * stored commit is kept while the template and the path are unchanged. Otherwise the template or
 * the path is new, and the template's latest commit is read and recorded.
 *
 * Null when there is no instructions file, and where the GitHub App is not configured, because
 * then nothing can be read to record.
 */
async function instructionsCommitFor(
  spec: NonNullable<Awaited<ReturnType<typeof validateAssignmentDraft>>["spec"]>,
  existing: {
    templateRepo: string | null;
    instructionsPath: string | null;
    instructionsCommitSha: string | null;
  } | null,
): Promise<string | null> {
  if (spec.kind !== "REPO" || spec.instructionsPath === null) return null;

  if (existing === null) {
    // A new assignment that names a commit is a copy, which keeps its original's commit.
    if (spec.instructionsCommitSha !== null) return spec.instructionsCommitSha;
  } else if (
    existing.templateRepo === spec.templateRepo &&
    existing.instructionsPath === spec.instructionsPath
  ) {
    // The same file of the same template: the commit the draft names, which differs from the
    // stored one only when the instructor chose to update it, or else the stored one.
    const kept = spec.instructionsCommitSha ?? existing.instructionsCommitSha;
    if (kept !== null) return kept;
  }
  // Otherwise the template or the path is new, and a commit the draft still names belongs to
  // the earlier one, so the latest commit is read.

  if (!isGithubAppConfigured()) return null;
  try {
    return (await readTemplateFiles(spec.templateRepo)).commitSha;
  } catch (err) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `The template could not be read to record which commit the instructions are read at. ` +
        (err instanceof Error ? err.message : String(err)),
    });
  }
}

/** The columns an authored assignment writes. Shared so create and update cannot drift. */
function writableFields(
  spec: NonNullable<Awaited<ReturnType<typeof validateAssignmentDraft>>["spec"]>,
  pointValue: number,
) {
  return {
    kind: spec.kind,
    title: spec.title,
    courseUnitId: spec.courseUnitId,
    pointValue,
    completionThreshold: spec.completionThreshold,
    dueAt: spec.dueAt,
    templateRepo: spec.templateRepo,
    answerKeyRepo: spec.answerKeyRepo,
    answerKeyDir: spec.answerKeyDir,
    assignmentRepoName: spec.assignmentRepoName,
    githubOrg: spec.githubOrg,
    templateRef: spec.templateRef,
    runnerPreset: spec.runnerPreset,
    runnerConfig: (spec.runnerConfig ?? null) as never,
    // Both null on a REPO assignment and both spelled out anyway. Every field of the spec
    // appears here, because a key left out of this object is not a compile error — it is a
    // column that silently keeps its old value on update and its default on create, which
    // for `templateDriveUrl` would be a Google Drive assignment with nothing to distribute.
    templateDriveUrl: spec.templateDriveUrl,
    exemplarDocUrl: spec.exemplarDocUrl,
    answerKeyDocUrl: spec.answerKeyDocUrl,
    studentMayMarkDone: spec.studentMayMarkDone,
    handInMethods: spec.handInMethods,
    acceptedFileTypes: spec.acceptedFileTypes,
    submissionInstructions: spec.submissionInstructions,
    teamSetId: spec.teamSetId,
    rubricId: spec.rubricId,
    scoredSections: spec.sections as never,
    instructionsPath: spec.instructionsPath,
    gradedPaths: spec.gradedPaths,
    gradesCreatedFiles: spec.gradesCreatedFiles,
  };
}

export const assignmentsRouter = createTRPCRouter({
  /**
   * One assignment and the course it belongs to.
   *
   * Exists for the places that hold an assignment id and nothing else — the breadcrumb
   * over the grading queue is the first — where fetching every assignment in the course
   * to find one would be the wrong shape.
   */
  get: profileProcedure
    .input(z.object({ assignmentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const assignment = await ctx.db.assignment.findUnique({
        where: { id: input.assignmentId },
        select: {
          ...assignmentFields,
          course: { select: courseHeaderSelect },
        },
      });

      if (!assignment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Assignment not found." });
      }

      await assertCourseMember(ctx, assignment.courseId);
      return assignment;
    }),

  /**
   * Every assignment the caller can see, across every course they are in. The dashboard's
   * only read.
   *
   * **The one read in this application with no course in its input**, which is the whole point:
   * "what is due" is a question that spans cohorts, and answering it a course at a time is what
   * the course pages already do. Compare `submissions.triage`, which refuses to work across
   * courses for the opposite reason — an instructor's "what do I do next" depends on which cohort
   * they are teaching this hour, where a student's does not.
   *
   * **The select is deliberately much narrower than `listForCourse`'s.** No `feedbackMarkdown` and
   * no grading drafts: the dashboard draws a score and a link, and shipping every course's full
   * feedback text to render a list of links would make this the most expensive page in the
   * application. Following the link is what loads the report.
   *
   * The scoping — published work, a cohort that is still running, an active enrollment — is
   * `distributedToStudent` in `lib/assignments/scope.ts`, which the calendar feed calls too, so a
   * deadline this dashboard shows and a deadline a student's calendar shows cannot come to differ.
   * The reasoning for each of its three conditions lives there.
   */
  listMine: profileProcedure.query(async ({ ctx }) => {
    const assignments = await ctx.db.assignment.findMany({
      // Published work, in a cohort still running, that the caller is actively enrolled in. Shared
      // with the calendar feed rather than written out here, because a deadline the dashboard shows
      // and a deadline a student's calendar shows have to be the same deadline.
      where: distributedToStudent(ctx.profile.id),
      select: {
        id: true,
        title: true,
        kind: true,
        // What the row's icon says the student hands in, which for a self-directed assignment
        // the kind alone cannot answer.
        handInMethods: true,
        dueAt: true,
        pointValue: true,
        courseUnit: { select: courseUnitSummarySelect },
        course: { select: { id: true, name: true } },
        submissions: {
          // Scoped to the caller, which is the only thing preventing one student from reading
          // another's work — Prisma bypasses row level security.
          where: { studentId: ctx.profile.id },
          select: {
            id: true,
            status: true,
            finalScore: true,
            finalScorePossible: true,
            isComplete: true,
            gradedAt: true,
            feedbackReviewedAt: true,
            // A deadline agreed with this fellow, which replaces the assignment's own below.
            extendedDueAt: true,
            // Which row the conversation hangs off, for a team's work. Read but not returned:
            // it is resolved into `unreadComments.threadId` below and has no other reader here.
            teamSubmissionId: true,
          },
        },
      },
      /*
        The soonest deadline first, and work with no deadline at the foot rather than at the
        head. `dashboardSections` sorts each of its lists anyway; this makes the payload itself
        readable and keeps the two orderings from disagreeing about where a null belongs.

        The assignment's own deadline, which is not always the one returned below — a fellow with an
        extension may come back a place out of order here. That costs nothing, because the screen
        sorts what it draws by the date it was given.
      */
      orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { title: "asc" }],
    });

    /*
      Unread comments, for the dashboard's list of replies a student has not read. One query for
      every course at once rather than one per row, and resolved through the mirror so every
      member of a team is told about their team's conversation.

      The same call `listForCourse` makes. It is the one thing on this screen a student cannot
      learn anywhere else without opening each assignment in turn, which is the whole reason the
      dashboard asks for it.
    */
    const unread = await summarizeUnread(ctx.db, {
      threadIds: assignments.flatMap((assignment) =>
        assignment.submissions.map((submission) => threadSubmissionId(submission)),
      ),
      readerId: ctx.profile.id,
    });

    /*
      Flattened from a list of at most one to one row or null.

      The relation is scoped to the caller, so `submissions` can only ever hold their own
      submission or nothing, and every call site would otherwise unwrap a single-element array
      for no reason. `listForCourse` leaves it as an array because its consumers were written
      against that shape; a new read has no such history to keep.
    */
    return assignments.map(({ submissions, ...assignment }) => {
      const own = submissions[0] ?? null;

      /*
        **Two dates, because two questions are asked of them.** `dueAt` is the assignment's own —
        the deadline the class was given — and it is what `lateness` measures a hand-in against, so
        that work which arrived after it and before an agreed extension can read as extended rather
        than as on time. `effectiveDueAt` is the deadline *this fellow* is working to, which is what
        every screen shows them and what decides when they are overdue.

        Substituting one for the other under a single name lost the first question's answer: an
        extension would have made a fellow's late hand-in read as though they had never missed
        anything.
      */
      const effective = effectiveDueAt({ dueAt: assignment.dueAt, submission: own });

      if (!own) return { ...assignment, effectiveDueAt: effective, submission: null };

      /*
        The mirror column comes off the payload here and goes no further: it is an id for a row the
        student does not own, and the one question it answers — which row the conversation hangs
        off — is answered below and sent as `threadId`.
      */
      const { teamSubmissionId, ...submission } = own;
      const threadId = threadSubmissionId({ id: submission.id, teamSubmissionId });
      const thread = unread.get(threadId);

      return {
        ...assignment,
        effectiveDueAt: effective,
        submission: {
          ...submission,
          /*
            Null when there is nothing to tell them, so the screen asks one question rather than
            comparing a count against zero. What it carries when there is something is what the row
            draws — the newest message waiting and when it was written — and what clearing it needs:
            the thread the conversation hangs off, and the message to be read as far as.

            No count. The row quotes the message instead, which is the more useful line and the one
            that does not need a number beside it to be read.
          */
          unreadComments: thread?.newestUnread
            ? {
                threadId,
                upTo: thread.lastCommentId,
                excerpt: thread.newestUnread.excerpt,
                lastCommentAt: thread.newestUnread.createdAt,
              }
            : null,
        },
      };
    });
  }),

  /**
   * Assignments for one course, with the caller's own submission attached.
   *
   * Access is restricted to people connected to the course: an enrolled student
   * or a listed instructor. Without that check any signed-in user could read any
   * course's assignments by guessing an id, because Prisma is not restricted by
   * row level security.
   */
  listForCourse: profileProcedure
    .input(z.object({ courseId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const membership = await assertCourseMember(ctx, input.courseId);

      /*
        An unpublished assignment is invisible to a student and visible to an instructor.

        `distributedAt` already meant this and was read by nothing. It is what makes
        authoring safe: an assignment can be built over several sittings, and a section
        mapping corrected, without a student seeing a half-finished one or accepting an
        assignment whose answer keys are still wrong.

        Read off the membership that was just fetched rather than asked again — which is also
        what stops this from being a second implementation of the question
        `modules.listForCourse` asks. It was one, and the two would have had to be changed
        together with nothing to say so.
      */
      const teaches = membership.as !== "student";

      const assignments = await ctx.db.assignment.findMany({
        where: {
          courseId: input.courseId,
          ...(teaches ? {} : { distributedAt: { not: null } }),
        },
        select: {
          ...assignmentFields,
          // For the order and headings of a round's sections, and removed before the response.
          scoredSections: true,
          submissions: {
            // Scoped to the caller so a student never sees another student's
            // submission through this procedure.
            where: { studentId: ctx.profile.id },
            select: {
              id: true,
              /*
                The columns that are this student's own, whether or not a team did the work.
                Status, when the work was handed in and whether that was late are all copied onto
                every member's row, so they are read here rather than through the relation; the
                grade is copied for the same reason.
              */
              status: true,
              submittedAt: true,
              /*
                A deadline agreed with this fellow. It replaces the assignment's own in `dueAt`
                below, and travels on its own as well, because the date alone cannot say that it
                was agreed — which is the whole of what the panel tells them about it.
              */
              extendedDueAt: true,
              // The grade, read straight from the submission. Approving is what makes these
              // non-null, and this page shows them from that moment — there is no separate
              // publish step for a student to wait on.
              finalScore: true,
              finalScorePossible: true,
              isComplete: true,
              feedbackMarkdown: true,
              gradedAt: true,
              // Read against `gradedAt` rather than for null — see `feedbackIsUnread`. Both
              // columns travel because the panel decides whether to offer the button, and the
              // question needs the pair. **Never copied between a team's rows**, which is what
              // keeps a read receipt each member's own answer.
              feedbackReviewedAt: true,
              /*
                Which member handed in the version now standing. The team itself is resolved from
                membership below rather than from this row, because a fellow belongs to their team
                before anybody has handed anything in.
              */
              handedInBy: { select: { id: true, displayName: true } },
              teamSubmissionId: true,
              // The work, on this row when the student did it alone.
              ...studentWorkSelect,
              // And on their team's row when they did not. Flattened below, so the panel never
              // has to know which of the two it is looking at.
              teamSubmission: { select: studentWorkSelect },
            },
          },
        },
        /*
          Module order, then **due date**, then title.

          The order a student meets the work in, which is what this list is. Within a module,
          the sequence that means something is when things are due — alphabetical put "Arrays"
          before "Loops" regardless of which was set first, which is an ordering of the titles
          rather than of the course.

          `nulls: 'last'` is explicit rather than left to the database's default, because it is
          a decision: an assignment with no due date is not earlier or later than every date, it
          is outside the ordering, so it sits at the foot of its module. Title stays as the
          tie-break for work due the same day. (`assignmentRepoName` was the tie-break once and
          only REPO assignments have one, so a course mixing kinds sorted the rest arbitrarily.)
        */
        orderBy: [
          { courseUnit: { position: "asc" } },
          { dueAt: { sort: "asc", nulls: "last" } },
          { title: "asc" },
        ],
      });

      /*
        Collapsed to the effective values before leaving the server.

        An instructor's edit is what was posted to the pull request and what the gradebook
        recorded, so it is the only version a student may be shown. Reading the model's
        raw output straight out of the column — which this procedure did — showed them
        text their instructor had already corrected.

        Done here rather than in the interface, and by the same `effectiveSection` the
        approval path uses to build the comment, so the two cannot disagree about which
        version won. It also means the model's unedited output never travels to a
        student's browser at all: it is instructor-facing evidence, and there is no
        student-facing question it answers.
      */
      /*
        The caller's own team in each of this course's team sets.

        **Read from membership rather than from a submission**, which is the whole point: a fellow
        belongs to their team from the moment they are put on it, and on self-directed team work
        there is no Accept — so no row exists until somebody hands something in, and the panel used
        to be unable to say who a fellow was working with for the whole time they were working.

        **This is the first read in this application that shows one student anything about
        another**, so what travels is deliberately narrow: a display name and an id, for the members
        of the caller's *own* team in the sets this course's assignments name. Not their email, not
        their GitHub handle, not their scores, not their read receipts, and nobody on any other
        team. `personSelect` carries the first two and is deliberately not reused here.

        Resolved from the caller's own membership rather than from anything they could pass in, so
        there is no id to substitute. The members listed are the active ones, as every other read of
        a cohort is — somebody who has left is no longer on the team — while the caller's own
        membership is not filtered that way, so a fellow who has left the program still sees who
        they worked with when they read back their own record.

        One query for the page rather than one per assignment, and skipped entirely for a course
        with no team work at all.
      */
      const teamSetIds = [
        ...new Set(assignments.flatMap((row) => (row.teamSetId ? [row.teamSetId] : []))),
      ];

      const memberships =
        teamSetIds.length === 0
          ? []
          : await ctx.db.teamMembership.findMany({
              where: {
                teamSetId: { in: teamSetIds },
                enrollment: { studentId: ctx.profile.id },
              },
              select: {
                teamSetId: true,
                team: {
                  select: {
                    id: true,
                    name: true,
                    teamSet: { select: { name: true } },
                    memberships: {
                      where: { enrollment: { status: "ACTIVE" } },
                      select: {
                        enrollment: {
                          select: { student: { select: { id: true, displayName: true } } },
                        },
                      },
                    },
                  },
                },
              },
            });

      const teamBySet = new Map(
        memberships.map((membership) => [
          membership.teamSetId,
          {
            id: membership.team.id,
            name: membership.team.name,
            setName: membership.team.teamSet.name,
            members: membership.team.memberships.map((member) => member.enrollment.student),
          },
        ]),
      );

      /*
        Unread comments, for the badge on the panel's Comments tab. One query for the page rather
        than one per row, and resolved through the mirror so a team's members all see the count.
      */
      const unreadComments = await summarizeUnread(ctx.db, {
        threadIds: assignments.flatMap((assignment) =>
          assignment.submissions.map((submission) => threadSubmissionId(submission)),
        ),
        readerId: ctx.profile.id,
      });

      return assignments.map(({ scoredSections, ...assignment }) => ({
        ...assignment,
        /*
          The deadline the caller is working to, beside the assignment's own — the same pair
          `listMine` returns, through the same function, so the course page and the dashboard cannot
          show one fellow two different dates for one assignment.

          Instructors reading this procedure have no submission of their own, so the two are equal
          for them: the deadline they authored.
        */
        effectiveDueAt: effectiveDueAt({
          dueAt: assignment.dueAt,
          submission: assignment.submissions[0],
        }),
        /*
          The team the caller hands this in with, or null on work they do alone — and null too for a
          fellow on none of the set's teams, which is a real state an instructor has to fix rather
          than one to invent a team of one for.

          On the assignment rather than on the submission, because it is true of the caller and this
          assignment whether or not anything has happened to the work yet.
        */
        team: assignment.teamSetId ? (teamBySet.get(assignment.teamSetId) ?? null) : null,
        submissions: assignment.submissions.map((submission) => {
          const { _count, teamSubmission, gradingDrafts, ...own } = submission;

          /*
            Where the work is: this row when the student did it alone, their team's row when they
            did not. Resolved once, here, so nothing downstream branches on it — the panel asks
            for a link and gets one, and a member who does not hold the row sees exactly what the
            member who does sees.
          */
          const work = teamSubmission ?? {
            repoUrl: own.repoUrl,
            prUrl: own.prUrl,
            artifacts: own.artifacts,
            headSha: own.headSha,
            gradedHeadSha: own.gradedHeadSha,
            gradingDrafts,
            _count,
          };

          return {
            ...own,
            repoUrl: work.repoUrl,
            prUrl: work.prUrl,
            artifacts: work.artifacts,
            headSha: work.headSha,
            gradedHeadSha: work.gradedHeadSha,
            /*
              Flattened to the question it answers, so the browser never has to know it was a
              filtered count — the same reason `activeDraft` is flattened off its relation in the
              submissions router. It also means the number itself does not travel: how many drafts
              an instructor has open is not something a student's screen should be able to render.
            */
            instructorHasStarted: work._count.gradingDrafts > 0,
            // The panel seeds its badge from this before the Comments tab has been opened.
            unreadCommentCount: unreadComments.get(threadSubmissionId(own))?.unreadCount ?? 0,
            gradingDrafts: work.gradingDrafts.map((draft) => ({
              id: draft.id,
              approvedAt: draft.approvedAt,
              headSha: draft.headSha,
              /** The summary the student reads first, or null on a round written before rounds had one. */
              summaryMarkdown: draft.editedSummaryMarkdown ?? draft.summaryMarkdown,
              /*
                In the order the assignment declares them. Rows carry no order of their own, and
                editing a section rewrites its row, which moves it to wherever Postgres puts it.

                A heading is the section's own, with the declaration's by key for a round stored
                before sections carried theirs: the fallback approval uses, so this page groups a
                round as its comment does.
              */
              sections: inDeclaredOrder(
                scoredSections,
                draft.sections.map(effectiveSection).map((section) => ({
                  ...section,
                  heading:
                    section.heading ??
                    declaredUnits(scoredSections).find((unit) => unit.key === section.sectionKey)
                      ?.heading ??
                    null,
                })),
              ),
            })),
          };
        }),
      }));
    }),

  /**
   * Accepts an assignment.
   *
   * Authorize, load, dispatch on kind. **What accepting *is* depends on the kind**, and the two
   * kinds that have one are `lib/assignments/accept.ts` — one of them talks to GitHub five times
   * and this is not the layer that should read as though it does.
   */
  accept: studentProcedure
    .input(z.object({ assignmentId: z.string().uuid() }))
    .mutation(async ({ ctx, input }): Promise<Accepted> => {
      const student = ctx.profile;

      /*
        Deliberately a plain read rather than one of the `teachable*` loaders. This is the
        student path: the caller is not an instructor of this course and must not be asked to
        be. `assertActiveStudent` below is the check that belongs here, and it is a different
        question with a different answer.
      */
      const assignment = await ctx.db.assignment.findUnique({
        where: { id: input.assignmentId },
        select: acceptableAssignmentSelect,
      });

      if (!assignment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Assignment not found." });
      }

      // Checked here as well as in listForCourse, because a mutation must never rely on the
      // caller having gone through a particular query first. `assertActiveStudent` rather
      // than `assertCourseMember`: a removed student can still read this assignment and must
      // not be able to accept it.
      await assertActiveStudent(ctx, assignment.courseId);

      /*
        Which team this student hands in with, when the assignment is handed in by teams at all.

        Read from their own membership rather than from anything in the input, so there is no team
        id for a caller to substitute. **A fellow on no team of the set accepts as themselves** —
        the same path as individual work, with a repository named after them rather than a team.
        They may have arrived after the teams were fixed, or never been placed, and either way the
        work is theirs to do and to be graded on; a placement afterwards leaves this row alone.
      */
      const team = assignment.teamSetId
        ? await teamForStudent(ctx.db, {
            teamSetId: assignment.teamSetId,
            studentId: student.id,
          })
        : null;

      /*
        A `switch` over every kind rather than the ifs this was, so a fifth kind is a compile
        error here rather than a request that quietly falls through to the repository path.

        SELF_DIRECTED and TASK have no Accept at all, because there is nothing to hand out. The
        refusal is what a request arriving anyway is answered with — the button is not drawn for
        either, so reaching this means something else did.
      */
      switch (assignment.kind) {
        case "GOOGLE_DRIVE":
          return acceptDriveAssignment(ctx.db, { assignment, studentId: student.id, team });

        case "REPO":
          /*
            `actingAdmin` is the admin looking through a test student, and null for a real student's
            accept. Only an admin's view of a test student can reach this line, because every other
            view is read-only and `protectedProcedure` refuses its mutations. It is what gets push access to a test student's repository, since the handle the
            repository is named after belongs to no GitHub account. See the test-student branch in
            `lib/assignments/accept.ts` for why that account is invited and the student's is not.
          */
          return acceptRepoAssignment(ctx.db, {
            assignment,
            student,
            actingAdmin: ctx.viewingAs?.viewer ?? null,
            team,
          });

        case "SELF_DIRECTED":
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "This assignment is not accepted — there is nothing to hand out. Make your work, " +
              "then hand it in when you are ready.",
          });

        case "TASK":
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "This assignment is not accepted — there is nothing to hand out and nothing to " +
              "hand in. Do the task, then mark it done.",
          });
      }
    }),
  // =====================================================================================
  // Authoring
  //
  // All of these teach-gate on the course rather than merely requiring the INSTRUCTOR
  // role, and all of them write through `validateAssignmentDraft`, which is the same
  // function the form calls as fields change. The interface warns; these refuse.
  // =====================================================================================

  /**
   * Everything the authoring form needs to open, in one request.
   *
   * The module list, the rubrics, and the organization its siblings use. Bundled rather than
   * fetched separately because the form cannot render its first question without the module
   * list, and a form that appears one field at a time as three requests land reads as broken.
   */
  authoringContext: courseProcedure.query(async ({ ctx, input }) => {
    const [course, courseUnits, rubrics, siblings, teamSets, activeCount] = await Promise.all([
      ctx.db.course.findUnique({
        where: { id: input.courseId },
        // `slug` so the form can show the exact repository name a student will get, built by the
        // same function `accept` calls rather than described in words that drift from it.
        select: {
          id: true,
          name: true,
          slug: true,
          programId: true,
          program: { select: { term: true, discipline: true } },
        },
      }),
      // The course's own units, which are the only ones an assignment may be filed under.
      // Empty is a real state and the form has to say so rather than offering an empty select:
      // a course with no units cannot hold an assignment yet.
      ctx.db.courseUnit.findMany({
        where: { courseId: input.courseId },
        orderBy: [{ position: "asc" }, { name: "asc" }],
        select: courseUnitSummarySelect,
      }),
      ctx.db.rubric.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
      ctx.db.assignment.findMany({
        where: { courseId: input.courseId, kind: "REPO" },
        select: { githubOrg: true, answerKeyRepo: true },
        take: 50,
      }),
      /*
        The course's team sets, for the choice of whether this is team work.

        With how many teams each holds and how many fellows are on none of them, because the
        second number is what an instructor needs before publishing: a fellow on no team of the
        set an assignment is handed in by has no work to accept at all, and the form is the last
        place that can say so before students see it.
      */
      ctx.db.teamSet.findMany({
        where: { courseId: input.courseId },
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          _count: { select: { teams: true } },
          teams: {
            select: {
              _count: {
                select: { memberships: { where: { enrollment: { status: "ACTIVE" } } } },
              },
            },
          },
        },
      }),
      // The program's roster, reached through the course. A team set divides the fellows of a
      // program, so the count the form offers is of the roster.
      ctx.db.enrollment.count({
        where: { program: { courses: { some: { id: input.courseId } } }, status: "ACTIVE" },
      }),
    ]);

    if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found." });

    // The taxonomy of the course's program's discipline, as groups holding skills: what a
    // section's "Skill Assessed" offers. After the course read, because the discipline is on it.
    const skillGroups = await ctx.db.skillGroup.findMany({
      where: { taxonomy: { discipline: course.program.discipline } },
      orderBy: { position: "asc" },
      select: {
        id: true,
        name: true,
        skills: {
          where: { parentSkillId: null },
          orderBy: { position: "asc" },
          select: {
            id: true,
            name: true,
            subSkills: { orderBy: { position: "asc" }, select: { id: true, name: true } },
          },
        },
      },
    });

    /*
        Whatever this course's other repository assignments use, for the two fields that are
        the same for nearly every assignment in a cohort: the organization students'
        repositories are created in, and the repository the reference solutions live in.

        Typing either is a way to get it subtly wrong for one assignment out of twelve, and
        both are fields where being wrong is invisible until somebody presses Accept or a
        report comes back graded without its answer keys. Offered as a default rather than
        enforced, because a cohort legitimately splits its solutions across repositories.
      */
    const commonest = (values: (string | null)[]): string | null => {
      const counts = new Map<string, number>();
      for (const value of values) {
        if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    };

    const defaultGithubOrg = commonest(siblings.map((sibling) => sibling.githubOrg));
    const defaultAnswerKeyRepo = commonest(siblings.map((sibling) => sibling.answerKeyRepo));

    return {
      course: {
        id: course.id,
        name: course.name,
        slug: course.slug,
        term: course.program.term,
        courseUnits,
      },
      rubrics,
      /** This program's taxonomy as the picker shows it: groups in order, each holding its skills. */
      skillGroups,
      defaultGithubOrg,
      defaultAnswerKeyRepo,
      teamSets: teamSets.map((set) => {
        const placed = set.teams.reduce((total, team) => total + team._count.memberships, 0);
        return {
          id: set.id,
          name: set.name,
          teamCount: set._count.teams,
          placedCount: placed,
          /** How many active fellows are on no team of this set, and would get no work. */
          unplacedCount: Math.max(0, activeCount - placed),
        };
      }),
    };
  }),

  /**
   * One assignment in the shape the authoring form edits.
   *
   * Separate from `get`, which returns what any course member may see. This returns the
   * section mapping and the GitHub configuration, which are instructor-only, and it reports
   * whether anybody has accepted — the form disables the repository name when they have,
   * rather than letting an instructor type a change the procedure will refuse.
   */
  getDraft: instructorProcedure
    .input(z.object({ assignmentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const assignment = await teachableAssignment(ctx, input.assignmentId, {
        id: true,
        courseId: true,
        kind: true,
        title: true,
        courseUnitId: true,
        pointValue: true,
        completionThreshold: true,
        dueAt: true,
        distributedAt: true,
        templateRepo: true,
        answerKeyRepo: true,
        answerKeyDir: true,
        assignmentRepoName: true,
        githubOrg: true,
        templateRef: true,
        runnerPreset: true,
        runnerConfig: true,
        templateDriveUrl: true,
        exemplarDocUrl: true,
        answerKeyDocUrl: true,
        studentMayMarkDone: true,
        handInMethods: true,
        acceptedFileTypes: true,
        submissionInstructions: true,
        teamSetId: true,
        scoredSections: true,
        rubricId: true,
        instructionsPath: true,
        instructionsCommitSha: true,
        gradedPaths: true,
        gradesCreatedFiles: true,
        _count: { select: { submissions: true } },
      });

      const { _count, ...rest } = assignment;
      const reviewed = await reviewedSubmissionsBySection(ctx.db, input.assignmentId);
      return {
        ...rest,
        submissionCount: _count.submissions,
        /**
         * For each section key, how many submissions have a review that scored it, released or waiting. The
         * form retires a section with any instead of deleting it.
         */
        reviewedSubmissionsBySection: Object.fromEntries(reviewed),
      };
    }),

  /**
   * What the form calls as fields change. No writes.
   *
   * Returns every finding rather than the first, so an instructor fixes one round of
   * problems instead of discovering them one at a time, and returns the point total the
   * sections imply so the form does not compute it a second way.
   */
  validateDraft: courseProcedure
    .input(
      z.object({
        assignmentId: z.string().uuid().optional(),
        draft: z.unknown(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { findings, pointValue } = await validateAssignmentDraft(ctx.db, input);
      return { findings, pointValue, canSave: !hasErrors(findings) };
    }),

  /**
   * One directory of an assignment's answer-key repository, so the form can walk it.
   *
   * The repository is named by the request rather than read from configuration, which is the
   * whole of Phase 2 in one line: the assignment says where its reference solutions are, and
   * the form lists whatever is there rather than assuming a layout.
   *
   * `dir` is empty for the repository root. `entries` is null when the directory does not
   * exist, which is a real answer while a path is being typed and not an error.
   */
  browseAnswerKeys: courseProcedure
    .input(
      z.object({
        answerKeyRepo: z.string().min(3),
        dir: z.string().default(""),
      }),
    )
    .query(async ({ input }) => {
      return { entries: await listAnswerKeyEntries(input.answerKeyRepo, input.dir) };
    }),

  /**
   * What a directory resolves to: the reference files grading will read, and what it skipped.
   *
   * Recursive, because answer keys nest — `swe-1-3-node-modules` keeps two of its three under
   * `madlib-challenge/`. Read-only, and shown rather than chosen from: an instructor names the
   * folder and this says what naming it means, which is the same list `loadGradingAssets`
   * builds at grading time from the same function.
   */
  answerKeyPreview: courseProcedure
    .input(
      z.object({
        answerKeyRepo: z.string().min(3),
        dir: z.string().default(""),
      }),
    )
    .query(async ({ input }) => {
      const set = await listAnswerKeys(input.answerKeyRepo, input.dir);
      return { ...set, limit: MAX_ANSWER_KEYS };
    }),

  /**
   * The answer key folder a template's name points at, so the form can fill it in.
   *
   * `dir` is null when no folder matches, which is an ordinary answer: the form then leaves the
   * listing at the repository root for the instructor to walk. Both references are normalized
   * here, so a pasted URL works the same as a typed `owner/repo`.
   */
  findAnswerKeyDir: courseProcedure
    .input(z.object({ answerKeyRepo: z.string().min(3), templateRepo: z.string().min(3) }))
    .query(async ({ input }) => {
      const answerKeyRepo = normalizeRepoRef(input.answerKeyRepo);
      const templateName = repoNameFromRef(input.templateRepo);
      if (!answerKeyRepo || !templateName) return { dir: null };
      return { dir: await findAnswerKeyDir(answerKeyRepo, templateName) };
    }),

  /**
   * What the template repository says about how it runs, so the form does not ask.
   *
   * Called once a template has been named. Returns the reason as well as the preset, because
   * an inference an instructor cannot check is one they have to trust blindly.
   *
   * The reference is normalized here rather than trusted, so a pasted URL works the same as
   * a typed `owner/repo` — the field the form sends holds whichever the instructor produced.
   */
  inferFromTemplate: courseProcedure
    .input(z.object({ templateRepo: z.string().min(3) }))
    .query(async ({ input }) => {
      const fullName = normalizeRepoRef(input.templateRepo);
      return fullName ? detectRunnerPreset(fullName) : NOT_A_REPOSITORY;
    }),

  /**
   * The template's files, for the form's "Files graded" list and its instructions file, with the
   * commit they were listed at. Read at the default branch's latest commit.
   */
  templateFiles: courseProcedure
    .input(z.object({ templateRepo: z.string().min(3) }))
    .query(async ({ input }) => {
      const fullName = normalizeRepoRef(input.templateRepo);
      if (!fullName) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "That is not a GitHub repository, so its files cannot be listed.",
        });
      }
      if (!isGithubAppConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "The GitHub App is not configured here, so the template cannot be read.",
        });
      }
      try {
        return await readTemplateFiles(fullName);
      } catch (err) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  /**
   * The tests the template's suite declares, for the section editor's picker. Read from the
   * repository at the assignment's ref, so a test added to the template appears once the
   * template changes; cached by the browser for as long as the form is open.
   */
  templateTests: courseProcedure
    .input(z.object({ templateRepo: z.string().min(3), templateRef: z.string().nullable() }))
    .query(async ({ input }) => {
      const fullName = normalizeRepoRef(input.templateRepo);
      if (!fullName) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "That is not a GitHub repository, so its tests cannot be read.",
        });
      }
      if (!isGithubAppConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "The GitHub App is not configured here, so the template cannot be read.",
        });
      }
      try {
        return await readTemplateTests({ templateRepo: fullName, templateRef: input.templateRef });
      } catch (err) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  /**
   * Suggested skills for each section, from the model, for the instructor to confirm.
   *
   * The model reads the template's instructions, tests and starter code, or the rubric for an
   * assignment with no repository, so it tags what each section asks for and not only its name.
   *
   * The taxonomy is the course's program's discipline's, the same list the picker offers, so a
   * suggestion is always something the picker can hold. Returned as suggestions with a reason
   * each; nothing is written.
   */
  suggestSkills: courseProcedure
    .input(
      z.object({
        title: z.string(),
        sections: z
          .array(
            z.object({
              key: z.string().min(1),
              label: z.string().min(1),
              heading: z.string().optional(),
              text: z.string().max(4000).optional(),
            }),
          )
          .min(1)
          .max(60),
        /** Where the assignment's material is read from, or null when the form names neither. */
        source: z
          .discriminatedUnion("kind", [
            z.object({
              kind: z.literal("template"),
              templateRepo: z.string().min(3),
              instructionsPath: z.string().nullable(),
            }),
            z.object({ kind: z.literal("rubric"), rubricId: z.string().uuid() }),
          ])
          .nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const skills = await skillChoicesFor(ctx.db, input.courseId);
      /*
        The material is read first, and a failure to read it is a note, not an error: the
        suggestion still runs on the labels, and the instructor is told it was made with less
        than it could have been. The files share one size limit in the order they matter, so a
        large template loses its starter code before its tests and its tests before its
        instructions.
      */
      const notes: string[] = [];
      let material: SkillMaterial | null = null;
      try {
        if (input.source?.kind === "rubric") {
          const rubric = await ctx.db.rubric.findUnique({
            where: { id: input.source.rubricId },
            select: { currentVersion: { select: { rubricMarkdown: true } } },
          });
          if (rubric?.currentVersion) {
            material = { kind: "rubric", text: rubric.currentVersion.rubricMarkdown };
          }
        } else if (input.source?.kind === "template") {
          const fullName = normalizeRepoRef(input.source.templateRepo);
          if (!fullName) throw new Error("the template is not a GitHub repository");
          if (!isGithubAppConfigured()) throw new Error("the GitHub App is not configured here");
          const read = await readTemplateForSkills(fullName, input.source.instructionsPath);
          const { sent, omitted } = withinSizeLimit([
            ...read.documents,
            ...read.tests,
            ...read.sources,
          ]);
          const kept = (files: { path: string; content: string }[]) =>
            files.filter((file) => sent.includes(file));
          material = {
            kind: "template",
            documents: kept(read.documents),
            tests: kept(read.tests),
            sources: kept(read.sources),
          };
          for (const path of [...read.unread, ...omitted]) {
            notes.push(`${path} was not read, because it is too large or the limit was reached.`);
          }
        }
      } catch (err) {
        notes.push(
          "The assignment's files could not be read, so the suggestions were made from the " +
            `section names alone: ${err instanceof Error ? err.message : String(err)}.`,
        );
      }
      if (material === null && notes.length === 0) {
        notes.push(
          "The form names no template or rubric yet, so the suggestions were made from the " +
            "section names alone.",
        );
      }

      try {
        const suggestions = await suggestSkills({
          assignmentTitle: input.title,
          sections: input.sections,
          skills,
          material,
        });
        return { suggestions, notes };
      } catch (err) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  /**
   * A suggested structure for the assignment form's "Suggest structure" button, from the model,
   * for the instructor to adopt and edit: the sections, each with its skills and its tests, and
   * the files graded. Nothing is written.
   *
   * A repository assignment's structure is read from its template: the instructions file and
   * other Markdown files, the test files, the starter code under `src/`, and the list of every
   * file. An assignment with no repository has its sections and skills read from the text of its
   * rubric, and `gradedPaths` and `instructionsPath` are null. The existing sections are sent so that a suggestion with
   * the same label keeps that section's key and the skills it is already tagged with.
   */
  suggestSections: courseProcedure
    .input(
      z.object({
        title: z.string(),
        source: z.discriminatedUnion("kind", [
          z.object({
            kind: z.literal("template"),
            templateRepo: z.string().min(3),
            templateRef: z.string().nullable(),
            instructionsPath: z.string().nullable(),
            /** True when the model grades the sections and a test runner is chosen. */
            choosesTests: z.boolean(),
          }),
          z.object({ kind: z.literal("rubric"), rubricId: z.string().uuid() }),
        ]),
        existing: z
          .array(
            z.object({
              key: z.string().min(1),
              label: z.string(),
              skillIds: z.array(z.string().uuid()).optional(),
            }),
          )
          .max(200),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const title = input.title.trim() === "" ? "Untitled assignment" : input.title;
      const notes: string[] = [];
      const skills = await skillChoicesFor(ctx.db, input.courseId);
      try {
        if (input.source.kind === "rubric") {
          const rubric = await ctx.db.rubric.findUnique({
            where: { id: input.source.rubricId },
            select: { currentVersion: { select: { rubricMarkdown: true } } },
          });
          if (!rubric?.currentVersion) {
            throw new Error("That rubric has no saved text to read sections from.");
          }
          const suggestion = await suggestSections({
            assignmentTitle: title,
            source: { kind: "rubric", text: rubric.currentVersion.rubricMarkdown },
            skills,
          });
          const adopted = adoptSuggestion({
            suggested: suggestion.sections,
            existing: input.existing,
            tests: null,
          });
          const filled = fillTestGaps({ adopted, tests: null, placements: null });
          // No repository, so there are no files to grade and nothing to suggest for them.
          return { ...filled, gradedPaths: null, instructionsPath: null };
        }

        const read = await readTemplateForSuggestion(input.source);
        notes.push(...read.notes);
        const { documents, readableTests } = read;
        const tests = input.source.choosesTests
          ? read.testFiles.flatMap((file) => testsInFile(file.path, file.content))
          : null;
        if (documents.length === 0) {
          throw new Error(
            "The template has no instructions file or other Markdown file that could be read, " +
              "so there is nothing to suggest a structure from.",
          );
        }
        const suggestion = await suggestSections({
          assignmentTitle: title,
          source: {
            kind: "documents",
            documents,
            tests: readableTests,
            sources: read.sources,
            paths: read.paths,
          },
          skills,
        });
        const adopted = adoptSuggestion({
          suggested: suggestion.sections,
          existing: input.existing,
          tests,
        });

        /*
          Matching by name is exact and free, so the model is asked a second time only about
          what names left open: a test no section chose, which is also the only thing a section
          with no tests could be given. A failure here is a note and not an error: the sections
          and the matches made by name are still worth having.
        */
        let placements: TestPlacement[] | null = null;
        if (tests !== null && adopted.sections.length > 0) {
          const paths = new Set(readableTests.map((file) => file.path));
          const unplaced = unplacedTests(adopted.sections, tests).filter((test) =>
            paths.has(test.path),
          );
          if (unplaced.length > 0) {
            try {
              placements = await placeTestsByReading({
                assignmentTitle: title,
                documents,
                testFiles: readableTests,
                sections: adopted.sections,
                unplaced,
              });
            } catch (err) {
              notes.push(
                "The tests that names could not match were not matched by reading the test " +
                  `files: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }
        const filled = fillTestGaps({ adopted, tests, placements });
        return {
          sections: filled.sections,
          notes: [...notes, ...filled.notes],
          gradedPaths: suggestion.gradedPaths,
          instructionsPath: suggestion.instructionsPath,
        };
      } catch (err) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  /**
   * Suggested tests for the section editor's "Suggest tests" button: tests for each section that
   * has none, for the instructor to use or ignore. A section that already has tests is sent so the
   * model can see how the suite is divided, and is never given a suggestion. Nothing is written.
   *
   * Names first, because a match by name is exact and free: a section whose label names a
   * function is given the tests named after it. The model is asked only about the sections names
   * leave empty. Either way a test another section holds can be chosen again, because a test can
   * count toward more than one section on purpose. A failure to ask the model is a note and not
   * an error, since the matches by name are still worth having.
   */
  suggestTests: courseProcedure
    .input(
      z.object({
        title: z.string(),
        source: z.object({
          templateRepo: z.string().min(3),
          templateRef: z.string().nullable(),
          instructionsPath: z.string().nullable(),
        }),
        sections: z
          .array(
            z.object({
              key: z.string().min(1),
              label: z.string(),
              heading: z.string().optional(),
              tests: z.array(z.object({ suite: z.string().nullable(), name: z.string() })),
            }),
          )
          .min(1)
          .max(200),
      }),
    )
    .mutation(async ({ input }) => {
      const title = input.title.trim() === "" ? "Untitled assignment" : input.title;
      try {
        const read = await readTemplateForSuggestion(input.source);
        const notes = [...read.notes];
        const tests = read.testFiles.flatMap((file) => testsInFile(file.path, file.content));
        if (tests.length === 0) {
          throw new Error("The template declares no tests, so there are none to suggest.");
        }
        const empty = input.sections.filter((section) => section.tests.length === 0);
        const byName = testsByName(empty, tests);

        let byReading = new Map<string, TemplateTest[]>();
        const open = empty
          .filter((section) => !byName.has(section.key))
          .map((section) => section.key);
        if (open.length > 0) {
          // The model is offered only tests in files it is sent, so it never chooses a test it
          // cannot read.
          const paths = new Set(read.readableTests.map((file) => file.path));
          try {
            byReading = await chooseTestsByReading({
              assignmentTitle: title,
              documents: read.documents,
              testFiles: read.readableTests,
              sections: input.sections,
              open,
              tests: tests.filter((test) => paths.has(test.path)),
            });
          } catch (err) {
            notes.push(
              "The sections that names could not match were not matched by reading the test " +
                `files: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }

        const suggestions: { key: string; tests: { suite: string | null; name: string }[] }[] =
          [];
        for (const section of empty) {
          const label = section.label.trim() || "An unnamed section";
          const fromReading = byReading.get(section.key);
          const chosen = byName.get(section.key) ?? fromReading;
          if (!chosen) {
            notes.push(`${label}: no test was found that checks it.`);
            continue;
          }
          if (fromReading) {
            const count = fromReading.length;
            notes.push(
              `${label}: ${count === 1 ? "1 test was" : `${count} tests were`} chosen by ` +
                `reading the test files, so check ${count === 1 ? "it" : "them"}.`,
            );
          }
          // Two test files can declare a test with the same suite and name, which a section
          // stores once, so each test is kept the first time it appears.
          const seen = new Set<string>();
          const unique = chosen.filter((test) => {
            if (seen.has(testKey(test))) return false;
            seen.add(testKey(test));
            return true;
          });
          suggestions.push({
            key: section.key,
            tests: unique.map(({ suite, name }) => ({ suite, name })),
          });
        }
        return { suggestions, notes };
      } catch (err) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  /**
   * Creates an assignment, unpublished.
   *
   * `pointValue` comes from the validated spec rather than from input, so there is no
   * request that can make the gradebook column disagree with the sections beneath it.
   */
  create: courseProcedure
    .input(z.object({ draft: z.unknown() }))
    .mutation(async ({ ctx, input }) => {
      const { findings, spec, pointValue } = await validateAssignmentDraft(ctx.db, input);
      refuseOnErrors(findings);
      if (!spec || pointValue === null) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "That draft is not an assignment." });
      }

      assertKindImplemented(spec.kind);

      const assignment = await ctx.db.assignment.create({
        data: {
          courseId: input.courseId,
          distributedAt: null,
          ...writableFields(spec, pointValue),
          instructionsCommitSha: await instructionsCommitFor(spec, null),
        },
        select: assignmentFields,
      });

      return { assignment, warnings: findings.filter((f) => f.severity === "warning") };
    }),

  /**
   * Edits an assignment.
   *
   * Refuses to change `assignmentRepoName` once anybody has accepted, because student
   * repositories are already named after it: renaming it here would not rename theirs, and
   * every later lookup would miss.
   */
  /**
   * What saving these sections would change about rounds already graded: each section whose
   * skill differs from the stored declaration, with how many round sections carry its key.
   *
   * Asked by the form before it saves, so the instructor can decide whether the rounds follow
   * the new tag or stay under the one they were graded as evidence of. A section with no graded
   * rounds is left out, since there is nothing to decide about it.
   */
  retagImpact: instructorProcedure
    .input(z.object({ assignmentId: z.string().uuid(), sections: z.unknown() }))
    // A mutation only for the transport: it reads, but the sections it is handed are the whole
    // declaration, which a query would carry in the address and a long assignment would overflow.
    .mutation(async ({ ctx, input }) => {
      const existing = await teachableAssignment(ctx, input.assignmentId, { scoredSections: true });
      const changes = retagsBetween(existing.scoredSections, input.sections).filter(
        (change) => change.skill !== null,
      );
      if (changes.length === 0) return [];
      const skillIds = [
        ...new Set(changes.flatMap((change) => [...change.skill!.from, ...change.skill!.to])),
      ];
      const names = new Map(
        (
          await ctx.db.skill.findMany({
            where: { id: { in: skillIds } },
            select: { id: true, name: true },
          })
        ).map((skill) => [skill.id, skill.name]),
      );
      // The names of a list of skills in one line, or null for an empty list.
      const namesOf = (ids: string[]) =>
        ids.length === 0 ? null : ids.map((id) => names.get(id) ?? "a deleted skill").join(", ");

      // One read of the assignment's round sections, counted per change in memory.
      const graded = await ctx.db.gradingDraftSection.findMany({
        where: {
          gradingDraft: {
            submission: { assignmentId: input.assignmentId },
            // A superseded or failed round is never read again, so it is neither counted nor
            // rewritten: what the dialog reports is exactly what the save changes.
            status: { notIn: ["SUPERSEDED", "FAILED"] },
          },
          OR: changes.map((change) => roundSectionsOf(change)),
        },
        select: { sectionKey: true, sectionType: true },
      });
      const impact: {
        key: string;
        label: string;
        from: string | null;
        to: string | null;
        gradedSections: number;
      }[] = [];
      for (const change of changes) {
        const gradedSections = graded.filter(
          (section) =>
            section.sectionKey === change.key ||
            (section.sectionKey === null && section.sectionType === change.previousLabel),
        ).length;
        if (gradedSections === 0) continue;
        impact.push({
          key: change.key,
          label: change.label,
          from: namesOf(change.skill!.from),
          to: namesOf(change.skill!.to),
          gradedSections,
        });
      }
      return impact;
    }),

  update: instructorProcedure
    .input(
      z.object({
        assignmentId: z.string().uuid(),
        draft: z.unknown(),
        /**
         * Whether round sections carrying a re-tagged section's key take the new skill. Absent
         * or false leaves them under the skill they were graded as evidence of; the form sends
         * what the instructor chose when `retagImpact` reported anything.
         */
        retagRounds: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await teachableAssignment(ctx, input.assignmentId, {
        courseId: true,
        assignmentRepoName: true,
        distributedAt: true,
        teamSetId: true,
        scoredSections: true,
        templateRepo: true,
        instructionsPath: true,
        instructionsCommitSha: true,
        completionThreshold: true,
        course: { select: { name: true } },
        _count: { select: { submissions: true } },
      });

      /*
        A declaration from before keys is saved only by `convert:sections`. Saved here, the form's
        derived keys would replace the type-keyed sections its rounds were graded under, and a
        short response would gain a second writing score beside the one its total still holds.
      */
      if (hasUnconvertedSections(existing.scoredSections)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This assignment's sections have not been converted to scored units yet. Run convert:sections, then try again.",
        });
      }

      const { findings, spec, pointValue } = await validateAssignmentDraft(ctx.db, {
        courseId: existing.courseId,
        assignmentId: input.assignmentId,
        draft: input.draft,
      });
      refuseOnErrors(findings);
      if (!spec || pointValue === null) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "That draft is not an assignment." });
      }

      /*
        Whether this is team work is frozen once the assignment is published, which is the rule
        and the sentence `kind` already uses on this screen.

        Both directions are refused and for different reasons. Turning it *on* afterwards would
        force a choice of whose repository, pull request and file survive out of however many
        students had already submitted separately — a choice this cannot make and must not make
        quietly. Turning it *off* would leave every member but one holding a grade whose drafts
        belong to a submission that is no longer theirs, and their feedback history would collapse
        from a round-by-round record to a single undifferentiated block, silently.

        Keyed on `distributedAt` rather than on the submission count, because the count is zero
        for the whole window between publishing and the first Accept — and an assignment students
        can already see is one whose terms should not change under them.
      */
      if (existing.distributedAt !== null && spec.teamSetId !== existing.teamSetId) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            existing.teamSetId === null
              ? "This assignment is already published as individual work, so it cannot become " +
                "team work. Create a team assignment instead."
              : "This assignment is already published as team work, so which teams hand it in " +
                "cannot change. Create a new assignment instead.",
        });
      }

      if (
        existing._count.submissions > 0 &&
        spec.assignmentRepoName !== existing.assignmentRepoName
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            `${existing._count.submissions} student(s) have already accepted this assignment, ` +
            `and their repositories are named after "${existing.assignmentRepoName}". ` +
            `Renaming it here would not rename theirs. Create a new assignment instead.`,
        });
      }

      // Read before the transaction opens, because recording a new commit asks GitHub.
      const instructionsCommitSha = await instructionsCommitFor(spec, existing);

      return inTransaction(ctx.db, async (tx) => {
        /*
          Written through to the rounds graded under each changed section's key, in the same
          transaction as the declaration, so a failure leaves neither changed.

          A renamed heading always, because a heading is presentation and a round grouped under a
          name the declaration no longer uses would read as a different assignment. A new skill
          only when the instructor said so: a round section's skill is what its score was evidence
          of, and whether a later re-tag revises that reading is a judgment the save path cannot
          make.
        */
        for (const change of retagsBetween(existing.scoredSections, spec.sections)) {
          const rounds = {
            gradingDraft: {
              submission: { assignmentId: input.assignmentId },
              // A superseded or failed round is never read again, so it is neither counted nor
              // rewritten: what the dialog reports is exactly what the save changes.
              status: { notIn: ["SUPERSEDED", "FAILED"] },
            },
            ...roundSectionsOf(change),
          } satisfies Prisma.GradingDraftSectionWhereInput;
          if (change.heading !== null) {
            await tx.gradingDraftSection.updateMany({
              where: rounds,
              data: { heading: change.heading.to },
            });
          }
          // A renamed section the same way as a renamed heading: a fellow reading an earlier
          // review sees the name the assignment uses now.
          if (change.renamed !== null) {
            await tx.gradingDraftSection.updateMany({
              where: rounds,
              data: { label: change.renamed.to },
            });
          }
          if (change.skill !== null && input.retagRounds === true) {
            await tx.gradingDraftSection.updateMany({
              where: rounds,
              data: { skillIds: change.skill.to },
            });
          }
        }

        /*
          A stored section the draft leaves out is deleted only when no review scored
          it. One that a review scored, released or waiting, is retired: it stays in the column, marked, so
          that review still has a section to belong to and the instructor can restore it. Decided
          here from the database, because the count the form holds can be out of date.
        */
        const submittedKeys = new Set(spec.sections.map((section) => section.key));
        const leftOut = readSections(existing.scoredSections).filter(
          (entry) => typeof entry.key === "string" && !submittedKeys.has(entry.key),
        );
        const reviewed =
          leftOut.length > 0
            ? await reviewedSubmissionsBySection(tx, input.assignmentId)
            : new Map<string, number>();
        const retired = leftOut
          .filter((entry) => (reviewed.get(entry.key as string) ?? 0) > 0)
          .map((entry) => ({ ...entry, retired: true }));

        const assignment = await tx.assignment.update({
          where: { id: input.assignmentId },
          data: {
            ...writableFields(spec, pointValue),
            scoredSections: [...spec.sections, ...retired] as never,
            instructionsCommitSha,
          },
          select: assignmentFields,
        });
        const warnings = findings.filter((f) => f.severity === "warning");

        if (spec.completionThreshold === existing.completionThreshold) {
          return { assignment, warnings, remarked: 0 };
        }

        /*
          A new threshold re-marks the work already graded against the old one.

          Approval stores Complete or Incomplete on the submission once, and the gradebook,
          Performance, the student dashboard, and the Salesforce feed all read that stored value
          rather than the score. Left alone, two fellows with the same score would read
          differently depending on which side of the change they were graded, and the threshold on
          the form would not be the one the gradebook follows.

          The verdict is `meetsCompletionThreshold`, the rule approval uses, applied to the score
          each row already holds. Only rows whose verdict changes are written, so the rest keep
          their `updatedAt` and the Salesforce feed, which pages by it, re-sends only what actually
          changed. Each changed row goes back to `PENDING` for Salesforce, as every other write of
          the verdict does. A team's members each hold their own copy of the score, so each row is
          re-marked on its own and teammates still agree.

          Each flip is also one COMPLETION_REMARKED event about that fellow, in this transaction,
          so the audit log's latest word on a fellow's grade is the verdict the gradebook shows.
        */
        const graded = await tx.submission.findMany({
          where: {
            assignmentId: input.assignmentId,
            finalScore: { not: null },
            finalScorePossible: { gt: 0 },
            // A row with no verdict to change is not a re-mark, and an event would claim one.
            isComplete: { not: null },
          },
          select: {
            id: true,
            studentId: true,
            finalScore: true,
            finalScorePossible: true,
            isComplete: true,
            student: { select: { displayName: true, email: true, githubUsername: true } },
          },
        });

        const flipped = graded
          .map((submission) => ({
            submission,
            isComplete: meetsCompletionThreshold(
              submission.finalScore!,
              submission.finalScorePossible!,
              spec.completionThreshold,
            ),
          }))
          .filter(({ submission, isComplete }) => isComplete !== submission.isComplete);
        const nowComplete = flipped
          .filter(({ isComplete }) => isComplete)
          .map(({ submission }) => submission.id);
        const nowIncomplete = flipped
          .filter(({ isComplete }) => !isComplete)
          .map(({ submission }) => submission.id);

        if (nowComplete.length > 0) {
          await tx.submission.updateMany({
            where: { id: { in: nowComplete } },
            data: { isComplete: true, salesforceSyncStatus: "PENDING" },
          });
        }
        if (nowIncomplete.length > 0) {
          await tx.submission.updateMany({
            where: { id: { in: nowIncomplete } },
            data: { isComplete: false, salesforceSyncStatus: "PENDING" },
          });
        }

        if (flipped.length > 0) {
          const actor = auditActor(ctx);
          await tx.auditEvent.createMany({
            data: flipped.map(({ submission, isComplete }) =>
              auditEventData({
                action: "COMPLETION_REMARKED",
                actor,
                subject: {
                  id: submission.studentId,
                  label: displayNameOf(submission.student, "a student"),
                },
                course: { id: existing.courseId, label: existing.course.name },
                detail: {
                  submissionId: submission.id,
                  assignment: assignment.title,
                  scoreEarned: submission.finalScore,
                  scorePossible: submission.finalScorePossible,
                  isComplete,
                  completionThreshold: spec.completionThreshold,
                  previousCompletionThreshold: existing.completionThreshold,
                },
              }),
            ),
          });
        }

        return { assignment, warnings, remarked: flipped.length };
      });
    }),

  /** Makes an assignment visible to students. Validated again, because publishing is the
   * moment it stops being private — a draft saved with warnings should not become live
   * without them being seen a second time. */
  publish: instructorProcedure
    .input(z.object({ assignmentId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const assignment = await teachableAssignment(ctx, input.assignmentId, {
        courseId: true,
        distributedAt: true,
      });

      return ctx.db.assignment.update({
        where: { id: input.assignmentId },
        data: { distributedAt: assignment.distributedAt ?? new Date() },
        select: assignmentFields,
      });
    }),

  /**
   * Hides an assignment from students again.
   *
   * Allowed even after somebody has accepted, deliberately: the reason to unpublish is
   * usually that something is wrong with it, and that is exactly when it should stop being
   * handed out. Existing submissions and grades are untouched — this controls the listing,
   * not the work.
   */
  unpublish: instructorProcedure
    .input(z.object({ assignmentId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await teachableAssignment(ctx, input.assignmentId, { id: true });

      return ctx.db.assignment.update({
        where: { id: input.assignmentId },
        data: { distributedAt: null },
        select: assignmentFields,
      });
    }),

  /**
   * Copies a proven assignment into another course.
   *
   * At the assignment level rather than the course level so that course creation, when it
   * comes, is a loop over this rather than new logic. The copy arrives unpublished, and its
   * sections are re-validated against the target course — the module has to be matched by
   * name there, and both repositories are checked again.
   */
  duplicate: instructorProcedure
    .input(
      z.object({
        assignmentId: z.string().uuid(),
        targetCourseId: z.string().uuid(),
        /**
         * Where it lands in the target course. Optional, and when it is absent the module is
         * matched across courses by name — which is right when two years of the same course
         * share a module sequence and useless when they have diverged. Naming it is what the
         * copy dialog does, so the case the matching cannot serve stops being a refusal.
         */
        targetCourseUnitId: z.string().uuid().optional(),
        assignmentRepoName: z.string().min(1).optional(),
        dueAt: z.date().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Both courses, because copying reads one and writes the other. The source is loaded
      // and authorized in one query; the target has no row here to hang a check on.
      const source = await teachableAssignment(ctx, input.assignmentId, copyableAssignmentSelect);
      await assertTeaches(ctx, input.targetCourseId);

      /*
        An archived cohort takes nothing new, the same rule as a student joining one or an
        instructor being added to one. It matters more now than it did: the course list returns
        archived cohorts, so they are a thing somebody can be looking at when they reach for a
        copy, and a finished term quietly gaining an assignment is a change nobody would see.
      */
      const target = await ctx.db.course.findUnique({
        where: { id: input.targetCourseId },
        select: { name: true, archivedAt: true },
      });
      if (!target) {
        throw new TRPCError({ code: "NOT_FOUND", message: "That course does not exist." });
      }
      if (target.archivedAt !== null) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${target.name} is archived, so nothing new can be added to it.`,
        });
      }

      return copyAssignmentInto(ctx.db, {
        source,
        targetCourseId: input.targetCourseId,
        targetCourseUnitId: input.targetCourseUnitId,
        assignmentRepoName: input.assignmentRepoName,
        dueAt: input.dueAt ?? null,
      });
    }),

  /**
   * What removing an assignment would destroy. Read-only.
   *
   * Exists so the confirmation states facts rather than generalities — "3 submissions, 2
   * released grades" is a sentence somebody can act on, and "this cannot be undone" is not.
   */
  removalImpact: instructorProcedure
    .input(z.object({ assignmentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const assignment = await teachableAssignment(ctx, input.assignmentId, {
        id: true,
        courseId: true,
        title: true,
        distributedAt: true,
      });

      const submissions = await ctx.db.submission.findMany({
        where: { assignmentId: input.assignmentId },
        select: {
          repoFullName: true,
          finalScore: true,
          _count: { select: { gradingDrafts: true, testRuns: true } },
          gradingDrafts: { where: { status: "APPROVED" }, select: { id: true } },
        },
      });

      return {
        title: assignment.title,
        published: assignment.distributedAt !== null,
        submissions: submissions.length,
        releasedGrades: submissions.filter((s) => s.finalScore !== null).length,
        feedbackRounds: submissions.reduce((total, s) => total + s.gradingDrafts.length, 0),
        drafts: submissions.reduce((total, s) => total + s._count.gradingDrafts, 0),
        testRuns: submissions.reduce((total, s) => total + s._count.testRuns, 0),
        // Reported so they can be cleaned up deliberately. Never deleted by `remove` —
        // losing a student's work because an instructor tidied a course would be a worse
        // failure than an orphaned repository.
        orphanedRepositories: submissions
          .map((s) => s.repoFullName)
          .filter((name): name is string => name !== null),
      };
    }),

  /**
   * Deletes an assignment and everything cascading from it.
   *
   * Permitted whatever has been submitted, by decision, and permanent: there is no soft
   * delete and no recovery path in the application. The database's own backups are the only
   * way back.
   *
   * The typed confirmation is enforced here rather than in the dialog. That is the whole
   * point of it: the interface warns, and the procedure is what refuses. A guard that lives
   * only in a dialog is decoration, and this is the one irreversible operation in the
   * application.
   */
  remove: instructorProcedure
    .input(z.object({ assignmentId: z.string().uuid(), confirmTitle: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const assignment = await teachableAssignment(ctx, input.assignmentId, {
        id: true,
        courseId: true,
        title: true,
      });

      if (input.confirmTitle !== assignment.title) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Type the assignment's title exactly to remove it. Expected "${assignment.title}".`,
        });
      }

      // Counted before the delete, so what is reported afterwards is what was actually
      // destroyed rather than a guess.
      const submissions = await ctx.db.submission.findMany({
        where: { assignmentId: input.assignmentId },
        select: {
          repoFullName: true,
          _count: { select: { gradingDrafts: true, testRuns: true } },
        },
      });

      await ctx.db.assignment.delete({ where: { id: input.assignmentId } });

      return {
        title: assignment.title,
        submissions: submissions.length,
        drafts: submissions.reduce((total, s) => total + s._count.gradingDrafts, 0),
        testRuns: submissions.reduce((total, s) => total + s._count.testRuns, 0),
        orphanedRepositories: submissions
          .map((s) => s.repoFullName)
          .filter((name): name is string => name !== null),
      };
    }),
});

/** What `copyAssignmentInto` reads off the assignment being copied. */
type CopyableAssignment = {
  courseId: string;
  kind: import("@/lib/generated/prisma/enums").AssignmentKind;
  title: string;
  completionThreshold: number;
  templateRepo: string | null;
  answerKeyRepo: string | null;
  answerKeyDir: string | null;
  assignmentRepoName: string | null;
  githubOrg: string | null;
  templateRef: string | null;
  runnerPreset: string;
  runnerConfig: unknown;
  templateDriveUrl: string | null;
  exemplarDocUrl: string | null;
  answerKeyDocUrl: string | null;
  studentMayMarkDone: boolean | null;
  handInMethods: HandInMethod[];
  acceptedFileTypes: string[];
  submissionInstructions: string | null;
  scoredSections: unknown;
  rubricId: string | null;
  instructionsPath: string | null;
  instructionsCommitSha: string | null;
  gradedPaths: string[];
  gradesCreatedFiles: boolean;
  courseUnitId: string;
  courseUnit: { name: string; category: CourseUnitCategory };
};

/** The columns `copyAssignmentInto` needs, as a Prisma select. Shared so the two callers agree. */
export const copyableAssignmentSelect = {
  courseId: true,
  kind: true,
  title: true,
  completionThreshold: true,
  templateRepo: true,
  answerKeyRepo: true,
  answerKeyDir: true,
  assignmentRepoName: true,
  githubOrg: true,
  templateRef: true,
  runnerPreset: true,
  runnerConfig: true,
  templateDriveUrl: true,
  exemplarDocUrl: true,
  answerKeyDocUrl: true,
  studentMayMarkDone: true,
  handInMethods: true,
  acceptedFileTypes: true,
  submissionInstructions: true,
  scoredSections: true,
  rubricId: true,
  instructionsPath: true,
  instructionsCommitSha: true,
  gradedPaths: true,
  gradesCreatedFiles: true,
  courseUnitId: true,
  courseUnit: { select: { name: true, category: true } },
} as const;

/**
 * Copies one assignment into a course, re-validated against where it is going.
 *
 * Extracted from `duplicate` so that creating a course can loop over it, which is what
 * `duplicate` was built at the assignment level for. **Authorization is not here**: both
 * callers check that the caller teaches the source and the target before reaching this, and a
 * function that copied assignments without being asked who wanted it done would be the wrong
 * shape to leave lying around.
 *
 * Re-validated rather than copied column for column, because a mapping legitimate in one course
 * may not be in another — the module has to exist there by name, and both repositories are
 * reached over the network to check they are still readable.
 */
export async function copyAssignmentInto(
  db: Db,
  params: {
    source: CopyableAssignment;
    targetCourseId: string;
    targetCourseUnitId?: string;
    assignmentRepoName?: string;
    dueAt: Date | null;
  },
) {
  const { source, targetCourseId } = params;

  /*
        Where the copy lands, in three cases.

        A module belongs to one course, so copying into a *different* course cannot reuse the
        source's module. When the caller names one, that is the answer — and it is checked
        against the target course rather than merely looked up, because a module id is a
        parameter anybody can pass and one belonging to a third cohort would otherwise file the
        assignment somewhere the caller never chose.

        When nobody names one, it is matched by name, which is the only thing two courses can
        agree about — and refused when the target has none, rather than filing the copy under
        whichever module happened to be first, which is a wrong answer that looks like a right
        one. Naming the module is how the copy dialog serves two courses whose module sequences
        have diverged, which is exactly the case that matching cannot.
      */
  const targetUnit = params.targetCourseUnitId
    ? await db.courseUnit.findFirst({
        where: { id: params.targetCourseUnitId, courseId: targetCourseId },
        select: { id: true },
      })
    : targetCourseId === source.courseId
      ? { id: source.courseUnitId }
      : await db.courseUnit.findFirst({
          /*
            **Matched on the category as well as the name.** Names are unique per course across
            every category now, so a name alone is unambiguous — but it could resolve a project's
            deliverable into a *module* that happens to share the name, which is a wrong answer
            that looks like a right one. Requiring the category means the copy either lands in
            the same kind of unit it came from or is refused.
          */
          where: {
            courseId: targetCourseId,
            name: source.courseUnit.name,
            category: source.courseUnit.category,
          },
          select: { id: true },
        });

  if (!targetUnit) {
    const meta = CATEGORY_META[source.courseUnit.category];
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: params.targetCourseUnitId
        ? "That unit is not in the course you are copying into."
        : `The target course has no ${meta.noun} called "${source.courseUnit.name}". Create it ` +
          `there first, or say which unit the copy should go in.`,
    });
  }

  /*
        Copying inside one course has to rename the repository, and the name is derived here
        rather than asked for.

        `@@unique([courseId, assignmentRepoName])` is per course, so a copy into *another*
        course keeps the name — the repositories still differ, because the course's short name
        prefixes every one of them. Only a copy beside the original collides, and the caller
        that used to invent a name for it built one out of the assignment's human title, which
        is not a legal repository name the moment a title contains a space.
      */
  const assignmentRepoName =
    params.assignmentRepoName ??
    (targetCourseId === source.courseId && source.assignmentRepoName !== null
      ? await freeRepoNameIn(db, targetCourseId, source.assignmentRepoName)
      : source.assignmentRepoName);

  const draft = {
    kind: source.kind,
    title: source.title,
    courseUnitId: targetUnit.id,
    completionThreshold: source.completionThreshold,
    dueAt: params.dueAt,
    templateRepo: source.templateRepo,
    answerKeyRepo: source.answerKeyRepo,
    answerKeyDir: source.answerKeyDir,
    assignmentRepoName,
    githubOrg: source.githubOrg,
    templateRef: source.templateRef,
    runnerPreset: source.runnerPreset,
    runnerConfig: source.runnerConfig,
    templateDriveUrl: source.templateDriveUrl,
    exemplarDocUrl: source.exemplarDocUrl,
    answerKeyDocUrl: source.answerKeyDocUrl,
    studentMayMarkDone: source.studentMayMarkDone,
    handInMethods: source.handInMethods,
    acceptedFileTypes: source.acceptedFileTypes,
    submissionInstructions: source.submissionInstructions,
    // A retired section belongs to the reviews of the assignment it was graded in, and the copy
    // has none.
    sections: readSections(source.scoredSections).filter((entry) => entry.retired !== true),
    rubricId: source.rubricId,
    ...(source.kind === "REPO"
      ? {
          instructionsPath: source.instructionsPath,
          instructionsCommitSha: source.instructionsCommitSha,
          gradedPaths: source.gradedPaths,
          gradesCreatedFiles: source.gradesCreatedFiles,
        }
      : {}),
  };

  const { findings, spec, pointValue } = await validateAssignmentDraft(db, {
    courseId: targetCourseId,
    copiedTemplateDriveUrl: source.templateDriveUrl,
    draft,
  });
  refuseOnErrors(findings);
  if (!spec || pointValue === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The assignment being copied is not a valid draft. Edit it first.",
    });
  }

  const assignment = await db.assignment.create({
    data: {
      courseId: targetCourseId,
      distributedAt: null,
      ...writableFields(spec, pointValue),
      // The source's commit, so a copy is graded against the instructions its original is.
      instructionsCommitSha: await instructionsCommitFor(spec, null),
    },
    select: assignmentFields,
  });

  return { assignment, warnings: findings.filter((f) => f.severity === "warning") };
}

/**
 * A repository name free in this course, starting from `${base}-copy`.
 *
 * For the one case that has to rename: a copy sitting beside its original. `-copy-2` and up
 * exist because duplicating twice is a thing people do, and a second attempt failing on a
 * constraint would be a refusal with nothing for the caller to do about it.
 *
 * Bounded rather than looping until it finds one. Ten copies of a single assignment in one
 * cohort is not a thing anybody is doing on purpose, and a loop with no ceiling around a
 * database query is a worse failure than the refusal.
 */
async function freeRepoNameIn(db: Db, courseId: string, base: string): Promise<string> {
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const candidate = attempt === 1 ? `${base}-copy` : `${base}-copy-${attempt}`;
    const taken = await db.assignment.findFirst({
      where: { courseId, assignmentRepoName: candidate },
      select: { id: true },
    });
    if (!taken) return candidate;
  }

  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      `This course already holds ten copies of "${base}". Give the next one a repository ` +
      `name of its own, or remove the ones that are not being used.`,
  });
}

/**
 * The sections whose skill, heading or label differs between a stored declaration and the one
 * about to replace it, matched by key. A section new to the declaration or gone from it has no
 * rounds to carry anything across, so neither appears here. A retired section the new
 * declaration restores is compared too, because its earlier rounds still carry its key.
 */
function retagsBetween(
  before: unknown,
  after: unknown,
): {
  key: string;
  label: string;
  /** The label as the stored declaration had it, which an unconverted round stores as its type. */
  previousLabel: string;
  skill: { from: string[]; to: string[] } | null;
  heading: { from: string | null; to: string | null } | null;
  /** The new label when it changed, for the copies earlier rounds hold. */
  renamed: { to: string } | null;
}[] {
  const was = new Map(
    [...declaredUnits(before), ...retiredUnits(before)].map((unit) => [unit.key, unit]),
  );
  const changes = [];
  for (const unit of declaredUnits(after)) {
    const old = was.get(unit.key);
    if (!old) continue;
    // The same skills in another order are the same tags.
    const sameSkills =
      old.skillIds.length === unit.skillIds.length &&
      old.skillIds.every((id) => unit.skillIds.includes(id));
    const skill = sameSkills ? null : { from: old.skillIds, to: unit.skillIds };
    const heading = old.heading !== unit.heading ? { from: old.heading, to: unit.heading } : null;
    const renamed = old.label !== unit.label ? { to: unit.label } : null;
    if (skill === null && heading === null && renamed === null) continue;
    changes.push({
      key: unit.key,
      label: unit.label,
      previousLabel: old.label,
      skill,
      heading,
      renamed,
    });
  }
  return changes;
}

/**
 * The round sections a declared section's change reaches: those keyed by it, and a hand-written
 * section from before keys that the conversion has not reached, which stores the label the
 * declaration had when it was graded as its type.
 */
function roundSectionsOf(change: { key: string; previousLabel: string }) {
  return {
    OR: [{ sectionKey: change.key }, { sectionKey: null, sectionType: change.previousLabel }],
  };
}

/**
 * For each section key of an assignment, how many submissions have a review that
 * scored the section. A review waiting for approval counts, because approving it later needs the section; a superseded or failed one does not. A submission reviewed three times counts once.
 */
async function reviewedSubmissionsBySection(
  db: Pick<Db, "gradingDraftSection">,
  assignmentId: string,
): Promise<Map<string, number>> {
  const rows = await db.gradingDraftSection.findMany({
    where: {
      sectionKey: { not: null },
      gradingDraft: { status: { notIn: ["SUPERSEDED", "FAILED"] }, submission: { assignmentId } },
    },
    select: { sectionKey: true, gradingDraft: { select: { submissionId: true } } },
  });
  const submissions = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = row.sectionKey!;
    const seen = submissions.get(key) ?? new Set<string>();
    seen.add(row.gradingDraft.submissionId);
    submissions.set(key, seen);
  }
  return new Map([...submissions].map(([key, seen]) => [key, seen.size]));
}

/**
 * What "Suggest structure" and "Suggest tests" read from a template: the documents, the test
 * files and the starter code, cut to one size limit, with a note for each thing the instructor
 * should know was not read as asked.
 *
 * The test files come from the template's own branch where the assignment names one, because
 * that is the suite the runner will run; otherwise they are the ones read with the documents.
 * `testFiles` is every test file, which the tests are chosen from; `readableTests` is the ones
 * within the size limit, which the model is sent.
 *
 * The size limit takes the files in the order they matter: a large template loses its starter
 * code before its tests, and its tests before its instructions.
 */
async function readTemplateForSuggestion(source: {
  templateRepo: string;
  templateRef: string | null;
  instructionsPath: string | null;
}) {
  const fullName = normalizeRepoRef(source.templateRepo);
  if (!fullName) throw new Error("That is not a GitHub repository, so it cannot be read.");
  if (!isGithubAppConfigured()) {
    throw new Error("The GitHub App is not configured here, so the template cannot be read.");
  }
  const read = await readTemplateForSkills(fullName, source.instructionsPath);
  const testFiles =
    source.templateRef !== null
      ? await readTemplateTestFiles({ templateRepo: fullName, templateRef: source.templateRef })
      : read.tests;

  const notes: string[] = [];
  if (source.templateRef !== null) {
    notes.push(
      `The documents were read from the template's default branch and the tests from ` +
        `${source.templateRef}, so check each section's tests.`,
    );
  }
  const { sent, omitted } = withinSizeLimit([...read.documents, ...testFiles, ...read.sources]);
  const kept = (files: { path: string; content: string }[]) =>
    files.filter((file) => sent.includes(file));
  for (const path of [...read.unread, ...omitted]) {
    notes.push(`${path} was not read, because it is too large or the limit was reached.`);
  }
  return {
    documents: kept(read.documents),
    testFiles,
    readableTests: kept(testFiles),
    sources: kept(read.sources),
    paths: read.paths,
    notes,
  };
}

/**
 * The taxonomy of a course's program's discipline as the two suggestions hand it to the model:
 * every skill and sub-skill with its definition, in the taxonomy's order.
 */
async function skillChoicesFor(db: Db, courseId: string) {
  const course = await db.course.findUnique({
    where: { id: courseId },
    select: { program: { select: { discipline: true } } },
  });
  if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found." });
  return db.skill.findMany({
    where: { taxonomy: { discipline: course.program.discipline } },
    orderBy: [{ group: { position: "asc" } }, { position: "asc" }],
    select: { id: true, canonicalId: true, name: true, definition: true, parentSkillId: true },
  });
}
