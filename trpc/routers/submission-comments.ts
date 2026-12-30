import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { teachableAssignment, teachableSubmission } from "@/lib/courses/scope";
import { displayNameOf, photoSrc } from "@/lib/people";
import type { Db, Tx } from "@/lib/prisma";
import {
  awaitsReply,
  COMMENT_RATE_LIMIT,
  commentAuthorRole,
  MAX_COMMENT_LENGTH,
  threadSubmissionId,
  unreadCount,
  visibleBody,
} from "@/lib/submissions/comments";
import { claimTeamWork, syncTeamRows, teamForStudent } from "@/lib/submissions/team";
import { notifyCommentPosted } from "@/lib/notifications/slack";

import { createTRPCRouter, profileProcedure } from "../init";
import { personNameSelect, personPhotoSelect } from "../selects";

/**
 * The conversation about a piece of work: one thread per submission, and one per team where a team
 * hands the work in. A fellow may write at any point in its life, and may name one released round
 * of feedback.
 *
 * In the application only — nothing here reaches GitHub, which delivers grades and not
 * conversations.
 *
 * Every procedure is `profileProcedure`, because both sides use all of them. `resolveThread`
 * decides what a caller may see, and it is a query rather than a role test.
 */

/** What a comment's body must be. Shared by the input and, as a CHECK, by the database. */
const commentBody = z
  .string()
  .trim()
  .min(1, "Write something first.")
  .max(MAX_COMMENT_LENGTH, `A comment can be at most ${MAX_COMMENT_LENGTH} characters.`);

/**
 * Which thread, and on whose work.
 *
 * Keyed on the assignment rather than the submission, because a fellow's panel often has no
 * submission to name — for a kind with no Accept the row does not exist until they write.
 */
const threadInput = z.object({
  assignmentId: z.string().uuid(),
  /** Omitted means "my own work", which is what a fellow sends. */
  studentId: z.string().uuid().optional(),
});

/** The assignment and the fellow a thread belongs to, once the caller has been admitted. */
type ThreadScope = {
  assignmentId: string;
  studentId: string;
  teamSetId: string | null;
  /** The row holding the work, already resolved through any mirror. Null before one exists. */
  submissionId: string | null;
  /** Whether the caller is reading somebody else's work, which is the instructor's case. */
  asInstructor: boolean;
};

/**
 * Who may see this thread, answered by loading it. Each path is a query whose `where` is the
 * check, because Prisma bypasses row level security.
 *
 * An instructor reaches anybody's through `teachableAssignment`, and the fellow they name must
 * hold an enrollment on the program — of any status.
 *
 * A fellow reaches their own through three conditions written out below. Deliberately not
 * `assertCanHandIn`, which refuses while an instructor has a draft open — being unable to replace
 * your work is not a reason to be unable to ask about it.
 *
 * ## Why enrollment status and archival are absent from both
 *
 * **A conversation is part of the record, and the record survives leaving.** `EnrollmentStatus`
 * keeps a removed fellow's row precisely so their submissions, grades and released feedback are
 * not destroyed to tidy a roster; the gradebook keeps their work in a table of its own and the
 * grading queue keeps their submission openable by link. A thread that refuses is the one piece of
 * that record that goes missing, and it goes missing on both sides at once — the instructor
 * opening it from the queue, and the fellow reading it from their own assignment panel.
 *
 * An archived course is the same question with a different clock, and `assertCourseMember` already
 * answers it the same way: archiving ends the work, not the reading.
 *
 * **What refusing still means.** The enrollment must exist, so an instructor naming somebody who
 * was never on this roster is refused, and a fellow who is nothing to the program is refused. What
 * no longer refuses is having left.
 */
