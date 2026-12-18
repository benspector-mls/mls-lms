/**
 * Ordering a table's rows by up to three columns, chosen in the table's Sort panel.
 *
 * **The first column decides the order, and each later column orders only the rows that tie on
 * every column above it.** Sorting by Missing alone leaves a long run of fellows with zero missing
 * in no particular order; adding Late as the second column orders that run by how much was handed
 * in late, without moving any fellow past one with a different Missing count.
 *
 * **An empty cell goes last in either direction.** A fellow with no score on an assignment has not
 * scored low on it, so reversing the column must not bring the empty cells to the top. Two empty
 * cells tie, and the next column decides between them.
 *
 * Pure, and applied in the browser to the rows the table already holds, so changing the order
 * costs no request.
 */

export type SortDirection = "asc" | "desc";

/** One column of a sort and its direction. A sort is an ordered list of these. */
export type SortLevel = { key: string; direction: SortDirection };

/** A cell's figure to compare: a number, a piece of text, or null for an empty cell. */
export type SortValue = number | string | null;

/** How many columns a sort may hold. */
export const MAX_SORT_LEVELS = 3;

/**
 * A column the Sort panel offers.
 *
 * `group` is the heading the column sits under in the panel's list, such as a unit or a course,
 * because several groups can hold a column with the same title. `kind` decides how the panel words
 * the two directions. `opens` is the direction a column takes when it is first chosen.
 */
export type SortOption = {
  key: string;
  label: string;
  group?: string;
  kind: "text" | "number";
  opens: SortDirection;
};

/**
 * The rows in the order the sort puts them, as a new array.
 *
 * `valueOf` maps each column key to the function that reads a row's figure for that column. A
 * level whose key is not in `valueOf` is skipped, which happens when a filter hides the column it
 * sorted by: the rows then follow the remaining levels. `fallback` orders the rows that tie on
 * every level, and also orders every row when the sort is empty, so the order is the same on
 * every render.
 */
export function sortRows<R>(
  rows: readonly R[],
  levels: readonly SortLevel[],
  valueOf: Readonly<Record<string, (row: R) => SortValue>>,
  fallback: (a: R, b: R) => number,
): R[] {
  const applied = levels.filter((level) => valueOf[level.key] !== undefined);

  return [...rows].sort((a, b) => {
    for (const level of applied) {
      const read = valueOf[level.key]!;
      const order = compareValues(read(a), read(b), level.direction);
      if (order !== 0) return order;
    }
    return fallback(a, b);
  });
}

/**
 * Two figures in the given direction, with an empty cell after any figure whichever way it points.
 *
 * Text compares without regard to case or accents, so "ana" sorts beside "Ana" rather than after
 * every capitalized name. Two names that differ only in case tie, and the next column or the
 * table's fallback decides between them.
 */
export function compareValues(left: SortValue, right: SortValue, direction: SortDirection): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;

  const order =
    typeof left === "string" && typeof right === "string"
      ? left.localeCompare(right, undefined, { sensitivity: "base" })
      : Number(left) - Number(right);

  return direction === "asc" ? order : -order;
}

/**
 * The sort after a press on a column's header.
 *
 * **A column already in the sort reverses where it stands, and the other columns stay**, so a press
 * does only what the arrow shows. An instructor who never opens the Sort panel only ever has one
 * column in the sort, so for them this is the original behavior: press to sort, press again to
 * reverse.
 *
 * **A column outside the sort replaces the whole sort**, in the direction it opens in, because
 * "sort by this" is what pressing a new header means in nearly every table. Where that would discard
 * a sort of several columns, the table asks first; see `replacesSeveralColumns`.
 *
 * Every table has the same two-press cycle: a press never returns a table to an unsorted state. A
 * key the table does not offer leaves the sort as it was.
 */
export function pressColumn(
  levels: readonly SortLevel[],
  key: string,
  options: readonly SortOption[],
): SortLevel[] {
  if (levels.some((level) => level.key === key)) {
    return levels.map((level) =>
      level.key === key
        ? { ...level, direction: level.direction === "asc" ? "desc" : "asc" }
        : level,
    );
  }

  const option = options.find((candidate) => candidate.key === key);
  if (!option) return [...levels];
  return [{ key, direction: option.opens }];
}

/** Whether pressing this header would throw away a sort of more than one column. */
export function replacesSeveralColumns(levels: readonly SortLevel[], key: string): boolean {
  return levels.length > 1 && !levels.some((level) => level.key === key);
}

/** The levels whose column the table currently offers, in order. */
export function offeredLevels(
  levels: readonly SortLevel[],
  options: readonly SortOption[],
): SortLevel[] {
  return levels.filter((level) => options.some((option) => option.key === level.key));
}

/** Whether two sorts hold the same columns in the same order and directions. */
export function sameSort(a: readonly SortLevel[], b: readonly SortLevel[]): boolean {
  return (
    a.length === b.length &&
    a.every((level, i) => level.key === b[i]!.key && level.direction === b[i]!.direction)
  );
}
