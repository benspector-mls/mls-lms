import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { CourseFilter } from "@/components/instructor/course-filter";
import { FellowsPage } from "@/components/instructor/fellows-page";
import { MeasureFilter } from "@/components/instructor/measure-filter";
import { ProgramPerformance } from "@/components/instructor/performance";
import { WindowFilter } from "@/components/instructor/window-filter";
import { PageFallback } from "@/components/list-states";
import { fellowsHref } from "@/lib/links";
import { cohortSelectionLabel, parseCohortSelection } from "@/lib/programs/cohorts";
import { COURSES_PARAM, MEASURES, MEASURES_PARAM } from "@/lib/programs/performance";
import { PERFORMANCE_MEMORY, rememberedDates } from "@/lib/programs/performance-memory";
import { resolveCohort } from "@/lib/programs/resolve-cohort";
import { windowPreset } from "@/lib/recent-window";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * How every fellow on the program's roster is doing, and who needs support this week.
 *
 * **The Performance tab of the Fellows screen**, read weekly in the cohort meeting to decide who
 * to talk to. It colors every fellow's attendance and per-course work against the program's bars
 * and opens with the most red cells first, so the reader sees who and why.
 *
 * **It carries three filters of its own, under one Filters heading.** The measure filter chooses
 * which families of coloured columns are colored and counted, leaving the others drawn and
 * uncoloured; see `MeasureFilter`. The course filter narrows the course bands drawn and the courses
 * read; see `CourseFilter`. The date filter picks the days every figure counts over: the last two
 * weeks, or the whole term once the program is over, unless chosen; see `WindowFilter`. The cohort picker is the frame's, shared with
 * every tab.
 *
 * **The three filters are remembered in the browser for each program**, and the memory fills in
 * whichever of them the address leaves out; see `PERFORMANCE_MEMORY`.
 *
 * The rule is `standingAcross` in lib/programs/performance.ts, and the figures come from
 * `programs.performance`.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
type PerformanceQuery = {
  cohort?: string;
  from?: string;
  to?: string;
  courses?: string;
  measures?: string;
};

export default function FellowsPerformancePage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<PerformanceQuery>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={8} width="full" />}>
      <Performance params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Performance({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<PerformanceQuery>;
}) {
  const { programId } = await params;
  const query = await searchParams;
  const memory = await cookies();

  /*
    The course and measure filters are read in the browser from the address, so a remembered one is
    written back into the address before anything is counted. The redirect replaces the history
    entry, so the back button does not return to the address without the filter.
  */
  const restored = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === "string") restored.set(key, value);
  }
  let restoredAny = false;
  for (const [param, cookie] of [
    [COURSES_PARAM, PERFORMANCE_MEMORY.courses],
    [MEASURES_PARAM, PERFORMANCE_MEMORY.measures],
  ] as const) {
    const remembered = memory.get(cookie)?.value;
    if (query[param] === undefined && remembered) {
      restored.set(param, remembered);
      restoredAny = true;
    }
  }
  if (restoredAny) redirect(`${fellowsHref(programId, "performance")}?${restored.toString()}`);

  /*
    Remembered dates go to the query rather than into the address. A remembered preset is counted
    back from the program's last day, which only the query knows, so "Last week" comes back as the
    latest week rather than the week it was chosen in.
  */
  const dates =
    query.from || query.to
      ? { from: query.from, to: query.to }
      : rememberedDates(memory.get(PERFORMANCE_MEMORY.dates)?.value);

  const cohorts = await resolveCohort(programId, query.cohort);
  const queryClient = getQueryClient();

  const data = await queryClient.fetchQuery(
    trpc.programs.performance.queryOptions({
      programId,
      cohort: cohorts.cohort,
      ...dates,
    }),
  );

  const selection = parseCohortSelection(cohorts.cohort);
  const cohortName = new Map(cohorts.cohorts.map((cohort) => [cohort.id, cohort.name]));
  const count = data.fellows.length;

  return (
    <FellowsPage
      programId={programId}
      cohorts={cohorts}
      cohortParam={query.cohort}
      active="performance"
      /*
        Names the set when a cohort is chosen, because "15 fellows" under a picker set to one
        cohort is otherwise a claim about the program.
      */
      description={`${count} ${count === 1 ? "fellow" : "fellows"} in ${
        selection.kind === "all" ? "this program" : cohortSelectionLabel(selection, cohorts.cohorts)
      }`}
    >
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Filters</h2>
        <div className="flex flex-wrap items-center gap-2">
          <MeasureFilter
            offered={
              data.bars.gcf.required ? MEASURES : MEASURES.filter((measure) => measure !== "gcf")
            }
          />
          <CourseFilter courses={data.courses} programArchived={data.programArchived} />
        </div>
        <WindowFilter
          window={data.window}
          lastDay={data.lastDay}
          termStart={data.termStart}
          defaultPreset={data.defaultPreset}
        />
      </section>
      <ProgramPerformance
        programId={programId}
        data={data}
        cohortName={cohortName}
        wholeTerm={windowPreset(data.window, data.lastDay, data.termStart) === "term"}
      />
    </FellowsPage>
  );
}
