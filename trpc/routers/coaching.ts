import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { auditActor, recordEvent, type AuditReference } from "@/lib/audit/record";
import {
  DEVELOPMENT_MARKERS,
  GOAL_COMMENT_MAX_LENGTH,
  SNAPSHOT_VERSION,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
  TOPIC_MAX_LENGTH,
  answerFor,
  answerValueSchema,
  overviewAnswersOf,
  parseLayout,
  questionsOf,
  sessionAnswersSchema,
  sharedAnswersOf,
  type SessionAnswer,
} from "@/lib/coaching";
import {
  assembleSnapshot,
  attendanceStandingFor,
  courseFiguresFor,
  snapshotOf,
} from "@/lib/coaching/snapshot";
import {
  assertActiveInProgram,
  assertProgramMember,
  enrollmentsIn,
} from "@/lib/courses/membership";
import type { Prisma } from "@/lib/generated/prisma/client";
import { barsOf } from "@/lib/programs/bars";
import { cohortSelectionInput, parseCohortSelection } from "@/lib/programs/cohorts";
import {
  dateColumnFor,
  schoolDayFromColumn,
  schoolDayOf,
  schoolDaySchema,
} from "@/lib/school-time";
import { inTransaction } from "@/lib/prisma";
import {
  MAX_SUBMISSION_ARTIFACTS,
  UPLOAD_FILE_TYPE_KEYS,
  checkUpload,
} from "@/lib/uploads/file-types";
import {
  removeSubmissionUploads,
  signedDownloadUrl,
  signedUploadUrl,
  uploadPath,
} from "@/lib/uploads/storage";
import { verifyStoredUpload } from "@/lib/uploads/submit";

import { createTRPCRouter, profileProcedure, programProcedure } from "../init";
import { displayNameOf, personNameSelect, personSelect } from "../selects";

/**
 * Coaching records: instructor notes, coaching sessions, the fellow's topics, goals and updates,
 * and the conversation under each goal.
 *
 * **Two ownerships, opposite ways round, and every guard on the file follows from which.** A note,
 * a session's answers and the temperature score are the instructor's and staff-only forever: they
 * are read by `programProcedure`-guarded procedures and by nothing else, so the fields do not
 * exist in any fellow-facing payload type. A **goal is the fellow's** — they write it, edit it,
 * say where they stand on it and delete it — so every procedure that touches one is guarded by
 * `assertActiveInProgram`, which refuses instructors as firmly as it refuses strangers. The
 * same is true of the **updates** beneath a goal — progress notes with files attached — and of
 * the **topics** a fellow collects for their next session, all of which the fellow writes and an
 * instructor reads on the record and in the session form.
 *
 * **The comments under a goal are the one thing both sides write.** `postGoalComment` admits an
 * instructor of the program to any goal in it and a fellow to their own, and records which side
 * wrote; editing and withdrawing are the author's alone. Nothing either side does there is audited, for the
 * reason submission comments are not: the other side reads it the moment it exists.
 *
 * What the fellow reads — `myGoals` — is their own topics, goals and completed sessions'
 * snapshots, and its input names only the program: there is no argument that could name somebody
 * else, the `gcf.mine` shape.
 *
 * **Every row-level `where` names `programId` beside the id.** `programProcedure` proves the
 * caller instructs the program in the input; the second column is what makes an id stolen from
 * another program find nothing rather than something.
 *
 * **The audit log records acts, never words.** Writing about a fellow they cannot see is exactly
 * the act that wants a record of who and when — and `audit_events` is append-only, so an event
 * carrying a body would be a permanent copy of the one text somebody must be able to delete.
 *
 * The agreed text on a goal is copied server-side: the client sends an `entryId`, and this router
 * resolves it against the competency list — restricted to the entries this fellow's discipline is
 * offered — and copies the entry's text, kind, and competency name onto the row. The client never
 * supplies the words shown on the goal, and never reaches another fellowship's section.
 */

type Ctx = Parameters<Parameters<typeof programProcedure.mutation>[0]>[0]["ctx"];
type FellowCtx = Parameters<Parameters<typeof profileProcedure.mutation>[0]>[0]["ctx"];

const temperatureInput = z.number().int().min(TEMPERATURE_MIN).max(TEMPERATURE_MAX).nullable();
const markerInput = z.enum(DEVELOPMENT_MARKERS).nullable();

/**
 * A fellow acting on their own goals: signed in, and naming the program the goal sits in.
 *
 * The input is shared rather than the check — `assertActiveInProgram` needs the program id and
 * returns the enrollment, so each procedure calls it on its first line and uses what comes back.
 * Built on `profileProcedure` rather than `studentProcedure` because what matters is being an
 * active fellow *of this program*, which the role alone does not say.
 */
const fellowGoalProcedure = profileProcedure.input(z.object({ programId: z.string().uuid() }));
const proseInput = z.string().max(10_000);
/** Words are required here and nowhere in the database — see `Goal.title` for why the column defaults. */
const goalTitle = z.string().trim().min(1, "Give the goal a name.").max(200);
/** May be empty: an update can be a screenshot alone. The migration's CHECK holds the same cap. */
const updateBody = z.string().max(20_000);
const attachmentDisposition = z.enum(["attachment", "inline"]);

/** A goal written without a competency: the four copy columns, cleared together. */
const NO_COMPETENCY = {
  entryId: null,
  entryKind: null,
  entryText: null,
  competencyName: null,
} as const;
const noteBody = z.string().trim().min(1, "A note needs words in it.").max(50_000);
const topicBody = z.string().trim().min(1, "A topic needs words in it.").max(TOPIC_MAX_LENGTH);
const commentBody = z
  .string()
  .trim()
  .min(1, "A comment needs words in it.")
  .max(GOAL_COMMENT_MAX_LENGTH);

const topicSelect = { id: true, body: true, createdAt: true, updatedAt: true } as const;
type TopicRow = Prisma.CoachingTopicGetPayload<{ select: typeof topicSelect }>;

/**
 * One message under a goal as the database holds it. `authorId` and the body of a withdrawn one
 * are selected here and withheld by `presentGoal`, which is the only way a goal leaves this file.
 */
const commentSelect = {
  id: true,
  authorId: true,
  authorRole: true,
  body: true,
  deletedAt: true,
  editedAt: true,
  createdAt: true,
  author: { select: personNameSelect },
} as const;

/** What every enrollment-scoped act needs: the key, and the names the audit log writes. */
const enrollmentSelect = {
  id: true,
  programId: true,
  studentId: true,
  createdAt: true,
  student: { select: personSelect },
  program: { select: { id: true, name: true } },
} as const;

type LoadedEnrollment = {
  id: string;
  programId: string;
  studentId: string;
  createdAt: Date;
  student: {
    id: string;
    displayName: string | null;
    email: string | null;
    githubUsername: string | null;
  };
  program: { id: string; name: string };
};