async function resolveThread(
  ctx: { db: Db; profile: { id: string; role: string } },
  input: z.infer<typeof threadInput>,
): Promise<ThreadScope> {
  const studentId = input.studentId ?? ctx.profile.id;
  const asInstructor = studentId !== ctx.profile.id;

  let teamSetId: string | null;

  if (asInstructor) {
    const assignment = await teachableAssignment(ctx, input.assignmentId, {
      teamSetId: true,
      course: { select: { programId: true } },
    });

    // Every status, so a fellow who has left is still somebody this instructor can be answered
    // about. That they hold a row at all is the whole of the check.
    const enrolled = await ctx.db.enrollment.findFirst({
      where: { programId: assignment.course.programId, studentId },
      select: { id: true },
    });

    if (!enrolled) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "That fellow is not on this program's roster.",
      });
    }

    teamSetId = assignment.teamSetId;
  } else {
    /*
      The three conditions written out rather than borrowed from `distributedToStudent`, which
      computes something else: the work a fellow is *currently being asked to do*, for the
      dashboard and the calendar feed. Two of its four conditions are there to stop a deadline list
      nagging somebody about work that would be refused, and neither belongs to reading.

      What is kept is publication and distribution, which are about whether the assignment is
      anybody's to see yet: an assignment still being written must not be discoverable by asking
      about its conversation.
    */
    const assignment = await ctx.db.assignment.findFirst({
      where: {
        id: input.assignmentId,
        distributedAt: { not: null },
        course: {
          publishedAt: { not: null },
          program: { enrollments: { some: { studentId: ctx.profile.id } } },
        },
      },
      select: { teamSetId: true },
    });

    // Not found rather than forbidden: saying which would report that it exists.
    if (!assignment) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Assignment not found." });
    }

    teamSetId = assignment.teamSetId;
  }

  // Resolved through the mirror, which is what makes a team share one conversation.
  const submission = await ctx.db.submission.findUnique({
    where: { assignmentId_studentId: { assignmentId: input.assignmentId, studentId } },
    select: { id: true, teamSubmissionId: true },
  });

  return {
    assignmentId: input.assignmentId,
    studentId,
    teamSetId,
    submissionId: submission ? threadSubmissionId(submission) : null,
    asInstructor,
  };
}

/**
 * The row a comment belongs to, creating it when there is none.
 *
 * On a team assignment this goes through `claimTeamWork` and `syncTeamRows`, never a plain upsert —
 * the same path `storeAndRecordUpload` takes. A plain upsert would give a member a row with no team
 * on it, and since `claimTeamWork` never adopts an existing row they would sit outside their team's
 * grade permanently.
 *
 * `NOT_STARTED`, which every reader downstream already treats as the same fact as no row at all, so
 * asking a question does not read as starting work.
 */
async function threadRowForWriting(db: Tx, scope: ThreadScope): Promise<string> {
  if (scope.submissionId) return scope.submissionId;

  const team = scope.teamSetId
    ? await teamForStudent(db, { teamSetId: scope.teamSetId, studentId: scope.studentId })
    : null;

  if (team) {
    const { submissionId } = await claimTeamWork(db, {
      assignmentId: scope.assignmentId,
      studentId: scope.studentId,
      team,
      statusIfNew: "NOT_STARTED",
    });

    await syncTeamRows(db, { submissionId });
    return submissionId;
  }

  const created = await db.submission.upsert({
    where: {
      assignmentId_studentId: { assignmentId: scope.assignmentId, studentId: scope.studentId },
    },
    create: { assignmentId: scope.assignmentId, studentId: scope.studentId, status: "NOT_STARTED" },
    // The row existing is all this needed; every column on it means something else.
    update: {},
    select: { id: true },
  });

  return created.id;
}

/**
 * Whether the caller may read one thread, named by the row it hangs off.
 *
 * The other way in. `resolveThread` above starts from an assignment, which is what a screen holding
 * an open panel has; this starts from the submission, which is what a screen holding a receipt has —
 * the dashboard's list of unread conversations, where there is no assignment payload to resolve
 * against and no need to fetch one.
 *
 * A query whose `where` is the check, because Prisma bypasses row level security. Three ways to be
 * admitted: your own work, your team's, or an instructor of the program it belongs to. Not found
 * rather than forbidden, so a refusal does not report that the row exists.
 */
async function assertMayReadThread(db: Db, submissionId: string, profileId: string): Promise<void> {
  const submission = await db.submission.findFirst({
    where: {
      id: submissionId,
      OR: [
        // Their own work, or their team's.
        { studentId: profileId },
        { mirrors: { some: { studentId: profileId } } },
        // Or an instructor of the program, which is where authority lives.
        {
          assignment: { course: { program: { instructors: { some: { userId: profileId } } } } },
        },
      ],
    },
    select: { id: true },
  });

  if (!submission) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
  }
}

/** What an author whose account has gone is called. One string, used twice in one expression. */
const GONE = "Someone who has left";

/** What a comment looks like once it has been loaded, before it is collapsed for a reader. */
const commentSelect = {
  id: true,
  body: true,
  createdAt: true,
  deletedAt: true,
  editedAt: true,
  authorId: true,
  authorRole: true,
  gradingDraftId: true,
  author: { select: { ...personNameSelect, ...personPhotoSelect } },
} as const;

