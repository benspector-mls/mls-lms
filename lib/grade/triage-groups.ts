/**
 * Triage, by assignment rather than by submission.
 *
 * **What an instructor sits down to do is an assignment, not a submission.** Grading twelve
 * pull requests against one rubric is one task; the same twelve spread across four assignments is
 * four, and the list that names each submission separately hides which of those it is. Grouping
 * turns a column of forty names into "Recursion — 12 waiting", which is the sentence somebody
 * plans an afternoon around.
 *
 * **Pure, and computed from the payload the screen already holds.** The rows it groups are the
 * rows the heading counts, so "N submissions left to grade" and the counts beneath it cannot come
 * to disagree — which is exactly what a second query for per-assignment totals would eventually
 * allow. `triageBucket` itself is untouched and gains no bucket: this is a way of drawing the
 * rows, not a new reading of them.
 */

import { lateness } from "@/lib/submissions/hand-in";

/** What somebody is called, wherever a name comes from. */
type Named = { displayName: string | null; email: string | null };

/** The parts of a triage row this reads. Structural, so a test can build a queue in a few lines. */
export type GroupableRow = {
  id: string;
  assignment: { id: string; courseId: string; title: string; dueAt: Date | null };
  student: Named;
  /**
   * The team this work was handed in by, with every member on it. Absent or null for work a
   * student did alone.
   *
   * Optional so a caller with no teams to describe passes nothing, which is what keeps the tests
   * that build a queue in three lines building it in three lines.
   */
  team?: { members: Named[] } | null;
};

export type AssignmentGroup<R extends GroupableRow> = {
  assignmentId: string;
  courseId: string;
  title: string;
  /** The assignment's deadline, which is what the groups are ordered by. Null for undated work. */
  dueAt: Date | null;
  /** Every row for this assignment, in the order the payload had them. */
  rows: R[];
  /**
   * Who is waiting, in the order their rows appear, without repeats.
   *
   * A student can hold two rows for one assignment only if they have two submissions against one
   * assignment, which the schema forbids — but the deduplication is here anyway, because a
   * subtext that named somebody twice would read as two people with the same name. A team's row
   * contributes every member, and a set is a partition, so no two rows for one assignment can
   * name the same person either.
   */
  studentNames: string[];
};

/** What a student is called in the subtext, falling back the way every other screen does. */
export function triageStudentName(student: Named): string {
  return student.displayName ?? student.email ?? "Unknown student";
}

/**
 * Everybody one row is waiting on: one student, or every member of a team.
 *
 * **A team's row is work belonging to several people, so it names all of them.** The subtext
 * exists for recognition — an instructor scanning for whether a particular student is in the pile
 * — and naming only the member who happens to hold the team's row answers that question wrongly
 * for everybody else on it. It is also the member the pile is least about: which of them claimed
 * the row is an accident of who pressed Accept first.
 *
 * The team's own name is deliberately not among them. It belongs on the queue and the review
 * header, where the question is which piece of work this is; here the question is who, and three
 * names is already the budget.
 */
export function rowNames(row: GroupableRow): string[] {
  if (!row.team) return [triageStudentName(row.student)];
  return row.team.members.map(triageStudentName);
}

/**
 * Rows grouped into the assignments they belong to.
 *
 * Ordered by due date, earliest first, because the question the screen answers is which work is
 * most urgent, and the assignment whose deadline passed longest ago has kept its fellows waiting
 * longest. Work with no due date has no deadline to be urgent against, so it comes last. The title
 * breaks a tie, so the order is total and two renders put the groups in the same places.
 */
