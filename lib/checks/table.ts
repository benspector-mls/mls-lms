import type { CheckLevel } from "@/lib/generated/prisma/enums";
import type { SortLevel, SortOption, SortValue } from "@/lib/table-sort";

import { latestAttempt } from "./attempts";
import { CHECK_LEVELS, type CheckCategory, effectiveLevel, levelCategory } from "./levels";

/**
 * The arithmetic behind a check's attempts page: where the room stood on its first attempts and
 * where it stands now, and the order the table's columns sort in.
 *
 * Browser-safe and free of the database. The page sorts and counts rows it already holds, and a
 * rule written here can be tested without drawing anything.
 */

type Attempt = {
  attempt: number;
  submittedAt: Date;
  wantsHelp: boolean;
  level: CheckLevel | null;
  instructorLevel: CheckLevel | null;
};

type Row = { attempts: readonly Attempt[] };

/** The attempt with the lowest number, or null when there are none. */
export function firstAttempt<T extends { attempt: number }>(attempts: readonly T[]): T | null {
  let first: T | null = null;
  for (const attempt of attempts) {
    if (!first || attempt.attempt < first.attempt) first = attempt;
  }
  return first;
}

export type UnderstandingTally = {
  /** How many fellows' first attempts, or latest attempts, fall in each category. */
  first: Record<CheckCategory, number>;
  current: Record<CheckCategory, number>;
  /** Fellows who asked to go over it with an instructor, on any attempt. */
  askedForHelp: number;
  notYetAnswered: number;
};

/**
 * Where the room stood on its first attempts, and where it stands on its latest.
 *
 * **Both, because the difference is the point.** The first attempt reads how the lesson landed;
 * the latest reads what going back to the material did. An attempt the review could not
 * level, and no instructor has, is counted in neither.
 */
export function understandingTally(rows: readonly Row[]): UnderstandingTally {
  const tally: UnderstandingTally = {
    first: { 1: 0, 2: 0, 3: 0 },
    current: { 1: 0, 2: 0, 3: 0 },
    askedForHelp: 0,
    notYetAnswered: 0,
  };

  for (const row of rows) {
    const first = firstAttempt(row.attempts);
    const latest = latestAttempt(row.attempts);
    if (!first || !latest) {
      tally.notYetAnswered += 1;
      continue;
    }

    const firstLevel = effectiveLevel(first);
    const latestLevel = effectiveLevel(latest);
    if (firstLevel) tally.first[levelCategory(firstLevel)] += 1;
    if (latestLevel) tally.current[levelCategory(latestLevel)] += 1;
    if (row.attempts.some((attempt) => attempt.wantsHelp)) tally.askedForHelp += 1;
  }

  return tally;
}

export const DEFAULT_ATTEMPTS_SORT: SortLevel[] = [{ key: "name", direction: "asc" }];

/**
 * The columns a sort can use, and which way each opens when it is first chosen.
 *
 * Levels open lowest first, because the fellows to talk to are the Blocked ones. Attempts and the
 * time submitted open highest and newest first, because those are the questions — who has tried
 * most, who answered last. Names open A to Z, as every list of people does.
 */
export const ATTEMPTS_SORT_OPTIONS: SortOption[] = [
  { key: "name", label: "Fellow", kind: "text", opens: "asc" },
  { key: "first", label: "First attempt", kind: "number", opens: "asc" },
  { key: "current", label: "Current", kind: "number", opens: "asc" },
  { key: "attempts", label: "Attempts", kind: "number", opens: "desc" },
  { key: "submitted", label: "Submitted", kind: "number", opens: "desc" },
];

/**
 * What each column sorts a fellow by, for `sortRows`.
 *
 * **A fellow with nothing in the column has an empty cell, which sorts last in either direction**:
 * somebody who has not answered is not the lowest level or the oldest submission, and reversing
 * the sort should not float them to the top.
 */
export function attemptSortValues<T extends Row>(
  nameOf: (row: T) => string,
): Record<string, (row: T) => SortValue> {
  const levelIndex = (attempt: Row["attempts"][number] | null) => {
    const level = attempt ? effectiveLevel(attempt) : null;
    return level ? CHECK_LEVELS.indexOf(level) : null;
  };

  return {
    name: nameOf,
    first: (row) => levelIndex(firstAttempt(row.attempts)),
    current: (row) => levelIndex(latestAttempt(row.attempts)),
    attempts: (row) => (row.attempts.length === 0 ? null : row.attempts.length),
    submitted: (row) => latestAttempt(row.attempts)?.submittedAt.getTime() ?? null,
  };
}
