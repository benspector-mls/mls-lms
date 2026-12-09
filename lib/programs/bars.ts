import { z } from "zod";

import type { CourseUnitCategory } from "@/lib/generated/prisma/enums";

/**
 * The share of each figure a fellow must reach to meet the bar, in whole percent, as one program
 * sets them. A figure under its bar is red on the Performance tab and flagged on the fellow's
 * Trends card; a figure at or over it is green.
 *
 * **Its own module** because both lib/attendance/summary.ts and lib/gradebook/summary.ts read it,
 * and lib/programs/performance.ts imports from both of those.
 */
export type Bars = {
  attendance: number;
  arrivals: number;
  deadlines: number;
  submitted: number;
  /** One bar per kind of work, for each Graded … Completed figure. */
  completion: Record<CourseUnitCategory, number>;
};

/** What a program uses for any figure it has not set. */
export const DEFAULT_BARS: Bars = {
  attendance: 75,
  arrivals: 75,
  deadlines: 75,
  submitted: 75,
  completion: { MODULE: 75, PROJECT: 100, ASSESSMENT: 100 },
};

const percent = z.number().int().min(1).max(100);

/** What saving a program's bars accepts: every figure, each a whole percent from 1 to 100. */
export const barsInput = z.object({
  attendance: percent,
  arrivals: percent,
  deadlines: percent,
  submitted: percent,
  completion: z.object({ MODULE: percent, PROJECT: percent, ASSESSMENT: percent }),
});

/**
 * A program's bars from its stored column, with the default for every figure the stored value
 * lacks or holds something other than a whole percent for. A program saved before a figure existed
 * therefore reads that figure's default.
 */
export function barsOf(stored: unknown): Bars {
  const record = asRecord(stored);
  const completion = asRecord(record.completion);
  const read = (value: unknown, fallback: number) => {
    const parsed = percent.safeParse(value);
    return parsed.success ? parsed.data : fallback;
  };

  return {
    attendance: read(record.attendance, DEFAULT_BARS.attendance),
    arrivals: read(record.arrivals, DEFAULT_BARS.arrivals),
    deadlines: read(record.deadlines, DEFAULT_BARS.deadlines),
    submitted: read(record.submitted, DEFAULT_BARS.submitted),
    completion: {
      MODULE: read(completion.MODULE, DEFAULT_BARS.completion.MODULE),
      PROJECT: read(completion.PROJECT, DEFAULT_BARS.completion.PROJECT),
      ASSESSMENT: read(completion.ASSESSMENT, DEFAULT_BARS.completion.ASSESSMENT),
    },
  };
}

/** A stored JSON value as an object, or an empty one when it is anything else. */
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Whether a share falls under a bar given in whole percent.
 *
 * **Compared as the whole percent the screen prints**, which `formatPercent` rounds to. Compared
 * exactly, 2 of 3 sessions against a bar of 67 would print "67%" in a red cell that says "Under 67
 * percent". Rounding also absorbs floating-point error: 0.29 * 100 is 28.999…, which rounds to 29.
 */
export function underBar(share: number, bar: number): boolean {
  return Math.round(share * 100) < bar;
}