/** The fellow this row is about, for `recordEvent`'s subject. */
function fellowRef(enrollment: LoadedEnrollment): AuditReference {
  return { id: enrollment.studentId, label: displayNameOf(enrollment.student, "a fellow") };
}

function programRef(enrollment: LoadedEnrollment): AuditReference {
  return { id: enrollment.program.id, label: enrollment.program.name };
}

/**
 * The check `programProcedure` cannot make: `studentId` is a separate argument naming any profile
 * in the deployment, so the enrollment lookup pairs it with the proven program.
 */
async function enrollmentOf(ctx: Ctx, programId: string, studentId: string) {
  const enrollment = await ctx.db.enrollment.findUnique({
    where: { programId_studentId: { programId, studentId } },
    select: enrollmentSelect,
  });

  if (!enrollment) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "That person is not on this program's roster.",
    });
  }

  return enrollment;
}

/** A session by id **and program**, so a stolen id finds nothing. */
async function sessionOf(ctx: Ctx, programId: string, sessionId: string) {
  const session = await ctx.db.coachingSession.findFirst({
    where: { id: sessionId, programId },
    select: {
      id: true,
      heldOn: true,
      layout: true,
      temperature: true,
      answers: true,
      endedAt: true,
      snapshot: true,
      createdAt: true,
      enrollment: { select: enrollmentSelect },
    },
  });

  if (!session) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No such coaching session here." });
  }

  return session;
}

/**
 * The form a new session is run through — its id, its name today, and the layout it copies: the
 * form the coach named, or without one — an old tab during a deploy — the default, or the only
 * form there is. With several forms and no default there is no honest choice, and the picker on
 * the record asks every time.
 */
async function formForNewSession(ctx: Ctx, templateId: string | undefined) {
  const candidates = await ctx.db.coachingTemplate.findMany({
    where: templateId === undefined ? {} : { id: templateId },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    take: 2,
    select: { id: true, name: true, isDefault: true, layout: true },
  });

  const chosen = candidates.length === 1 || candidates[0]?.isDefault ? candidates[0] : undefined;

  if (chosen === undefined) {
    if (templateId !== undefined) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such coaching form." });
    }
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        candidates.length === 0
          ? "No coaching form exists yet. An admin creates one under Admin, Coaching forms."
          : "Choose which coaching form to use.",
    });
  }

  const layout = parseLayout(chosen.layout);
  if (layout === null) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "That coaching form cannot be read. An admin needs to fix it first.",
    });
  }

  return { id: chosen.id, name: chosen.name, layout };
}

/** Refuses writing into a session that has been completed. */
function assertDraft(session: { endedAt: Date | null }) {
  if (session.endedAt !== null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This session is completed. What was recorded stays as it was recorded.",
    });
  }
}

/** What every reader of an attachment sees. Never `uploadPath`: the bucket's address stays server-side. */
const attachmentSelect = {
  id: true,
  uploadFilename: true,
  uploadSizeBytes: true,
  uploadContentType: true,
  createdAt: true,
} as const;

const updateSelect = {
  id: true,
  body: true,
  createdAt: true,
  updatedAt: true,
  attachments: { orderBy: { createdAt: "asc" }, select: attachmentSelect },
} as const;

const goalSelect = {
  id: true,
  title: true,
  entryId: true,
  entryKind: true,
  entryText: true,
  competencyName: true,
  successCriteria: true,
  objectives: true,
  actionPlan: true,
  marker: true,
  completedAt: true,
  commentsReadAt: true,
  createdAt: true,
  updatedAt: true,
  /*
    Every update rides along with its goal, newest first, and every comment, oldest first — a
    conversation reads downwards. One read answers both screens, and a fellow's goals are few
    enough that nothing here wants paging.
  */
  updates: { orderBy: { createdAt: "desc" }, select: updateSelect },
  comments: { orderBy: { createdAt: "asc" }, select: commentSelect },
} as const;

/**
 * The order one fellow's goals are listed in: the goals still being worked on first, then the
 * completed ones, each newest first. `nulls: "first"` is what places a goal with no completion
 * date ahead of every goal that has one.
 */
const GOALS_IN_READING_ORDER = [
  { completedAt: { sort: "desc", nulls: "first" } },
  { createdAt: "desc" },
] as const satisfies Prisma.GoalOrderByWithRelationInput[];

type SelectedGoal = Prisma.GoalGetPayload<{ select: typeof goalSelect }>;

/**
 * A goal as either side receives it: the row, with each comment's words withheld once withdrawn
 * and the author's id replaced by whether it is the viewer's own.
 *
 * Done here rather than in the select because a select cannot say "this column, unless that one
 * is set". Every procedure that returns a goal passes through this, so no payload type anywhere
 * carries a withdrawn body or a profile id.
 */
function presentGoal(goal: SelectedGoal, viewerId: string) {
  const { comments, ...rest } = goal;
  return {
    ...rest,
    comments: comments.map(({ authorId, body, deletedAt, ...comment }) => ({
      ...comment,
      withdrawn: deletedAt !== null,
      body: deletedAt === null ? body : "",
      mine: authorId !== null && authorId === viewerId,
    })),
  };
}

/**
 * Refuses a goal that is not this enrollment's — not found rather than forbidden, because to
 * anybody but its owner a goal id names nothing, and saying "that is somebody else's" would
 * confirm it exists.
 */
async function assertOwnGoal(ctx: FellowCtx, enrollmentId: string, goalId: string) {
  const goal = await ctx.db.goal.findFirst({
    where: { id: goalId, enrollmentId },
    select: { id: true, completedAt: true },
  });

  if (!goal) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No such goal of yours." });
  }

  return goal;
}

/** The same refusal for an update: to anybody but its owner, the id names nothing. */
async function assertOwnUpdate(ctx: FellowCtx, enrollmentId: string, updateId: string) {
  const update = await ctx.db.goalUpdate.findFirst({
    where: { id: updateId, goal: { enrollmentId } },
    select: { id: true },
  });

  if (!update) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No such update of yours." });
  }
}

/** And for a topic. */
async function assertOwnTopic(ctx: FellowCtx, enrollmentId: string, topicId: string) {
  const topic = await ctx.db.coachingTopic.findFirst({
    where: { id: topicId, enrollmentId },
    select: { id: true },
  });

  if (!topic) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No such topic of yours." });
  }
}

/**
 * Refuses an eleventh file. Asked before the address is minted and again before the row is
 * written, for the reason `assertRoomForArtifact` asks twice of a submission.
 */
