import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { inTransaction, type Tx } from "@/lib/prisma";

import { auditActor, recordEvent } from "@/lib/audit/record";
import { DRIFT_RULE, recentAttendance, summarize } from "@/lib/attendance/summary";
import { recentChecks, type RecentChecks } from "@/lib/checks/trends";
import { classSpread } from "@/lib/class-spread";
import { attendanceStandingFor, courseFiguresFor } from "@/lib/coaching/snapshot";
import { enrollmentsIn } from "@/lib/courses/membership";
import { allUnits, cellsFor, groupByUnit, published, workOf } from "@/lib/gradebook/categories";
import {
  inRecentWindow,
  parseRecentWindow,
  presetWindow,
  WINDOW_PRESETS,
  type WindowPreset,
} from "@/lib/recent-window";
import { asRecord, barsInput, barsOf } from "@/lib/programs/bars";
import { cohortSelectionInput, parseCohortSelection } from "@/lib/programs/cohorts";
import {
  missingByGroup,
  outstandingFigures,
  readingOf,
  skillBreakdown,
  skillFigures,
  skillHistory,
  skillOutstanding,
} from "@/lib/skills";
import { loadSkillEvidence } from "@/lib/skills/evidence";
import {
  completedTitle,
  gradedCompletionByStudent,
  onTimeByStudent,
  shownCourseIds,
  type CourseStanding,
  type WorkFigures,
} from "@/lib/programs/performance";
import {
  daysBetween,
  estimatedTotal,
  project,
  TRAJECTORY_RULE,
  verdictAt,
  weekEnds,
  type Tally,
  type VerdictEvent,
} from "@/lib/programs/trajectory";
import { isMissing } from "@/lib/gradebook/summary";
import { handedIn, sectionLabel } from "@/lib/status";
import { DISCIPLINES } from "@/lib/competencies";
import { gcfReading } from "@/lib/gcf";
import { newSessionSecret } from "@/lib/attendance/code";
import {
  SCHEDULE_MAX_DAYS,
  scheduleDiff,
  scheduleOf,
  type Schedule,
} from "@/lib/attendance/schedule";
import { defaultEndsAt, isUnsettled } from "@/lib/attendance/window";
import { CATEGORY_META, UNIT_CATEGORIES } from "@/lib/course-units";
import { newJoinToken } from "@/lib/courses/join-token";
import type { CourseUnitCategory, Discipline } from "@/lib/generated/prisma/enums";
import { displayNameSchema } from "@/lib/people";
import { assertOwnsProgram, ownerOf } from "@/lib/programs/ownership";
import {
  addSchoolDays,
  dateColumnFor,
  END_OF_DAY,
  instantAtSchoolClock,
  schoolDayFromColumn,
  schoolDayOf,
  schoolDaySchema,
  type SchoolDay,
} from "@/lib/school-time";
import { removeSubmissionUploads } from "@/lib/uploads/storage";

import {
  type AuthedCtx,
  createTRPCRouter,
  instructorProcedure,
  profileProcedure,
  programProcedure,
} from "../init";
import { displayNameOf, personNameSelect, personPhotoSelect, personSelect } from "../selects";

/**
 * A program: the program a fellow is admitted to, and everything it owns above the course.
 *
 * The roster, the attendance days, the cohorts, and the instructors all belong here. What a course
 * still owns is the work — its units, its assignments, its gradebook, and its team sets — and
 * `courses.ts` is where that lives.
 *
 * **Authority is granted here and only here.** An instructor of a program may author, grade, and
 * approve in every course of it; a `CourseInstructor` row records who is actually working a course
 * and grants nothing. See `assertTeaches` in lib/courses/membership.ts for why that is the decision
 * and `ownerOf` in lib/programs/ownership.ts for what the owner can do that the rest cannot.
 */

/** The four columns a schedule lives in, as every read of one selects them. */
const scheduleSelect = {
  attendanceStartsOn: true,
  attendanceEndsOn: true,
  attendanceWeekdays: true,
  attendanceStartsAt: true,
} as const;

/**
 * What saving a schedule would do, resolved against the sessions that exist.
 *
 * `scheduleDiff` answers which days *changed their meeting status*; this answers which of those
 * days there is actually work to do about. Three lists come out, and the third is the one worth
 * having on a screen: a day the new schedule drops but somebody has already checked into is kept
 * rather than deleted, because deleting it would destroy a record a fellow created.
 *
 * **Read-only.** Both the preview and the save call it, which is what stops the sentence above the
 * button from being computed by different arithmetic from the button.
 */
async function resolveScheduleChange(
  db: Tx,
  programId: string,
  previous: Schedule | null,
  next: Schedule | null,
  today: SchoolDay,
): Promise<{ make: SchoolDay[]; remove: SchoolDay[]; blocked: SchoolDay[] }> {
  const candidates = scheduleDiff(previous, next, today);

  const existing = await db.attendanceSession.findMany({
    where: { programId, date: { gte: dateColumnFor(today) } },
    select: { id: true, date: true },
  });

  const haveADay = new Set(existing.map((session) => schoolDayFromColumn(session.date)));

  // A day that already has a session needs no second one. `@@unique([programId, date])` would
  // refuse it anyway; filtering here is what makes the count above the button honest.
  const make = candidates.make.filter((day) => !haveADay.has(day));
  const removable = candidates.remove.filter((day) => haveADay.has(day));

  const withCheckIns = await db.attendanceRecord.findMany({
    where: {
      source: "SELF_CHECK_IN",
      session: { programId, date: { in: removable.map(dateColumnFor) } },
    },
    select: { session: { select: { date: true } } },
  });

  const blockedDays = new Set(
    withCheckIns.map((record) => schoolDayFromColumn(record.session.date)),
  );

  return {
    make,
    remove: removable.filter((day) => !blockedDays.has(day)),
    blocked: removable.filter((day) => blockedDays.has(day)),
  };
}

/**
 * The four fields, validated together.
 *
 * All four or none of them, matching the `_schedule_is_whole` CHECK, so a half-filled form is
 * refused in a sentence rather than by a constraint violation. The two-year bound is what stops a
 * mistyped year building a list of a hundred thousand days.
 */
const scheduleInput = z
  .object({
    startsOn: schoolDaySchema.nullable(),
    endsOn: schoolDaySchema.nullable(),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7),
    startsAt: z
      .string()
      .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "A start time looks like 09:30.")
      .nullable(),
  })
  .refine(
    (value) =>
      (value.startsOn === null) === (value.endsOn === null) &&
      (value.startsOn === null) === (value.startsAt === null) &&
      (value.startsOn === null) === (value.weekdays.length === 0),
    "A schedule needs a first day, a last day, at least one weekday, and a start time.",
  )
  .refine(
    (value) => value.startsOn === null || value.endsOn! >= value.startsOn,
    "A program cannot finish before it begins.",
  )
  .refine((value) => {
    if (value.startsOn === null) return true;
    const span =
      (Date.parse(`${value.endsOn}T00:00:00Z`) - Date.parse(`${value.startsOn}T00:00:00Z`)) /
      86_400_000;
    return span <= SCHEDULE_MAX_DAYS;
  }, `A schedule cannot run longer than ${SCHEDULE_MAX_DAYS} days.`);

/** The schedule as the input gives it, or null when the input clears it. */
function scheduleFromInput(input: {
  startsOn: string | null;
  endsOn: string | null;
  weekdays: number[];
  startsAt: string | null;
}): Schedule | null {
  if (input.startsOn === null || input.endsOn === null || input.startsAt === null) return null;
  return {
    startsOn: input.startsOn,
    endsOn: input.endsOn,
    weekdays: input.weekdays,
    startsAt: input.startsAt,
  };
}

const programName = z.string().trim().min(1, "A program needs a name.").max(200);
const term = z.string().trim().min(1, "A program needs a term.").max(120);

