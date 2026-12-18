import type { GcfReading } from "@/lib/gcf";
import { addSchoolDays, type SchoolDay } from "@/lib/school-time";

import { underBar } from "./bars";

/**
 * Where a fellow's whole-term figures will finish, and what reaching each bar would take.
 *
 * **Every figure is a share: successes out of opportunities.** Sessions attended out of sessions
 * held, deadlines hit out of assignments due. A graduation requirement is that share over the
 * whole program, so the finish is the successes so far plus the successes still to come, out of
 * the opportunities so far plus the opportunities still to come.
 *
 * **The opportunities still to come are known for attendance and estimated for work.** A scheduled
 * program has a session row for every meeting day to its end. The work a course has not released
 * yet is not in the database, so the Trends pages estimate a total for the year and let the
 * instructor change it; see `estimatedTotal`.
 *
 * **The pace is the share over the last four weeks**, `TRAJECTORY_RULE.recentWeeks`. Two weeks of
 * work is about six assignments, and one missed deadline moves a share of six by seventeen points.
 *
 * **A bar is met by the rule every other screen uses**, `underBar`, which compares the whole
 * percent a screen prints. A projection therefore never calls a finish short of the bar when the
 * Performance tab would color the same figure green.
 *
 * Browser-safe and pure.
 */
export const TRAJECTORY_RULE = {
  /** How many weeks, ending today, the pace is read over. */
  recentWeeks: 4,
} as const;

/** Successes out of opportunities. */
export type Tally = { done: number; of: number };

/**
 * - `on-pace`: the recent pace, kept up, finishes at or over the bar.
 * - `reachable`: the recent pace finishes under the bar, and a better one would reach it.
 * - `out-of-reach`: a perfect record from today still finishes under the bar.
 */
export type TrajectoryState = "on-pace" | "reachable" | "out-of-reach";

export const TRAJECTORY_STATE_LABEL: Record<TrajectoryState, string> = {
  "on-pace": "On pace",
  reachable: "Can reach the bar",
  "out-of-reach": "Out of reach",
};

export type Projection = {
  /** The share of the last four weeks' opportunities that succeeded, or the term's when there were none. */
  pace: number;
  /** Opportunities over the whole program: those so far and those still to come. */
  total: number;
  /** Opportunities still to come. */
  remaining: number;
  /** The whole-program share if the pace holds. */
  finish: number;
  /** The whole-program share if every remaining opportunity succeeds. */
  best: number;
  /** How many more successes the bar takes. Zero once the bar is certain. */
  needed: number;
  /**
   * How many of `needed` the remaining opportunities cannot supply, which a fellow can only make
   * up by handing in or resubmitting earlier work. Always zero for a figure that cannot be repaired.
   */
  repairs: number;
  state: TrajectoryState;
};

/** The fewest successes out of `total` that are not under the bar, by `underBar`'s rounding. */
export function successesFor(bar: number, total: number): number {
  if (total === 0) return 0;
  let count = Math.max(0, Math.ceil(((bar - 0.5) / 100) * total));
  while (count < total && underBar(count / total, bar)) count += 1;
  while (count > 0 && !underBar((count - 1) / total, bar)) count -= 1;
  return count;
}

/**
 * Where one figure finishes. Null when nothing has been counted yet, since there is no pace to
 * project and no share to draw.
 *
 * **A repairable figure is never out of reach.** Assignments Submitted and the Completed figures
 * count work a fellow can still hand in late or resubmit, so an earlier miss can become a success.
 * A missed session or a missed deadline cannot.
 */
export function project(
  term: Tally,
  recent: Tally,
  remaining: number,
  bar: number,
  repairable: boolean,
): Projection | null {
  if (term.of === 0) return null;

  const pace = recent.of > 0 ? recent.done / recent.of : term.done / term.of;
  const total = term.of + remaining;
  const finish = (term.done + pace * remaining) / total;
  const best = (term.done + remaining) / total;
  const needed = Math.max(0, successesFor(bar, total) - term.done);
  const repairs = repairable ? Math.max(0, needed - remaining) : 0;

  let state: TrajectoryState;
  if (!underBar(finish, bar)) state = "on-pace";
  else if (needed <= remaining || repairable) state = "reachable";
  else state = "out-of-reach";

  return { pace, total, remaining, finish, best, needed, repairs, state };
}