async function assertRoomForAttachment(ctx: FellowCtx, updateId: string) {
  const held = await ctx.db.goalUpdateAttachment.count({ where: { updateId } });

  if (held >= MAX_SUBMISSION_ARTIFACTS) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `This update already holds ${MAX_SUBMISSION_ARTIFACTS} files, which is the most it can. ` +
        `Remove one to add another.`,
    });
  }
}

/**
 * The stored objects behind rows that have just been deleted, removed best-effort.
 *
 * After the rows and never thrown, the rule every deletion path here follows: the database is the
 * authoritative act, a bucket that refuses must not leave it half done, and `reconcile:uploads`
 * removes after a day whatever this could not. The paths that would not go are logged, which is
 * the only way anybody could find them.
 */
async function discardStoredObjects(paths: string[]) {
  if (paths.length === 0) return;
  const { leftBehind } = await removeSubmissionUploads(paths);
  if (leftBehind.length > 0) {
    console.error(`Could not remove ${leftBehind.length} goal update attachment(s):`, leftBehind);
  }
}

/**
 * The chosen entry's copies, read from the list rather than taken from the request.
 *
 * **The entry has to be one this fellow is actually offered**, which is why the program comes in
 * beside the id: the list is application-wide, so an id from the other fellowship's section names
 * a real row, and only the competency's `disciplines` says whether it belongs on this goal. The
 * picker never shows those entries; this is what makes the payload agree with the screen.
 */
async function copiesOf(ctx: FellowCtx, programId: string, entryId: string) {
  const program = await ctx.db.program.findUnique({
    where: { id: programId },
    select: { discipline: true },
  });

  const entry =
    program === null
      ? null
      : await ctx.db.competencyEntry.findFirst({
          where: {
            id: entryId,
            competency: { disciplines: { has: program.discipline } },
          },
          select: { id: true, kind: true, text: true, competency: { select: { name: true } } },
        });

  if (!entry) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "That competency entry is not one of the ones you can choose from.",
    });
  }

  return {
    entryId: entry.id,
    entryKind: entry.kind,
    entryText: entry.text,
    competencyName: entry.competency.name,
  };
}

