import Link from "next/link";
import { Suspense } from "react";

import { CohortPicker } from "@/components/instructor/cohort-picker";
import { SectionScoresTable } from "@/components/instructor/section-scores";
import { PageFallback } from "@/components/list-states";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireCourseMatch } from "@/lib/instructor/course-scope";
import { gradingQueueHref, sectionScoresHref } from "@/lib/links";
import { resolveCohortForCourse } from "@/lib/programs/resolve-cohort";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * One assignment's scores by section: a row per fellow, a column per section, and the average of
 * each section in the first row.
 *
 * Beside the assignment's grading queue and under its course, for the reason the queue is: the
 * sidebar reads the current course from the address.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
export default function SectionScoresPage({
  params,
  searchParams,
}: {
  params: Promise<{ courseId: string; assignmentId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={10} />}>
      <Scores params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Scores({
  params,
  searchParams,
}: {
  params: Promise<{ courseId: string; assignmentId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  const { courseId, assignmentId } = await params;
  const cohorts = await resolveCohortForCourse(courseId, (await searchParams).cohort);
  const data = await getQueryClient().fetchQuery(
    trpc.submissions.sectionScores.queryOptions({ assignmentId, cohort: cohorts.cohort }),
  );

  requireCourseMatch({
    urlCourseId: courseId,
    assignmentCourseId: data.assignment.courseId,
    canonical: sectionScoresHref(data.assignment.courseId, assignmentId),
  });

  return (
    <div className="flex w-full flex-col gap-6 p-4 md:p-6">
      <PageHeader
        eyebrow="Section scores"
        title={data.assignment.title}
        actions={
          <>
            <CohortPicker choice={cohorts} />
            <Button
              variant="outline"
              size="sm"
              render={<Link href={gradingQueueHref(courseId, assignmentId)} />}
            >
              Grading queue
            </Button>
          </>
        }
      />
      <SectionScoresTable data={data} />
    </div>
  );
}
