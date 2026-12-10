import { WINDOW_PRESETS, type RecentWindow, type WindowPreset } from "@/lib/recent-window";

/**
 * The Performance tab's filters, remembered in the browser for each program, so an instructor who
 * chose Whole term and went elsewhere comes back to Whole term.
 *
 * **One cookie per filter, each limited to the tab's address.** A cookie's path decides which
 * addresses the browser sends it with, so a choice made on one program's tab is never sent with
 * another's, and the names can stay fixed. A cookie rather than localStorage, because the server
 * counts every figure over the dates, and it has to know the remembered dates before it counts.
 *
 * **The address wins, and the memory fills in a filter the address leaves out**, so a colleague's
 * link that names a filter shows what it names. Choosing a filter's default forgets that filter,
 * because the default is written as no parameter, and the program's own default then applies:
 * the last two weeks while it runs, the whole term once it is over.
 */
export const PERFORMANCE_MEMORY = {
  dates: "mls_performance_dates",
  courses: "mls_performance_courses",
  measures: "mls_performance_measures",
} as const;

/** Six months, as `UpcomingWindowPicker` keeps its cookie: about the length of a program. */
const MAX_AGE = 60 * 60 * 24 * 180;

/** Between the two days of a typed range in the dates cookie. */
const RANGE_SEPARATOR = "_";

/**
 * Remember one filter's value for the tab at `path`, or forget it when the value is null. Browser
 * only. Not `httpOnly`, because this is what writes it; the server checks every value it reads.
 */
export function rememberPerformanceFilter(
  filter: keyof typeof PERFORMANCE_MEMORY,
  value: string | null,
  path: string,
): void {
  const name = PERFORMANCE_MEMORY[filter];
  document.cookie =
    value === null
      ? `${name}=; path=${path}; max-age=0; samesite=lax`
      : `${name}=${encodeURIComponent(value)}; path=${path}; max-age=${MAX_AGE}; samesite=lax`;
}

/**
 * The dates cookie's value: a preset's name, which is counted back from the program's last day
 * whenever it is read, or the two days of a typed range, which come back as typed.
 */
export function datesMemory(chosen: WindowPreset | RecentWindow): string {
  return typeof chosen === "string" ? chosen : `${chosen.from}${RANGE_SEPARATOR}${chosen.to}`;
}

/**
 * The remembered dates, in the shape the `performance` query takes them. Nothing remembered, or a
 * value that is neither a preset nor a range, is an empty object, which the query reads as the
 * program's default. The days of a range are checked by the query, as an address's are.
 */
export function rememberedDates(value: string | undefined): {
  preset?: WindowPreset;
  from?: string;
  to?: string;
} {
  if (!value) return {};
  const preset = WINDOW_PRESETS.find((candidate) => candidate === value);
  if (preset) return { preset };
  const [from, to] = value.split(RANGE_SEPARATOR);
  return { from, to };
}