/**
 * The thread as one reader is owed it.
 *
 * Three things are settled here rather than in a browser, because settling them twice is how two
 * screens disagree: `round.number` uses the ordering `feedbackRounds` uses, so "Review 2" means
 * one round; `visibleBody` withholds a withdrawn message; and `isMine` is sent instead of an
 * author id, since it is exactly the permission to edit or withdraw.
 */
async function readThread(db: Db, params: { submissionId: string | null; readerId: string }) {
  if (!params.submissionId) {
    return {
      comments: [],
      unreadCount: 0,
      lastCommentId: null as string | null,
      awaitsReply: false,
      resolvedAt: null as Date | null,
    };
  }

  const [comments, rounds, receipt, submission] = await Promise.all([
    db.submissionComment.findMany({
      where: { submissionId: params.submissionId },
      orderBy: { createdAt: "asc" },
      select: commentSelect,
    }),
    db.gradingDraft.findMany({
      where: { submissionId: params.submissionId, status: "APPROVED" },
      orderBy: { approvedAt: "asc" },
      select: { id: true },
    }),
    db.submissionCommentRead.findUnique({
      where: {
        submissionId_profileId: {
          submissionId: params.submissionId,
          profileId: params.readerId,
        },
      },
      select: { lastReadAt: true },
    }),
    db.submission.findUnique({
      where: { id: params.submissionId },
      select: { commentsResolvedAt: true },
    }),
  ]);

  const roundNumbers = new Map(rounds.map((round, index) => [round.id, index + 1]));
  const reader = { id: params.readerId, lastReadAt: receipt?.lastReadAt ?? null };

  const resolvedAt = submission?.commentsResolvedAt ?? null;

  return {
    unreadCount: unreadCount(comments, reader),
    lastCommentId: comments[comments.length - 1]?.id ?? null,
    resolvedAt,
    // The same function the triage list uses, so the badge and the list cannot disagree.
    awaitsReply: awaitsReply(comments, resolvedAt),
    comments: comments.map((comment) => ({
      id: comment.id,
      body: visibleBody(comment),
      createdAt: comment.createdAt,
      deletedAt: comment.deletedAt,
      editedAt: comment.editedAt,
      isMine: comment.authorId !== null && comment.authorId === params.readerId,
      author: {
        // The fallback covers an author whose account has gone: `authorId` is SetNull, so what
        // somebody said survives them leaving.
        name: comment.author ? displayNameOf(comment.author, GONE) : GONE,
        photo: comment.author ? photoSrc(comment.author) : null,
        // Which side of the conversation, and nothing more.
        isInstructor: comment.authorRole === "INSTRUCTOR",
      },
      round:
        comment.gradingDraftId && roundNumbers.has(comment.gradingDraftId)
          ? { id: comment.gradingDraftId, number: roundNumbers.get(comment.gradingDraftId)! }
          : null,
    })),
  };
}