export const programsRouter = createTRPCRouter({
  /**
   * Programs the caller belongs to, either enrolled as a fellow or listed as an instructor. Admins
   * see every one.
   *
   * **Archived programs are returned, labelled, rather than filtered out**, for the reason
   * `courses.listMine` returns archived courses: every procedure still admits their members, so
   * filtering here would leave a program reachable only by a URL somebody happened to keep.
   * Archiving takes something off the active list; it does not lose it.
   */
  listMine: profileProcedure.query(async ({ ctx }) => {
    const isAdmin = ctx.profile.role === "ADMIN";

    const programs = await ctx.db.program.findMany({
      where: isAdmin
        ? {}
        : {
            OR: [
              { enrollments: { some: { studentId: ctx.profile.id } } },
              { instructors: { some: { userId: ctx.profile.id } } },
            ],
          },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        term: true,
        archivedAt: true,
        /*
          ACTIVE only, and test students excluded. This figure is the one somebody quotes — a
          roster of 25 must not read as 26 because an admin previewed a course — and a fellow who
          has left is not the answer to "how many fellows does this program have".

          The course count is every course, published or not, because the reader is an instructor
          list. A fellow's own sidebar is built from `courses.listMine`, which applies publication.
        */
        _count: {
          select: {
            courses: true,
            enrollments: { where: { status: "ACTIVE", student: { testStudentNumber: null } } },
          },
        },
        // Whether the program asks for the GCF, which decides whether GCF is in its menu at all.
        performanceBars: true,
        // The caller's own enrollment, so a card can say they have left this one.
        enrollments: {
          where: { studentId: ctx.profile.id },
          select: { status: true },
          take: 1,
        },
        // Whether the caller instructs this program, which is not the same as their role: an admin
        // instructs none of them and sees all.
        instructors: {
          where: { userId: ctx.profile.id },
          select: { id: true },
          take: 1,
        },
      },
    });

    return programs.map(({ instructors, enrollments, performanceBars, ...program }) => ({
      ...program,
      /** Whether this program asks for the GCF; while it does not, GCF appears nowhere in it. */
      gcfRequired: barsOf(performanceBars).gcf.required,
      instructs: isAdmin || instructors.length > 0,
      /** Null when the caller is not a fellow of this program — an instructor, or an admin. */
      enrolledAs: enrollments[0]?.status ?? null,
    }));
  }),

  /**
   * One program the caller belongs to, with its courses.
   *
   * What the breadcrumb, the sidebar's program group, and the course switcher read. **A fellow sees
   * only the published courses**, which is the second of the three readers that have to agree about
   * `Course.publishedAt` — the others are `assertCourseMember` and `distributedToStudent`.
   */
  get: profileProcedure
    .input(z.object({ programId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const isAdmin = ctx.profile.role === "ADMIN";

      const instructs =
        isAdmin ||
        (await ctx.db.programInstructor.findFirst({
          where: { programId: input.programId, userId: ctx.profile.id },
          select: { id: true },
        })) !== null;

      const program = await ctx.db.program.findUnique({
        where: { id: input.programId },
        select: {
          id: true,
          name: true,
          term: true,
          archivedAt: true,
          courses: {
            // Instructors author unpublished courses; fellows must not see them at all.
            where: instructs ? {} : { publishedAt: { not: null } },
            // The order the program's owner put them in. See `courses.reorder`.
            orderBy: [{ position: "asc" }, { name: "asc" }],
            select: {
              id: true,
              name: true,
              slug: true,
              publishedAt: true,
              archivedAt: true,
            },
          },
        },
      });

      if (!program) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Program not found." });
      }

      if (!instructs) {
        // Every status, not just ACTIVE: a removed fellow keeps reading the program and the
        // feedback they were given. Refusing them here is what would take it back.
        const enrollment = await ctx.db.enrollment.findFirst({
          where: { programId: program.id, studentId: ctx.profile.id },
          select: { id: true },
        });

        if (!enrollment) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You are not a member of this program.",
          });
        }
      }

      return { ...program, instructs };
    }),

  /**
   * The roster: everybody who has ever joined this program, and the link that lets them.
   *
   * **Every status, and deliberately not filtered here.** A removed fellow has to appear — they are
   * who Restore acts on, and a roster that silently omitted them would make removal look like
   * deletion. The screen splits them into their own table.
   *
   * Carries each fellow's cohort, because the roster is where cohorts are managed.
   */
  roster: programProcedure.query(async ({ ctx, input }) => {
    const program = await ctx.db.program.findUnique({
      where: { id: input.programId },
      select: {
        id: true,
        name: true,
        term: true,
        archivedAt: true,
        /*
          The join link. Safe here and nowhere a fellow can reach: this procedure is
          `programProcedure`, so it is instructor-only and gated on this program. It must never
          appear in `get` or in any course payload — a link in a payload is a link that has leaked.
        */
        joinToken: true,
      },
    });

    if (!program) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Program not found." });
    }

    const enrollments = await ctx.db.enrollment.findMany({
      where: { programId: program.id },
      orderBy: [{ status: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        status: true,
        cohortId: true,
        student: { select: { ...personSelect, ...personPhotoSelect } },
      },
    });

    return { program, enrollments };
  }),

  /**
   * One fellow, across the whole program.
   *
   * **About the person rather than about their work**, which is what makes it a different read from
   * `submissions.listForStudent`. That one is a fellow's submissions in one course, opened from the
   * gradebook to grade them; this is who they are, when they arrive in the mornings, which cohort
   * they are in, and where they stand in each course of the year. Splitting them is what lets grading
   * stay per course while the roster lives above every course.
   *
   * **The attendance figures, arrival averages, and calendar days come from
   * `attendanceStandingFor`**, from this fellow's records alone, and the coaching form reads the
   * same function for its Trends.
   *
   * **A course's Overview figures rather than a submission list.** The row is a way in: what belongs
   * on this screen is "they have finished the prework, with two assignments missing", and the work
   * itself is one click away at `studentHref`. The figures come from `courseFiguresFor`, which is
   * also what the coaching session form previews and what a completed session freezes into its
   * snapshot — one computation behind three surfaces, so no two of them can disagree.
   */
  student: programProcedure
    .input(z.object({ studentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const now = new Date();

      const enrollment = await ctx.db.enrollment.findUnique({
        where: {
          programId_studentId: { programId: input.programId, studentId: input.studentId },
        },
        select: {
          id: true,
          status: true,
          createdAt: true,
          cohort: { select: { id: true, name: true } },
          student: { select: { ...personSelect, ...personPhotoSelect } },
          program: {
            select: { id: true, name: true, term: true, archivedAt: true, performanceBars: true },
          },
        },
      });

      if (!enrollment) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "That person is not on this program's roster.",
        });
      }

      const key = {
        id: enrollment.id,
        programId: input.programId,
        studentId: input.studentId,
        createdAt: enrollment.createdAt,
      };

      const [attendance, courses, gcf] = await Promise.all([
        // The shared computations the coaching form and snapshot also use; see
        // `lib/coaching/snapshot.ts` for why each is one function.
        attendanceStandingFor(ctx.db, key, now),
        courseFiguresFor(ctx.db, key, now),
        /*
          Their whole GCF history, and it names no program. A result is sat at CodeSignal on a
          fellow's own schedule and carries no program, so somebody who repeats a year has one history
          rather than two halves of it — see `gcfHref` for the same decision about the address.
        */
        // Read only for a program that asks for the GCF; for any other, GCF is nowhere on the record.
        !barsOf(enrollment.program.performanceBars).gcf.required
          ? null
          : ctx.db.gcfAttempt.findMany({
              where: { studentId: input.studentId },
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
      ]);

      const { performanceBars, ...program } = enrollment.program;

      return {
        program,
        /** The program's bar for each figure, which the Trends readings are colored against. */
        bars: barsOf(performanceBars),
        student: enrollment.student,
        enrollmentId: enrollment.id,
        enrollmentStatus: enrollment.status,
        enrolledFrom: schoolDayOf(enrollment.createdAt),
        /** Null when nobody has placed them, which is a fact the screen states in words. */
        cohort: enrollment.cohort,
        summary: attendance.summary,
        /** The last few mornings, by the whole-term drift rule, for the record's Trends section. */
        recentAttendance: attendance.recentAttendance,
        arrivals: attendance.arrivals,
        /** Every session day and what was recorded for them on it, for the record's calendar. */
        days: attendance.days,
        courses,
        gcf,
      };
    }),

  /**
   * Every real fellow on the roster, sorted into the Performance tab's buckets.
   *
   * **Every figure twice: over the chosen dates, and over the whole term.** The dates are what the
   * grid draws and the groups read; the term is what each cell compares itself against. Attendance
   * is the drift rule's count of settled sessions, per course work is `onTimeByStudent` and
   * `gradedCompletionByStudent` over the assignments due in each span, and understanding averages
   * the checks each fellow answered inside the dates. The rule itself is `standingAcross` in
   * lib/programs/performance.ts.
   *
   * **Never past the program's last day.** The last day counted is the later of the program's last
   * session and its last deadline, or today while the program is still running, so a range can
   * never reach into days where nothing could have happened and show a blank grid.
   *
   * **The last two weeks unless chosen, or the whole term once the program is over.** A program
   * whose last day has passed, or that has been archived, has nothing new in any fortnight; the
   * whole term is what anybody opening it then wants, as every course is what an archived program
   * reads by default (see `defaultCourseIds`).
   *
   * **One read per table for the whole program**, then reduced per fellow in memory. Calling
   * `courseFiguresFor` and `attendanceStandingFor` once per fellow would be the same arithmetic at
   * six queries a fellow, which for a roster of thirty is the difference between one round trip and
   * a hundred and eighty.
   *
   * **Active real fellows only.** A removed fellow is not somebody to support this week, and a test
   * student is not somebody at all — both are left out of the query rather than filtered after it.
   *
   * **Published courses only, archived ones included.** A course still being written has handed out
   * nothing, and an archived one is part of the term a fellow is being read against.
   */
  performance: programProcedure
    .input(
      z.object({
        cohort: cohortSelectionInput,
        /**
         * The dates counted over, as the address carries them. Parsed leniently rather than
         * refused: a stale or hand-edited link should show the default two weeks, not an error.
         */
        from: z.string().optional(),
        to: z.string().optional(),
        /**
         * The preset remembered in the browser, read only when the address names no dates. It is
         * counted back from the program's last day here, since only this query knows that day.
         */
        preset: z.enum(WINDOW_PRESETS).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const now = new Date();
      const programId = input.programId;

      const enrollments = await ctx.db.enrollment.findMany({
        where: {
          ...enrollmentsIn(programId, parseCohortSelection(input.cohort)),
          status: "ACTIVE",
          student: { testStudentNumber: null },
        },
        select: { id: true, cohortId: true, createdAt: true, student: { select: personSelect } },
      });

      const studentIds = enrollments.map((enrollment) => enrollment.student.id);

      const [program, courses, units, cells, checks, sessions, records, lastSession] =
        await Promise.all([
          // Whether the program is over, which decides whether archived courses are read by default.
          ctx.db.program.findUniqueOrThrow({
            where: { id: programId },
            select: { archivedAt: true, performanceBars: true },
          }),
          ctx.db.course.findMany({
            where: { programId, publishedAt: { not: null } },
            orderBy: [{ position: "asc" }, { name: "asc" }],
            select: { id: true, name: true, archivedAt: true },
          }),
          ctx.db.courseUnit.findMany({
            where: { course: { programId, publishedAt: { not: null } } },
            select: {
              id: true,
              courseId: true,
              name: true,
              position: true,
              category: true,
              assignments: {
                select: {
                  id: true,
                  title: true,
                  dueAt: true,
                  courseUnitId: true,
                  distributedAt: true,
                },
              },
            },
          }),
          ctx.db.submission.findMany({
            where: { studentId: { in: studentIds }, assignment: { course: { programId } } },
            select: {
              assignmentId: true,
              studentId: true,
              isComplete: true,
              status: true,
              submittedAt: true,
              extendedDueAt: true,
            },
          }),
          ctx.db.checkForUnderstanding.findMany({
            where: {
              resource: { courseUnit: { course: { programId, publishedAt: { not: null } } } },
            },
            select: {
              createdAt: true,
              resource: { select: { courseUnit: { select: { courseId: true } } } },
              attempts: {
                where: { studentId: { in: studentIds } },
                select: {
                  studentId: true,
                  attempt: true,
                  level: true,
                  instructorLevel: true,
                  wantsHelp: true,
                  submittedAt: true,
                },
              },
            },
          }),
          // Today and everything behind it, as `attendance.history` bounds it: a scheduled program
          // has a row for every meeting day to June, and none of those can have been missed yet.
          ctx.db.attendanceSession.findMany({
            where: { programId, date: { lte: dateColumnFor(schoolDayOf(now)) } },
            orderBy: { date: "asc" },
            select: {
              id: true,
              date: true,
              startedAt: true,
              endsAt: true,
              endedAt: true,
              lateAfterMinutes: true,
            },
          }),
          ctx.db.attendanceRecord.findMany({
            where: {
              programId,
              enrollmentId: { in: enrollments.map((enrollment) => enrollment.id) },
            },
            select: { enrollmentId: true, sessionId: true, status: true },
          }),
          // The last session on the schedule, held or not, which is one end of the program.
          ctx.db.attendanceSession.findFirst({
            where: { programId },
            orderBy: { date: "desc" },
            select: { date: true },
          }),
        ]);

      /*
        The whole term starts at the program's first session or first deadline, whichever came
        earlier: a prework course can set work before the first morning is held. It ends at the
        last session or last deadline, whichever comes later, and never after today. Both are
        today when there is neither yet.
      */
      const today = schoolDayOf(now);
      const dueDays = units.flatMap((unit) =>
        published(unit.assignments).flatMap((assignment) =>
          assignment.dueAt ? [schoolDayOf(assignment.dueAt)] : [],
        ),
      );
      const firstDays = [
        ...sessions.slice(0, 1).map((session) => schoolDayFromColumn(session.date)),
        ...dueDays,
      ];
      const lastDays = [
        ...(lastSession ? [schoolDayFromColumn(lastSession.date)] : []),
        ...dueDays,
      ];
      const termStart = firstDays.reduce(
        (earliest, day) => (day < earliest ? day : earliest),
        today,
      );
      const programEnd =
        lastDays.length === 0
          ? today
          : lastDays.reduce((latest, day) => (day > latest ? day : latest));
      const lastDay = programEnd < today ? programEnd : today;
      const term = { from: termStart, to: lastDay };

      const over = program.archivedAt !== null || programEnd < today;
      const defaultPreset: WindowPreset = over ? "term" : "twoWeeks";
      const window =
        !input.from && !input.to
          ? presetWindow(input.preset ?? defaultPreset, lastDay, termStart)
          : parseRecentWindow(input, lastDay);

      /** The work whose deadline fell inside the chosen dates. */
      const dueInWindow = <T extends { dueAt: Date | null }>(work: T[]) =>
        work.filter(
          (assignment) =>
            assignment.dueAt !== null && inRecentWindow(schoolDayOf(assignment.dueAt), window),
        );

      /*
        One reading per fellow per course, which is what the grid draws a band of columns for: the
        work over the chosen dates and over the whole term, and the checks for understanding asked
        inside the dates. Released work only, as `courseFiguresFor` takes it: the units query
        includes drafts, and a draft cannot be handed in. A course with neither released work nor
        a check draws no band.
      */
      type CourseReading = CourseStanding & { checks: RecentChecks | null };
      const readingsByStudent = new Map<string, Record<string, CourseReading>>(
        studentIds.map((studentId) => [studentId, {}]),
      );
      const shownCourses: {
        id: string;
        name: string;
        hasWork: boolean;
        hasChecks: boolean;
        /** Finished. Left out of the screen's default reading; see `defaultCourseIds`. */
        archived: boolean;
        /** The kinds of unit with released work in this course, each drawn as a column. */
        categories: CourseUnitCategory[];
      }[] = [];

      for (const course of courses) {
        const own = units.filter((unit) => unit.courseId === course.id);
        const grouped = groupByUnit(
          own.flatMap((unit) => unit.assignments),
          own,
        );
        const released = published(workOf(allUnits(grouped)));
        const courseByCategory = UNIT_CATEGORIES.map(
          (category) => [category, published(workOf(grouped[category]))] as const,
        ).filter(([, work]) => work.length > 0);

        const courseChecks = checks.filter(
          (check) => check.resource.courseUnit.courseId === course.id,
        );
        const hasWork = released.length > 0;
        const hasChecks = courseChecks.length > 0;
        if (!hasWork && !hasChecks) continue;
        shownCourses.push({
          id: course.id,
          name: course.name,
          hasWork,
          hasChecks,
          archived: course.archivedAt !== null,
          categories: courseByCategory.map(([category]) => category),
        });

        /*
          The same two counts over two sets of assignments: those due inside the dates, and every
          one released. See `onTimeByStudent` and `gradedCompletionByStudent`.
        */
        const figuresOver = (pick: <T extends { dueAt: Date | null }>(work: T[]) => T[]) => {
          const work = pick(released);
          const onTimes = onTimeByStudent(studentIds, work, cellsFor(cells, work), now);
          const completions = courseByCategory.map(([category, all]) => {
            const ofKind = pick(all);
            return [
              category,
              gradedCompletionByStudent(studentIds, ofKind, cellsFor(cells, ofKind), now),
            ] as const;
          });
          return (studentId: string): WorkFigures => ({
            onTime: onTimes.get(studentId)!,
            completion: Object.fromEntries(
              completions.map(([category, byStudent]) => [category, byStudent.get(studentId)!]),
            ),
          });
        };
        const datesFigures = figuresOver(dueInWindow);
        const termFigures = figuresOver((work) => work);

        for (const studentId of studentIds) {
          /*
            Every check the fellow answered inside the dates, by when they answered it rather than
            when it was written: checks are often written weeks before the lesson that asks them.
            All of them are averaged, not only the last few.
          */
          const answered = courseChecks
            .map((check) => ({
              createdAt: check.createdAt,
              // Not a retry made after the dates, which would stand in for the answer given in them.
              attempts: check.attempts.filter(
                (attempt) =>
                  attempt.studentId === studentId && schoolDayOf(attempt.submittedAt) <= window.to,
              ),
            }))
            .filter((check) =>
              check.attempts.some((attempt) =>
                inRecentWindow(schoolDayOf(attempt.submittedAt), window),
              ),
            );
          readingsByStudent.get(studentId)![course.id] = {
            dates: datesFigures(studentId),
            term: termFigures(studentId),
            checks: hasChecks ? recentChecks(answered, answered.length) : null,
          };
        }
      }

      /*
        Every fellow's GCF sittings, for a program that asks for the GCF. Over the whole record
        whatever the dates: a passing sitting stays passed, and a fortnight usually holds none.
      */
      const bars = barsOf(program.performanceBars);
      const gcfAttempts = bars.gcf.required
        ? await ctx.db.gcfAttempt.findMany({
            where: { studentId: { in: studentIds } },
            select: {
              studentId: true,
              kind: true,
              score: true,
              scorePossible: true,
              integrityFlagged: true,
            },
          })
        : [];

      /*
        Attendance, by `summarize` and the drift rule's window count, exactly as the fellow's record
        reads it: the settled sessions inside the dates, less any the fellow was excused for. A
        session that has not settled is not counted; see `recentAttendance`.
      */
      const summarySessions = sessions.map((session) => ({
        id: session.id,
        day: schoolDayFromColumn(session.date),
        unsettled: isUnsettled(session, now),
      }));
      const summaries = summarize(
        summarySessions,
        enrollments.map((enrollment) => ({
          enrollmentId: enrollment.id,
          studentId: enrollment.student.id,
          displayName: enrollment.student.displayName,
          email: enrollment.student.email,
          githubUsername: enrollment.student.githubUsername,
          testStudentNumber: enrollment.student.testStudentNumber,
        })),
        records,
      );
      const summaryByEnrollment = new Map(
        summaries.map((summary) => [summary.fellow.enrollmentId, summary]),
      );

      return {
        /** The days every figure below was counted over. See `RecentWindow`. */
        window,
        /** The first day of the whole term, for the Whole term preset; see `presetWindow`. */
        termStart,
        /** The last day any range can reach: see `lastDay` above. The presets count back from it. */
        lastDay,
        /** What the address with no dates in it means: the last two weeks, or a finished program's term. */
        defaultPreset,
        /** The courses the grid can draw a band for, in the program's order. */
        courses: shownCourses,
        /** A finished program is read across every course by default; see `defaultCourseIds`. */
        programArchived: program.archivedAt !== null,
        /** The program's bar for each figure, which every cell is colored against. */
        bars,
        fellows: enrollments.map((enrollment) => {
          const studentId = enrollment.student.id;
          const summary = summaryByEnrollment.get(enrollment.id)!;
          return {
            enrollmentId: enrollment.id,
            cohortId: enrollment.cohortId,
            student: enrollment.student,
            /** Sessions attended, missed, excused and late, over the dates and over the term. */
            attendance: {
              dates: recentAttendance(summary, summarySessions, window),
              term: recentAttendance(summary, summarySessions, term),
            },
            /**
             * Keyed by course id, one entry for every course in `courses`. The group and the sums
             * across courses are `standingAcross` over whichever are shown.
             */
            courses: readingsByStudent.get(studentId)!,
            /** Passing sittings against the requirement, or null for a program without one. */
            gcf: bars.gcf.required
              ? gcfReading(
                  gcfAttempts.filter((attempt) => attempt.studentId === studentId),
                  bars.gcf,
                )
              : null,
          };
        }),
      };
    }),

  /**
   * Every real fellow on the roster, with their term's figure for each skill.
   *
   * **The Skills tab of the Fellows screen.** Points earned over points possible on every approved
   * section that counts toward each skill, so far this term — read from the drafts at request time
   * by `loadSkillEvidence` and summed by `skillFigures` in lib/skills.ts, so a corrected grade is
   * read correctly and a renamed skill renames its column. Beside each figure, the fellow's missing
   * and waiting work toward it, from the same reads, summed by `outstandingFigures`. No window and
   * no bars: the grid compares each fellow with the class on screen, in the browser.
   *
   * The same roster as `performance`: active, real fellows, narrowed by the cohort picker. The
   * skills are the ones this program's discipline is offered, in the list's order.
   */
  skills: programProcedure
    .input(z.object({ cohort: cohortSelectionInput }))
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

      const studentIds = enrollments.map((enrollment) => enrollment.student.id);
      const [groups, { evidence, outstanding }] = await Promise.all([
        loadTaxonomy(ctx.db, program.discipline),
        loadSkillEvidence(ctx.db, { programId, studentIds, at: new Date() }),
      ]);
      // Grouped once, since a term's evidence is read for every fellow of the roster.
      const byStudent = new Map<string, typeof evidence>();
      for (const item of evidence) {
        const own = byStudent.get(item.studentId);
        if (own) own.push(item);
        else byStudent.set(item.studentId, [item]);
      }
      const outstandingByStudent = new Map<string, typeof outstanding>();
      for (const item of outstanding) {
        const own = outstandingByStudent.get(item.studentId);
        if (own) own.push(item);
        else outstandingByStudent.set(item.studentId, [item]);
      }

      return {
        /** This program's taxonomy: the groups in order, each holding its skills in order. */
        groups,
        fellows: enrollments.map((enrollment) => {
          const figures = skillFigures(byStudent.get(enrollment.student.id) ?? [], groups);
          const behind = outstandingFigures(
            outstandingByStudent.get(enrollment.student.id) ?? [],
            groups,
          );
          return {
            enrollmentId: enrollment.id,
            cohortId: enrollment.cohortId,
            student: enrollment.student,
            /** Keyed by skill id, one entry for every skill and sub-skill in `groups`. */
            figures: Object.fromEntries(figures.skills),
            /** Keyed by group id. Each section is counted once, whatever it is tagged with. */
            groupFigures: Object.fromEntries(figures.groups),
            /**
             * Missing and waiting work, keyed by skill id and by group id. Only the skills and
             * groups with some are present.
             */
            outstanding: Object.fromEntries(behind.skills),
            groupOutstanding: Object.fromEntries(behind.groups),
          };
        }),
      };
    }),

  /**
   * One fellow's figure for each skill, every section behind those figures in date order, and the
   * assignments still to be graded or handed in.
   *
   * **The Skills tab of the fellow's record and its skill pages.** The figures are what `skills`
   * above computes for a roster, for one person; the history is the reading of development a single
   * figure hides — each contributing assignment under the skill it counted toward, oldest due date
   * first. The outstanding lines name the missing and waiting assignments under the same skills,
   * so a skill page can say which work would add to the figure and how many points it carries.
   *
   * **Where the fellow sits in the class, for every skill, sub-skill and group.** A record has no
   * cohort picker, so the class is the program's whole roster of active, real fellows: the class
   * the Skills grid shows with every fellow picked. Each figure is read as the grid's Percent view
   * reads it (`readingOf`), and the class's median and spread are read from the roster's figures
   * that are compared, by the rule in lib/class-spread.ts, so the record's bar and the grid's
   * agree about the same fellow. The fellow is compared with that class whether or not they are on
   * it, so a fellow who has left the roster is still placed against the fellows who remain.
   *
   * Its own procedure rather than a field on `student`, because that payload feeds every tab of
   * the record and the coaching session form, and skills are read on one tab.
   */
  studentSkills: programProcedure
    .input(z.object({ studentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const enrollment = await ctx.db.enrollment.findUnique({
        where: {
          programId_studentId: { programId: input.programId, studentId: input.studentId },
        },
        select: { id: true, program: { select: { discipline: true } } },
      });
      if (!enrollment) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "That person is not on this program's roster.",
        });
      }

      const roster = await ctx.db.enrollment.findMany({
        where: {
          ...enrollmentsIn(input.programId),
          status: "ACTIVE",
          student: { testStudentNumber: null },
        },
        select: { studentId: true },
      });
      const classIds = roster.map((row) => row.studentId);
      const [groups, read] = await Promise.all([
        loadTaxonomy(ctx.db, enrollment.program.discipline),
        loadSkillEvidence(ctx.db, {
          programId: input.programId,
          studentIds: [...new Set([...classIds, input.studentId])],
          at: new Date(),
        }),
      ]);
      const readingsOf = (studentId: string) => {
        const figures = skillFigures(
          read.evidence.filter((item) => item.studentId === studentId),
          groups,
        );
        const behind = outstandingFigures(
          read.outstanding.filter((item) => item.studentId === studentId),
          groups,
        );
        const each = (ids: Iterable<string>, kind: "skills" | "groups") =>
          new Map(
            [...ids].map((id) => [
              id,
              readingOf("share", figures[kind].get(id), behind[kind].get(id)),
            ]),
          );
        return {
          figures,
          skills: each(figures.skills.keys(), "skills"),
          groups: each(figures.groups.keys(), "groups"),
        };
      };

      const own = readingsOf(input.studentId);
      const classReadings = classIds.map(readingsOf);
      /** The fellow's reading of each figure, and the class's median and spread beside it. */
      const standings = (kind: "skills" | "groups") =>
        Object.fromEntries(
          [...own[kind]].map(([id, reading]) => {
            const compared = classReadings.flatMap((fellow) => {
              const theirs = fellow[kind].get(id)!;
              return theirs.value !== null && theirs.excluded === null ? [theirs.value] : [];
            });
            return [id, { reading, spread: classSpread(compared) }];
          }),
        );
      const evidence = read.evidence.filter((item) => item.studentId === input.studentId);
      const outstanding = read.outstanding.filter((item) => item.studentId === input.studentId);

      return {
        groups,
        figures: Object.fromEntries(own.figures.skills),
        groupFigures: Object.fromEntries(own.figures.groups),
        /** Keyed by skill id, every skill and sub-skill, read and compared as the grid's Percent view. */
        standings: standings("skills"),
        /** Keyed by group id, the same for each group's figure. */
        groupStandings: standings("groups"),
        history: skillHistory(evidence, groups),
        /** Missing and waiting assignments under each skill, which the skill page lists by name. */
        outstanding: skillOutstanding(outstanding, groups),
        /** Keyed by group id, the missing assignments and their points; only groups with some. */
        groupMissing: Object.fromEntries(missingByGroup(outstanding, groups)),
      };
    }),

  /**
   * One skill or sub-skill across the roster: each fellow's figure for it, and their work on every
   * assignment section behind it.
   *
   * **The skill's page under Fellows → Skills.** The grid says where each fellow stands on a
   * skill; this says which assignments and which sections put them there, so an instructor can
   * find the section the class did worst on and the work a fellow has not handed in.
   *
   * **The same roster and the same figures as `skills`**: active, real fellows narrowed by the
   * cohort picker, with each figure and its missing and waiting work from `skillFigures` and
   * `outstandingFigures`, so a fellow's Total here is their cell on the grid. The columns and
   * cells are `skillBreakdown` in lib/skills.ts, over the same reads. Null when the program's
   * taxonomy has no skill with this id, which the page shows as not found.
   */
  skillBreakdown: programProcedure
    .input(z.object({ cohort: cohortSelectionInput, skillId: z.string() }))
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
      const groups = await loadTaxonomy(ctx.db, program.discipline);

      let place: {
        group: (typeof groups)[number];
        parent: (typeof groups)[number]["skills"][number] | null;
        skill: { id: string; name: string; definition: string; canonicalId: string };
        subSkills: { id: string; name: string }[];
      } | null = null;
      for (const group of groups) {
        for (const skill of group.skills) {
          if (skill.id === input.skillId) {
            place = { group, parent: null, skill, subSkills: skill.subSkills };
          }
          const sub = skill.subSkills.find((candidate) => candidate.id === input.skillId);
          if (sub) place = { group, parent: skill, skill: sub, subSkills: [] };
        }
      }
      if (place === null) return null;

      const studentIds = enrollments.map((enrollment) => enrollment.student.id);
      const { evidence, outstanding, assignments } = await loadSkillEvidence(ctx.db, {
        programId,
        studentIds,
        at: new Date(),
      });
      const breakdown = skillBreakdown(
        place.skill.id,
        groups,
        assignments,
        evidence,
        outstanding,
        sectionLabel,
      );

      return {
        skill: {
          id: place.skill.id,
          name: place.skill.name,
          definition: place.skill.definition,
          canonicalId: place.skill.canonicalId,
          groupName: place.group.name,
          parent: place.parent && { id: place.parent.id, name: place.parent.name },
          subSkills: place.subSkills.map((sub) => ({ id: sub.id, name: sub.name })),
        },
        /** The columns: oldest due date first, each with its sections that count toward the skill. */
        assignments: breakdown.assignments,
        fellows: enrollments.map((enrollment) => {
          const studentId = enrollment.student.id;
          const own = evidence.filter((item) => item.studentId === studentId);
          const behind = outstandingFigures(
            outstanding.filter((item) => item.studentId === studentId),
            groups,
          );
          return {
            enrollmentId: enrollment.id,
            cohortId: enrollment.cohortId,
            student: enrollment.student,
            figure: skillFigures(own, groups).skills.get(place.skill.id)!,
            outstanding: behind.skills.get(place.skill.id) ?? null,
            /** By assignment id. An absent assignment has nothing to show for this fellow yet. */
            cells: breakdown.cells[studentId] ?? {},
          };
        }),
      };
    }),

  /**
   * Where every fellow's whole-term figures will finish, for the two Trends tabs.
   *
   * **The same seven figures the Performance tab colors**, each counted over the whole term so
   * far and over the last four weeks, then carried to the program's end by `project` in
   * lib/programs/trajectory.ts. The term is what a graduation requirement is read over, and the
   * four weeks are the pace.
   *
   * **Summed over the courses shown**, which are the running courses unless the address names
   * others; see `shownCourseIds`. Attendance belongs to the program and counts whichever are shown.
   *
   * **The sessions still to come are counted from the schedule, and the work still to come is a
   * total for the year less the work due so far.** The total is the instructor's when the address
   * carries one at least as large as the work already due, and `estimatedTotal` otherwise.
   *
   * **Asked about one fellow, it also returns their history**: every figure as it stood at the end
   * of each week of the term. A week's reading counts a submission only once it had been handed
   * in, and counts it complete only once a grade saying so had been released. The release times
   * come from the audit log's GRADE_APPROVED and COMPLETION_REMARKED events, because a submission
   * row holds only its current verdict. A verdict with no event behind it is dated by `gradedAt`.
   * Extensions and attendance corrections are read as they stand today.
   *
   * **One read per table**, as `performance` does, and for the same reason.
   */
  trajectory: programProcedure
    .input(
      z.object({
        cohort: cohortSelectionInput,
        /** One fellow, whatever their enrollment status, with their history. Absent means the roster. */
        studentId: z.string().uuid().optional(),
        /** The shown courses as the address carries them, comma separated. Absent means the default. */
        courses: z.string().optional(),
        /** The work the instructor expects the shown courses to set over the whole year, by kind. */
        totals: z
          .object({
            MODULE: z.number().int().positive().optional(),
            PROJECT: z.number().int().positive().optional(),
            ASSESSMENT: z.number().int().positive().optional(),
          })
          .default({}),
      }),
    )
    .query(async ({ ctx, input }) => {
      const now = new Date();
      const programId = input.programId;
      const today = schoolDayOf(now);

      const enrollments = await ctx.db.enrollment.findMany({
        where: input.studentId
          ? { programId, studentId: input.studentId }
          : {
              ...enrollmentsIn(programId, parseCohortSelection(input.cohort)),
              status: "ACTIVE",
              student: { testStudentNumber: null },
            },
        select: { id: true, cohortId: true, student: { select: personSelect } },
      });
      const studentIds = enrollments.map((enrollment) => enrollment.student.id);

      const [program, courses, units, cells, sessions, records, verdictEvents] = await Promise.all([
        ctx.db.program.findUniqueOrThrow({
          where: { id: programId },
          select: { archivedAt: true, performanceBars: true },
        }),
        ctx.db.course.findMany({
          where: { programId, publishedAt: { not: null } },
          orderBy: [{ position: "asc" }, { name: "asc" }],
          select: { id: true, name: true, archivedAt: true },
        }),
        ctx.db.courseUnit.findMany({
          where: { course: { programId, publishedAt: { not: null } } },
          select: {
            id: true,
            courseId: true,
            name: true,
            position: true,
            category: true,
            assignments: {
              select: {
                id: true,
                title: true,
                dueAt: true,
                courseUnitId: true,
                distributedAt: true,
              },
            },
          },
        }),
        ctx.db.submission.findMany({
          where: { studentId: { in: studentIds }, assignment: { course: { programId } } },
          select: {
            id: true,
            assignmentId: true,
            studentId: true,
            isComplete: true,
            status: true,
            submittedAt: true,
            extendedDueAt: true,
            gradedAt: true,
            lastActivityAt: true,
            createdAt: true,
            updatedAt: true,
          },
        }),
        // Every session on the schedule, since the ones after today are the sessions still to come.
        ctx.db.attendanceSession.findMany({
          where: { programId },
          orderBy: { date: "asc" },
          select: {
            id: true,
            date: true,
            startedAt: true,
            endsAt: true,
            endedAt: true,
            lateAfterMinutes: true,
          },
        }),
        ctx.db.attendanceRecord.findMany({
          where: {
            programId,
            enrollmentId: { in: enrollments.map((enrollment) => enrollment.id) },
          },
          select: { enrollmentId: true, sessionId: true, status: true },
        }),
        // Only a history reads these, and only one fellow's history is ever asked for.
        input.studentId
          ? ctx.db.auditEvent.findMany({
              where: {
                action: { in: ["GRADE_APPROVED", "COMPLETION_REMARKED"] },
                subjectId: input.studentId,
              },
              orderBy: { occurredAt: "asc" },
              select: { occurredAt: true, detail: true },
            })
          : [],
      ]);

      const bars = barsOf(program.performanceBars);
      const programArchived = program.archivedAt !== null;

      /* The released work of each course with any, and every dated assignment in it, drafts included. */
      const emptyByCategory = <T>(): Record<CourseUnitCategory, T[]> => ({
        MODULE: [],
        PROJECT: [],
        ASSESSMENT: [],
      });
      type Assignment = (typeof units)[number]["assignments"][number];
      const withWork = courses.flatMap((course) => {
        const own = units.filter((unit) => unit.courseId === course.id);
        const grouped = groupByUnit(
          own.flatMap((unit) => unit.assignments),
          own,
        );
        const released = published(workOf(allUnits(grouped)));
        return released.length === 0 ? [] : [{ course, grouped, released }];
      });
      const shownCourses = withWork.map(({ course }) => ({
        id: course.id,
        name: course.name,
        archived: course.archivedAt !== null,
      }));
      const shownIds = shownCourseIds(input.courses ?? null, shownCourses, programArchived);

      const work: Assignment[] = [];
      const workByCategory = emptyByCategory<Assignment>();
      const draftsIncluded = emptyByCategory<Assignment>();
      for (const { course, grouped, released } of withWork) {
        if (!shownIds.has(course.id)) continue;
        work.push(...released);
        for (const category of UNIT_CATEGORIES) {
          workByCategory[category].push(...published(workOf(grouped[category])));
          draftsIncluded[category].push(...workOf(grouped[category]));
        }
      }
      const categories = UNIT_CATEGORIES.filter((category) => workByCategory[category].length > 0);

      /* The term's two ends, as `performance` finds them, over every published course. */
      const dueDays = units.flatMap((unit) =>
        published(unit.assignments).flatMap((assignment) =>
          assignment.dueAt ? [schoolDayOf(assignment.dueAt)] : [],
        ),
      );
      const sessionDays = sessions.map((session) => schoolDayFromColumn(session.date));
      const termStart = [...sessionDays.slice(0, 1), ...dueDays].reduce(
        (earliest, day) => (day < earliest ? day : earliest),
        today,
      );
      const programEnd = [...sessionDays.slice(-1), ...dueDays].reduce(
        (latest, day) => (day > latest ? day : latest),
        today,
      );
      /*
        The weeks the shown courses have been setting work for, from their own first deadline. The
        term's start can belong to a course the filter hides, such as a prework course that ended
        months ago, and counting its weeks would spread the shown courses' work too thin.
      */
      const shownStart = work.reduce<SchoolDay | null>((earliest, assignment) => {
        if (!assignment.dueAt) return earliest;
        const day = schoolDayOf(assignment.dueAt);
        return earliest === null || day < earliest ? day : earliest;
      }, null);
      const weeksElapsed =
        shownStart === null ? 0 : Math.max(0, daysBetween(shownStart, today)) / 7;
      const weeksRemaining = Math.max(0, daysBetween(today, programEnd)) / 7;

      const isPastDue = (assignment: Assignment, at: Date) =>
        assignment.dueAt !== null && assignment.dueAt.getTime() < at.getTime();
      const totals = categories.map((category) => {
        const dueSoFar = workByCategory[category].filter((assignment) =>
          isPastDue(assignment, now),
        ).length;
        const knownLater = draftsIncluded[category].filter(
          (assignment) => assignment.dueAt !== null && !isPastDue(assignment, now),
        ).length;
        const estimate = estimatedTotal(dueSoFar, knownLater, weeksElapsed, weeksRemaining);
        const asked = input.totals[category];
        // A total under the work already due cannot be the year's, so the estimate stands instead.
        const chosen = asked !== undefined && asked >= dueSoFar;
        const total = chosen ? asked : estimate;
        return { category, dueSoFar, estimate, total, chosen, remaining: total - dueSoFar };
      });
      const remainingOf = (category: CourseUnitCategory) =>
        totals.find((entry) => entry.category === category)?.remaining ?? 0;
      const remainingWork = totals.reduce((sum, entry) => sum + entry.remaining, 0);

      /* Attendance, by `summarize`, over the sessions that have come. */
      const pastSessions = sessions.filter((session) => schoolDayFromColumn(session.date) <= today);
      /*
        The sessions still to come are the schedule's rows after today. A program with no schedule
        has a row only for each session somebody started, so its sessions still to come are
        estimated from the rate they have been held at, as the work's are.
      */
      const scheduledAhead = sessions.length - pastSessions.length;
      /*
        A session that has come but not settled, such as this morning's before check-in closes, is
        in no fellow's count yet, so it is still to come until it settles.
      */
      const unsettledSoFar = pastSessions.filter((session) => isUnsettled(session, now)).length;
      const sessionsEstimated = scheduledAhead === 0 && weeksRemaining > 0;
      const sessionWeeks =
        pastSessions.length === 0
          ? 0
          : Math.max(0, daysBetween(schoolDayFromColumn(pastSessions[0].date), today)) / 7;
      const remainingSessions = sessionsEstimated
        ? estimatedTotal(pastSessions.length, 0, sessionWeeks, weeksRemaining) -
          pastSessions.length +
          unsettledSoFar
        : scheduledAhead + unsettledSoFar;
      const summarySessions = pastSessions.map((session) => ({
        id: session.id,
        day: schoolDayFromColumn(session.date),
        unsettled: isUnsettled(session, now),
      }));
      const summaries = summarize(
        summarySessions,
        enrollments.map((enrollment) => ({
          enrollmentId: enrollment.id,
          studentId: enrollment.student.id,
          displayName: enrollment.student.displayName,
          email: enrollment.student.email,
          githubUsername: enrollment.student.githubUsername,
          testStudentNumber: enrollment.student.testStudentNumber,
        })),
        records,
      );
      const summaryByEnrollment = new Map(
        summaries.map((summary) => [summary.fellow.enrollmentId, summary]),
      );

      const recentFrom = addSchoolDays(today, -(TRAJECTORY_RULE.recentWeeks * 7 - 1));
      const recentWindow = { from: recentFrom, to: today };
      const dueRecently = (list: Assignment[]) =>
        list.filter(
          (assignment) =>
            assignment.dueAt !== null &&
            inRecentWindow(schoolDayOf(assignment.dueAt), recentWindow),
        );

      /**
       * Every figure's count for the students given, over the work given, as it stood at one
       * instant. The whole term, the last four weeks and each week of a history are all this.
       */
      type Cell = (typeof cells)[number];
      const tallies = (
        ids: readonly string[],
        pick: (list: Assignment[]) => Assignment[],
        cellsThen: readonly Cell[],
        window: { from: SchoolDay; to: SchoolDay },
        at: Date,
      ) => {
        const picked = pick(work);
        const onTimes = onTimeByStudent(ids, picked, cellsFor(cellsThen, picked), at);
        const completions = categories.map((category) => {
          const ofKind = pick(workByCategory[category]);
          return [
            category,
            gradedCompletionByStudent(ids, ofKind, cellsFor(cellsThen, ofKind), at),
          ] as const;
        });
        return (enrollmentId: string, studentId: string): Record<string, Tally> => {
          const attendance = recentAttendance(
            summaryByEnrollment.get(enrollmentId)!,
            summarySessions,
            window,
          );
          const onTime = onTimes.get(studentId)!;
          return {
            attendance: { done: attendance.missedOf - attendance.missed, of: attendance.missedOf },
            arrivals: { done: attendance.lateOf - attendance.late, of: attendance.lateOf },
            deadlines: { done: onTime.onTime, of: onTime.due },
            submitted: { done: onTime.submitted, of: onTime.due },
            ...Object.fromEntries(
              completions.map(([category, byStudent]) => {
                const completion = byStudent.get(studentId)!;
                return [
                  `completion:${category}`,
                  { done: completion.complete, of: completion.possible },
                ];
              }),
            ),
          };
        };
      };

      const termWindow = { from: termStart, to: today };
      const termTallies = tallies(studentIds, (list) => list, cells, termWindow, now);
      const recentTallies = tallies(studentIds, dueRecently, cells, recentWindow, now);

      /** The figures in the order both screens draw them, with what each needs to be projected. */
      const figureList = [
        {
          key: "attendance",
          title: "Attendance",
          unit: "session",
          bar: bars.attendance,
          repairable: false,
          estimated: sessionsEstimated,
          remaining: remainingSessions,
          yearTotal: null,
          category: null,
        },
        {
          key: "arrivals",
          title: "On-time Arrivals",
          unit: "session",
          bar: bars.arrivals,
          repairable: false,
          estimated: sessionsEstimated,
          remaining: remainingSessions,
          yearTotal: null,
          category: null,
        },
        {
          key: "deadlines",
          title: "Deadlines Hit",
          unit: "deadline",
          bar: bars.deadlines,
          repairable: false,
          // Estimated unless the instructor has given a total for every kind of work.
          estimated: totals.some((entry) => !entry.chosen),
          remaining: remainingWork,
          yearTotal: totals.reduce((sum, entry) => sum + entry.total, 0),
          category: null,
        },
        {
          key: "submitted",
          title: "Assignments Submitted",
          unit: "assignment",
          bar: bars.submitted,
          repairable: true,
          estimated: totals.some((entry) => !entry.chosen),
          remaining: remainingWork,
          yearTotal: totals.reduce((sum, entry) => sum + entry.total, 0),
          category: null,
        },
        ...categories.map((category) => ({
          key: `completion:${category}`,
          title: completedTitle(category),
          unit: CATEGORY_META[category].partNoun,
          bar: bars.completion[category],
          repairable: true,
          estimated: !totals.find((entry) => entry.category === category)?.chosen,
          remaining: remainingOf(category),
          yearTotal: totals.find((entry) => entry.category === category)?.total ?? 0,
          category,
        })),
      ];

      /*
        Every fellow's GCF sittings, for a program that asks for the GCF: the passing ones against
        its minimum by the end, over the whole record. See `gcfReading`.
      */
      const gcfAttempts = bars.gcf.required
        ? await ctx.db.gcfAttempt.findMany({
            where: { studentId: { in: studentIds } },
            orderBy: { takenOn: "asc" },
            select: {
              studentId: true,
              kind: true,
              score: true,
              scorePossible: true,
              takenOn: true,
              integrityFlagged: true,
            },
          })
        : [];
      const gcfOf = (studentId: string) =>
        gcfAttempts.filter((attempt) => attempt.studentId === studentId);

      const fellows = enrollments.map((enrollment) => {
        const term = termTallies(enrollment.id, enrollment.student.id);
        const recent = recentTallies(enrollment.id, enrollment.student.id);
        return {
          enrollmentId: enrollment.id,
          cohortId: enrollment.cohortId,
          student: enrollment.student,
          /** Passing sittings against the requirement, or null for a program without one. */
          gcf: bars.gcf.required ? gcfReading(gcfOf(enrollment.student.id), bars.gcf) : null,
          figures: figureList.map((figure) => {
            const isAttendance = figure.key === "attendance" || figure.key === "arrivals";
            // The attendance shares keep the drift rule's minimum; see `sessionShareOf`.
            const tooFew = isAttendance && term[figure.key].of < DRIFT_RULE.windowNeedsAtLeast;
            /*
              Work still to come is the year's total less this fellow's own count, so work waiting
              on a grade or under an extension, which their count leaves out, stays in their year.
            */
            const remaining =
              figure.yearTotal === null
                ? figure.remaining
                : Math.max(0, figure.yearTotal - term[figure.key].of);
            return {
              ...figure,
              remaining,
              term: term[figure.key],
              recent: recent[figure.key],
              projection: tooFew
                ? null
                : project(
                    term[figure.key],
                    recent[figure.key],
                    remaining,
                    figure.bar,
                    figure.repairable,
                  ),
            };
          }),
        };
      });

      /* One fellow's history, their weekly rates, and their projects and assessments one by one. */
      let detail = null;
      const only = input.studentId ? enrollments[0] : undefined;
      if (only) {
        const studentId = only.student.id;
        const own = cells.filter((cell) => cell.studentId === studentId);

        const eventsBySubmission = new Map<string, VerdictEvent[]>();
        for (const event of verdictEvents) {
          const { submissionId, isComplete } = asRecord(event.detail);
          if (typeof submissionId !== "string" || typeof isComplete !== "boolean") continue;
          const list = eventsBySubmission.get(submissionId) ?? [];
          list.push({ at: event.occurredAt.getTime(), isComplete });
          eventsBySubmission.set(submissionId, list);
        }
        /*
          When the work arrived. `updatedAt` is left out because a later write unrelated to handing
          in, such as a sync with Salesforce, moves it.
        */
        const handedInAt = (cell: Cell) =>
          (cell.submittedAt ?? cell.lastActivityAt ?? cell.gradedAt ?? cell.createdAt).getTime();
        /*
          The released verdicts in order, ending with the row's own. Deleting released feedback and
          resubmitting both clear the verdict without writing an event, so a row that disagrees
          with its last event changed after it, by the time the row was last written.
        */
        const verdictsOf = (cell: Cell): VerdictEvent[] => {
          const events = eventsBySubmission.get(cell.id);
          if (!events) {
            return cell.isComplete === null
              ? []
              : [{ at: (cell.gradedAt ?? cell.updatedAt).getTime(), isComplete: cell.isComplete }];
          }
          const last = events[events.length - 1];
          if (last.isComplete === cell.isComplete) return events;
          return [
            ...events,
            { at: Math.max(last.at, cell.updatedAt.getTime()), isComplete: cell.isComplete },
          ];
        };
        const cellsAsOf = (at: Date): Cell[] =>
          own.map((cell) => {
            const arrived = handedIn(cell.status) && handedInAt(cell) <= at.getTime();
            return arrived
              ? { ...cell, isComplete: verdictAt(verdictsOf(cell), at.getTime()) }
              : { ...cell, status: "NOT_STARTED", submittedAt: null, isComplete: null };
          });

        const days = weekEnds(termStart, today);
        const history: Record<string, Tally[]> = Object.fromEntries(
          figureList.map((figure) => [figure.key, []]),
        );
        for (const day of days) {
          // The last point is today's figures exactly, so the line ends where the projection starts.
          const isToday = day === today;
          const at = isToday ? now : instantAtSchoolClock(day, END_OF_DAY);
          const reading = tallies(
            [studentId],
            (list) => list,
            isToday ? own : cellsAsOf(at),
            { from: termStart, to: day },
            at,
          )(only.id, studentId);
          for (const figure of figureList) history[figure.key].push(reading[figure.key]);
        }

        /* How many assignments a week the fellow handed in, and had graded complete, lately. */
        const recentStart = instantAtSchoolClock(recentFrom, "00:00").getTime();
        const perWeek = (list: Assignment[], counts: (cell: Cell) => boolean) =>
          cellsFor(own, list).filter(counts).length / TRAJECTORY_RULE.recentWeeks;
        const rates: Record<string, number> = {
          submitted: perWeek(
            work,
            (cell) => handedIn(cell.status) && handedInAt(cell) >= recentStart,
          ),
          ...Object.fromEntries(
            categories.map((category) => [
              `completion:${category}`,
              perWeek(
                workByCategory[category],
                (cell) =>
                  cell.isComplete === true && verdictAt(verdictsOf(cell), recentStart) !== true,
              ),
            ]),
          ),
        };

        const cellByAssignment = new Map(own.map((cell) => [cell.assignmentId, cell]));
        const items = Object.fromEntries(
          categories.map((category) => [
            category,
            workByCategory[category]
              .filter((assignment) => isPastDue(assignment, now))
              .sort((a, b) => a.dueAt!.getTime() - b.dueAt!.getTime())
              .map((assignment) => {
                const cell = cellByAssignment.get(assignment.id);
                let state: "complete" | "incomplete" | "ungraded" | "missing" | "extended";
                if (cell && handedIn(cell.status)) {
                  state =
                    cell.isComplete === null
                      ? "ungraded"
                      : cell.isComplete
                        ? "complete"
                        : "incomplete";
                } else {
                  state = isMissing(assignment, cell, now) ? "missing" : "extended";
                }
                return { id: assignment.id, title: assignment.title, state };
              }),
          ]),
        ) as Partial<
          Record<
            CourseUnitCategory,
            {
              id: string;
              title: string;
              state: "complete" | "incomplete" | "ungraded" | "missing" | "extended";
            }[]
          >
        >;

        /* Their sittings in the order sat, each marked by whether it reached its kind's target. */
        const sittings = gcfOf(studentId).map((attempt) => ({
          takenOn: schoolDayFromColumn(attempt.takenOn),
          kind: attempt.kind,
          score: attempt.score,
          integrityFlagged: attempt.integrityFlagged,
          passed:
            !attempt.integrityFlagged &&
            attempt.score >= (attempt.kind === "PROCTORED" ? bars.gcf.proctored : bars.gcf.mock),
        }));

        detail = { days, history, rates, items, sittings };
      }

      return {
        today,
        termStart,
        /** The later of the last scheduled session and the last deadline, and never before today. */
        programEnd,
        weeksRemaining,
        /** The courses the filter offers, in the program's order. */
        courses: shownCourses,
        programArchived,
        /** The year's work by kind: what is due so far, the estimate, and the total projected with. */
        totals,
        /** The program's GCF requirement; GCF is drawn only while `required` is true. */
        gcf: bars.gcf,
        fellows,
        /** Present when one fellow was asked about. */
        detail,
      };
    }),

  /**
   * Change what a fellow is called.
   *
   * **The one write on a fellow's record that reaches outside the program it is made from**, and
   * that is the thing to hold in view rather than the size of the change. A display name is one
   * column on a profile, so a correction made here is what this person is called in every other
   * program, in every gradebook, and on their own Profile screen — and it replaces a name they may
   * have typed themselves when they joined.
   *
   * Allowed anyway, and to any instructor of the program rather than to admins alone, because the
   * names that need correcting are found by the people teaching the fellow: a signup that filled
   * the column from a GitHub login, a misspelling, a fellow who typed their name in lower case and
   * now appears that way at the top of a gradebook column. Sending that to an admin makes a
   * five-second fix a message to somebody else.
   *
   * **The enrollment is the access check as well as the reason for the screen.** `programProcedure`
   * has already established that the caller instructs *this program*; this establishes that the
   * person they named is on its roster, so an instructor cannot rename an arbitrary account by
   * knowing its id. Any enrollment status, deliberately: a fellow who has left still has a record
   * that renders, and a name misspelled on it is exactly as wrong as one on an active fellow.
   *
   * `displayNameSchema` rather than a rule written here, so this and the fellow's own Profile
   * screen cannot come to accept different names — and, as there, there is no way to *clear* a
   * name, because the signup trigger fills the column for everybody and an empty one would mean
   * being listed on a roster as an email address.
   *
   * Deliberately not `updateDisplayName` on the root router with the id made into an input. That
   * procedure takes the id from the verified session and never from input, which is the property
   * that makes it safe for `role` to sit on the same table; widening it would take the property
   * away from the caller that has it right.
   */
  /**
   * Mark this program as one somebody is trying out, or take the mark off.
   *
   * **What it changes is the Salesforce feed and nothing else.** Everything hanging off the
   * program — its courses, its roster, its assignments, its mornings, its grades — stops reaching
   * the system of record, which is what a rehearsal term wants. Inside this application nothing
   * changes: it still appears in the gradebook and still counts in attendance figures. See
   * `Program.isTest`.
   *
   * **Marking a real program by mistake is silent**, which is why the control that calls this says
   * so rather than reading "Test". The feed simply stops carrying it, and Salesforce keeps whatever
   * it already holds — the feed has no way to say a record should stop existing.
   */
  setTest: programProcedure
    .input(z.object({ isTest: z.boolean() }))
    .mutation(async ({ ctx, input }) =>
      ctx.db.program.update({
        where: { id: input.programId },
        data: { isTest: input.isTest },
        select: { id: true, name: true, isTest: true },
      }),
    ),

  renameStudent: programProcedure
    .input(z.object({ studentId: z.string().uuid(), displayName: displayNameSchema }))
    .mutation(async ({ ctx, input }) => {
      const enrollment = await ctx.db.enrollment.findUnique({
        where: {
          programId_studentId: { programId: input.programId, studentId: input.studentId },
        },
        select: { id: true },
      });

      /*
        The same refusal, in the same words, that `student` above gives for the same person. The
        two are read one after the other by the screen this serves, and an instructor who followed
        a stale link should not be told two different things about the same fellow.
      */
      if (!enrollment) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "That person is not on this program's roster.",
        });
      }

      return ctx.db.profile.update({
        where: { id: input.studentId },
        // One column, named explicitly. Nothing else on a profile is this screen's to touch, and
        // `role` in particular sits on the same table.
        data: { displayName: input.displayName },
        select: { id: true, displayName: true },
      });
    }),

  /**
   * The program itself: what it is called, its two links, who instructs it, and which of them
   * teaches which course.
   *
   * **Both tokens are returned here and nowhere else.** `programProcedure` is what makes that safe:
   * instructor-only and gated on this program. The instructor link is the sharper of the two — it
   * admits somebody to every fellow's grades in every course — so it appears in no other payload.
   */
  settings: programProcedure.query(async ({ ctx, input }) => {
    const program = await ctx.db.program.findUnique({
      where: { id: input.programId },
      select: {
        id: true,
        name: true,
        term: true,
        archivedAt: true,
        createdAt: true,
        discipline: true,
        isTest: true,
        joinToken: true,
        instructorToken: true,
        // The grading rules every report in the program follows. Null until an admin chooses.
        ruleSetId: true,
        performanceBars: true,
        instructors: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          select: {
            id: true,
            isPrimary: true,
            createdAt: true,
            user: { select: { ...personSelect, ...personPhotoSelect } },
            teaches: { select: { courseId: true } },
          },
        },
        courses: {
          // The order the program's owner put them in, and the order the card lets them drag.
          orderBy: [{ position: "asc" }, { name: "asc" }],
          select: { id: true, name: true, slug: true, publishedAt: true, archivedAt: true },
        },
      },
    });

    if (!program) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Program not found." });
    }

    /*
      Derived by the same function the guards use, rather than read off `isPrimary` here.

      The owner is `isPrimary` **or** the longest-serving instructor when no row holds it, and a
      screen that knew only the first half would show a program with no owner and offer an Archive
      button that the procedure then refuses. Null only for a program with no instructors at all,
      which `removeInstructor` refuses to create.
    */
    const ownerId =
      ownerOf(program.instructors.map((row) => ({ ...row, userId: row.user.id })))?.userId ?? null;

    /*
      No attendance here. When the program meets, what time class starts and when somebody counts
      as late are read from `attendance.grid`, because the screen that sets them is the Attendance
      screen — see `AttendancePointer` in `program-settings.tsx` for why they moved.
    */
    const { performanceBars, ...rest } = program;

    return {
      program: rest,
      /** The program's bar for each Performance figure, for the Meeting the bar card. */
      bars: barsOf(performanceBars),
      /** Which of the instructors is the caller, so the screen never offers to remove them by surprise. */
      callerId: ctx.profile.id,
      /** Which of them owns it. */
      ownerId,
      /**
       * Whether this caller may do the things ownership gates — archive, delete, hand the program
       * on, decide who teaches what, remove another instructor.
       *
       * Not `ownerId === callerId` in the browser, because an admin acts as owner on every program
       * and holds no `ProgramInstructor` row on any of them. A screen deriving it that way would
       * hide the Archive button from the one reader who is the recovery path when an owner has left.
       */
      callerActsAsOwner: ownerId === ctx.profile.id || ctx.profile.role === "ADMIN",
      /** Whether the caller may choose the program's grading rules, which is an admin's call. */
      callerIsAdmin: ctx.profile.role === "ADMIN",
    };
  }),

  /**
   * Choose the rule set every report in this program follows.
   *
   * **Admins only, and `programProcedure` for the program check**, so an admin names a program
   * that exists and nobody else names one at all. An instructor's way to a different voice is a
   * rule set on their own rubric; the program's default is the organization's, and it reaches
   * every rubric that has not chosen otherwise.
   *
   * Takes effect on the next report generated. A draft already written keeps the version it was
   * written against, and the review screen says a newer one exists.
   */
  setRuleSet: programProcedure
    .input(z.object({ ruleSetId: z.string().uuid().nullable() }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.profile.role !== "ADMIN") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only an admin can choose a program's grading rules.",
        });
      }
      if (input.ruleSetId) {
        const ruleSet = await ctx.db.ruleSet.findUnique({
          where: { id: input.ruleSetId },
          select: { id: true },
        });
        if (!ruleSet) {
          throw new TRPCError({ code: "NOT_FOUND", message: "That rule set does not exist." });
        }
      }
      await ctx.db.program.update({
        where: { id: input.programId },
        data: { ruleSetId: input.ruleSetId },
      });
      return { ruleSetId: input.ruleSetId };
    }),

  // =====================================================================================
  // Creating and retiring a program
  // =====================================================================================

  /**
   * Creates a program, empty.
   *
   * **The creator becomes the primary instructor in the same transaction**, and that is not a
   * convenience: every authoring procedure checks `ProgramInstructor` rather than the role, so a
   * program whose row was not written is one its own creator cannot add a course to — and it looks
   * entirely normal until they try.
   *
   * **No courses are copied.** Carrying a term forward is `courses.create` copying a previous
   * course, once per course; a program-level copy is a small addition on top of that and needs no
   * schema change, so it is deliberately not here yet.
   */
  create: instructorProcedure
    .input(z.object({ name: programName, term, discipline: z.enum(DISCIPLINES) }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.db.program.create({
          data: {
            name: input.name,
            term: input.term,
            discipline: input.discipline,
            joinToken: newJoinToken(),
            instructorToken: newJoinToken(),
            instructors: { create: { userId: ctx.profile.id, isPrimary: true } },
          },
          select: { id: true, name: true, term: true, discipline: true },
        });
      } catch (err) {
        if ((err as { code?: string }).code === "P2002") {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              `There is already a "${input.name}" starting "${input.term}". A program ` +
              `runs every term under the same name, so the term is what tells two of ` +
              `them apart — check whether the one you want already exists.`,
          });
        }
        throw err;
      }
    }),

  /**
   * Retires a program, or brings it back.
   *
   * The program leaves every active list and stays readable to the people who were in it; nothing
   * new can be submitted in any of its courses. Reversible on purpose — a tidying action that cannot
   * be undone gets avoided rather than used.
   *
   * **Owner only, in both directions.** This is the one action a single instructor takes that changes
   * what every fellow on the roster sees. Reopening is the same gate because it is the same mutation
   * with a boolean, and the consequence is worth knowing rather than discovering: a co-teacher finds
   * an archived program in their list, reads all of it, and cannot bring it back.
   */
  setArchived: instructorProcedure
    .input(z.object({ programId: z.string().uuid(), archived: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await assertOwnsProgram(ctx, input.programId, input.archived ? "archive" : "reopen");

      return ctx.db.program.update({
        where: { id: input.programId },
        data: { archivedAt: input.archived ? new Date() : null },
        select: { id: true, name: true, archivedAt: true },
      });
    }),

  /**
   * The share of each figure a fellow must reach to meet the bar, saved together.
   *
   * Read live by every screen that colors a figure, so a change recolors every date range on the
   * Performance tab, earlier ones included, and the next load of each fellow's Trends card.
   *
   * **Merged into what is stored rather than written over it**, so a key for a figure this release
   * no longer measures stays in the program as a record of what it measured.
   */
  setBars: programProcedure
    .input(z.object({ bars: barsInput }))
    .mutation(async ({ ctx, input }) => {
      const current = await ctx.db.program.findUniqueOrThrow({
        where: { id: input.programId },
        select: { performanceBars: true },
      });
      const stored = asRecord(current.performanceBars);
      const storedCompletion = asRecord(stored.completion);

      const program = await ctx.db.program.update({
        where: { id: input.programId },
        data: {
          performanceBars: {
            ...stored,
            ...input.bars,
            completion: { ...storedCompletion, ...input.bars.completion },
            gcf: { ...asRecord(stored.gcf), ...input.bars.gcf },
          },
        },
        select: { id: true, performanceBars: true },
      });
      return { id: program.id, bars: barsOf(program.performanceBars) };
    }),

  /**
   * How long after check-in opens a fellow still counts as on time.
   *
   * The program's own norm rather than an application-wide constant, because it is one: a program
   * that starts with fifteen minutes of standup and one that starts with a quiz disagree about when
   * the door closes, and neither is wrong. One value now rather than one per course, because there
   * is one morning.
   *
   * **It applies to sessions started from now on and rewrites nothing.** Each session copies this
   * number when it starts, so a term of recorded lateness cannot be changed by moving a setting —
   * see the comment on `AttendanceSession.lateAfterMinutes`. Correcting one morning that was
   * recorded wrongly is `attendance.updateSession`, which is a different act and says so.
   *
   * Instructor-gated rather than owner-only, unlike archiving. It changes what a future session
   * records, not what any fellow can already see.
   */
  /**
   * How long after the day starts a fellow still counts as on time.
   *
   * **It reaches the days that have not begun.** Under a schedule the sessions for the rest of the
   * term already exist, each holding a copy of this number, so a change that only affected days
   * made after it would never reach any of them. Days already begun keep what they ran under,
   * which is the whole reason the column is copied rather than read through.
   */
  setAttendanceLateAfter: programProcedure
    .input(z.object({ minutes: z.number().int().min(0).max(120) }))
    .mutation(async ({ ctx, input }) => {
      const today = schoolDayOf(new Date());

      return inTransaction(ctx.db, async (tx) => {
        const program = await tx.program.update({
          where: { id: input.programId },
          data: { attendanceLateAfterMinutes: input.minutes },
          select: { id: true, attendanceLateAfterMinutes: true },
        });

        await tx.attendanceSession.updateMany({
          where: { programId: input.programId, date: { gt: dateColumnFor(today) } },
          data: { lateAfterMinutes: input.minutes },
        });

        return program;
      });
    }),

  /**
   * What saving this schedule would make and remove, without saving it.
   *
   * A query rather than a flag on the mutation, so the settings screen can recompute the sentence
   * above the button as somebody types without anything being written by a keystroke.
   */
  attendanceSchedulePreview: programProcedure.input(scheduleInput).query(async ({ ctx, input }) => {
    const program = await ctx.db.program.findUniqueOrThrow({
      where: { id: input.programId },
      select: scheduleSelect,
    });

    return resolveScheduleChange(
      ctx.db,
      input.programId,
      scheduleOf(program),
      scheduleFromInput(input),
      schoolDayOf(new Date()),
    );
  }),

  /**
   * Declare when this program meets, and make the days.
   *
   * **The save changes exactly the days whose meeting status changed**, which is what lets it be
   * run twice, and what keeps a holiday an instructor removed removed: that day meets under both
   * the old schedule and the new, so neither list mentions it. See `scheduleDiff`.
   *
   * Three things happen, in one transaction:
   *
   * 1. A session is made for every meeting day from today that did not meet before and has no
   *    session, each with its own day's start time and the backstop eight hours later.
   * 2. Every session after today whose day no longer meets is deleted — unless a fellow checked
   *    themselves into it, which `resolveScheduleChange` reports separately rather than
   *    destroying.
   * 3. Every remaining session after today has its clock rewritten to the new start time and its
   *    lateness threshold re-copied.
   *
   * **Today is made but never rewritten and never removed.** It may already hold check-ins
   * measured against the clock it has, and the rule that a recorded morning is never silently
   * restated is the same one `AttendanceSession.lateAfterMinutes` exists for. An instructor who
   * needs today moved edits it on the day screen, which recomputes statuses as it does now.
   */
  setAttendanceSchedule: programProcedure.input(scheduleInput).mutation(async ({ ctx, input }) => {
    const today = schoolDayOf(new Date());

    const program = await ctx.db.program.findUniqueOrThrow({
      where: { id: input.programId },
      select: {
        id: true,
        name: true,
        archivedAt: true,
        attendanceLateAfterMinutes: true,
        ...scheduleSelect,
      },
    });

    if (program.archivedAt !== null) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `${program.name} has finished, so its attendance schedule cannot be changed.`,
      });
    }

    const next = scheduleFromInput(input);

    return inTransaction(ctx.db, async (tx) => {
      const change = await resolveScheduleChange(
        tx,
        input.programId,
        scheduleOf(program),
        next,
        today,
      );

      await tx.program.update({
        where: { id: input.programId },
        data: {
          attendanceStartsOn: next ? dateColumnFor(next.startsOn) : null,
          attendanceEndsOn: next ? dateColumnFor(next.endsOn) : null,
          attendanceWeekdays: next ? next.weekdays : [],
          attendanceStartsAt: next ? next.startsAt : null,
        },
        select: { id: true },
      });

      if (next && change.make.length > 0) {
        await tx.attendanceSession.createMany({
          data: change.make.map((day) => {
            const startedAt = instantAtSchoolClock(day, next.startsAt);
            return {
              programId: input.programId,
              date: dateColumnFor(day),
              startedAt,
              endsAt: defaultEndsAt(startedAt),
              lateAfterMinutes: program.attendanceLateAfterMinutes,
              codeSecret: newSessionSecret(),
              // The schedule opened this day, not a person, and the column means who.
              startedById: null,
              note: null,
            };
          }),
          // Belt and braces against one save racing another: the unique index settles it and
          // this transaction survives, for the reason `attendance.start` explains at length.
          skipDuplicates: true,
        });
      }

      if (change.remove.length > 0) {
        await tx.attendanceSession.deleteMany({
          where: {
            programId: input.programId,
            date: { in: change.remove.map(dateColumnFor) },
          },
        });
      }

      /*
          Rewrite the clock of every day still standing after today. One statement per day rather
          than one for all of them, because each day's 9:30 is a different instant — and across a
          daylight-saving change two days' 9:30 differ by an hour, which a single `SET` could not
          express.
        */
      if (next) {
        const standing = await tx.attendanceSession.findMany({
          where: { programId: input.programId, date: { gt: dateColumnFor(today) } },
          select: { id: true, date: true },
        });

        for (const session of standing) {
          const startedAt = instantAtSchoolClock(schoolDayFromColumn(session.date), next.startsAt);
          await tx.attendanceSession.update({
            where: { id: session.id },
            data: {
              startedAt,
              endsAt: defaultEndsAt(startedAt),
              lateAfterMinutes: program.attendanceLateAfterMinutes,
            },
            select: { id: true },
          });
        }
      }

      await recordEvent(tx, {
        action: "PROGRAM_ATTENDANCE_SCHEDULE_SET",
        actor: auditActor(ctx),
        subject: { id: program.id, label: program.name },
        program: { id: program.id, label: program.name },
        detail: {
          startsOn: next?.startsOn ?? null,
          endsOn: next?.endsOn ?? null,
          weekdays: next?.weekdays ?? [],
          startsAt: next?.startsAt ?? null,
          made: change.make.length,
          removed: change.remove,
          keptBecauseAttended: change.blocked,
        },
      });

      return change;
    });
  }),

  /**
   * Which fellowship this run is, and so which competencies its fellows are offered.
   *
   * **A field rather than a fact, where the name and the term are facts.** Those two are in the
   * unique key, in the join link, and in every repository name, so getting one wrong is a program
   * created again. This changes one thing: which competencies the picker shows. Goals already set
   * are untouched either way, because a goal keeps its own copy of the wording.
   */
  setDiscipline: programProcedure
    .input(z.object({ discipline: z.enum(DISCIPLINES) }))
    .mutation(async ({ ctx, input }) =>
      ctx.db.program.update({
        where: { id: input.programId },
        data: { discipline: input.discipline },
        select: { id: true, discipline: true },
      }),
    ),

  /**
   * Replaces the join link, invalidating the old one.
   *
   * **The only control over who can use it.** Anyone holding the link and named on the roster joins
   * immediately, so a link that reached the wrong person is dealt with by replacing it and removing
   * whoever got in. Fellows already enrolled are unaffected — the token is how you *join*, not how
   * you stay.
   */
  regenerateJoinToken: programProcedure.mutation(async ({ ctx, input }) => {
    return inTransaction(ctx.db, async (tx) => {
      const program = await tx.program.update({
        where: { id: input.programId },
        data: { joinToken: newJoinToken() },
        select: { id: true, name: true, joinToken: true },
      });

      /*
        Worth recording because rotating the link is what an instructor does *after* something has
        gone wrong — a link forwarded to the wrong person, a link posted somewhere public. The event
        is the timestamp that says when the old one stopped working, which is the question asked when
        working out how somebody got onto a roster.

        The token itself is not recorded, new or old, for the reason `createInvite` does not record
        one: it is the whole credential.
      */
      await recordEvent(tx, {
        action: "JOIN_TOKEN_REGENERATED",
        actor: auditActor(ctx),
        program: { id: program.id, label: program.name },
      });

      return { id: program.id, joinToken: program.joinToken };
    });
  }),

  // =====================================================================================
  // Instructors: who may teach in this program, and who teaches what
  //
  // A second link, deliberately not the join link, because the two grant opposite things. The join
  // link admits a stranger to the roster as a fellow; this one admits them to authoring, to the
  // gradebook, and to every fellow's grade in every course of the program.
  //
  // **It grants a program, never a role.** Only an account that already holds INSTRUCTOR or ADMIN
  // can redeem it. A fellow opening it is refused and told what is actually needed, rather than
  // promoted — a link that made somebody staff would be a second path to staff access with no admin
  // involved, which is exactly what `adminProcedure` and `InstructorInvite` exist to control.
  //
  // Reusable rather than single use, unlike an instructor invitation. A program gains co-teachers one
  // at a time across a term and the sender is the same person either way; what bounds this link is
  // the role check rather than the token being spent, and `regenerateInstructorToken` is the control
  // over a link that reached the wrong person.
  // =====================================================================================

  /**
   * What an instructor link points at, before anybody redeems it.
   *
   * `profileProcedure`, because the caller is by definition not yet an instructor of this program —
   * that is what they are here to change. Returns null on an unknown token so a replaced link reads
   * as "this link no longer works" rather than as an error page.
   *
   * It reports `eligible` rather than refusing, so the screen can explain the one refusal that has
   * an answer: a fellow's account cannot be made staff from here, and saying so on arrival beats a
   * failed button.
   *
   * The select is deliberately narrow — a name and a display name, no email addresses — because a
   * stranger holding a link should not be handed a way to read who runs the program.
   */
  previewInstructorLink: profileProcedure
    .input(z.object({ token: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const program = await ctx.db.program.findUnique({
        where: { instructorToken: input.token },
        select: {
          id: true,
          name: true,
          term: true,
          archivedAt: true,
          instructors: {
            where: { isPrimary: true },
            take: 1,
            select: { user: { select: { displayName: true } } },
          },
        },
      });

      if (!program) return null;

      const already = await ctx.db.programInstructor.findUnique({
        where: { programId_userId: { programId: program.id, userId: ctx.profile.id } },
        select: { id: true },
      });

      return {
        programId: program.id,
        name: program.name,
        term: program.term,
        archived: program.archivedAt !== null,
        owner: program.instructors[0]?.user.displayName ?? null,
        /** Whether this account may hold the grant at all — staff only. */
        eligible: ctx.profile.role === "INSTRUCTOR" || ctx.profile.role === "ADMIN",
        /** So the screen says "you already instruct this" rather than offering to join again. */
        alreadyInstructs: already !== null,
      };
    }),

  /**
   * Redeems an instructor link, adding the caller to the program as an instructor.
   *
   * **Idempotent**, the same way `enrollments.join` is and for the same reason:
   * `@@unique([programId, userId])` means a second redemption returns the row that exists rather
   * than adding another, so a bookmarked link is not a case to handle.
   *
   * `isPrimary: false`, always. The owner is whoever created the program, and that is a fact
   * about how it came to exist rather than a rank a link can confer.
   *
   * **It adds them to the program and to no course.** Which courses somebody teaches is the owner's
   * decision on the program's settings screen — see `setCourseInstructors` — and it grants nothing
   * anyway, so guessing here would only put a name on a course nobody put it on.
   */
  acceptInstructorLink: profileProcedure
    .input(z.object({ token: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const program = await ctx.db.program.findUnique({
        where: { instructorToken: input.token },
        select: { id: true, name: true, archivedAt: true },
      });

      /*
        The same message whether the link was never real or has been replaced. From here they are
        the same fact, and telling them apart would say something about a program the caller has no
        connection to.
      */
      if (!program) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "That instructor link does not work. It may have been replaced — ask whoever sent " +
            "it for the current one.",
        });
      }

      /*
        A fellow is refused rather than promoted, and told what would actually help.

        This is the guard the whole design rests on. Raising a role here would mean any instructor
        could hand out staff access to anybody by forwarding a link, with no admin involved and no
        record of it beyond a `ProgramInstructor` row.
      */
      if (ctx.profile.role !== "INSTRUCTOR" && ctx.profile.role !== "ADMIN") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            `This link adds an instructor to ${program.name}, and your account is not an ` +
            `instructor account. An admin has to send you an instructor invitation first — once ` +
            `you have used that, this link will work.`,
        });
      }

      if (program.archivedAt !== null) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${program.name} is archived, so it is not taking new instructors.`,
        });
      }

      /*
        An enrolled fellow of this program is refused, the mirror of `enrollments.join` refusing an
        instructor. Being both would put their own submissions in the queue they are meant to be
        working through.
      */
      const enrolled = await ctx.db.enrollment.findUnique({
        where: { programId_studentId: { programId: program.id, studentId: ctx.profile.id } },
        select: { id: true },
      });
      if (enrolled) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            `You are enrolled as a fellow in ${program.name}, so you cannot also teach in it. ` +
            `Ask an instructor to remove your enrollment first.`,
        });
      }

      const existing = await ctx.db.programInstructor.findUnique({
        where: { programId_userId: { programId: program.id, userId: ctx.profile.id } },
        select: { id: true },
      });

      if (existing) {
        return { programId: program.id, name: program.name, added: false };
      }

      await ctx.db.programInstructor.create({
        data: { programId: program.id, userId: ctx.profile.id, isPrimary: false },
        select: { id: true },
      });

      return { programId: program.id, name: program.name, added: true };
    }),

  /**
   * Replaces the instructor link, invalidating the old one.
   *
   * The only control over who can use it, exactly as with the join link: anybody holding it who is
   * already staff is added immediately, so a link that reached the wrong person is dealt with by
   * replacing it and removing whoever got in. Instructors already on the program are unaffected —
   * the token is how you are added, not how you stay.
   */
  regenerateInstructorToken: programProcedure.mutation(async ({ ctx, input }) => {
    return ctx.db.program.update({
      where: { id: input.programId },
      data: { instructorToken: newJoinToken() },
      select: { id: true, instructorToken: true },
    });
  }),

  /**
   * Sets which of the program's instructors teach one of its courses.
   *
   * **This grants nothing.** Every instructor of the program can already author and grade in every
   * course of it. What it decides is whose name is on the course, who is added as a collaborator on
   * the repositories it generates — see `lib/assignments/accept.ts` — and which course an
   * instructor's screens open on. Getting it wrong costs a GitHub notification, not access.
   *
   * The whole list rather than "add this one", for the reason `cohorts.setPlacements` takes the whole
   * placement: it is idempotent and cannot leave a half-applied state.
   *
   * **Every id must already instruct the program**, which the composite foreign key makes
   * unrepresentable anyway — `(programId, userId)` references `program_instructors`. This is what
   * turns the database's refusal into a sentence somebody can act on.
   *
   * Owner-gated, because deciding who works which course is a decision about other people's work.
   */
  setCourseInstructors: programProcedure
    .input(
      z.object({
        courseId: z.string().uuid(),
        userIds: z.array(z.string().uuid()),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertOwnsProgram(ctx, input.programId, "decide who teaches in");

      const course = await ctx.db.course.findFirst({
        where: { id: input.courseId, programId: input.programId },
        select: { id: true, name: true },
      });

      if (!course) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "That course does not belong to this program.",
        });
      }

      const wanted = [...new Set(input.userIds)];

      if (wanted.length > 0) {
        const instructs = await ctx.db.programInstructor.findMany({
          where: { programId: input.programId, userId: { in: wanted } },
          select: { userId: true },
        });

        if (instructs.length !== wanted.length) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "That list names somebody who does not instruct this program. Send them the " +
              "instructor link first.",
          });
        }
      }

      /*
        The difference is written, not the whole set — two statements and no transaction around
        them, for the reason `cohorts.setPlacements` has none: Prisma refuses a nested interactive
        transaction, so one here would fail outright for every check script. Writing the difference
        is what makes doing it without one safe: delete-then-insert leaves a course with nobody's
        name on it if the insert fails, and this leaves a coherent list either way.
      */
      const existing = await ctx.db.courseInstructor.findMany({
        where: { courseId: course.id },
        select: { userId: true },
      });

      const has = new Set(existing.map((row) => row.userId));
      const toAdd = wanted.filter((userId) => !has.has(userId));
      const toRemove = [...has].filter((userId) => !wanted.includes(userId));

      if (toRemove.length > 0) {
        await ctx.db.courseInstructor.deleteMany({
          where: { courseId: course.id, userId: { in: toRemove } },
        });
      }

      if (toAdd.length > 0) {
        await ctx.db.courseInstructor.createMany({
          data: toAdd.map((userId) => ({
            courseId: course.id,
            programId: input.programId,
            userId,
          })),
          skipDuplicates: true,
        });
      }

      return { courseId: course.id, name: course.name, teaching: wanted.length };
    }),

  /**
   * Removes an instructor from a program.
   *
   * **Refused if it would leave the program with none**, the same shape and the same reasoning as
   * revoking the last admin: a program with no instructors is unreachable by every authoring
   * procedure, all of which check `ProgramInstructor` rather than the role, and the only way back is
   * a database edit. The check is cheap and the failure is not.
   *
   * **The owner cannot be removed by anybody else**, which is the permission this whole area exists
   * for: before it, anybody who taught could remove the person who set the program up. They
   * can still remove *themselves* — somebody who leaves the school should not be permanent, and
   * refusing would make "who created this" outrank "who runs it now" — and ownership then falls to
   * the longest-serving instructor left. `transferOwnership` is how they choose who instead of
   * letting the rule choose.
   *
   * **Their `CourseInstructor` rows go with them**, by the cascade on `(programId, userId)`. That is
   * the cleanup step this key removes rather than leaves to be remembered.
   *
   * Nothing is taken back on GitHub. An instructor removed here stays a collaborator on every
   * repository generated while they taught, because `accept` adds collaborators at the moment a
   * fellow accepts and those repositories hold real work. Same reasoning as leaving fellows'
   * repositories alone when an assignment is removed.
   */
  removeInstructor: programProcedure
    .input(z.object({ userId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      /*
        Every instructor of the program in one read, rather than the target row and a count. Three of
        the four things decided below — who the target is, whether this would empty the list, and who
        owns the program — are questions about the same set, and asking separately is how two of
        them come to be answered about different sets.
      */
      const instructors = await ctx.db.programInstructor.findMany({
        where: { programId: input.programId },
        select: {
          id: true,
          userId: true,
          isPrimary: true,
          createdAt: true,
          user: { select: personNameSelect },
        },
      });

      const row = instructors.find((instructor) => instructor.userId === input.userId);

      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "That person does not instruct this program.",
        });
      }

      if (instructors.length <= 1) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This is the only instructor on the program. Add another one first — a program " +
            "with no instructors cannot be authored in or graded, and only a database edit " +
            "would bring it back.",
        });
      }

      /*
        The owner is removable by the owner and by an admin, and by nobody else.

        Leaving on your own account is a decision about your own work; removing the person who runs a
        program is a decision about theirs. An admin passes because an admin is the recovery
        path when an owner has left the school without handing it on.
      */
      const owner = ownerOf(instructors);
      const callerIsOwner = owner?.userId === ctx.profile.id;

      if (
        owner &&
        owner.userId === input.userId &&
        !callerIsOwner &&
        ctx.profile.role !== "ADMIN"
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            `${displayNameOf(row.user, "that instructor")} owns this program, so only they can ` +
            `leave it. If they should hand it on, they can transfer it to somebody else first.`,
        });
      }

      await ctx.db.programInstructor.delete({ where: { id: row.id } });

      /*
        Who owns it now, said back rather than left to be noticed.

        An owner who leaves without transferring hands the program to the longest-serving instructor
        left, by the same rule that covers a deleted account. It is the right default and it is not a
        thing anybody would guess, so the screen says whose it is now.
      */
      const remaining = instructors.filter((instructor) => instructor.id !== row.id);
      const successor = owner?.userId === input.userId ? ownerOf(remaining) : null;

      return {
        programId: input.programId,
        instructorName: displayNameOf(row.user, "that instructor"),
        /** Who inherited the program, or null when the person removed did not own it. */
        newOwnerName: successor ? displayNameOf(successor.user, "that instructor") : null,
      };
    }),

  /**
   * Hands the program to another of its instructors.
   *
   * **What makes "the owner cannot be removed" livable.** Without it that rule reads as "the person
   * who set this up runs it forever", and somebody leaving the school leaves behind a program
   * nobody else can take responsibility for. Leaving afterwards is then the ordinary
   * `removeInstructor` they already have.
   *
   * The target has to instruct the program already. Ownership decides which of its instructors can
   * archive it and remove people, so handing it to somebody who is not one of them would be adding
   * an instructor by a second path — and the instructor link is the one place that decision is made
   * and explained.
   *
   * Cleared and then set, inside a transaction, because a partial unique index on
   * `program_instructors` allows exactly one primary row per program and is checked per statement.
   * Setting first would collide with the row being replaced.
   */
  transferOwnership: instructorProcedure
    .input(z.object({ programId: z.string().uuid(), userId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await assertOwnsProgram(ctx, input.programId, "hand on");

      const target = await ctx.db.programInstructor.findUnique({
        where: { programId_userId: { programId: input.programId, userId: input.userId } },
        select: { id: true, isPrimary: true, user: { select: personNameSelect } },
      });

      if (!target) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "That person does not instruct this program, so they cannot own it. Send them the " +
            "instructor link first.",
        });
      }

      if (target.isPrimary) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${displayNameOf(target.user, "that instructor")} already owns this program.`,
        });
      }

      await ctx.db.$transaction(async (tx) => {
        await tx.programInstructor.updateMany({
          where: { programId: input.programId, isPrimary: true },
          data: { isPrimary: false },
        });
        await tx.programInstructor.update({
          where: { id: target.id },
          data: { isPrimary: true },
        });
      });

      return {
        programId: input.programId,
        ownerId: input.userId,
        ownerName: displayNameOf(target.user, "that instructor"),
      };
    }),

  /**
   * What deleting this program would destroy. Read-only.
   *
   * Exists so the confirmation states facts rather than generalities — "4 courses, 24 fellows, 187
   * submissions, 143 released grades" is a sentence somebody can act on, and "this cannot be undone"
   * is not.
   *
   * **Archived only**, like the removal itself, so this cannot be used to preview an action that is
   * not available. Refusing here rather than returning an empty answer keeps the two in step: a
   * screen that could read the impact of something it cannot do would eventually offer to do it.
   */
  removalImpact: instructorProcedure
    .input(z.object({ programId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const program = await assertArchivedAndOwned(ctx, input.programId, "delete");

      const [courses, enrollments, instructors, cohorts, sessions, records, submissions] =
        await Promise.all([
          ctx.db.course.count({ where: { programId: program.id } }),
          ctx.db.enrollment.count({ where: { programId: program.id } }),
          ctx.db.programInstructor.count({ where: { programId: program.id } }),
          ctx.db.cohort.count({ where: { programId: program.id } }),
          ctx.db.attendanceSession.count({ where: { programId: program.id } }),
          ctx.db.attendanceRecord.count({ where: { programId: program.id } }),
          ctx.db.submission.findMany({
            where: { assignment: { course: { programId: program.id } } },
            select: {
              finalScore: true,
              repoFullName: true,
              artifacts: { where: { uploadPath: { not: null } }, select: { uploadPath: true } },
              _count: { select: { gradingDrafts: true, testRuns: true } },
            },
          }),
        ]);

      return {
        name: program.name,
        term: program.term,
        /** What has to be typed to confirm. Returned so the screen and the procedure agree. */
        confirm: program.term,
        courses,
        enrollments,
        instructors,
        cohorts,
        attendanceSessions: sessions,
        attendanceRecords: records,
        submissions: submissions.length,
        releasedGrades: submissions.filter((row) => row.finalScore !== null).length,
        drafts: submissions.reduce((total, row) => total + row._count.gradingDrafts, 0),
        testRuns: submissions.reduce((total, row) => total + row._count.testRuns, 0),
        /**
         * Uploaded files, which **are** deleted — unlike the repositories below.
         *
         * The asymmetry is the point. A repository holds a fellow's own work and they can reach it
         * on GitHub whether or not this application still knows about it, so deleting it would
         * destroy something. An object in the private bucket had exactly one reader, which is the
         * row about to go, so leaving it is not preservation — it is a file nobody can ever reach
         * again, paid for forever.
         */
        uploadedFiles: submissions.reduce((total, row) => total + row.artifacts.length, 0),
        /**
         * Left alone, and reported so they can be dealt with deliberately. Losing a program's
         * work on GitHub because somebody tidied a list is the worse failure.
         */
        repositories: submissions
          .map((row) => row.repoFullName)
          .filter((name): name is string => name !== null).length,
      };
    }),

  /**
   * Deletes a program and everything cascading from it.
   *
   * Permanent, and there is no recovery path in the application: the program takes its courses,
   * their units, assignments, submissions, grading drafts, sections and test runs, its roster, its
   * cohorts, its attendance, and its instructor rows with it. The database's own backups are the
   * only way back, which is worth saying on a screen that can destroy a year.
   *
   * **Archived first**, always. Archiving is reversible and this is not, so making it the only path
   * means the destructive action always has a survivable step in front of it — somebody who meant
   * "take this off my list" gets what they wanted before reaching anything permanent.
   *
   * **Owner only**, the same gate as archiving. If any co-teacher could archive and then delete, the
   * ownership rules would buy nothing.
   *
   * **The typed confirmation is enforced here rather than in the dialog**, which is the whole point
   * of it: the interface warns and the procedure is what refuses. It asks for the term
   * rather than the name, because a program runs every term under the same name — "Software
   * Engineering Fellowship" would confirm the wrong year as readily as the right one.
   */
  remove: instructorProcedure
    .input(z.object({ programId: z.string().uuid(), confirmTerm: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const program = await assertArchivedAndOwned(ctx, input.programId, "delete");

      if (input.confirmTerm.trim().toLowerCase() !== program.term.toLowerCase()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            `Type the term exactly to delete it. Expected "${program.term}" — ` +
            `every year of this program is called "${program.name}", so the term is ` +
            `what says which one.`,
        });
      }

      /*
        Counted and collected before the delete, so what is reported afterwards is what was actually
        destroyed rather than a guess — and so the upload paths still exist to be removed with. Once
        the rows are gone there is nothing left that knows where those objects are.
      */
      const submissions = await ctx.db.submission.findMany({
        where: { assignment: { course: { programId: program.id } } },
        select: {
          repoFullName: true,
          // Only the attachments with bytes behind them: a link has nothing stored to remove.
          artifacts: { where: { uploadPath: { not: null } }, select: { uploadPath: true } },
          _count: { select: { gradingDrafts: true, testRuns: true } },
        },
      });
      const courses = await ctx.db.course.count({ where: { programId: program.id } });
      const enrollments = await ctx.db.enrollment.count({ where: { programId: program.id } });

      // The files fellows attached to their goal updates, for the same reason as the submissions'.
      const goalAttachments = await ctx.db.goalUpdateAttachment.findMany({
        where: { update: { goal: { programId: program.id } } },
        select: { uploadPath: true },
      });

      await ctx.db.program.delete({ where: { id: program.id } });

      /*
        The stored files, after the rows and best effort.

        After, because the database is the authoritative act: a bucket that refuses should not leave
        a program half deleted. Best effort for the same reason — the paths that would not go
        are named in the result, which is the only way anybody could find them, rather than thrown as
        a failure of an operation that has already succeeded.
      */
      const uploadPaths = submissions
        .flatMap((row) => row.artifacts.map((artifact) => artifact.uploadPath))
        .filter((path): path is string => path !== null)
        .concat(goalAttachments.map((row) => row.uploadPath));

      let uploadsRemoved = 0;
      let uploadsLeftBehind: string[] = [];
      if (uploadPaths.length > 0) {
        const result = await removeSubmissionUploads(uploadPaths);
        uploadsRemoved = result.removed;
        uploadsLeftBehind = result.leftBehind;
      }

      return {
        name: program.name,
        term: program.term,
        courses,
        enrollments,
        submissions: submissions.length,
        drafts: submissions.reduce((total, row) => total + row._count.gradingDrafts, 0),
        testRuns: submissions.reduce((total, row) => total + row._count.testRuns, 0),
        uploadsRemoved,
        /** Stored files the bucket would not remove, named so they can be found by hand. */
        uploadsLeftBehind,
        /** Untouched on GitHub, and listed so they can be dealt with deliberately. */
        orphanedRepositories: submissions
          .map((row) => row.repoFullName)
          .filter((name): name is string => name !== null),
      };
    }),
});

