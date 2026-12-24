/**
 * Where one fellow's share sits among their classmates': the class's median, how widely the class
 * is spread around it, and how many of those spreads the fellow is above or below it.
 *
 * Used where a figure has no bar of its own to be judged against, such as a skill share, so the
 * only judgment available is the class itself. A figure with a program bar is judged against the
 * bar, because a requirement is missed however the rest of the class did.
 *
 * **The median and a robust spread, rather than the mean and the standard deviation.** One very
 * low share pulls the mean down and widens the standard deviation, which moves the typical range
 * toward that fellow and colors the fellows just above them as expected — the fellows the colors
 * exist to show. The median and the median absolute deviation barely move when one fellow is far
 * away. The deviation is multiplied by 1.4826, which makes it equal to a standard deviation on
 * ordinary bell-shaped data, so "2 below" means what a reader who knows standard deviations
 * expects.
 *
 * **The spread is treated as at least 5 points.** When nearly a whole class scores between 96%
 * and 99%, the measured spread is a point or two, and a fellow at 88% would sit several spreads
 * below the class for a score well above any completion threshold. With the floor, a fellow has to
 * be at least 10 points under the median to be an outlier. Figures counted in points rather than
 * shares pass their own floor, in the same units as the figures.
 *
 * **At least 5 fellows**, or the class is not compared at all: a median of four shares moves with
 * any one of them.
 */
export const CLASS_SPREAD_RULE = {
  /** Fewer fellows than this and nobody in the column is compared. */
  minimumFellows: 5,
  /** The smallest spread used for shares: 5 points. */
  minimumSpread: 0.05,
  /** Turns a median absolute deviation into the standard deviation of bell-shaped data. */
  deviationScale: 1.4826,
} as const;

export type ClassSpread = {
  /** The median figure. */
  center: number;
  /** One spread, in the figures' units, already raised to the floor where the class is bunched. */
  spread: number;
  /** How many fellows the median and the spread were read from. */
  fellows: number;
  /** Whether there are enough fellows to compare anyone against them. */
  compared: boolean;
};

/** Where a fellow sits: two or more spreads below, one to two below, within one, or one above. */
export type Standing = "outlier" | "behind" | "expected" | "ahead";

/**
 * The median and the spread of a class's figures, or null for a class with none. The figures are
 * shares unless the caller says otherwise by passing a floor in the figures' own units.
 */
export function classSpread(
  shares: readonly number[],
  minimumSpread: number = CLASS_SPREAD_RULE.minimumSpread,
): ClassSpread | null {
  if (shares.length === 0) return null;
  const center = median(shares);
  const deviation = median(shares.map((share) => Math.abs(share - center)));
  return {
    center,
    spread: Math.max(deviation * CLASS_SPREAD_RULE.deviationScale, minimumSpread),
    fellows: shares.length,
    compared: shares.length >= CLASS_SPREAD_RULE.minimumFellows,
  };
}

/**
 * How many spreads a share sits from the class's median, and the standing that puts it in.
 * Null where the class has too few fellows to compare against.
 *
 * The distance is rounded to one decimal place before the standing is chosen, because that is how
 * it is printed: a reader told "1.0 below" should never find the fellow colored as expected.
 */
export function standingOf(
  share: number,
  spread: ClassSpread,
): { standing: Standing; spreads: number } | null {
  if (!spread.compared) return null;
  const spreads = Math.round(((share - spread.center) / spread.spread) * 10) / 10;
  if (spreads <= -2) return { standing: "outlier", spreads };
  if (spreads <= -1) return { standing: "behind", spreads };
  if (spreads < 1) return { standing: "expected", spreads };
  return { standing: "ahead", spreads };
}

/** The middle value of a non-empty list, or the mean of the two middle values. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