export const coachingRouter = createTRPCRouter({
  /**
   * Everything the record page's coaching sections show for one fellow: the instructor's own
   * notes and sessions, and the fellow's topics and goals — read here, and written on this side
   * only in the comments under a goal.
   */
  forStudent: programProcedure
    .input(z.object({ studentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const enrollment = await enrollmentOf(ctx, input.programId, input.studentId);

      const [notes, sessions, goals, topics, templates] = await Promise.all([
        ctx.db.instructorNote.findMany({
          where: { enrollmentId: enrollment.id },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            body: true,
            createdAt: true,
            updatedAt: true,
            author: { select: personNameSelect },
          },
        }),
        ctx.db.coachingSession.findMany({
          where: { enrollmentId: enrollment.id },
          orderBy: [{ heldOn: "desc" }, { createdAt: "desc" }],
          select: {
            id: true,
            heldOn: true,
            createdAt: true,
            endedAt: true,
            author: { select: personNameSelect },
            /*
              Staff-only, like the notes beside them. The session rows draw the temperature as a
              coloured number, and the record's CSV of the coaching history reads all three. The
              record is a server component, so the answers and the snapshot reach the browser only
              inside the finished file, never as a payload of their own.
            */
            temperature: true,
            answers: true,
            snapshot: true,
            layout: true,
            /** The form's name the day the session started, printed beside its date. */
            templateName: true,
          },
        }),
        ctx.db.goal.findMany({
          where: { enrollmentId: enrollment.id },
          orderBy: GOALS_IN_READING_ORDER,
          select: goalSelect,
        }),
        ctx.db.coachingTopic.findMany({
          where: { enrollmentId: enrollment.id },
          orderBy: { createdAt: "asc" },
          select: topicSelect,
        }),
        /*
          The forms a session can be started from, default first, so the record's Start button
          has its choices in the first paint. Read here rather than through the admin router,
          because an instructor chooses a form and never writes one.
        */
        ctx.db.coachingTemplate.findMany({
          orderBy: [{ isDefault: "desc" }, { name: "asc" }],
          select: { id: true, name: true, isDefault: true },
        }),
      ]);

      return {
        student: enrollment.student,
        templates,
        notes,
        sessions: sessions.map((session) => ({
          ...session,
          heldOn: schoolDayFromColumn(session.heldOn),
        })),
        goals: goals.map((goal) => presentGoal(goal, ctx.profile.id)),
        topics,
      };
    }),

  /**
   * The Coaching tab of the Fellows screen: for every fellow in the chosen cohort, their most
   * recent completed session run through one chosen form, and the goals they hold now, with the
   * competency groups the goals are sorted into.
   *
   * **One form at a time.** Sessions run through different forms ask different questions, so a
   * table mixing them would put unrelated answers under one heading. The forms offered are the
   * ones any completed session of this program was run through, named as the newest such session
   * names them, newest first; the caller chooses one by id, and without a choice — or with an id no
   * session here carries — the form of the most recent session is read.
   *
   * **Completed sessions only.** A draft may be a conversation still under way, or one opened early
   * to prepare, so its temperature is not yet something the fellow said.
   *
   * **The fellows are the ones `programs.performance` reads** — active, not test students, narrowed
   * by the same cohort selection — so the two tabs of one screen list the same people.
   *
   * Staff-only like `forStudent`: the temperature and the answers are read here and by no procedure
   * a fellow can call. Only the answers to questions the form marks for this tab are returned, each
   * under the column heading the form gives it; everything else the session holds stays on it.
   */
  overview: programProcedure
    .input(z.object({ cohort: cohortSelectionInput, form: z.string().uuid().optional() }))
    .query(async ({ ctx, input }) => {
      const programId = input.programId;

      const [program, enrollments] = await Promise.all([
        ctx.db.program.findUniqueOrThrow({
          where: { id: programId },
          select: { discipline: true },
        }),
        ctx.db.enrollment.findMany({
          where: {
            ...enrollmentsIn(programId, parseCohortSelection(input.cohort)),
            status: "ACTIVE",
            student: { testStudentNumber: null },
          },
          select: { id: true, cohortId: true, student: { select: personSelect } },
        }),
      ]);

      const enrollmentIds = enrollments.map((enrollment) => enrollment.id);

      const [groups, sessions, goals] = await Promise.all([
        /*
          The groups `competencies.forProgram` offers this program's fellows, with only the columns
          `groupIdOfGoal` reads: a goal's column is decided by its entry id or its competency name.
        */
        ctx.db.competencyGroup.findMany({
          orderBy: { position: "asc" },
          select: {
            id: true,
            name: true,
            competencies: {
              where: { disciplines: { has: program.discipline } },
              select: { name: true, entries: { select: { id: true } } },
            },
          },
        }),
        /*
          Every completed session, newest first, and the first one per fellow kept below. A term of
          sessions for one roster is a few hundred rows, which is cheaper to read than to express
          "the newest per enrollment" in a query.
        */
        ctx.db.coachingSession.findMany({
          where: { programId, enrollmentId: { in: enrollmentIds }, endedAt: { not: null } },
          orderBy: [{ heldOn: "desc" }, { endedAt: "desc" }],
          select: {
            enrollmentId: true,
            heldOn: true,
            temperature: true,
            templateId: true,
            templateName: true,
            layout: true,
            answers: true,
          },
        }),
        ctx.db.goal.findMany({
          where: { programId, enrollmentId: { in: enrollmentIds } },
          select: {
            id: true,
            enrollmentId: true,
            title: true,
            entryId: true,
            entryKind: true,
            entryText: true,
            competencyName: true,
            successCriteria: true,
            objectives: true,
            actionPlan: true,
            marker: true,
            completedAt: true,
            createdAt: true,
            updates: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
          },
        }),
      ]);

      /*
        The forms any of these sessions was run through, in the order of their newest session —
        which is also where each form's name is read from, so a renamed form shows its latest name.
      */
      const forms: { id: string; name: string }[] = [];
      for (const session of sessions) {
        if (!forms.some((form) => form.id === session.templateId)) {
          forms.push({ id: session.templateId, name: session.templateName });
        }
      }
      const form =
        forms.find((candidate) => candidate.id === input.form)?.id ?? forms[0]?.id ?? null;

      const latestSession = new Map<string, (typeof sessions)[number]>();
      for (const session of sessions) {
        if (session.templateId === form && !latestSession.has(session.enrollmentId))
          latestSession.set(session.enrollmentId, session);
      }

      const today = dateColumnFor(schoolDayOf(new Date())).getTime();

      return {
        groups: groups.filter((group) => group.competencies.length > 0),
        forms,
        /** The form the rows are read from: the caller's choice, or the newest session's. */
        form,
        fellows: enrollments.map((enrollment) => {
          const session = latestSession.get(enrollment.id);
          // A column that does not parse is shown as no answers rather than failing the tab.
          const layout = session ? parseLayout(session.layout) : null;
          const answers = session ? sessionAnswersSchema.safeParse(session.answers) : null;

          return {
            enrollmentId: enrollment.id,
            cohortId: enrollment.cohortId,
            student: enrollment.student,
            session: session
              ? {
                  heldOn: schoolDayFromColumn(session.heldOn),
                  // Both are UTC midnights of a civil date, so the difference is whole days.
                  daysSince: Math.round((today - session.heldOn.getTime()) / 86_400_000),
                  temperature: session.temperature,
                  answers:
                    layout !== null && answers?.success
                      ? overviewAnswersOf(layout, answers.data)
                      : [],
                }
              : null,
            /*
              Each goal carries the last time the fellow worked on it: when it was set, or when they
              last posted a progress note under it. A note is always posted after its goal is set,
              so the newest note's time is the later of the two whenever there is one.
              `updatedAt` is not used, because the fellow opening the comments under a goal writes
              its read receipt to the goal's own row.
            */
            goals: goals
              .filter((goal) => goal.enrollmentId === enrollment.id)
              .map(({ updates, ...goal }) => ({
                ...goal,
                activeAt: updates[0]?.createdAt ?? goal.createdAt,
              })),
          };
        }),
      };
    }),

  /**
   * One session in full — answers, temperature, goals — plus the live figures the form's strip
   * shows as "what will be recorded". For a completed session the strip renders the stored
   * `snapshot` instead; the live figures ride along regardless, because the strip is the one
   * place an instructor sees the two side by side before deciding to complete.
   *
   * **And the fellow's Trends, live**, which the form draws above the strip: the last few weeks
   * of attendance, work, and understanding, from the same computations as the record's own
   * Trends. They are for the instructor and are never frozen into the snapshot, which the fellow
   * sees. The figures behind both are computed once here and shared.
   */
  session: programProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const session = await sessionOf(ctx, input.programId, input.sessionId);

      const now = new Date();
      const [goals, topics, courses, attendance, gcf, program] = await Promise.all([
        /*
          The fellow's goals as they stand, for the instructor to talk through. The goal's own
          columns are written on the fellow's screen; what an instructor writes here is a comment
          beneath one.
        */
        ctx.db.goal.findMany({
          where: { enrollmentId: session.enrollment.id },
          orderBy: GOALS_IN_READING_ORDER,
          select: goalSelect,
        }),
        /*
          What the fellow wants to raise, on a draft only. A completed session renders as the
          record of that conversation, and the fellow's current list is not part of it.
        */
        session.endedAt === null
          ? ctx.db.coachingTopic.findMany({
              where: { enrollmentId: session.enrollment.id },
              orderBy: { createdAt: "asc" },
              select: topicSelect,
            })
          : Promise.resolve<TopicRow[]>([]),
        courseFiguresFor(ctx.db, session.enrollment, now),
        attendanceStandingFor(ctx.db, session.enrollment, now),
        /*
          Their GCF history, for the form's GCF panel: the select `programs.student` makes, and
          naming no program for the reason given there. Read whether or not the form has the
          panel, because it is one indexed read and the layout is not known until it is parsed.
        */
        ctx.db.gcfAttempt.findMany({
          where: { studentId: session.enrollment.studentId },
          orderBy: { takenOn: "desc" },
          select: {
            id: true,
            kind: true,
            score: true,
            scorePossible: true,
            takenOn: true,
            integrityFlagged: true,
          },
        }),
        // The program's bars, which the form's Trends readings are colored against.
        ctx.db.program.findUniqueOrThrow({
          where: { id: input.programId },
          select: { performanceBars: true },
        }),
      ]);

      const answers = sessionAnswersSchema.safeParse(session.answers);

      return {
        id: session.id,
        student: session.enrollment.student,
        heldOn: schoolDayFromColumn(session.heldOn),
        /** The form this session is run through: a copy taken when it started. Null if unreadable. */
        layout: parseLayout(session.layout),
        temperature: session.temperature,
        answers: answers.success ? answers.data : [],
        endedAt: session.endedAt,
        snapshot: session.snapshot,
        createdAt: session.createdAt,
        goals: goals.map((goal) => presentGoal(goal, ctx.profile.id)),
        topics,
        /** For the attendance calendar panel: the same days and start the record draws. */
        days: attendance.days,
        /** Null for a program that does not ask for the GCF, whose forms then draw no GCF panel. */
        gcf: barsOf(program.performanceBars).gcf.required ? gcf : null,
        figures: snapshotOf(courses, attendance, now),
        trends: {
          recentAttendance: attendance.recentAttendance,
          arrivals: attendance.arrivals,
          courses,
          bars: barsOf(program.performanceBars),
        },
      };
    }),

  /**
   * A new draft, dated today in the school's timezone until the instructor says otherwise, run
   * through the form the coach chose — copied onto the row now, so the form may be edited or
   * deleted afterwards and this session keeps asking what it asked. No audit — a draft is
   * staff-only scratch until completing releases it.
   */
  startSession: programProcedure
    .input(z.object({ studentId: z.string().uuid(), templateId: z.string().uuid().optional() }))
    .mutation(async ({ ctx, input }) => {
      const enrollment = await enrollmentOf(ctx, input.programId, input.studentId);
      const form = await formForNewSession(ctx, input.templateId);

      return ctx.db.coachingSession.create({
        data: {
          enrollmentId: enrollment.id,
          programId: enrollment.programId,
          authorId: ctx.profile.id,
          heldOn: dateColumnFor(schoolDayOf(new Date())),
          templateId: form.id,
          templateName: form.name,
          layout: form.layout,
        },
        select: { id: true },
      });
    }),

  /**
   * The autosave target. Every answer is checked against **this session's own form**: an id that
   * is not a question on it is refused, the value must fit the question's kind, and the stored
   * copy carries the question's wording from the layout — so what is stored is always something
   * the form asked.
   *
   * `heldOn` rides along when the instructor changes the day the session is held. Optional, so a
   * form from the release before this column keeps saving during a deploy.
   */
  saveSession: programProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        temperature: temperatureInput,
        answers: z.array(z.object({ promptId: z.string(), answer: answerValueSchema })),
        heldOn: schoolDaySchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const session = await sessionOf(ctx, input.programId, input.sessionId);
      assertDraft(session);

      const layout = parseLayout(session.layout);
      if (layout === null) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This session's form cannot be read, so nothing can be saved to it.",
        });
      }
      const questions = new Map(questionsOf(layout).map((item) => [item.id, item]));

      const answers: SessionAnswer[] = input.answers.map((answer) => {
        const item = questions.get(answer.promptId);
        if (!item) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "That question is not part of this session's form.",
          });
        }
        const checked = answerFor(item, answer.answer);
        if (!checked.ok) {
          throw new TRPCError({ code: "BAD_REQUEST", message: checked.message });
        }
        return { promptId: item.id, prompt: item.prompt, answer: checked.answer };
      });

      await ctx.db.coachingSession.update({
        where: { id: session.id },
        data: {
          temperature: input.temperature,
          answers,
          ...(input.heldOn === undefined ? {} : { heldOn: dateColumnFor(input.heldOn) }),
        },
        select: { id: true },
      });
    }),

  /**
   * The only writer of `endedAt` and `snapshot`, in one transaction with the audit event so the
   * record and the fact of it commit together or not at all.
   *
   * It releases nothing: the fellow's goals were theirs and visible from the moment they wrote
   * them, and what completing shares is the snapshot — where they stood when the conversation
   * ended.
   */
  completeSession: programProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const session = await sessionOf(ctx, input.programId, input.sessionId);
      assertDraft(session);

      const now = new Date();

      return inTransaction(ctx.db, async (tx) => {
        const snapshot = await assembleSnapshot(tx, session.enrollment, now);

        await tx.coachingSession.update({
          where: { id: session.id },
          data: { endedAt: now, snapshot },
          select: { id: true },
        });

        await recordEvent(tx, {
          action: "COACHING_SESSION_COMPLETED",
          actor: auditActor(ctx),
          subject: fellowRef(session.enrollment),
          program: programRef(session.enrollment),
          detail: { sessionId: session.id, snapshotVersion: SNAPSHOT_VERSION },
        });

        return { id: session.id, endedAt: now };
      });
    }),

  /**
   * Deleting a *completed* session deletes a snapshot the fellow has seen, which is why the event
   * says whether it was one. The fellow's goals are untouched by it: they never belonged to a
   * session.
   */
  deleteSession: programProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const session = await sessionOf(ctx, input.programId, input.sessionId);

      await inTransaction(ctx.db, async (tx) => {
        await tx.coachingSession.delete({ where: { id: session.id }, select: { id: true } });
        await recordEvent(tx, {
          action: "COACHING_SESSION_DELETED",
          actor: auditActor(ctx),
          subject: fellowRef(session.enrollment),
          program: programRef(session.enrollment),
          detail: { sessionId: session.id, wasCompleted: session.endedAt !== null },
        });
      });
    }),

  /**
   * A goal the fellow sets for themselves.
   *
   * **`assertActiveInProgram`, which is the whole of the ownership rule.** It admits an active
   * fellow of the program and nobody else — not a stranger, not an instructor of it, not the
   * fellow after they have been removed — so there is no argument and no role that could write a
   * goal onto somebody else's record.
   *
   * The agreed wording is copied server-side out of the competency list: the client sends an
   * `entryId` and the server copies the text, the kind and the competency's name onto the row,
   * because an admin rewording an entry must not rewrite what somebody set out to work on.
   */
  setGoal: fellowGoalProcedure
    .input(
      z.object({
        title: goalTitle,
        /** The competency this is about, or null for a goal written without one. */
        entryId: z.string().uuid().nullable(),
        successCriteria: proseInput,
        objectives: proseInput,
        actionPlan: proseInput,
        marker: markerInput,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);

      const goal = await ctx.db.goal.create({
        data: {
          enrollmentId,
          programId: input.programId,
          title: input.title,
          ...(input.entryId === null
            ? NO_COMPETENCY
            : await copiesOf(ctx, input.programId, input.entryId)),
          successCriteria: input.successCriteria,
          objectives: input.objectives,
          actionPlan: input.actionPlan,
          marker: input.marker,
        },
        select: goalSelect,
      });

      return presentGoal(goal, ctx.profile.id);
    }),

  /**
   * The fellow rewriting their own goal, including where they say they stand on it and whether
   * they have completed it.
   *
   * Nothing is frozen and nothing is audited. A goal is a thing being worked on rather than a
   * contract, and a fellow keeping their own record is not an act somebody is held to — the log
   * here is for what instructors write about people who cannot see it.
   *
   * The `where` names the caller's own enrollment beside the id, so another fellow's goal is not
   * refused but simply not found, which is the same answer a made-up id gets.
   */
  updateGoal: fellowGoalProcedure
    .input(
      z.object({
        goalId: z.string().uuid(),
        title: goalTitle.optional(),
        /** Absent leaves the competency alone; null clears it; an id re-copies. */
        entryId: z.string().uuid().nullable().optional(),
        successCriteria: proseInput.optional(),
        objectives: proseInput.optional(),
        actionPlan: proseInput.optional(),
        marker: markerInput.optional(),
        /** Absent leaves the goal as it is; true marks it completed; false reopens it. */
        completed: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      const current = await assertOwnGoal(ctx, enrollmentId, input.goalId);

      /*
        The date is written only when the goal changes state. A goal that is already completed
        keeps the date it was first completed on, so sending `completed: true` twice does not move
        the date forward.
      */
      let completedAt: Date | null | undefined;
      if (input.completed === true && current.completedAt === null) {
        completedAt = new Date();
      } else if (input.completed === false) {
        completedAt = null;
      }

      const goal = await ctx.db.goal.update({
        where: { id: input.goalId },
        data: {
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.entryId === undefined
            ? {}
            : input.entryId === null
              ? NO_COMPETENCY
              : await copiesOf(ctx, input.programId, input.entryId)),
          ...(input.successCriteria === undefined
            ? {}
            : { successCriteria: input.successCriteria }),
          ...(input.objectives === undefined ? {} : { objectives: input.objectives }),
          ...(input.actionPlan === undefined ? {} : { actionPlan: input.actionPlan }),
          ...(input.marker === undefined ? {} : { marker: input.marker }),
          ...(completedAt === undefined ? {} : { completedAt }),
        },
        select: goalSelect,
      });

      return presentGoal(goal, ctx.profile.id);
    }),

  /**
   * The fellow dropping one of their own. Theirs to set, theirs to drop.
   *
   * The files attached to its updates go too — harvested before the delete, because once the rows
   * cascade there is nothing left that knows where the objects are, and removed after it.
   */
  deleteGoal: fellowGoalProcedure
    .input(z.object({ goalId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      await assertOwnGoal(ctx, enrollmentId, input.goalId);

      const attachments = await ctx.db.goalUpdateAttachment.findMany({
        where: { update: { goalId: input.goalId } },
        select: { uploadPath: true },
      });

      await ctx.db.goal.delete({ where: { id: input.goalId }, select: { id: true } });

      await discardStoredObjects(attachments.map((row) => row.uploadPath));
    }),

  /*
    ---- Updates: the fellow's progress notes under a goal -------------------------------------

    The same ownership as the goal, and the same refusals: `assertActiveInProgram` first, then
    the row must be theirs or it is not found. Nothing here is audited, for the reason nothing a
    fellow does to their own goals is.
  */

  /** A new note under one of their goals. May be words, files, or both; the files come next. */
  addUpdate: fellowGoalProcedure
    .input(z.object({ goalId: z.string().uuid(), body: updateBody }))
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      await assertOwnGoal(ctx, enrollmentId, input.goalId);

      return ctx.db.goalUpdate.create({
        data: { goalId: input.goalId, body: input.body },
        select: updateSelect,
      });
    }),

  /** Rewriting the words of one. The files are added and removed by their own procedures. */
  editUpdate: fellowGoalProcedure
    .input(z.object({ updateId: z.string().uuid(), body: updateBody }))
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      await assertOwnUpdate(ctx, enrollmentId, input.updateId);

      return ctx.db.goalUpdate.update({
        where: { id: input.updateId },
        data: { body: input.body },
        select: updateSelect,
      });
    }),

  /** Dropping one, files and all — harvested first, removed after, like a goal. */
  deleteUpdate: fellowGoalProcedure
    .input(z.object({ updateId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      await assertOwnUpdate(ctx, enrollmentId, input.updateId);

      const attachments = await ctx.db.goalUpdateAttachment.findMany({
        where: { updateId: input.updateId },
        select: { uploadPath: true },
      });

      await ctx.db.goalUpdate.delete({ where: { id: input.updateId }, select: { id: true } });

      await discardStoredObjects(attachments.map((row) => row.uploadPath));
    }),

  /**
   * The first of the two calls that attach a file: permission, and an address in the bucket.
   *
   * The shape of `submissions.beginUpload`, and the same reasons: the bytes never come through
   * this application, so the browser is handed a signed address for one object and PUTs there
   * itself, and `recordUpdateUpload` believes nothing it says afterwards. The accepted types are
   * the bucket's own allow-list — every type it stores — because narrowing it for evidence of a
   * goal is a decision nobody has made.
   */
  beginUpdateUpload: fellowGoalProcedure
    .input(
      z.object({
        updateId: z.string().uuid(),
        filename: z.string().min(1).max(255),
        /** What the browser says the file is. A claim, checked properly once the bytes are there. */
        sizeBytes: z.number().int().positive(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      await assertOwnUpdate(ctx, enrollmentId, input.updateId);

      const check = checkUpload({
        filename: input.filename,
        sizeBytes: input.sizeBytes,
        acceptedTypes: UPLOAD_FILE_TYPE_KEYS,
      });

      if (!check.ok) {
        throw new TRPCError({ code: "BAD_REQUEST", message: check.reason });
      }

      await assertRoomForAttachment(ctx, input.updateId);

      const path = uploadPath({ folder: input.updateId, extension: check.extension });
      const { url } = await signedUploadUrl({ path });

      return { uploadUrl: url, path, contentType: check.contentType };
    }),

  /**
   * The second call: the row, once the bytes are in the bucket.
   *
   * The path must be under this update's own folder — `beginUpdateUpload` signed a token for
   * exactly that object — and `verifyStoredUpload` reads the object's real size and type from
   * storage rather than from the request. Between the browser's PUT and this call there is a
   * window where an object exists and no row names it; `reconcile:uploads` clears up after it,
   * which is why it knows this table.
   */
  recordUpdateUpload: fellowGoalProcedure
    .input(
      z.object({
        updateId: z.string().uuid(),
        path: z.string().min(1).max(300),
        filename: z.string().min(1).max(255),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      await assertOwnUpdate(ctx, enrollmentId, input.updateId);

      if (!input.path.startsWith(`${input.updateId}/`)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "That file does not belong to this update. Attach it again.",
        });
      }

      const stored = await verifyStoredUpload({
        path: input.path,
        filename: input.filename,
        acceptedTypes: UPLOAD_FILE_TYPE_KEYS,
      });

      await assertRoomForAttachment(ctx, input.updateId);

      return ctx.db.goalUpdateAttachment.create({
        data: {
          updateId: input.updateId,
          uploadPath: input.path,
          uploadFilename: input.filename,
          uploadSizeBytes: stored.sizeBytes,
          uploadContentType: stored.contentType,
        },
        select: attachmentSelect,
      });
    }),

  /** Taking one file off an update. Row first, object after, best effort. */
  deleteUpdateAttachment: fellowGoalProcedure
    .input(z.object({ attachmentId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);

      const attachment = await ctx.db.goalUpdateAttachment.findFirst({
        where: { id: input.attachmentId, update: { goal: { enrollmentId } } },
        select: { id: true, uploadPath: true },
      });

      if (!attachment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such file of yours." });
      }

      await ctx.db.goalUpdateAttachment.delete({ where: { id: attachment.id } });

      await discardStoredObjects([attachment.uploadPath]);
    }),

  /**
   * A link to one attached file, for the two kinds of reader an update has.
   *
   * **The bucket is private, so this procedure is the whole of who may open a file.** A fellow
   * may open their own; an instructor or admin of the program may open any fellow's — the same
   * two readers `forStudent` and `myGoals` already serve. `assertProgramMember` rather than
   * `assertActiveInProgram`, so a fellow who has left the program can still open the evidence on
   * their own goals, as they can still read the goals.
   *
   * A mutation, like `submissions.uploadUrl`: minting a signed link is an act with an expiry,
   * not a fact to be cached.
   */
  updateAttachmentUrl: profileProcedure
    .input(
      z.object({
        programId: z.string().uuid(),
        attachmentId: z.string().uuid(),
        disposition: attachmentDisposition,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const attachment = await ctx.db.goalUpdateAttachment.findFirst({
        where: { id: input.attachmentId, update: { goal: { programId: input.programId } } },
        select: {
          uploadPath: true,
          uploadFilename: true,
          update: { select: { goal: { select: { enrollment: { select: { studentId: true } } } } } },
        },
      });

      if (!attachment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such file." });
      }

      const membership = await assertProgramMember(ctx, input.programId);
      if (
        membership.as === "student" &&
        attachment.update.goal.enrollment.studentId !== ctx.profile.id
      ) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such file." });
      }

      return {
        url: await signedDownloadUrl({
          path: attachment.uploadPath,
          filename: attachment.uploadFilename,
          disposition: input.disposition,
        }),
      };
    }),

  /*
    ---- Topics: what the fellow wants to raise at their next session -------------------------

    The fellow's rows, the goal's ownership exactly: `assertActiveInProgram` first, then the row
    must be theirs or it is not found. Nothing ties a topic to a session — the fellow removes one
    once it has been talked about — and nothing here is audited.
  */

  addTopic: fellowGoalProcedure
    .input(z.object({ body: topicBody }))
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);

      return ctx.db.coachingTopic.create({
        data: { enrollmentId, programId: input.programId, body: input.body },
        select: topicSelect,
      });
    }),

  editTopic: fellowGoalProcedure
    .input(z.object({ topicId: z.string().uuid(), body: topicBody }))
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      await assertOwnTopic(ctx, enrollmentId, input.topicId);

      return ctx.db.coachingTopic.update({
        where: { id: input.topicId },
        data: { body: input.body },
        select: topicSelect,
      });
    }),

  deleteTopic: fellowGoalProcedure
    .input(z.object({ topicId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const enrollmentId = await assertActiveInProgram(ctx, input.programId);
      await assertOwnTopic(ctx, enrollmentId, input.topicId);

      await ctx.db.coachingTopic.delete({ where: { id: input.topicId }, select: { id: true } });
    }),

  /*
    ---- The conversation under a goal ---------------------------------------------------------

    The one place both sides write. `assertProgramMember` says which side the caller is on, and
    the goal lookup differs by exactly that: a fellow may name their own goals, an instructor or
    admin any goal in the program. The side is recorded on the row from that answer, never from
    input. Editing and withdrawing are the author's alone. Nothing here is audited, for the reason submission
    comments are not: the other side reads a comment the moment it exists.
  */

  postGoalComment: profileProcedure
    .input(
      z.object({
        programId: z.string().uuid(),
        goalId: z.string().uuid(),
        body: commentBody,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const membership = await assertProgramMember(ctx, input.programId);

      // A removed fellow keeps reading the conversation, the rule their goals follow, and writes
      // nothing — `assertActiveInProgram`'s answer, reached by the other guard.
      if (membership.as === "student" && !membership.active) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You are no longer enrolled in this program.",
        });
      }

      const goal = await ctx.db.goal.findFirst({
        where: {
          id: input.goalId,
          programId: input.programId,
          ...(membership.as === "student" ? { enrollment: { studentId: ctx.profile.id } } : {}),
        },
        select: { id: true },
      });
      if (!goal) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such goal here." });
      }

      return ctx.db.goalComment.create({
        data: {
          goalId: goal.id,
          authorId: ctx.profile.id,
          authorRole: membership.as === "student" ? "STUDENT" : "INSTRUCTOR",
          body: input.body,
        },
        select: { id: true },
      });
    }),

  /**
   * Change the words of your own message, in place, which sets `editedAt` so both sides see
   * "Edited". A withdrawn message is refused, since an edit would bring its words back.
   *
   * A removed fellow is refused for the reason `postGoalComment` gives: they keep reading the
   * conversation and write nothing. `createdAt` is left alone, so an edit is never new again on
   * the fellow's side.
   */
  editGoalComment: profileProcedure
    .input(
      z.object({
        programId: z.string().uuid(),
        commentId: z.string().uuid(),
        body: commentBody,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const membership = await assertProgramMember(ctx, input.programId);

      if (membership.as === "student" && !membership.active) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You are no longer enrolled in this program.",
        });
      }

      const comment = await ctx.db.goalComment.findFirst({
        where: {
          id: input.commentId,
          authorId: ctx.profile.id,
          deletedAt: null,
          goal: { programId: input.programId },
        },
        select: { id: true },
      });
      if (!comment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such comment of yours." });
      }

      // `deletedAt: null` in the write too, so a withdrawal landing after the check above wins.
      const edited = await ctx.db.goalComment.updateMany({
        where: { id: comment.id, deletedAt: null },
        data: { body: input.body, editedAt: new Date() },
      });
      if (edited.count === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such comment of yours." });
      }
    }),

  /**
   * Withdraw your own message. A tombstone, so a reply is not left answering whatever floats into
   * the gap; the author only, which is what keeps this to one column and no audit event.
   */
  withdrawGoalComment: profileProcedure
    .input(z.object({ programId: z.string().uuid(), commentId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await assertProgramMember(ctx, input.programId);

      const comment = await ctx.db.goalComment.findFirst({
        where: {
          id: input.commentId,
          authorId: ctx.profile.id,
          deletedAt: null,
          goal: { programId: input.programId },
        },
        select: { id: true },
      });
      if (!comment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such comment of yours." });
      }

      await ctx.db.goalComment.update({
        where: { id: comment.id },
        data: { deletedAt: new Date() },
        select: { id: true },
      });
    }),

  /**
   * The fellow saying they have read the conversation under one of their goals, as far as one
   * comment.
   *
   * `upTo` names a comment rather than sending a clock, so anything landing between the read and
   * this write is genuinely later and stays unread; and the receipt only moves forwards, which one
   * `updateMany` with the receipt in its `where` says in a single statement. Fired from an effect
   * when the goal opens; nothing waits for it.
   */
  markGoalCommentsRead: profileProcedure
    .input(
      z.object({
        programId: z.string().uuid(),
        goalId: z.string().uuid(),
        upTo: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertProgramMember(ctx, input.programId);

      const goal = await ctx.db.goal.findFirst({
        where: {
          id: input.goalId,
          programId: input.programId,
          enrollment: { studentId: ctx.profile.id },
        },
        select: { id: true },
      });
      if (!goal) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such goal of yours." });
      }

      const comment = await ctx.db.goalComment.findFirst({
        where: { id: input.upTo, goalId: goal.id },
        select: { createdAt: true },
      });
      if (!comment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such comment here." });
      }

      await ctx.db.goal.updateMany({
        where: {
          id: goal.id,
          OR: [{ commentsReadAt: null }, { commentsReadAt: { lt: comment.createdAt } }],
        },
        data: { commentsReadAt: comment.createdAt },
      });

      return { goalId: goal.id, readAt: comment.createdAt };
    }),

  /**
   * What the sidebar draws on a fellow's Goals rows: per program, how many instructor comments
   * stand under their goals that they have not opened since. No input — it is about the caller
   * and nobody else — and nothing for an instructor, who has no receipt.
   *
   * Counted in code rather than in the query, because a `where` cannot compare a comment's
   * `createdAt` with its goal's `commentsReadAt`; a fellow's goals and comments are few.
   */
  unreadGoalComments: profileProcedure.query(async ({ ctx }) => {
    const enrollments = await ctx.db.enrollment.findMany({
      where: { studentId: ctx.profile.id },
      select: {
        programId: true,
        goals: {
          select: {
            commentsReadAt: true,
            comments: {
              where: { authorRole: "INSTRUCTOR", deletedAt: null },
              select: { createdAt: true },
            },
          },
        },
      },
    });

    return enrollments.flatMap((enrollment) => {
      const count = enrollment.goals.reduce((sum, goal) => {
        const readAt = goal.commentsReadAt;
        return (
          sum +
          goal.comments.filter((comment) => readAt === null || comment.createdAt > readAt).length
        );
      }, 0);
      return count === 0 ? [] : [{ programId: enrollment.programId, count }];
    });
  }),

  addNote: programProcedure
    .input(z.object({ studentId: z.string().uuid(), body: noteBody }))
    .mutation(async ({ ctx, input }) => {
      const enrollment = await enrollmentOf(ctx, input.programId, input.studentId);

      return inTransaction(ctx.db, async (tx) => {
        const note = await tx.instructorNote.create({
          data: {
            enrollmentId: enrollment.id,
            programId: enrollment.programId,
            body: input.body,
            authorId: ctx.profile.id,
          },
          select: { id: true },
        });

        await recordEvent(tx, {
          action: "COACHING_NOTE_CREATED",
          actor: auditActor(ctx),
          subject: fellowRef(enrollment),
          program: programRef(enrollment),
          detail: { noteId: note.id },
        });

        return note;
      });
    }),

  updateNote: programProcedure
    .input(z.object({ noteId: z.string().uuid(), body: noteBody }))
    .mutation(async ({ ctx, input }) => {
      const note = await ctx.db.instructorNote.findFirst({
        where: { id: input.noteId, programId: input.programId },
        select: { id: true, enrollment: { select: enrollmentSelect } },
      });
      if (!note) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such note here." });
      }

      await inTransaction(ctx.db, async (tx) => {
        await tx.instructorNote.update({
          where: { id: note.id },
          data: { body: input.body },
          select: { id: true },
        });
        await recordEvent(tx, {
          action: "COACHING_NOTE_UPDATED",
          actor: auditActor(ctx),
          subject: fellowRef(note.enrollment),
          program: programRef(note.enrollment),
          detail: { noteId: note.id },
        });
      });
    }),

  deleteNote: programProcedure
    .input(z.object({ noteId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const note = await ctx.db.instructorNote.findFirst({
        where: { id: input.noteId, programId: input.programId },
        select: { id: true, enrollment: { select: enrollmentSelect } },
      });
      if (!note) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such note here." });
      }

      await inTransaction(ctx.db, async (tx) => {
        await tx.instructorNote.delete({ where: { id: note.id }, select: { id: true } });
        await recordEvent(tx, {
          action: "COACHING_NOTE_DELETED",
          actor: auditActor(ctx),
          subject: fellowRef(note.enrollment),
          program: programRef(note.enrollment),
          detail: { noteId: note.id },
        });
      });
    }),

  /**
   * The fellow's half, and the whole of it. Takes no student id — there is no argument that could
   * name somebody else — and selects nothing staff-only: their own topics and goals, and completed
   * sessions as `{id, heldOn, endedAt, snapshot}`.
   *
   * **Every goal of theirs, with nothing filtered out**, because a goal is theirs from the moment
   * they write it and there is no state in which one exists but is not for them to see.
   *
   * `assertProgramMember` rather than the active check the writes use, so a removed fellow keeps
   * reading their own goals and the record of their conversations — the rule their feedback and
   * their attendance already follow — while `setGoal` and its siblings refuse them.
   */
  myGoals: profileProcedure
    .input(z.object({ programId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await assertProgramMember(ctx, input.programId);

      const [program, goals, topics, sessions] = await Promise.all([
        ctx.db.program.findUniqueOrThrow({
          where: { id: input.programId },
          select: { id: true, name: true, term: true },
        }),
        ctx.db.goal.findMany({
          where: { programId: input.programId, enrollment: { studentId: ctx.profile.id } },
          orderBy: GOALS_IN_READING_ORDER,
          select: goalSelect,
        }),
        ctx.db.coachingTopic.findMany({
          where: { programId: input.programId, enrollment: { studentId: ctx.profile.id } },
          orderBy: { createdAt: "asc" },
          select: topicSelect,
        }),
        ctx.db.coachingSession.findMany({
          where: {
            programId: input.programId,
            enrollment: { studentId: ctx.profile.id },
            endedAt: { not: null },
          },
          orderBy: [{ heldOn: "desc" }, { endedAt: "desc" }],
          /*
            The layout and the answers are read to pick out the shared ones below, and neither
            column leaves this procedure: `sharedAnswersOf` is the only thing a fellow sees of
            either, and the test over this payload holds the key set.
          */
          select: {
            id: true,
            heldOn: true,
            endedAt: true,
            snapshot: true,
            layout: true,
            answers: true,
          },
        }),
      ]);

      return {
        program,
        goals: goals.map((goal) => presentGoal(goal, ctx.profile.id)),
        topics,
        sessions: sessions.map(({ layout, answers, ...session }) => {
          const form = parseLayout(layout);
          const stored = sessionAnswersSchema.safeParse(answers);
          return {
            ...session,
            heldOn: schoolDayFromColumn(session.heldOn),
            /** The questions the form marked as shared, with the coach's answers. */
            shared: form !== null && stored.success ? sharedAnswersOf(form, stored.data) : [],
          };
        }),
      };
    }),
});
