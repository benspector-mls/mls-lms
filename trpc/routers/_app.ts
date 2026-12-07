import { z } from "zod";

import { viewedStudentLabel } from "@/lib/auth/view-as";
import { newJoinToken } from "@/lib/courses/join-token";
import { displayNameSchema } from "@/lib/people";
import { isSlackConfigured, lookupUserIdByEmail } from "@/lib/slack/client";
import { createTRPCRouter, protectedProcedure } from "../init";
import { assignmentsRouter } from "./assignments";
import { attendanceRouter } from "./attendance";
import { checksRouter } from "./checks";
import { gcfRouter } from "./gcf";
import { coursesRouter } from "./courses";
import { curriculaRouter } from "./curricula";
import { programsRouter } from "./programs";
import { enrollmentsRouter } from "./enrollments";
import { gradingDraftsRouter } from "./grading-drafts";
import { lessonsRouter } from "./lessons";
import { cohortsRouter } from "./cohorts";
import { coachingRouter } from "./coaching";
import { coachingSummariesRouter } from "./coaching-summaries";
import { coachingTemplatesRouter } from "./coaching-templates";
import { competenciesRouter } from "./competencies";
import { pullRequestsRouter } from "./pull-requests";
import { courseUnitsRouter } from "./course-units";
import { resourcesRouter } from "./resources";
import { skillsRouter } from "./skills";
import { rubricsRouter } from "./rubrics";
import { staffRouter } from "./staff";
import { submissionsRouter } from "./submissions";
import { submissionCommentsRouter } from "./submission-comments";
import { teamSetsRouter } from "./team-sets";
import { testRunsRouter } from "./test-runs";
import { testStudentsRouter } from "./test-students";
import { tutorRouter } from "./tutor";

/** Columns safe to send to the browser. Keeps future additions opt-in. */
const profileFields = {
  id: true,
  email: true,
  displayName: true,
  avatarUrl: true,
  githubUsername: true,
  role: true,
  createdAt: true,
  testStudentNumber: true,
} as const;

/**
 * The two values a send time is made of, written once because both settings take them and the
 * database states the same bounds as CHECK constraints. An hour finer than this would be a
 * promise nothing keeps: the cron wakes hourly.
 */
const sendHour = z.number().int().min(0).max(23);
/**
 * The days a digest or summary goes out, each 0 for Sunday through 6 for Saturday — the numbering
 * `weekdayOf` returns. At least one, as the CHECK on the columns requires: no days at all would
 * mean "never send", which is what OFF says.
 */
const sendDays = z.array(z.number().int().min(0).max(6)).min(1).max(7);

/** Stored once each and in week order, so the card lists them as the week runs. */
function weekOrdered(days: number[]): number[] {
  return [...new Set(days)].sort((a, b) => a - b);
}

