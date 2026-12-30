import "server-only";

import { declaredUnits, inDeclaredOrder } from "../assignments/spec";
import { auditEventData, type AuditActor } from "../audit/record";
import { displayNameOf } from "../people";
import { db, type Tx } from "../prisma";
import { meetsCompletionThreshold } from "../status";
import { notifyFeedbackReleased } from "../notifications/slack";
import { opensOwnTransaction } from "../transactions";
import { sharedAfterGrade } from "../submissions/team";
import { getConfiguredInstallationId } from "../github/app-client";
import { splitRepoFullName } from "../github/archives";
import { postOrUpdatePrComment } from "../github/prs";
import {
  blankSectionRefusal,
  buildFeedbackMarkdown,
  deliveryOutcome,
  effectiveSection,
  hasSomewhereToPost,
  sectionName,
  undeliveredApprovalWhere,
  type DeliveryOutcome,
  type EffectiveSection,
} from "./delivery";
import { composeRound, roundPoints, statedScoreInText } from "./report-text";

/**
 * Approving a grading draft: the moment a draft stops being a suggestion and becomes
 * the student's grade.
 *
 * Two steps that deliberately do not share a transaction.
 *
 * The grade is written to PostgreSQL first and on its own. Posting the comment is a
 * network call to GitHub, and holding a database transaction open across one would tie
 * up a pooled connection for as long as GitHub takes to answer — under a cohort's worth
 * of approvals that is how a connection pool runs dry.
 *
 * The comment is then posted best-effort. A GitHub outage must not prevent an
 * instructor from grading: the student's own assignment page reads the graded columns
 * and needs nothing from GitHub, so a failed post leaves a complete grade with an
 * unposted comment, which `retryComment` fixes later. The reverse ordering would be
 * worse in every way — a student receiving a comment about a grade the database does
 * not have.
 *
 * **Each approval posts a new comment rather than editing the last one.** Feedback on
 * a resubmission is not a correction of the earlier feedback; it describes different
 * work, and the pair of them read together is the record of what a student changed.
 * Overwriting would destroy exactly the history that makes growth visible. Interfaces
 * collapse the older rounds; they do not discard them.
 *
 * **Unless the instructor chooses to replace the newest one.** A mistake in released feedback is
 * not a stage of the fellow's growth, and keeping the wrong review beside the right one only adds
 * a second review to read. So a release can name the newest released round to replace: that round
 * is deleted, the fellow's replies to it move to the new round, its pull request comment is edited
 * to read as the new round, and no Slack message is sent, because nothing new arrived.
 */

export class ApprovalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalError";
  }
}

/**
 * The decisions approval makes before it writes anything, re-exported from `./delivery`.
 *
 * They live there rather than here so that borrowing one does not pull a database client and a
 * GitHub client in behind it — this module reaches both, and the review interface needs some of
 * them in the browser while a unit test needs all of them. Re-exported so every existing caller
 * goes on importing them from the module whose behaviour they describe. The same arrangement,
 * and the same reason, as `statedScoreInText` below.
 */
export {
  blankSectionRefusal,
  buildFeedbackMarkdown,
  deliveryOutcome,
  effectiveSection,
  hasSomewhereToPost,
  sectionName,
  undeliveredApprovalWhere,
};
export type { DeliveryOutcome, EffectiveSection };

/**
 * The text of one round as the student reads it, from the round's effective values.
 *
 * A keyed round is one document composed from the summary and every section's label, heading,
 * score and feedback, the way the review screen previews it; the heading is the section's own,
 * with the declaration's by key for a round stored before sections carried theirs. A round from
 * before keys joins its sections' own text, each of which was written whole.
 *
 * Shared by approval and by `deleteReleased`, which restores an earlier round as the grade and has
 * to record the same text approval recorded for it.
 */
