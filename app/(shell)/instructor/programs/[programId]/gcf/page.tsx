import { notFound } from "next/navigation";
import { Suspense } from "react";

import { CohortPicker } from "@/components/instructor/cohort-picker";
import { GcfTab } from "@/components/instructor/gcf-tab";
import { PageFallback } from "@/components/list-states";
import { PageHeader } from "@/components/page-header";
import { resolveCohort } from "@/lib/programs/resolve-cohort";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * Every fellow's GCF sittings, for a program that asks for the GCF.
 *
 * **The program's rather than a course's**, because a GCF result is sat at CodeSignal on a
 * fellow's own schedule and belongs to no course. The import from CodeSignal's export and a
 * sitting recorded by hand both write here, checked against this program's roster.
 *
 * **Not found for a program that does not ask for the GCF**, which is also why the program menu
 * does not offer it there; see `GcfRequirement`.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
export default function ProgramGcfPage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={8} width="full" />}>
      <Gcf params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Gcf({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  const { programId } = await params;
  const query = await searchParams;
  const cohorts = await resolveCohort(programId, query.cohort);
  const data = await getQueryClient().fetchQuery(
    trpc.gcf.forProgram.queryOptions({ programId, cohort: cohorts.cohort }),
  );
  if (!data.requirement.required) notFound();

  return (
    <div className="flex w-full flex-col gap-6 p-4 md:p-6">
      <PageHeader
        title="GCF"
        description={`A sitting counts once it reaches ${data.requirement.proctored} proctored or ${data.requirement.mock} mock. Fellows need ${data.requirement.minimum}.`}
        actions={<CohortPicker choice={cohorts} />}
      />
      <GcfTab programId={programId} data={data} />
    </div>
  );
}
