/**
 * Putting a roster in order.
 *
 * Every column here is text, and the sorting itself is `sortRows` in `lib/table-sort.ts`, which
 * every sortable table uses. What this file adds is the one rule the roster needs beyond it: a cell
 * that holds an empty string is empty, like a cell that holds nothing, so a fellow with no GitHub
 * account goes **last whichever way the arrow points** rather than first in A to Z. Ties break on
 * the name, which the table passes to `sortRows` as its fallback, so the order is total and two
 * renders put the rows in the same places.
 */
import type { SortLevel, SortOption, SortValue } from "@/lib/table-sort";

/** The columns that vary within one table. `Enrollment` is not among them — see `ProgramRoster`. */
export type RosterSortColumn = "name" | "github" | "cohort";

export const DEFAULT_ROSTER_SORT: SortLevel[] = [{ key: "name", direction: "asc" }];

/**
 * The roster's sortable columns. Every column opens ascending, unlike the gradebook's numbers,
 * which open descending because the question behind them is who has the most. A to Z is what a
 * list of people means by sorted.
 */
export const ROSTER_SORT_OPTIONS: SortOption[] = [
  { key: "name", label: "Fellow", kind: "text", opens: "asc" },
  { key: "github", label: "GitHub", kind: "text", opens: "asc" },
  { key: "cohort", label: "Cohort", kind: "text", opens: "asc" },
];

/**
 * What each column sorts a row by, for `sortRows`.
 *
 * `text` answers what one row reads as in one column, and returns null where the row has nothing
 * there — an unlinked GitHub account, a fellow nobody has placed in a cohort.
 */
export function rosterSortValues<T>(
  text: (row: T, by: RosterSortColumn) => string | null,
): Record<RosterSortColumn, (row: T) => SortValue> {
  const read = (by: RosterSortColumn) => (row: T) => {
    const value = text(row, by);
    return value === null || value === "" ? null : value;
  };

  return { name: read("name"), github: read("github"), cohort: read("cohort") };
}
