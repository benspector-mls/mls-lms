/**
 * The arithmetic of the section scores table: one assignment, a row per fellow, a column per
 * section.
 *
 * An instructor reads the table to find the section a class did worst on, which is the section to
 * teach again. An average answers that, and the table computes it here so that the row of
 * averages and the summary above the table read the same figures.
 *
 * Browser-safe and importing nothing.
 */

/** One column: a section of the assignment and what it is out of. */
export type ScoredColumn = { key: string; label: string; pointValue: number };

/** One fellow's scores by section key. A section with no score yet is null or absent. */
export type SectionScores = Record<string, number | null>;

export type SectionAverage = {
  /** The mean score of the fellows who have one, or null when nobody does. */
  average: number | null;
  /** How many fellows have a score in this section. */
  scored: number;
};

/**
 * The average score of each section, by section key, over the fellows who have a score in it.
 *
 * A fellow with no score in a section is left out of that section's average and is not counted
 * as zero: a submission nobody has graded says nothing about how the class did.
 */
export function sectionAverages(
  columns: readonly ScoredColumn[],
  rows: readonly SectionScores[],
): Map<string, SectionAverage> {
  const averages = new Map<string, SectionAverage>();
  for (const column of columns) {
    const scores = rows.flatMap((row) => {
      const score = row[column.key];
      return typeof score === "number" ? [score] : [];
    });
    const total = scores.reduce((sum, score) => sum + score, 0);
    averages.set(column.key, {
      average: scores.length === 0 ? null : total / scores.length,
      scored: scores.length,
    });
  }
  return averages;
}

/**
 * One fellow's total, or null unless every section has a score.
 *
 * A review with some sections still unscored has no total yet. The sum of the scored sections
 * printed over the whole assignment's points would read as a low grade, and it would pull the
 * class's average total down.
 */
export function scoredTotal(columns: readonly ScoredColumn[], row: SectionScores): number | null {
  if (columns.length === 0) return null;
  let total = 0;
  for (const column of columns) {
    const score = row[column.key];
    if (typeof score !== "number") return null;
    total += score;
  }
  return total;
}

/** Whether a fellow has a score in at least one section. */
export function hasAnyScore(columns: readonly ScoredColumn[], row: SectionScores): boolean {
  return columns.some((column) => typeof row[column.key] === "number");
}

/**
 * The sections with the highest and the lowest average, or null when fewer than two sections
 * can be compared.
 *
 * Sections are compared by the share of their points the average earns, because sections are
 * worth different amounts: an average of 2 out of 3 is higher than an average of 3 out of 10. A
 * section nobody has a score in, or one worth no points, is left out. Where two sections tie, the
 * one listed first on the assignment is named. Null as well when every comparable section has the
 * same share, since no section is then higher or lower than another.
 */
export function highestAndLowest(
  columns: readonly ScoredColumn[],
  averages: ReadonlyMap<string, SectionAverage>,
): { highest: ScoredColumn; lowest: ScoredColumn } | null {
  const comparable = columns.flatMap((column) => {
    const average = averages.get(column.key)?.average ?? null;
    if (average === null || column.pointValue <= 0) return [];
    return [{ column, share: average / column.pointValue }];
  });
  if (comparable.length < 2) return null;

  let highest = comparable[0]!;
  let lowest = comparable[0]!;
  for (const entry of comparable) {
    if (entry.share > highest.share) highest = entry;
    if (entry.share < lowest.share) lowest = entry;
  }
  if (highest.share === lowest.share) return null;
  return { highest: highest.column, lowest: lowest.column };
}