export const submissionCommentsRouter = createTRPCRouter({
  /**
   * One thread, oldest first. No `canPost`: anybody who can read this can post to it.
   */
  thread: profileProcedure.input(threadInput).query(async ({ ctx, input }) => {
    const scope = await resolveThread(ctx, input);
    const thread = await readThread(ctx.db, {
      submissionId: scope.submissionId,
      readerId: ctx.profile.id,
    });

    return { submissionId: scope.submissionId, ...thread };
  }),

  /**
   * Write one message.
   *
   * No `lastActivityAt`: that orders the grading queue, and a question is not activity on the work
   * — the same decision `markFeedbackReviewed` makes. No audit event either; this table is already
   * a record of who said what and when.
   */
  post: profileProcedure
    .input(
      threadInput.extend({
        body: commentBody,
        /** The released round this is about, or nothing for a comment about no round. */
        gradingDraftId: z.string().uuid().nullish(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const scope = await resolveThread(ctx, input);

      // A ceiling on how much one person can write. See `COMMENT_RATE_LIMIT` for why this is not
      // `assertWithinRate`.
      const since = new Date(Date.now() - COMMENT_RATE_LIMIT.windowMinutes * 60 * 1000);
      const recent = await ctx.db.submissionComment.count({
        where: { authorId: ctx.profile.id, createdAt: { gte: since } },
      });

      if (recent >= COMMENT_RATE_LIMIT.max) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message:
            `That is ${recent} comments in the last ${COMMENT_RATE_LIMIT.windowMinutes} minutes, ` +
            `which is the limit. Wait a few minutes and post again.`,
        });
      }

      /*
        The first comment makes the thread, whoever writes it. A fellow asks before starting; an
        instructor opens a fellow who has not started from the grading queue and checks in. Either
        way the row is `NOT_STARTED`, which reads downstream as the same fact as no row at all.
      */
      const submissionId = await threadRowForWriting(ctx.db, scope);

      // A foreign key holds the round to this submission; only its status is left to check.
      if (input.gradingDraftId) {
        const round = await ctx.db.gradingDraft.findFirst({
          where: { id: input.gradingDraftId, submissionId, status: "APPROVED" },
          select: { id: true },
        });

        if (!round) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "That round of feedback is not one of this submission's.",
          });
        }
      }

      await ctx.db.submissionComment.create({
        data: {
          submissionId,
          authorId: ctx.profile.id,
          authorRole: commentAuthorRole(ctx.profile.role),
          gradingDraftId: input.gradingDraftId ?? null,
          body: input.body,
        },
        select: { id: true },
      });

      // The other side of the conversation hears about it over Slack, best effort: the function
      // catches everything and only logs, and it sends nothing unless SLACK_BOT_TOKEN is set.
      // The comment above is already written, so a DM can never announce a message that failed.
      await notifyCommentPosted({
        client: ctx.db,
        submissionId,
        body: input.body,
        author: {
          id: ctx.profile.id,
          role: commentAuthorRole(ctx.profile.role),
          displayName: ctx.profile.displayName,
          email: ctx.profile.email,
          githubUsername: ctx.profile.githubUsername,
        },
      });

      // The whole thread back, so the screen can replace what it holds rather than ask again.
      return {
        submissionId,
        ...(await readThread(ctx.db, { submissionId, readerId: ctx.profile.id })),
      };
    }),

  /**
   * Change the words of your own message, in place.
   *
   * The author only, for the reason `remove` gives. A withdrawn message is refused, because its
   * words are already withheld and an edit would bring them back.
   *
   * `editedAt` is what lets the thread say "Edited". `createdAt` is left alone, so an edit never
   * makes the message unread again and sends no Slack message: the other side learns of it only
   * from the label.
   */
  edit: profileProcedure
    .input(z.object({ commentId: z.string().uuid(), body: commentBody }))
    .mutation(async ({ ctx, input }) => {
      const comment = await ctx.db.submissionComment.findUnique({
        where: { id: input.commentId },
        select: { id: true, authorId: true, submissionId: true, deletedAt: true },
      });

      if (!comment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Comment not found." });
      }

      // Prisma bypasses row level security, so this comparison is the whole of the rule.
      if (comment.authorId !== ctx.profile.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This is not your comment." });
      }

      // An instructor taken off the course can no longer change what a fellow reads.
      await assertMayReadThread(ctx.db, comment.submissionId, ctx.profile.id);

      /*
        `deletedAt: null` in the write itself, not only in the check above, so a withdrawal that
        lands between the two cannot leave a withdrawn comment holding new words.
      */
      const edited = await ctx.db.submissionComment.updateMany({
        where: { id: comment.id, deletedAt: null },
        data: { body: input.body, editedAt: new Date() },
      });

      if (comment.deletedAt || edited.count === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This comment was deleted, so it cannot be edited.",
        });
      }

      return {
        submissionId: comment.submissionId,
        ...(await readThread(ctx.db, {
          submissionId: comment.submissionId,
          readerId: ctx.profile.id,
        })),
      };
    }),

  /**
   * Withdraw your own message.
   *
   * A tombstone, so a reply is not left answering whatever floats into the gap. The author only:
   * an instructor removing somebody else's words is moderation, which would need its own record.
   */
  remove: profileProcedure
    .input(z.object({ commentId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const comment = await ctx.db.submissionComment.findUnique({
        where: { id: input.commentId },
        select: { id: true, authorId: true, submissionId: true, deletedAt: true },
      });

      if (!comment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Comment not found." });
      }

      // Prisma bypasses row level security, so this comparison is the whole of the rule.
      if (comment.authorId !== ctx.profile.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This is not your comment." });
      }

      // Twice is the same intention twice, and the first timestamp is the true one.
      if (!comment.deletedAt) {
        await ctx.db.submissionComment.update({
          where: { id: comment.id },
          data: { deletedAt: new Date() },
          select: { id: true },
        });
      }

      return {
        submissionId: comment.submissionId,
        ...(await readThread(ctx.db, {
          submissionId: comment.submissionId,
          readerId: ctx.profile.id,
        })),
      };
    }),

  /**
   * An instructor saying this conversation needs nothing from them.
   *
   * The other way off the questions list, for a question already handled in person or one the
   * fellow worked out — where replying would mean writing "no need" into somebody's record.
   *
   * **The clock rather than a boolean**, so a fellow who asks again afterwards is waiting again
   * without anybody having to clear a flag. `awaitsReply` is that comparison.
   *
   * **Settled for every instructor at once, not for the caller alone.** A question is answered or
   * it is not, and `ProgramInstructor` already says a co-teacher must be able to finish what
   * somebody else started.
   *
   * Written to the row holding the work, so a team's thread has one answer.
   */
  resolve: profileProcedure
    .input(z.object({ submissionId: z.string().uuid(), resolved: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      // Instructors only, and `teachableSubmission` is both the load and the check.
      const submission = await teachableSubmission(ctx, input.submissionId, {
        id: true,
        teamSubmissionId: true,
      });

      // Resolve the mirror, or a member's copy would carry a settlement the thread cannot see.
      const threadId = threadSubmissionId(submission);

      await ctx.db.submission.update({
        where: { id: threadId },
        data: input.resolved
          ? { commentsResolvedAt: new Date(), commentsResolvedById: ctx.profile.id }
          : { commentsResolvedAt: null, commentsResolvedById: null },
        select: { id: true },
      });

      return {
        submissionId: threadId,
        ...(await readThread(ctx.db, { submissionId: threadId, readerId: ctx.profile.id })),
      };
    }),

  /**
   * A reader saying they have been through the thread as far as one message.
   *
   * `upTo` names a message rather than sending a clock, so anything landing between the read and
   * this write is genuinely later and stays unread. Fired from an effect; nothing waits for it.
   */
  markRead: profileProcedure
    .input(z.object({ submissionId: z.string().uuid(), upTo: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      /*
        Whether the caller may read this thread at all, asked before the comment is even looked
        up. Asked after, the two NOT_FOUNDs would differ — "Comment not found" against
        "Submission not found" — and a caller with no right to the thread could tell from the
        message whether a comment id and a submission id belong together.
      */
      await assertMayReadThread(ctx.db, input.submissionId, ctx.profile.id);

      const comment = await ctx.db.submissionComment.findFirst({
        where: { id: input.upTo, submissionId: input.submissionId },
        select: { createdAt: true },
      });

      if (!comment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Comment not found." });
      }

      /*
        Two writes, because the receipt must only move forwards and one upsert cannot say so. Two
        tabs settling out of order would otherwise light the badge again for nothing.
      */
      const advanced = await ctx.db.submissionCommentRead.updateMany({
        where: {
          submissionId: input.submissionId,
          profileId: ctx.profile.id,
          lastReadAt: { lt: comment.createdAt },
        },
        data: { lastReadAt: comment.createdAt },
      });

      if (advanced.count === 0) {
        await ctx.db.submissionCommentRead.upsert({
          where: {
            submissionId_profileId: {
              submissionId: input.submissionId,
              profileId: ctx.profile.id,
            },
          },
          create: {
            submissionId: input.submissionId,
            profileId: ctx.profile.id,
            lastReadAt: comment.createdAt,
          },
          update: {},
          select: { id: true },
        });
      }

      return { submissionId: input.submissionId, lastReadAt: comment.createdAt };
    }),

  /**
   * A reader taking their receipt back, so the conversation reads as news again.
   *
   * **By deleting the receipt rather than by moving `lastReadAt` backwards.** A reader with no row
   * has read nothing, which is a state the table already defines and `isUnread` already answers for;
   * setting the clock back would mean finding the newest message that stands and was written by
   * somebody else, then writing a moment just before it, to express a half-read state nothing asks
   * about. `deleteMany` rather than `delete`, so pressing twice, or pressing with no receipt, is
   * nothing rather than a refusal.
   *
   * The inverse of `markRead` and deliberately not its opposite in shape: that one only moves
   * forwards, because two tabs settling out of order must not relight a badge. This is somebody
   * saying they want the conversation back, and a stale tab that later marks it read again has said
   * something true.
   *
   * Per reader. A teammate's receipt is their own, and this leaves it alone.
   */
  markUnread: profileProcedure
    .input(z.object({ submissionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await assertMayReadThread(ctx.db, input.submissionId, ctx.profile.id);

      await ctx.db.submissionCommentRead.deleteMany({
        where: { submissionId: input.submissionId, profileId: ctx.profile.id },
      });

      // The whole thread back, as `post` and `remove` do, so the panel replaces what it holds and
      // its badge comes from the server rather than from a count the browser worked out.
      return {
        submissionId: input.submissionId,
        ...(await readThread(ctx.db, {
          submissionId: input.submissionId,
          readerId: ctx.profile.id,
        })),
      };
    }),
});
