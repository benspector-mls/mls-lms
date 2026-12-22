import { Suspense } from "react";

import { FellowsPage } from "@/components/instructor/fellows-page";
import { RosterTrajectory, TrajectoryFilters } from "@/components/instructor/trajectory";
import { PageFallback } from "@/components/list-states";
import { cohortSelectionLabel, parseCohortSelection } from "@/lib/programs/cohorts";
import { trajectoryQuery, type TrajectoryQuery } from "@/lib/programs/trajectory";
import { resolveCohort } from "@/lib/programs/resolve-cohort";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * Where every fellow on the roster will finish the program, figure by figure.
 *
 * **Read to find who will not meet a bar by the end at their recent pace.** Each cell is one
 * figure of one fellow: on pace, able to reach the bar with a better pace, or out of reach. Each
 * fellow's name opens the Trends tab of their record, where the same figures are drawn week by
 * week. The figures come from `programs.trajectory`.
 *
 * **Its filters are the courses counted and the totals for the year**, both carried in the address;
 * see `TrajectoryFilters`. The cohort picker is the frame's, shared with every tab.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
type Query = TrajectoryQuery & { cohort?: string };

export default function FellowsTrendsPage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<Query>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={8} width="full" />}>
      <Trends params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Trends({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<Query>;
}) {
  const { programId } = await params;
  const query = await searchParams;
  const cohorts = await resolveCohort(programId, query.cohort);
  const selection = parseCohortSelection(cohorts.cohort);
  const data = await getQueryClient().fetchQuery(
    trpc.programs.trajectory.queryOptions({
      programId,
      cohort: cohorts.cohort,
      ...trajectoryQuery(query),
    }),
  );
  const count = data.fellows.length;
  const cohortName = new Map(cohorts.cohorts.map((cohort) => [cohort.id, cohort.name]));

  return (
    <FellowsPage
      programId={programId}
      cohorts={cohorts}
      cohortParam={query.cohort}
      active="trends"
      description={`${count} ${count === 1 ? "fellow" : "fellows"} in ${
        selection.kind === "all" ? "this program" : cohortSelectionLabel(selection, cohorts.cohorts)
      }`}
    >
      <TrajectoryFilters data={data} states />
      <RosterTrajectory data={data} programId={programId} cohortName={cohortName} />
    </FellowsPage>
  );
}
