import { z } from "zod";

import { MOCK_MAX, PROCTORED_SCALE } from "@/lib/gcf";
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
  /** The GCF requirement, which only some programs have; see `GcfRequirement`. */
  gcf: GcfRequirement;
};

/**
 * What a program asks of its fellows' GCF sittings, when it asks anything.
 *
 * **Off unless a program turns it on**, because the GCF belongs to the software engineering
 * fellowship and the data analytics programs have no such requirement. While it is off, the GCF
 * appears nowhere for that program's fellows: no menu item, no column, no section of a record.
 *
 * **A score for each kind, and one count that either kind meets.** A proctored sitting is scored
 * from 200 to 600 and a mock is scored out of 1200, so each has its own target, and a sitting at
 * or above its own target is one passing sitting whichever kind it was. `minimum` is how many
 * passing sittings the requirement asks for. A sitting with an integrity flag never counts.
 */
export type GcfRequirement = {
  required: boolean;
  proctored: number;
  mock: number;
  minimum: number;
};

/** What a program uses for any figure it has not set. */
export const DEFAULT_BARS: Bars = {
  attendance: 75,
  arrivals: 75,
  deadlines: 75,
  submitted: 75,
  completion: { MODULE: 75, PROJECT: 100, ASSESSMENT: 100 },
  gcf: { required: false, proctored: 389, mock: 600, minimum: 2 },
};

const percent = z.number().int().min(1).max(100);
/** A target a sitting of each kind can actually reach, so a typing slip cannot fail everybody. */
const proctoredScore = z.number().int().min(PROCTORED_SCALE.min).max(PROCTORED_SCALE.max);
const mockScore = z.number().int().min(1).max(MOCK_MAX);
const gcfMinimum = z.number().int().min(1).max(50);

/** What saving a program's bars accepts: every figure, each a whole percent from 1 to 100. */
export const barsInput = z.object({
  attendance: percent,
  arrivals: percent,
  deadlines: percent,
  submitted: percent,
  completion: z.object({ MODULE: percent, PROJECT: percent, ASSESSMENT: percent }),
  gcf: z.object({
    required: z.boolean(),
    proctored: proctoredScore,
    mock: mockScore,
    minimum: gcfMinimum,
  }),
});

/**
 * A program's bars from its stored column, with the default for every figure the stored value
 * lacks or holds something other than a whole percent for. A program saved before a figure existed
 * therefore reads that figure's default.
 */
export function barsOf(stored: unknown): Bars {
  const record = asRecord(stored);
  const completion = asRecord(record.completion);
  const gcf = asRecord(record.gcf);
  const read = (value: unknown, fallback: number, schema: z.ZodNumber = percent) => {
    const parsed = schema.safeParse(value);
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
    gcf: {
      required: gcf.required === true,
      proctored: read(gcf.proctored, DEFAULT_BARS.gcf.proctored, proctoredScore),
      mock: read(gcf.mock, DEFAULT_BARS.gcf.mock, mockScore),
      minimum: read(gcf.minimum, DEFAULT_BARS.gcf.minimum, gcfMinimum),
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