export function roundFeedbackMarkdown({
  summaryMarkdown,
  sections,
  declared,
}: {
  summaryMarkdown: string | null;
  /** The round's sections in the order the student reads them. */
  sections: (EffectiveSection & {
    sectionKey: string | null;
    label: string | null;
    heading: string | null;
  })[];
  /** The assignment's `sections` column, as stored. */
  declared: unknown;
}): string {
  const keyed = sections.every((section) => section.sectionKey !== null);
  if (!keyed) return buildFeedbackMarkdown(sections);

  const declaredByKey = new Map(declaredUnits(declared).map((unit) => [unit.key, unit]));
  return composeRound({
    summaryMarkdown: summaryMarkdown ?? "",
    sections: sections.map((section) => {
      const unit = section.sectionKey === null ? undefined : declaredByKey.get(section.sectionKey);
      return {
        label: section.label ?? unit?.label ?? section.sectionType,
        heading: section.heading ?? unit?.heading ?? null,
        scoreEarned: section.scoreEarned,
        scorePossible: section.scorePossible ?? 0,
        feedbackMarkdown: section.reportMarkdown ?? "",
      };
    }),
  });
}

export type ApprovalResult = {
  submissionId: string;
  finalScore: number;
  finalScorePossible: number;
  isComplete: boolean;
  /** Null when the comment could not be posted. The grade is recorded regardless. */
  postedPrCommentId: bigint | null;
  /**
   * What became of the comment. `not_applicable` is an ordinary, finished outcome — the
   * interface says "released" and offers no retry — so a reader must branch on this rather
   * than on `postedPrCommentId` being null.
   */
  delivery: DeliveryOutcome;
  /**
   * Why posting failed, for the interface to show alongside a recorded grade. Null unless
   * `delivery` is `failed`: having nowhere to post is not an error and has no message.
   */
  commentError: string | null;
  /**
   * The team this went to, and how many fellows received it. Null for work a student did alone.
   *
   * Here so the toast can say what actually happened — "Released 8/10 to Team 3, 4 fellows" — and
   * so `retryComment` can say the same. Read from the rows the grade was written to rather than
   * from the count of an `updateMany`, which would mean indexing into the transaction's results by
   * position.
   */
  team: { id: string; name: string; memberCount: number } | null;
};

/**
 * Re-exported from `report-text`, which has no database or network imports so the review
 * interface can run the same check in the browser. Shared with the cross-check, and
 * needed again at approval because an instructor can change the prose and the number
 * independently. Editing "28/30" into the text without changing the recorded score would
 * hand the student one figure and the gradebook another, which is the failure the whole
 * two-column design exists to avoid.
 */
export { statedScoreInText };