/**
 * How many opportunities, every one a success, it takes before the whole-term share first meets
 * the bar. Zero when it already does, and null when the remaining opportunities are too few.
 */
export function crossingAfter(term: Tally, remaining: number, bar: number): number | null {
  for (let extra = 0; extra <= remaining; extra += 1) {
    const of = term.of + extra;
    if (of > 0 && !underBar((term.done + extra) / of, bar)) return extra;
  }
  return null;
}

/** The whole-program share after `extra` more opportunities at a given rate of success. */
export function shareAfter(term: Tally, extra: number, rate: number): number {
  const of = term.of + extra;
  return of === 0 ? 0 : (term.done + rate * extra) / of;
}

/** Whole days from one school day to a later one. Negative when `to` is the earlier. */
export function daysBetween(from: SchoolDay, to: SchoolDay): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The last day of each week of the term so far, the final one being `to` itself. These are the
 * days a fellow's history is drawn at.
 */
export function weekEnds(from: SchoolDay, to: SchoolDay): SchoolDay[] {
  const days: SchoolDay[] = [];
  for (let day = addSchoolDays(from, 6); day < to; day = addSchoolDays(day, 7)) days.push(day);
  days.push(to);
  return days;
}

/**
 * How much work of one kind a program will have set by its end, when nobody has said.
 *
 * The work due so far, plus the rate it has come due at carried over the weeks remaining. Work
 * already in the database with a later deadline is counted when there is more of it than the rate
 * predicts, since that work is certain.
 */
export function estimatedTotal(
  dueSoFar: number,
  knownLater: number,
  weeksElapsed: number,
  weeksRemaining: number,
): number {
  const atThisRate = weeksElapsed > 0 ? Math.round((dueSoFar / weeksElapsed) * weeksRemaining) : 0;
  return dueSoFar + Math.max(knownLater, atThisRate);
}

/** One released grade, or its removal: when, and the verdict that stood from then. */
export type VerdictEvent = { at: number; isComplete: boolean | null };

/** The verdict a submission held at an instant, or null before any grade was released. */
export function verdictAt(events: readonly VerdictEvent[], at: number): boolean | null {
  let verdict: boolean | null = null;
  for (const event of events) {
    if (event.at > at) break;
    verdict = event.isComplete;
  }
  return verdict;
}

/** The address keys the Trends pages carry an instructor's totals for the year under. */
export const TOTAL_PARAMS = {
  MODULE: "assignments",
  PROJECT: "projects",
  ASSESSMENT: "assessments",
} as const;

/** The largest total for a year the Trends pages accept. */
export const TOTAL_MAX = 9999;

/** A total from the address, or undefined for one that is absent or not a whole number from 1 to `TOTAL_MAX`. */
export function parseTotal(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const total = Number(value);
  return total > 0 && total <= TOTAL_MAX ? total : undefined;
}

/** The words a figure's sentence is built from, by the figure's key. */
type FigureWords = {
  /** What one more failure is called, in the plural: "absences". */
  shortfall: string;
  /** How earlier work becomes a success, for a repairable figure. */
  repair?: string;
  /** What the fellow did each week, for a repairable figure's weekly rate. */
  rate?: string;
};

const FIGURE_WORDS: Record<string, FigureWords> = {
  attendance: { shortfall: "absences" },
  arrivals: { shortfall: "late arrivals" },
  deadlines: { shortfall: "missed deadlines" },
  submitted: {
    shortfall: "assignments not handed in",
    repair: "handed in late",
    rate: "handed in",
  },
  completion: {
    shortfall: "incomplete pieces of work",
    repair: "resubmitted and graded complete",
    rate: "had graded complete",
  },
};

function wordsFor(key: string): FigureWords {
  return (
    FIGURE_WORDS[key.startsWith("completion:") ? "completion" : key] ?? FIGURE_WORDS.attendance
  );
}

const percent = (share: number) => `${Math.round(share * 100)}%`;
const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;
/** A weekly count to one decimal place, without a trailing ".0". */
const perWeek = (count: number) => count.toFixed(1).replace(/\.0$/, "");

/** What one figure's sentence needs to know. */
export type FigureReading = {
  key: string;
  unit: string;
  bar: number;
  repairable: boolean;
  /** Whether the remaining opportunities are an estimate rather than a count of the schedule. */
  estimated: boolean;
  projection: Projection | null;
};