export const appRouter = createTRPCRouter({
  /** The signed-in user's own profile. */
  me: protectedProcedure.query(({ ctx }) =>
    ctx.db.profile.findUnique({
      // Scoped to the caller. Prisma bypasses row level security, so this where
      // clause is the only thing preventing one user from reading another's row.
      where: { id: ctx.user.id },
      select: profileFields,
    }),
  ),

  /**
   * Whether this request is being answered as a student, on whose behalf, and whether it may write.
   *
   * Reads `ctx.viewingAs` and deliberately not `ctx.user`, which under the switch *is* the student —
   * asking the caller who they are would get the answer the switch installed. The real viewer is on
   * the context precisely so this can be answered.
   *
   * Returns null the rest of the time, which is what the banner renders nothing for. It is a query
   * rather than a field on `me` because `me` answers "who am I", and the honest answer to that while
   * the cookie is set is the student. Two questions, two procedures.
   */
  viewingAs: protectedProcedure.query(({ ctx }) => {
    if (!ctx.viewingAs) return null;

    return {
      /** Named here rather than in the banner, so the fallback for a nameless profile is one rule. */
      student: { name: viewedStudentLabel(ctx.viewingAs.student) },
      viewer: { displayName: ctx.viewingAs.viewer.displayName },
      readOnly: ctx.viewingAs.readOnly,
    };
  }),

  /**
   * Let a user set their own display name.
   *
   * Deliberately narrow: the id comes from the verified session and never from
   * input, and only display_name is written. That is what makes it safe for
   * `role` to live on the same table.
   *
   * The rule itself is `displayNameSchema` in `lib/people.ts`, which the Profile form reads too, so
   * what the field accepts and what this procedure accepts cannot drift apart.
   *
   * **Under an admin's test-student view this renames the test student**, because `ctx.user.id` is
   * the test student's for the whole request — see `createTRPCContext`. That is the honest answer
   * rather than an exception worth carving out: it is how a test student gets a name that says what
   * it is being used to check, and the amber banner is on screen the entire time.
   */
  updateDisplayName: protectedProcedure
    .input(z.object({ displayName: displayNameSchema }))
    .mutation(({ ctx, input }) =>
      ctx.db.profile.update({
        where: { id: ctx.user.id },
        data: { displayName: input.displayName },
        select: profileFields,
      }),
    ),

  /*
    ===================================================================================
    Subscribing a calendar to due dates

    A student copies one address into Google Calendar, and their calendar polls it from then on.
    The feed itself is `app/api/calendar/[token]/route.ts` — a route handler rather than a
    procedure, because no calendar application sends a cookie or speaks tRPC. These two are the
    only way the address is ever handed out.

    `protectedProcedure` rather than `profileProcedure`, matching `me` and `updateDisplayName`
    directly above: both of these name the caller's own row in a `where`, so the middleware's
    extra fetch of the whole profile would buy nothing and cost a query on the mutation.
    ===================================================================================
  */

  /**
   * Whether the caller has a calendar address yet, and what it is.
   *
   * **Its own query rather than a column on `me`**, which every screen in the shell fetches. The
   * token is a credential, and there is no reason for it to sit in the payload of every page when
   * one card on one screen reads it.
   *
   * Null is the ordinary answer, not an error: the token is written the first time somebody asks
   * for their link, so most profiles have none and never will.
   */
  calendarSubscription: protectedProcedure.query(async ({ ctx }) => {
    const profile = await ctx.db.profile.findUnique({
      // Scoped to the caller, which is the only thing stopping one student from reading another's
      // feed address — Prisma bypasses row level security.
      where: { id: ctx.user.id },
      select: { calendarToken: true },
    });

    return { token: profile?.calendarToken ?? null };
  }),

  /**
   * Write a fresh calendar address for the caller, replacing any they had.
   *
   * **One mutation for both presses.** Creating the link for the first time and replacing one that
   * was pasted somewhere public are the same write; only the card's wording differs, and only
   * because replacing an address that a calendar is already subscribed to is worth confirming
   * first. A second procedure that differed by a null check would be two ways to make one secret.
   *
   * `newJoinToken` is reused rather than a second generator, for the reason that module exists:
   * `crypto.randomUUID` with the hyphens removed, 122 bits of randomness, one word to paste.
   *
   * Nothing is recorded in the audit log, deliberately. That log holds the acts that decide who can
   * see whose work, and this address grants only the titles and dates of work its holder was
   * already assigned — which is exactly why the feed carries no score.
   *
   * **Under an admin's test-student view this writes the test student's token**, because
   * `ctx.user.id` is the test student's for the whole request. That is the honest answer rather
   * than an exception worth carving out, and it is how the feed gets checked at all.
   */
  newCalendarToken: protectedProcedure.mutation(async ({ ctx }) => {
    const profile = await ctx.db.profile.update({
      where: { id: ctx.user.id },
      data: { calendarToken: newJoinToken() },
      select: { calendarToken: true },
    });

    return { token: profile.calendarToken };
  }),

  /*
    ===================================================================================
    Slack notifications

    A DM when your feedback is released or somebody writes on your work, at a cadence you choose
    on the profile card. The sends themselves live in `lib/notifications/`; these three procedures
    are the card's whole surface, and they follow the calendar trio directly above:
    `protectedProcedure` scoped to `ctx.user.id`, one narrow write each, and a separate query
    rather than columns on `me` — the Slack columns are one card's business, not every page's.
    ===================================================================================
  */

  /** The card's whole state: both cadences, whether the account is linked, and how linking went. */
  slackNotifications: protectedProcedure.query(async ({ ctx }) => {
    const profile = await ctx.db.profile.findUnique({
      // Scoped to the caller — Prisma bypasses row level security, so this where clause is what
      // stops one person reading how another chose to be notified.
      where: { id: ctx.user.id },
      select: {
        slackEventCadence: true,
        slackEventHour: true,
        slackEventDays: true,
        slackSummaryCadence: true,
        slackSummaryHour: true,
        slackSummaryDays: true,
        slackUserId: true,
        slackEmail: true,
        slackLookupFailedAt: true,
        email: true,
      },
    });

    return {
      eventCadence: profile?.slackEventCadence ?? "OFF",
      eventHour: profile?.slackEventHour ?? 9,
      eventDays: profile?.slackEventDays ?? [0, 1, 2, 3, 4, 5, 6],
      summaryCadence: profile?.slackSummaryCadence ?? "OFF",
      summaryHour: profile?.slackSummaryHour ?? 9,
      summaryDays: profile?.slackSummaryDays ?? [0, 1, 2, 3, 4, 5, 6],
      linked: profile?.slackUserId != null,
      lookupFailed: profile?.slackLookupFailedAt != null,
      slackEmail: profile?.slackEmail ?? null,
      email: profile?.email ?? null,
      // Unset in development on purpose, and the card says so instead of offering a lookup that
      // can only fail.
      configured: isSlackConfigured(),
    };
  }),

  /**
   * Choose how to hear about events on your own work.
   *
   * Switching *into* a digest from IMMEDIATE or OFF writes the watermark to now, so nobody's
   * first digest is their whole history. Changing the days or the hour of a digest keeps it —
   * nothing is lost or repeated, the window just gets read on a different morning.
   */
  setSlackEventCadence: protectedProcedure
    .input(
      z.object({
        cadence: z.enum(["IMMEDIATE", "DAILY", "OFF"]).optional(),
        hour: sendHour.optional(),
        days: sendDays.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const current = await ctx.db.profile.findUnique({
        where: { id: ctx.user.id },
        select: { slackEventCadence: true },
      });

      const wasDigest = current?.slackEventCadence === "DAILY";
      const isDigest = input.cadence === "DAILY";

      const profile = await ctx.db.profile.update({
        where: { id: ctx.user.id },
        data: {
          ...(input.cadence ? { slackEventCadence: input.cadence } : {}),
          ...(input.hour !== undefined ? { slackEventHour: input.hour } : {}),
          ...(input.days ? { slackEventDays: weekOrdered(input.days) } : {}),
          ...(isDigest && !wasDigest ? { slackDigestedTo: new Date() } : {}),
        },
        select: { slackEventCadence: true, slackEventHour: true, slackEventDays: true },
      });

      return {
        cadence: profile.slackEventCadence,
        hour: profile.slackEventHour,
        days: profile.slackEventDays,
      };
    }),

  /**
   * Choose how often to receive a summary of what is outstanding.
   *
   * **Its own mutation rather than a second branch of the one above**, because the two writes are
   * not the same write: a summary is computed fresh from standing state every time it is sent, so
   * it has no watermark to initialise and nothing to carry forward. One procedure covering both
   * would be a branch that applies to one of its inputs and not the other.
   *
   * The input has no "immediately", matching `SummaryCadence` — see that enum for why.
   */
  setSlackSummaryCadence: protectedProcedure
    .input(
      z.object({
        cadence: z.enum(["DAILY", "OFF"]).optional(),
        hour: sendHour.optional(),
        days: sendDays.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const profile = await ctx.db.profile.update({
        where: { id: ctx.user.id },
        data: {
          ...(input.cadence ? { slackSummaryCadence: input.cadence } : {}),
          ...(input.hour !== undefined ? { slackSummaryHour: input.hour } : {}),
          ...(input.days ? { slackSummaryDays: weekOrdered(input.days) } : {}),
        },
        select: { slackSummaryCadence: true, slackSummaryHour: true, slackSummaryDays: true },
      });

      return {
        cadence: profile.slackSummaryCadence,
        hour: profile.slackSummaryHour,
        days: profile.slackSummaryDays,
      };
    }),

  /**
   * Link the caller to their Slack account, now.
   *
   * One mutation for both presses: "check now" sends no email and looks up whatever address is on
   * file; the fallback sends the address the person uses in Slack, which is stored (lowercased,
   * like `GcfIdentity.email`) and looked up in the same breath. Sends also retry the lookup on
   * every event, so this button is a convenience, not a requirement.
   */
  linkSlackIdentity: protectedProcedure
    .input(z.object({ email: z.string().trim().toLowerCase().email().optional() }))
    .mutation(async ({ ctx, input }) => {
      if (input.email) {
        await ctx.db.profile.update({
          where: { id: ctx.user.id },
          data: { slackEmail: input.email, slackUserId: null, slackLookupFailedAt: null },
        });
      }

      const profile = await ctx.db.profile.findUnique({
        where: { id: ctx.user.id },
        select: { email: true, slackEmail: true },
      });
      const address = (profile?.slackEmail ?? profile?.email)?.toLowerCase() ?? null;

      let linked = false;
      let lookupFailed = false;

      if (isSlackConfigured() && address) {
        const result = await lookupUserIdByEmail(address);
        linked = result.ok;
        lookupFailed = !result.ok && result.notFound;

        await ctx.db.profile.update({
          where: { id: ctx.user.id },
          data: result.ok
            ? { slackUserId: result.userId, slackLookupFailedAt: null }
            : result.notFound
              ? { slackLookupFailedAt: new Date() }
              : {},
        });
      }

      return {
        linked,
        lookupFailed,
        slackEmail: profile?.slackEmail ?? null,
        configured: isSlackConfigured(),
      };
    }),

  programs: programsRouter,
  courses: coursesRouter,
  enrollments: enrollmentsRouter,
  attendance: attendanceRouter,
  coaching: coachingRouter,
  coachingSummaries: coachingSummariesRouter,
  coachingTemplates: coachingTemplatesRouter,
  competencies: competenciesRouter,
  skills: skillsRouter,
  gcf: gcfRouter,
  courseUnits: courseUnitsRouter,
  cohorts: cohortsRouter,
  teamSets: teamSetsRouter,
  resources: resourcesRouter,
  rubrics: rubricsRouter,
  checks: checksRouter,
  assignments: assignmentsRouter,
  submissions: submissionsRouter,
  submissionComments: submissionCommentsRouter,
  pullRequests: pullRequestsRouter,
  testRuns: testRunsRouter,
  gradingDrafts: gradingDraftsRouter,
  staff: staffRouter,
  testStudents: testStudentsRouter,
  lessons: lessonsRouter,
  curricula: curriculaRouter,
  tutor: tutorRouter,
});

// export type definition of API
export type AppRouter = typeof appRouter;