export function groupByAssignment<R extends GroupableRow>(
  rows: readonly R[],
): AssignmentGroup<R>[] {
  const groups = new Map<string, AssignmentGroup<R>>();

  for (const row of rows) {
    const existing = groups.get(row.assignment.id);

    if (existing) {
      existing.rows.push(row);
      for (const name of rowNames(row)) {
        if (!existing.studentNames.includes(name)) existing.studentNames.push(name);
      }
      continue;
    }

    groups.set(row.assignment.id, {
      assignmentId: row.assignment.id,
      courseId: row.assignment.courseId,
      title: row.assignment.title,
      dueAt: row.assignment.dueAt,
      rows: [row],
      studentNames: rowNames(row),
    });
  }

  return [...groups.values()].sort((a, b) => {
    const aDue = a.dueAt === null ? Infinity : new Date(a.dueAt).getTime();
    const bDue = b.dueAt === null ? Infinity : new Date(b.dueAt).getTime();
    if (aDue !== bDue) return aDue < bDue ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

/** How many names fit on one line of subtext before the rest become a count. */
const NAMES_SHOWN = 3;

/**
 * The names under an assignment's title: the first few, then how many more.
 *
 * "Ada, Grace, Katherine and 9 more" rather than a list of twelve. The point of the names is
 * recognition — an instructor scanning for whether a particular student is in the pile — and past
 * three they stop being scannable and start being a paragraph.
 *
 * The remainder is counted rather than shown as a bare ellipsis, because "and 9 more" says how
 * much is behind it and "…" does not. A group of exactly `NAMES_SHOWN` or fewer gets no
 * remainder at all, so the common case reads as a plain list.
 */
export function nameSubtext(names: readonly string[], shown: number = NAMES_SHOWN): string {
  if (names.length === 0) return "";
  if (names.length <= shown) return names.join(", ");

  return `${names.slice(0, shown).join(", ")} and ${names.length - shown} more`;
}

/**
 * The columns of a triage row that say when it was handed in and whether that was late. Separate
 * from `GroupableRow`, so grouping still needs only an assignment and a name.
 */
export type TimedRow = GroupableRow & {
  status: string;
  submittedAt: Date | string | null;
  lastActivityAt: Date | string | null;
  extendedDueAt: Date | string | null;
};

/**
 * How many of these rows were handed in late, by the rule every other screen uses: after the
 * assignment's deadline and after any deadline agreed with the fellow. See `lateness`.
 */
export function lateCount(rows: readonly TimedRow[]): number {
  return rows.filter((row) => lateness({ ...row, dueAt: row.assignment.dueAt }) === "late").length;
}

/**
 * When one row started waiting for a grade, or null where no time was recorded.
 *
 * A first submission (`SUBMITTED`) has waited since it was handed in, which is `submittedAt`.
 *
 * Every other row is work that has been graded at least once: a resubmission, or a graded
 * submission the fellow pushed to again. `submittedAt` never moves after the first hand-in, so
 * reading it for these rows would count the weeks before the first grade was released as time
 * spent waiting for the next one. They are measured from `lastActivityAt`, the time the work last
 * moved. No column records when a resubmission was declared, and a push after the declaration
 * moves `lastActivityAt` too, so a resubmission the fellow keeps pushing to reads as a shorter
 * wait than the instructor has actually left it.
 */
export function waitingSince(row: TimedRow): Date | null {
  const at =
    row.status === "SUBMITTED"
      ? (row.submittedAt ?? row.lastActivityAt)
      : (row.lastActivityAt ?? row.submittedAt);
  return at === null ? null : new Date(at);
}

/** When the longest-waiting of these rows started waiting, or null where none has a time. */
export function oldestWaitingSince(rows: readonly TimedRow[]): Date | null {
  let oldest: Date | null = null;
  for (const row of rows) {
    const at = waitingSince(row);
    if (at !== null && (oldest === null || at < oldest)) oldest = at;
  }
  return oldest;
}

/** Whole days between a moment and now, never below zero. */
export function daysWaiting(since: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - since.getTime()) / 86_400_000));
}

/** The orders the list of assignments can be put in. The first is the default. */
export const TRIAGE_SORTS = [
  "due_oldest",
  "due_newest",
  "most_submissions",
  "most_late",
  "longest_waiting",
] as const;

export type TriageSort = (typeof TRIAGE_SORTS)[number];

export const DEFAULT_TRIAGE_SORT: TriageSort = "due_oldest";

/** A sort read from an address or from storage. Anything unknown is the default. */
export function parseTriageSort(value: string | null | undefined): TriageSort {
  return TRIAGE_SORTS.find((sort) => sort === value) ?? DEFAULT_TRIAGE_SORT;
}

/**
 * Groups from `groupByAssignment`, put in the chosen order.
 *
 * The groups arrive ordered by due date, earliest first, and `Array.prototype.sort` keeps equal
 * items in the order they arrived. So two assignments with the same number of submissions, or the
 * same number of late ones, stay in due date order, and every order is total.
 */
export function sortGroups<R extends TimedRow>(
  groups: readonly AssignmentGroup<R>[],
  sort: TriageSort,
): AssignmentGroup<R>[] {
  const sorted = [...groups];

  if (sort === "due_newest") {
    // Not a plain reversal, which would put the assignments with no due date first.
    sorted.sort((a, b) => {
      const aDue = a.dueAt === null ? -Infinity : new Date(a.dueAt).getTime();
      const bDue = b.dueAt === null ? -Infinity : new Date(b.dueAt).getTime();
      if (aDue === bDue) return 0;
      return aDue > bDue ? -1 : 1;
    });
  } else if (sort === "most_submissions") {
    sorted.sort((a, b) => b.rows.length - a.rows.length);
  } else if (sort === "most_late") {
    const late = new Map(sorted.map((group) => [group.assignmentId, lateCount(group.rows)]));
    sorted.sort((a, b) => late.get(b.assignmentId)! - late.get(a.assignmentId)!);
  } else if (sort === "longest_waiting") {
    // An assignment with no recorded hand-in time has no wait to compare, so it comes last.
    const since = new Map(
      sorted.map((group) => [
        group.assignmentId,
        oldestWaitingSince(group.rows)?.getTime() ?? Infinity,
      ]),
    );
    sorted.sort((a, b) => {
      const aSince = since.get(a.assignmentId)!;
      const bSince = since.get(b.assignmentId)!;
      if (aSince === bSince) return 0;
      return aSince < bSince ? -1 : 1;
    });
  }

  return sorted;
}