export async function approveDraft(params: {
  draftId: string;
  /** The instructor doing the approving. Recorded as `gradedBy`. */
  approvedByProfileId: string;
  /**
   * The newest released round on this submission, when the instructor chose to replace it rather
   * than add a review beside it. Refused when it is no longer the newest released round.
   */
  replacesDraftId?: string;
  /**
   * The client to write through. Defaults to the application's own.
   *
   * A caller passing a real transaction gets the writes below run in order rather than in a
   * nested transaction, since it is already inside one. Passing the application's own client is
   * the same as passing nothing — see `opensOwnTransaction`, and the note at the branch itself.
   */
  client?: Tx;
}): Promise<ApprovalResult> {
  const client = params.client ?? db;

  const draft = await client.gradingDraft.findUnique({
    where: { id: params.draftId },
    select: {
      id: true,
      headSha: true,
      status: true,
      approvedAt: true,
      submissionId: true,
      summaryMarkdown: true,
      editedSummaryMarkdown: true,
      sections: {
        // Stable, so a section the assignment no longer declares — which `inDeclaredOrder`
        // sorts to the end — lands in the same place every time rather than wherever stored.
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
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
      submission: {
        select: {
          id: true,
          headSha: true,
          prNumber: true,
          repoFullName: true,
          // Selected for the audit event rather than for the grade: releasing a grade is the act
          // a student and a funder both see the effects of, so the record has to say whose grade,
          // on what, in which cohort — without a later reader having to join back to rows that
          // may since have changed.
          studentId: true,
          student: { select: { displayName: true, email: true, githubUsername: true } },
          // For the deep link in the Slack DM; the assignment relation below carries no id.
          assignmentId: true,
          /*
            The team, if this is a team's work, and every member's own row.

            `mirrors` is what the grade is copied onto and what the audit log names, so both are
            read here rather than queried again later — the copies and the record of them are one
            act. `teamSubmissionId` is read to refuse the opposite case: a draft somehow held by a
            mirror, which must not be able to write a second, different grade over the fan-out.
          */
          teamSubmissionId: true,
          team: { select: { id: true, name: true } },
          mirrors: {
            select: {
              id: true,
              studentId: true,
              student: { select: { displayName: true, email: true, githubUsername: true } },
            },
          },
          assignment: {
            select: {
              completionThreshold: true,
              title: true,
              courseId: true,
              // The order the sections are declared in, which is the order the comment posted
              // to the student lists them in.
              scoredSections: true,
              course: { select: { name: true } },
            },
          },
        },
      },
    },
  });

  if (!draft) throw new ApprovalError(`No grading draft ${params.draftId}.`);

  if (draft.status === "FAILED" || draft.status === "GENERATING") {
    throw new ApprovalError(
      `This draft is ${draft.status.toLowerCase()} and has no report to post. ` +
        `Generate a new one.`,
    );
  }
  if (draft.status === "SUPERSEDED") {
    throw new ApprovalError(
      `This feedback was discarded and cannot be released. Start another round.`,
    );
  }

  // Approving twice would post the same feedback to the pull request a second time.
  // Comments accumulate by design now, so a duplicate is not overwritten by the next
  // approval — it sits in the history looking like a second round of review.
  if (draft.approvedAt !== null) {
    throw new ApprovalError(
      `This draft was already approved on ${draft.approvedAt.toLocaleString()}. ` +
        `Approving it again would post the same feedback twice.`,
    );
  }

  const submission = draft.submission;

  /*
    A draft held by one member's copy of their team's grade.

    Mirrors carry no drafts, so reaching this means one was written by hand. Refused rather than
    followed, because approving it would write a second grade onto rows the real approval also
    writes — two releases of one piece of work, in an order nothing decides. One comparison, and
    it is what makes "the team's work is graded on the team's row" a rule rather than a habit.
  */
  if (submission.teamSubmissionId !== null) {
    throw new ApprovalError(
      `This submission is one member's copy of their team's work, so it is not what gets ` +
        `graded. Open the team's own submission and release it there.`,
    );
  }

  /*
    The round being replaced, read before anything is written.

    Refused unless it is still the newest released round. The instructor chose "Replace Review N"
    while looking at Review N, and a review released since in another tab would otherwise be the
    one deleted, which nobody chose.
  */
  let replaced: {
    id: string;
    approvedAt: Date | null;
    postedPrCommentId: bigint | null;
  } | null = null;
  if (params.replacesDraftId) {
    replaced = await client.gradingDraft.findFirst({
      where: { submissionId: submission.id, status: "APPROVED" },
      orderBy: [{ approvedAt: "desc" }, { createdAt: "desc" }],
      select: { id: true, approvedAt: true, postedPrCommentId: true },
    });
    if (replaced?.id !== params.replacesDraftId) {
      throw new ApprovalError(
        `The review you chose to replace is no longer the newest released review on this ` +
          `submission, so nothing was released. Reload the page and choose again.`,
      );
    }
  }

  // Refused rather than warned about. The instructor read a report describing one
  // commit; approving it would attach that report to different code and record its
  // score as the grade for work nobody has looked at. Regenerating is one click.
  //
  // Both commits are required to compare. A draft with none belongs to work that has none
  // — a document or an upload — and there is nothing it could be out of date against;
  // `startManual` copies the submission's commit whenever there is one, so the two columns
  // are null together rather than one at a time.
  if (submission.headSha && draft.headSha && draft.headSha !== submission.headSha) {
    throw new ApprovalError(
      `This draft describes commit ${draft.headSha.slice(0, 7)}, but the pull request ` +
        `is now at ${submission.headSha.slice(0, 7)}. Regenerate the report so the grade ` +
        `describes the code that is actually there.`,
    );
  }

  if (draft.sections.length === 0) {
    throw new ApprovalError(`This draft has no sections, so there is nothing to post.`);
  }

  // Instructor edits where they exist, the model's output where they do not, in the order the
  // assignment declares its sections — which is the order the student reads them in.
  const sections = inDeclaredOrder(
    submission.assignment.scoredSections,
    draft.sections.map(effectiveSection),
  );

  /*
    Every section needs a score; written feedback is optional except where there is a pull
    request to post it to. The rule is `blankSectionRefusal` in `./delivery`, pure and
    unit-tested there, and the pull request question is answered by the same `hasSomewhereToPost`
    the delivery step below uses — so approval cannot allow a comment that posting then refuses.
  */
  /*
    The summary the student reads first: the instructor's edit where there is one, the model's
    where there is not. Null on a round written before the summary belonged to the round, whose
    sections then carry their own text whole.
  */
  const summaryMarkdown = draft.editedSummaryMarkdown ?? draft.summaryMarkdown;

  const blank = blankSectionRefusal(sections, {
    hasPullRequest: hasSomewhereToPost(submission),
    summaryMarkdown,
  });
  if (blank) throw new ApprovalError(blank);

  // The number in the prose against the number being recorded. Writing "27/30" into the text
  // while the recorded score stays 30 is the one edit that must not go out, because the student
  // reads the prose and every other part of the system reads the column. A keyed section's
  // heading carries its score, so its text has no need of one; an instructor who types one
  // anyway has written a second number the student will read, and it has to agree.
  //
  // Refused rather than silently reconciled: only the instructor knows which of the two
  // they meant.
  for (const section of sections) {
    if (!section.reportMarkdown) continue;
    const stated = statedScoreInText(section.reportMarkdown);
    if (!stated) continue;
    // On a keyed section only a line out of the section's own points speaks about the section.
    // A line out of some other total is a part score the instructor wrote to structure the
    // feedback — "Technical Score: 12/15" inside a section worth 18 — and is theirs to keep.
    if (section.sectionKey !== null && stated.possible !== section.scorePossible) continue;

    if (stated.earned !== section.scoreEarned || stated.possible !== section.scorePossible) {
      throw new ApprovalError(
        `The ${sectionName(section)} report says ` +
          `${stated.earned}/${stated.possible} but the score being recorded is ` +
          `${section.scoreEarned}/${section.scorePossible}. Change whichever is wrong — ` +
          `the student reads the report and the gradebook reads the score.`,
      );
    }
  }

  // Summed across sections, because each is graded against its own rubric and its own
  // point value. This is the number the gradebook holds, rounded by the rule the comment's title
  // uses, so the pull request and the gradebook state the same figure.
  const finalScore = roundPoints(sections.reduce((total, s) => total + (s.scoreEarned ?? 0), 0));
  const finalScorePossible = roundPoints(
    sections.reduce((total, s) => total + (s.scorePossible ?? 0), 0),
  );

  // The same check for the summary, against the round's total. The summary is where an instructor
  // writes about the whole submission, so a score line typed there reads as the grade, and the
  // comment's title already states the total beside it. A line out of some other total is a part
  // score, as on a section, and is the instructor's to keep.
  const statedInSummary = summaryMarkdown ? statedScoreInText(summaryMarkdown) : null;
  if (
    statedInSummary &&
    statedInSummary.possible === finalScorePossible &&
    statedInSummary.earned !== finalScore
  ) {
    throw new ApprovalError(
      `The summary says ${statedInSummary.earned}/${statedInSummary.possible} but the ` +
        `sections add up to ${finalScore}/${finalScorePossible}. Change whichever is wrong — ` +
        `the student reads the summary and the gradebook reads the sections.`,
    );
  }

  if (finalScorePossible <= 0) {
    throw new ApprovalError(
      `This draft's sections are worth 0 points in total, so completion cannot be ` +
        `determined. Check the assignment's per-section point values.`,
    );
  }

  const threshold = submission.assignment.completionThreshold;
  const isComplete = meetsCompletionThreshold(finalScore, finalScorePossible, threshold);
  // The comment, and the feedback the student's page shows.
  const feedbackMarkdown = roundFeedbackMarkdown({
    summaryMarkdown,
    sections,
    declared: submission.assignment.scoredSections,
  });
  const approvedAt = new Date();

  /*
    Who to attribute the release to.

    **Not `auditActor`**, which takes a procedure's context: this function is reached from two
    scripts as well as from `grading-drafts.approve`, so there is no context to take. `actedAs` is
    empty rather than merely usually empty — `instructorProcedure` refuses a caller who reads as a
    STUDENT, which is what somebody inside a test-student view reads as, so a grade cannot be
    released from within one.

    One indexed read, on an operation that already does several. What it buys is the event naming
    the instructor rather than only carrying their id, which is the whole point of the snapshot
    columns: the row stays legible after a name changes or an account goes.
  */
  const approvedBy = await client.profile.findUnique({
    where: { id: params.approvedByProfileId },
    // The three columns `displayNameOf` falls through, spelled out rather than imported from
    // `trpc/selects.ts` — a module under `lib/` reaching into the transport layer is the wrong
    // direction, the same reason `lib/people.ts` exists at all.
    select: { displayName: true, email: true, githubUsername: true },
  });

  const approver: AuditActor = {
    id: params.approvedByProfileId,
    label: approvedBy ? displayNameOf(approvedBy, "an instructor") : "an instructor",
    actedAsId: null,
    actedAsLabel: null,
  };

  // ---- Step one: the grade ------------------------------------------------
  //
  // Both rows together, because a draft marked APPROVED whose submission is not GRADED
  // — or the reverse — would put the feedback history and the gradebook out of step.
  // Both are local writes, so the transaction closes without waiting on anything.
  /*
    The grade, as one object used for the row holding the work and for every member's copy of it.

    One object rather than two lists of columns, which is what makes them impossible to diverge —
    a column added to a student's own record and forgotten on their teammates' would be a grade
    that reads differently depending on who is looking.
  */
  const grade = sharedAfterGrade({
    finalScore,
    finalScorePossible,
    isComplete,
    feedbackMarkdown,
    gradedById: params.approvedByProfileId,
    gradedAt: approvedAt,
    gradedHeadSha: draft.headSha,
  });

  const writes = [
    client.submission.update({ where: { id: submission.id }, data: grade }),
    /*
      Every member's own row, in the same transaction as the grade itself.

      `updateMany` keyed on the column rather than on the ids read above, deliberately: an id list
      is a check-then-act, and a member placed on the team between the read and the write would be
      silently missed. Keyed on the column it covers whatever is a mirror at write time.

      Inside the transaction rather than after it, which is the whole reason the identity check in
      `opensOwnTransaction` had to be fixed first. A failure here rolls the release back — the work
      is not graded, the draft is not approved, nothing has been posted — and the instructor
      presses again. Outside it, the failure would be a graded submission whose teammates have no
      grade, a draft that refuses re-approval, and nothing anybody could do about it.

      It matches nothing for work a student did alone, so there is one path rather than a branch.
    */
    client.submission.updateMany({
      where: { teamSubmissionId: submission.id },
      data: grade,
    }),
    client.gradingDraft.update({
      where: { id: draft.id },
      data: {
        status: "APPROVED",
        /*
          A replacement keeps the release time of the review it replaces, because it is that review
          corrected rather than a new one. The Slack digest reads this column for feedback released
          since its last message, so a new time would announce the correction there, and the
          replacement sends no Slack message of any kind. The grade itself still records the time
          of this release, which is what marks the feedback unread on the fellow's page.
        */
        approvedAt: replaced?.approvedAt ?? approvedAt,
        approvedById: params.approvedByProfileId,
      },
    }),
    /*
      Every other draft still waiting on this submission, closed in the same transaction.

      Approval is where an instructor chooses the review the fellow receives, so another draft left
      waiting is one they chose not to send. Generating a report again opens a new draft without
      closing the old one, and an old draft left open read as work still to do under a released
      review and was read before it by anything that prefers a waiting draft. A draft for a later
      commit cannot be among these, because approval above refuses a draft that is not at the
      submission's current commit. A run still generating is left alone, since it is not yet a
      review anybody could choose.
    */
    client.gradingDraft.updateMany({
      where: {
        submissionId: submission.id,
        id: { not: draft.id },
        status: { in: ["READY", "NEEDS_MANUAL_REVIEW"] },
        approvedAt: null,
      },
      data: { status: "SUPERSEDED" },
    }),
    /*
      The audit event, written with the grade rather than beside it.

      **Here rather than in the router**, because this function is the only way a grade is
      released and it is reached three ways: `grading-drafts.approve`, `scripts/approve.ts`, and
      `scripts/verify-approve.ts`. An event recorded at the procedure would miss the two that an
      instructor actually uses during a grading session, and a log that records some releases is
      worse than one that records none — it invites the conclusion that the others did not happen.

      `auditEventData` rather than `recordEvent` because these writes are collected unawaited and
      handed to `$transaction` as an array; see `lib/audit/record.ts`.
    */
    /*
      **One event per member**, not one naming the team.

      Three reasons, in the order they would convince somebody. The action is defined as a grade
      released to a student, and four students receiving one is four releases — which is also how
      `ATTENDANCE_CHECKED_IN` is defined, one row per fellow per session, because "prove this
      fellow was there" is the question a funder asks. This table stores a plain uuid beside a text
      snapshot of what it was called at the time, precisely so a later reader never has to resolve
      membership *as it is now* to learn who received something — and team membership is editable.
      And the table is append-only by trigger, so one event naming a team could not be split later
      if that turned out to be wrong.
    */
    ...[
      { id: submission.id, studentId: submission.studentId, student: submission.student },
      ...submission.mirrors,
    ].map((recipient) =>
      client.auditEvent.create({
        data: auditEventData({
          action: "GRADE_APPROVED",
          actor: approver,
          subject: {
            id: recipient.studentId,
            label: displayNameOf(recipient.student, "a student"),
          },
          course: {
            id: submission.assignment.courseId,
            label: submission.assignment.course.name,
          },
          detail: {
            // This member's own row, which is the record that changed.
            submissionId: recipient.id,
            assignment: submission.assignment.title,
            scoreEarned: finalScore,
            scorePossible: finalScorePossible,
            isComplete,
            completionThreshold: threshold,
            gradedHeadSha: draft.headSha,
            /*
              The team, snapshotted. Present only on team work, and it is what lets a later reader
              see that four events were one act without joining back to membership rows that may
              since have changed.
            */
            ...(submission.team
              ? {
                  teamName: submission.team.name,
                  teamSubmissionId: submission.id,
                  teamMemberCount: submission.mirrors.length + 1,
                }
              : {}),
          },
        }),
      }),
    ),
    /*
      The round being replaced, removed in the same transaction as the release, so the fellow never
      reads both or neither. Their replies to it move to the new round first, so a reply that said
      "Responding to Review N" still does. Its sections go with it.
    */
    ...(replaced
      ? [
          client.submissionComment.updateMany({
            where: { gradingDraftId: replaced.id },
            data: { gradingDraftId: draft.id },
          }),
          client.gradingDraft.delete({ where: { id: replaced.id } }),
        ]
      : []),
  ];

  /*
    Decided by comparing the client to the application's own, not by asking the client what it
    is. A transaction client still carries `$transaction` at runtime even though its type omits
    it, and calling it opens a *second* transaction on a different connection — which cannot see
    the rows the caller's own transaction has written, and fails with "no record was found for
    an update" on a row that is plainly there.

    **Identity rather than presence**, and the difference is whether releasing a grade is atomic
    at all. Every request arrives through `gradingDrafts.approve`, which passes its own `ctx.db`
    — and in production that *is* the module's client, so asking merely whether a client was
    handed in answered yes on every approval and ran these as separate autocommitted statements.
    A failure between them left a submission graded, its draft approved, and the audit log
    silent, with nothing an instructor could do: approval refuses a draft it has already
    approved. The writes are built from `client`, so passing them to `db.$transaction` is only
    correct in the case where the two are the same object, which is exactly the case this admits.

    A caller that handed in a real transaction is inside one and owns the atomicity, so its
    writes run in order.
  */
  if (opensOwnTransaction(params.client, db)) {
    await db.$transaction(writes);
  } else {
    for (const write of writes) await write;
  }

  // ---- Step two: the comment, best effort ---------------------------------
  let postedPrCommentId: bigint | null = null;
  let commentError: string | null = null;

  /*
    A submission with no pull request is not a delivery that failed. Every hand-graded
    assignment is in this state permanently — a Google Doc is commented on in the document
    and an uploaded file has nowhere to comment at all — so the grade is complete here and
    `deliveryOutcome` below names it `not_applicable` rather than leaving an error message
    for a step that was never owed.
  */
  if (hasSomewhereToPost(submission)) {
    try {
      /*
        A new comment every time, so earlier rounds of feedback stay on the pull request where a
        student can read back through them — except a replacement, which edits the replaced
        round's comment. A replaced round whose comment never posted has none to edit, and gets a
        new one. If the edit fails, the "Post the comment" retry posts a new comment, and the old
        one stays on the pull request until somebody deletes it there.
      */
      const post = (existingCommentId?: number) =>
        postOrUpdatePrComment(getConfiguredInstallationId(), {
          ...splitRepoFullName(submission.repoFullName),
          issueNumber: submission.prNumber,
          body: feedbackMarkdown,
          existingCommentId,
        });
      let comment = await post(
        replaced?.postedPrCommentId != null ? Number(replaced.postedPrCommentId) : undefined,
      );
      /*
        The edited comment can be on a pull request the fellow has since closed, because opening a
        new one moves `prNumber` to it. The old one then reads as corrected, and the correction is
        posted on the pull request the fellow is working in as well.
      */
      if (!comment.issue_url.endsWith(`/${submission.prNumber}`)) comment = await post();

      postedPrCommentId = BigInt(comment.id);
      await client.gradingDraft.update({
        where: { id: draft.id },
        data: { postedPrCommentId },
      });
    } catch (err) {
      commentError = err instanceof Error ? err.message : String(err);
    }
  }

  // ---- Step three: the Slack DM, best effort -------------------------------
  //
  // After the grade for the same reason the comment is, and after the comment so a student
  // following the DM's link finds everything already in place. It can never fail the approval —
  // the function catches everything and only logs — and it sends nothing unless SLACK_BOT_TOKEN
  // is set, which development and the tests leave unset.
  // Not for a replacement: the fellow already heard about this review when it was first released.
  if (!replaced) {
    await notifyFeedbackReleased({
      client,
      submission,
      finalScore,
      finalScorePossible,
      isComplete,
    });
  }

  return {
    submissionId: submission.id,
    finalScore,
    finalScorePossible,
    isComplete,
    postedPrCommentId,
    delivery: deliveryOutcome({ postedPrCommentId }, submission),
    commentError,
    team: submission.team
      ? {
          id: submission.team.id,
          name: submission.team.name,
          memberCount: submission.mirrors.length + 1,
        }
      : null,
  };
}

/**
 * Posts the comment for an approval whose comment never went out.
 *
 * Exists because the grade and the comment are written separately: a GitHub outage
 * during approval leaves a correct grade with nothing posted, and that state needs a
 * way out that is not "approve it again".
 */
export async function retryComment(submissionId: string): Promise<ApprovalResult> {
  // The most recent approval, which is the one whose comment is missing. Older
  // approvals posted their own comments and are not reposted — that would duplicate
  // history rather than repair it.
  const draft = await db.gradingDraft.findFirst({
    where: { submissionId, status: "APPROVED" },
    orderBy: { approvedAt: "desc" },
    select: {
      id: true,
      postedPrCommentId: true,
      // The same text the approval would have posted, edits included.
      sections: {
        // Stable, for the reason `approveDraft`'s own selection gives.
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          sectionType: true,
          reportMarkdown: true,
          scoreEarned: true,
          scorePossible: true,
          editedReportMarkdown: true,
          editedScoreEarned: true,
        },
      },
      submission: {
        select: {
          id: true,
          prNumber: true,
          repoFullName: true,
          finalScore: true,
          finalScorePossible: true,
          isComplete: true,
          teamSubmissionId: true,
          team: { select: { id: true, name: true } },
          mirrors: { select: { id: true } },
          // The comment as the approval composed it, which is what the student's page shows.
          feedbackMarkdown: true,
          // The declared order of the sections, for a round approved before the text was kept.
          assignment: { select: { scoredSections: true } },
        },
      },
    },
  });

  if (!draft) {
    /*
      A mirror holds no drafts, so a retry aimed at one finds nothing — and "no approved draft"
      would send an instructor looking for a grade that plainly went out. Answered separately, and
      only after the lookup fails, so the ordinary case pays nothing for it.
    */
    const mirror = await db.submission.findFirst({
      where: { id: submissionId, teamSubmissionId: { not: null } },
      select: { teamSubmissionId: true },
    });

    if (mirror) {
      throw new ApprovalError(
        `This submission is one member's copy of their team's grade, so there is no comment of ` +
          `its own to post. The comment belongs to the team's pull request — retry it there.`,
      );
    }

    throw new ApprovalError(`No approved draft for submission ${submissionId}.`);
  }
  if (draft.postedPrCommentId !== null) {
    throw new ApprovalError(
      `This approval's comment was already posted. Posting again would add a second ` +
        `copy of the same feedback.`,
    );
  }

  const submission = draft.submission;
  if (!hasSomewhereToPost(submission)) {
    // Reached only by a caller that offered a retry it should not have. Nothing is
    // missing on this submission, so the message says that rather than implying a failure.
    throw new ApprovalError(
      `This submission has no pull request, so there is no comment to post. Its feedback ` +
        `is already released and the student can read it.`,
    );
  }

  /*
    The text the approval wrote onto the submission is the comment it meant to post, composed
    with the title, the summary and every section's score; posting that keeps the pull request
    and the student's page saying one thing. Only a submission approved before that text was
    kept has none, and its comment is rebuilt from the sections as the approval then built it.
  */
  const comment = await postOrUpdatePrComment(getConfiguredInstallationId(), {
    ...splitRepoFullName(submission.repoFullName),
    issueNumber: submission.prNumber,
    body:
      submission.feedbackMarkdown ??
      buildFeedbackMarkdown(
        inDeclaredOrder(submission.assignment.scoredSections, draft.sections.map(effectiveSection)),
      ),
  });

  const postedPrCommentId = BigInt(comment.id);
  await db.gradingDraft.update({
    where: { id: draft.id },
    data: { postedPrCommentId },
  });

  return {
    submissionId: submission.id,
    finalScore: submission.finalScore ?? 0,
    finalScorePossible: submission.finalScorePossible ?? 0,
    isComplete: submission.isComplete ?? false,
    postedPrCommentId,
    delivery: "posted",
    commentError: null,
    team: submission.team
      ? {
          id: submission.team.id,
          name: submission.team.name,
          memberCount: submission.mirrors.length + 1,
        }
      : null,
  };
}
