import "server-only";

import { declaredUnits } from "../assignments/spec";
import { isMissing } from "../gradebook/summary";
import type { Tx } from "../prisma";
import type { OutstandingSection, SkillAssignment, SkillEvidence } from "../skills";
import { handedIn } from "../status";

/**
 * Reading the evidence the Skills tabs are computed from: every approved section of every
 * released assignment of a program, for the fellows asked about.
 *
 * **The latest approved round of each submission**, because that is the grade `approveDraft`
 * wrote into `finalScore`; an earlier round of a resubmission is history, not standing. **The
 * instructor's rows where they edited and the model's where they did not**, by the same `??`
 * rule `effectiveSection` is written around, so a score corrected in the review screen is the
 * score read here. **A section carries its own skills**: the round section stores the skills its
 * declared section was tagged with when the round was created, and re-tagging offers to rewrite
 * it, so a section counts toward what it was graded as evidence of even after the declaration
 * changes or loses the key.
 *
 * **A team's draft reaches every member.** A mirror row holds no drafts of its own — approval
 * copies the grade onto each mirror and the drafts hang off the team row — so a mirror's
 * evidence is read from the row its `teamSubmissionId` names and recorded under the mirror's own
 * student.
 *
 * **The work with no released score, as well.** A fellow who skipped half the work and scored
 * well on the rest has a high share with nothing in it to say so, so the same reads also return
 * every tagged section of an assignment that is **missing** for the fellow, by the gradebook's
 * `isMissing` (past their own deadline with nothing handed in); **waiting**, handed in with no
 * approved round yet; or **extended**, past the class deadline but inside the fellow's extension.
 * Waiting and extended are kept apart from missing because neither is the fellow falling behind.
 * These sections carry the skills the assignment declares now, since no round has stored any.
 *
 * Three reads for a whole roster, then joined in memory, in the manner of `programs.performance`:
 * one query per fellow would be the same arithmetic at a round trip each.
 */
