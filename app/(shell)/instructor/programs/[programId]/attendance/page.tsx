import { Suspense } from "react";

import { AttendanceDay } from "@/components/instructor/attendance-day";
import { AttendancePage } from "@/components/instructor/attendance-page";
import { JumpToDate } from "@/components/instructor/jump-to-date";
import { PageFallback } from "@/components/list-states";
import { formatSchoolDay } from "@/lib/school-time";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * Attendance: this morning. The Today tab, and the bare Attendance address.
 *
 * **Everybody in the room, whatever cohort is chosen.** Attendance is taken for everybody present,
 * so this reads the whole roster and never the cohort picker. See The whole term's page for why the
 * picker narrows that tab and nothing else.
 *
 * **Today carries a way to any other morning.** The board is today's; correcting last Tuesday
 * meant finding it on the term grid's column headings. Jump to a date opens the program's held
 * days as a calendar, each square the way into that day's screen.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
export default function AttendanceTodayPage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={8} width="full" />}>
      <Today params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Today({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  const [{ programId }, query] = await Promise.all([params, searchParams]);
  const grid = await getQueryClient().fetchQuery(trpc.attendance.grid.queryOptions({ programId }));

  return (
    <AttendancePage
      programId={programId}
      programName={grid.program.name}
      cohortParam={query.cohort}
      active="today"
    >
      <div className="flex w-full max-w-5xl flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">{formatSchoolDay(grid.day)}</h2>
          <JumpToDate
            programId={programId}
            today={grid.day}
            day={grid.day}
            schedule={grid.program.schedule}
          />
        </div>
        <AttendanceDay data={grid} />
      </div>
    </AttendancePage>
  );
}
