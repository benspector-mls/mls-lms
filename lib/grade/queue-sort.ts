/**
 * The orders a grading queue's list of submissions can be put in.
 *
 * Pure, and applied in the browser to the rows the queue already holds, so changing the order
 * costs no request.
 */

/** The first is the default: the order the server sends, which is by status and then hand-in time. */
export const QUEUE_SORTS = ["status", "handed_in_oldest", "handed_in_newest", "name"] as const;

export type QueueSort = (typeof QUEUE_SORTS)[number];

export const DEFAULT_QUEUE_SORT: QueueSort = "status";

/** A sort read from storage. Anything unknown is the default. */
export function parseQueueSort(value: string | null | undefined): QueueSort {
  return QUEUE_SORTS.find((sort) => sort === value) ?? DEFAULT_QUEUE_SORT;
}

/**
 * Rows in the chosen order, as a new array.
 *
 * `status` returns the rows as they arrived, because the server has already put them in that
 * order. A row with no hand-in time comes last in both orders by hand-in time, because it has no
 * time to compare. `label` is what the row is called in the list, a fellow's name or a team's, so
 * the order by name matches what the list shows.
 */
export function sortQueueRows<R extends { submittedAt: Date | string | null }>(
  rows: readonly R[],
  sort: QueueSort,
  label: (row: R) => string,
): R[] {
  const sorted = [...rows];

  if (sort === "name") {
    sorted.sort((a, b) => label(a).localeCompare(label(b)));
  } else if (sort === "handed_in_oldest" || sort === "handed_in_newest") {
    const direction = sort === "handed_in_oldest" ? 1 : -1;
    sorted.sort((a, b) => {
      if (a.submittedAt === null && b.submittedAt === null) return 0;
      if (a.submittedAt === null) return 1;
      if (b.submittedAt === null) return -1;
      const difference = new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime();
      return difference * direction;
    });
  }

  return sorted;
}
