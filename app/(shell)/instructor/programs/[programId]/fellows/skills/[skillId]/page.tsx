import { notFound } from "next/navigation";
import { Suspense } from "react";

import { FellowsPage } from "@/components/instructor/fellows-page";
import { SkillBreakdown } from "@/components/instructor/skill-breakdown";
import { PageFallback } from "@/components/list-states";
import { cohortSelectionLabel, parseCohortSelection } from "@/lib/programs/cohorts";
import { resolveCohort } from "@/lib/programs/resolve-cohort";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * One skill or sub-skill across the roster: every fellow's Total for it, as on the Skills grid,
 * and their work on each assignment and section behind it. Opened from a skill's name on the
 * grid, inside the same frame with the Skills tab selected and the cohort picker kept.
 *
 * The figures come from `programs.skillBreakdown`, which answers null for a skill the program's
 * taxonomy does not hold; that is a page that does not exist.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
export default function FellowsSkillPage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string; skillId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={8} width="full" />}>
      <Skill params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Skill({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string; skillId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  const { programId, skillId } = await params;
  const query = await searchParams;
  const cohorts = await resolveCohort(programId, query.cohort);

  const data = await getQueryClient().fetchQuery(
    trpc.programs.skillBreakdown.queryOptions({ programId, cohort: cohorts.cohort, skillId }),
  );
  if (data === null) notFound();

  const selection = parseCohortSelection(cohorts.cohort);
  const cohortName = new Map(cohorts.cohorts.map((cohort) => [cohort.id, cohort.name]));
  const count = data.fellows.length;

  return (
    <FellowsPage
      programId={programId}
      cohorts={cohorts}
      cohortParam={query.cohort}
      active="skills"
      description={`${count} ${count === 1 ? "fellow" : "fellows"} in ${
        selection.kind === "all" ? "this program" : cohortSelectionLabel(selection, cohorts.cohorts)
      }`}
    >
      <SkillBreakdown
        programId={programId}
        data={data}
        cohortName={cohortName}
        cohortParam={query.cohort}
      />
    </FellowsPage>
  );
}