export async function loadSkillEvidence(
  db: Tx,
  params: { programId: string; studentIds: readonly string[]; at: Date },
): Promise<{
  evidence: SkillEvidence[];
  outstanding: OutstandingSection[];
  assignments: SkillAssignment[];
}> {
  const nothing = { evidence: [], outstanding: [], assignments: [] };
  if (params.studentIds.length === 0) return nothing;

  const assignments = await db.assignment.findMany({
    where: {
      course: { programId: params.programId, publishedAt: { not: null } },
      distributedAt: { not: null },
      dueAt: { not: null },
    },
    select: {
      id: true,
      title: true,
      courseId: true,
      dueAt: true,
      distributedAt: true,
      scoredSections: true,
    },
  });
  if (assignments.length === 0) return nothing;
  const assignmentById = new Map(assignments.map((assignment) => [assignment.id, assignment]));

  const submissions = await db.submission.findMany({
    where: {
      assignmentId: { in: assignments.map((assignment) => assignment.id) },
      studentId: { in: [...params.studentIds] },
    },
    select: {
      id: true,
      assignmentId: true,
      studentId: true,
      teamSubmissionId: true,
      status: true,
      extendedDueAt: true,
    },
  });

  // The rows that hold drafts: a submission's own, or its team's.
  const holders = [...new Set(submissions.map((s) => s.teamSubmissionId ?? s.id))];
  // When each submission was last approved, then those rounds alone: earlier rounds of a
  // resubmission are history, and their sections never leave the database.
  const latest =
    holders.length === 0
      ? []
      : await db.gradingDraft.groupBy({
          by: ["submissionId"],
          where: { submissionId: { in: holders }, approvedAt: { not: null } },
          _max: { approvedAt: true },
        });
  const latestAt = latest.flatMap((row) =>
    row._max.approvedAt
      ? [{ submissionId: row.submissionId, approvedAt: row._max.approvedAt }]
      : [],
  );
  const drafts =
    latestAt.length === 0
      ? []
      : await db.gradingDraft.findMany({
          where: { OR: latestAt },
          orderBy: { approvedAt: "desc" },
          select: {
            submissionId: true,
            flags: true,
            sections: {
              select: {
                skillIds: true,
                sectionKey: true,
                label: true,
                sectionType: true,
                scoreEarned: true,
                editedScoreEarned: true,
                scorePossible: true,
                flags: true,
              },
            },
          },
        });
  // One per submission even if two rounds were approved in the same instant.
  const latestByHolder = new Map<string, (typeof drafts)[number]>();
  for (const draft of drafts) {
    if (!latestByHolder.has(draft.submissionId)) latestByHolder.set(draft.submissionId, draft);
  }

  const evidence: SkillEvidence[] = [];
  for (const submission of submissions) {
    const draft = latestByHolder.get(submission.teamSubmissionId ?? submission.id);
    const assignment = assignmentById.get(submission.assignmentId);
    if (!draft || !assignment || assignment.dueAt === null) continue;

    for (const section of draft.sections) {
      evidence.push({
        studentId: submission.studentId,
        assignmentId: assignment.id,
        assignmentTitle: assignment.title,
        courseId: assignment.courseId,
        // The mirror's own row for a teammate, which is the row the fellow's page lists.
        submissionId: submission.id,
        dueAt: assignment.dueAt,
        sectionKey: section.sectionKey,
        label: section.label,
        sectionType: section.sectionType,
        scoreEarned: section.editedScoreEarned ?? section.scoreEarned,
        scorePossible: section.scorePossible,
        // The round's flags, and the section's own on a round written before flags were the
        // round's.
        flags: [...draft.flags, ...section.flags],
        skillIds: section.skillIds,
        // Approved once, and handed in again or being regraded since: the score is the last
        // released one, and a newer one is on its way.
        regradePending: handedIn(submission.status) && submission.status !== "GRADED",
      });
    }
  }

  /*
    Every fellow against every assignment, rather than every submission, because a fellow who never
    took the work up has no row at all, and that absent row is the central missing case.
  */
  const submissionByKey = new Map(
    submissions.map((submission) => [
      `${submission.assignmentId}:${submission.studentId}`,
      submission,
    ]),
  );
  const outstanding: OutstandingSection[] = [];
  for (const assignment of assignments) {
    // Never null, since the read asks for a due date; the check narrows the type for the lines.
    const dueAt = assignment.dueAt;
    if (dueAt === null) continue;
    const tagged = declaredUnits(assignment.scoredSections).filter(
      (unit) => unit.skillIds.length > 0,
    );
    if (tagged.length === 0) continue;

    for (const studentId of params.studentIds) {
      const submission = submissionByKey.get(`${assignment.id}:${studentId}`);
      let state: OutstandingSection["state"] | null = null;
      if (isMissing(assignment, submission, params.at)) {
        state = "missing";
      } else if (submission && handedIn(submission.status)) {
        /*
          Handed in with no approved round. GRADED is left out: work marked graded without a round,
          such as a task's verdict, is not waiting for anybody, and would read as waiting forever.
          Only past the class deadline is it `waiting`: work handed in early is not yet due from
          anybody else, and counting it would stretch the points view's scale for the whole
          column, so `outstandingFigures` skips `early`.
        */
        const graded = latestByHolder.has(submission.teamSubmissionId ?? submission.id);
        const pastDue = dueAt.getTime() < params.at.getTime();
        // Before the class deadline it is `early`, which the record lists as pending and the
        // grid leaves out.
        if (!graded && submission.status !== "GRADED") state = pastDue ? "waiting" : "early";
      } else if (assignment.dueAt !== null && assignment.dueAt.getTime() < params.at.getTime()) {
        // Past the class deadline and not missing, so the fellow's extension has not run out.
        state = "extended";
      }
      if (state === null) continue;

      for (const unit of tagged) {
        outstanding.push({
          studentId,
          state,
          pointValue: unit.pointValue,
          skillIds: unit.skillIds,
          assignmentId: assignment.id,
          assignmentTitle: assignment.title,
          courseId: assignment.courseId,
          dueAt,
          submissionId: submission?.id ?? null,
        });
      }
    }
  }

  return {
    evidence,
    outstanding,
    // Each assignment read, with the sections it declares now, so a page can draw a column for a
    // section nobody has been graded in yet.
    assignments: assignments.flatMap((assignment) =>
      assignment.dueAt === null
        ? []
        : [
            {
              id: assignment.id,
              title: assignment.title,
              courseId: assignment.courseId,
              dueAt: assignment.dueAt,
              sections: declaredUnits(assignment.scoredSections).map((unit) => ({
                key: unit.key,
                label: unit.label,
                pointValue: unit.pointValue,
                skillIds: unit.skillIds,
              })),
            },
          ],
    ),
  };
}