/**
 * Refuses unless this program is archived **and** the caller owns it, and returns it.
 *
 * Shared by `removalImpact` and `remove` so the read and the act cannot come apart. Two gates asked
 * in one place rather than four checks written twice: the day one of them is added to the mutation
 * and forgotten on the query, a screen starts previewing something it cannot do, which is how an
 * offer to do it eventually gets built.
 *
 * The archived requirement is what puts a survivable step in front of a permanent one. Archiving is
 * reversible, so somebody who meant "take this off my list" gets exactly that before reaching
 * anything that cannot be undone.
 */
/**
 * A discipline's taxonomy as the Skills tabs read it: the groups in order, each holding its skills
 * in order, each skill holding its sub-skills in order. A discipline with no taxonomy reads as no
 * groups, and the tabs say so.
 */
function loadTaxonomy(db: Tx, discipline: Discipline) {
  return db.skillGroup.findMany({
    where: { taxonomy: { discipline } },
    orderBy: { position: "asc" },
    select: {
      id: true,
      name: true,
      skills: {
        where: { parentSkillId: null },
        orderBy: { position: "asc" },
        select: {
          id: true,
          canonicalId: true,
          name: true,
          definition: true,
          subSkills: {
            orderBy: { position: "asc" },
            select: { id: true, canonicalId: true, name: true, definition: true },
          },
        },
      },
    },
  });
}

async function assertArchivedAndOwned(ctx: AuthedCtx, programId: string, action: string) {
  const program = await ctx.db.program.findUnique({
    where: { id: programId },
    select: { id: true, name: true, term: true, archivedAt: true },
  });

  if (!program) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Program not found." });
  }

  await assertOwnsProgram(ctx, programId, action);

  if (program.archivedAt === null) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        `${program.name} is still running, so it cannot be deleted. Archive it first — that ` +
        `takes it off everyone's list and can be undone, which this cannot.`,
    });
  }

  return program;
}