/**
 * One figure's projection in words: whether the fellow is on pace, and if not, what the bar takes.
 *
 * **A count before a share.** "Needs 66 of the 80 remaining sessions" is what a fellow can act
 * on; the share follows in brackets for the reader comparing figures.
 *
 * **A repairable figure says how much earlier work must be repaired** when the work still to
 * come cannot supply the bar alone, and, when the fellow's weekly rate is given, how many a week
 * they have been managing against how many a week the bar takes.
 */
export function trajectorySentence(
  figure: FigureReading,
  weeksRemaining: number,
  weeklyRate?: number,
): string {
  const projection = figure.projection;
  if (!projection) return "Not enough to read yet.";

  const words = wordsFor(figure.key);
  const { remaining, needed } = projection;
  const remainingPhrase = `the ${figure.estimated ? "estimated " : ""}${plural(remaining, `remaining ${figure.unit}`)}`;

  if (projection.state === "on-pace") {
    const spare = remaining - needed;
    const room =
      spare > 0
        ? `${spare} more ${words.shortfall} would still meet the bar.`
        : `Any more ${words.shortfall} would put it under the bar.`;
    return `On pace to finish at ${percent(projection.finish)}, against a bar of ${figure.bar}%. ${room}`;
  }

  if (projection.state === "out-of-reach") {
    return `Out of reach: a perfect record from today finishes at ${percent(projection.best)}, under the bar of ${figure.bar}%.`;
  }

  if (!figure.repairable) {
    return `Needs ${needed} of ${remainingPhrase} (${percent(needed / remaining)}) to reach ${figure.bar}%. The recent pace of ${percent(projection.pace)} finishes at ${percent(projection.finish)}.`;
  }

  const parts = [
    `Needs ${needed} more of an expected ${plural(projection.total, figure.unit)} to reach ${figure.bar}%.`,
  ];
  if (projection.repairs > 0) {
    parts.push(
      `Only ${remaining} are still to come, so at least ${plural(projection.repairs, `earlier ${figure.unit}`)} must be ${words.repair}.`,
    );
  }
  if (weeklyRate !== undefined && weeksRemaining >= 1) {
    const weeks = Math.round(weeksRemaining);
    parts.push(
      `Over the last ${TRAJECTORY_RULE.recentWeeks} weeks they ${words.rate} ${perWeek(weeklyRate)} a week. The bar takes about ${perWeek(needed / weeksRemaining)} a week for the ${plural(weeks, "week")} left, while about ${perWeek(remaining / weeksRemaining)} new ones come due each week.`,
    );
  }
  return parts.join(" ");
}

/** The address keys both Trends pages read. */
export type TrajectoryQuery = {
  courses?: string;
  assignments?: string;
  projects?: string;
  assessments?: string;
};

/** What the address asks `programs.trajectory` for: the courses shown and any totals chosen. */
export function trajectoryQuery(query: TrajectoryQuery): {
  courses?: string;
  totals: { MODULE?: number; PROJECT?: number; ASSESSMENT?: number };
} {
  return {
    courses: query.courses,
    totals: {
      MODULE: parseTotal(query[TOTAL_PARAMS.MODULE]),
      PROJECT: parseTotal(query[TOTAL_PARAMS.PROJECT]),
      ASSESSMENT: parseTotal(query[TOTAL_PARAMS.ASSESSMENT]),
    },
  };
}

/**
 * Where a fellow stands against the program's GCF requirement by its end.
 *
 * **On pace once the passing sittings reach the minimum**, and able to reach it until then, since
 * a fellow can sit again at any point before the program ends. Out of reach only once it has.
 */
export function gcfState(reading: GcfReading, weeksRemaining: number): TrajectoryState {
  if (reading.met) return "on-pace";
  return weeksRemaining > 0 ? "reachable" : "out-of-reach";
}

/** The GCF requirement in words, for a fellow's record and a roster cell's hover. */
export function gcfSentence(
  reading: GcfReading,
  requirement: { proctored: number; mock: number; minimum: number },
): string {
  const target = `${requirement.proctored} proctored or ${requirement.mock} mock`;
  if (reading.met) {
    return `Met: ${plural(reading.passing, "sitting")} at or above ${target}, of the ${requirement.minimum} the program asks for.`;
  }
  const more = requirement.minimum - reading.passing;
  return `Needs ${plural(more, "more sitting")} at or above ${target}. ${reading.passing} of ${requirement.minimum} so far, from ${plural(reading.taken, "sitting")}.`;
}
