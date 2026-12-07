import { Suspense } from "react";

import { AttendanceCalendar } from "@/components/instructor/attendance-calendar";
import { AttendancePage } from "@/components/instructor/attendance-page";
import { ProgramLateness } from "@/components/instructor/program-lateness";
import { ProgramSchedule } from "@/components/instructor/program-schedule";
import { PageFallback } from "@/components/list-states";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * Attendance: when the program meets, and the days that rule produced. The Schedule tab.
 *
 * **The rule and its exceptions on one screen**, which is the whole reason this tab exists. The
 * rule was on the program's settings screen and the exceptions were under the term grid, so
 * maintaining the calendar meant two screens — and cancelling tomorrow's class meant a detour past
 * the button that deletes the program.
 *
 * Last of the three because it is the least visited. Taking attendance happens every morning and
 * reading the record happens weekly; this is opened at the start of a term and on the days it
 * snows.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
export default function AttendanceSchedulePage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={8} width="full" />}>
      <Schedule params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Schedule({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  const [{ programId }, query] = await Promise.all([params, searchParams]);
  // The grid carries the program's schedule and today's date, which is what this tab draws.
  const grid = await getQueryClient().fetchQuery(trpc.attendance.grid.queryOptions({ programId }));

  return (
    <AttendancePage
      programId={programId}
      programName={grid.program.name}
      cohortParam={query.cohort}
      active="schedule"
    >
      <div className="flex w-full max-w-5xl flex-col gap-6">
        <ProgramSchedule program={grid.program} />
        <ProgramLateness program={grid.program} />
        <AttendanceCalendar
          programId={programId}
          today={grid.day}
          hasSchedule={grid.program.hasSchedule}
          schedule={grid.program.schedule}
          startsAt={grid.program.attendanceStartsAt}
        />
      </div>
    </AttendancePage>
  );
}
