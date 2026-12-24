import { Suspense } from "react";

import { CsvDownload } from "@/components/csv-download";
import { AttendancePage } from "@/components/instructor/attendance-page";
import { AttendanceTerm } from "@/components/instructor/attendance-term";
import { CohortPicker } from "@/components/instructor/cohort-picker";
import { PageFallback } from "@/components/list-states";
import { attendanceCsv, attendanceCsvFilename, attendanceCsvIsEmpty } from "@/lib/attendance/csv";
import type { FellowSummary } from "@/lib/attendance/summary";
import { stateIsUnsettled } from "@/lib/attendance/window";
import {
  cohortSelectionLabel,
  inCohortSelection,
  parseCohortSelection,
} from "@/lib/programs/cohorts";
import { resolveCohort } from "@/lib/programs/resolve-cohort";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * Attendance: every fellow against every day the program has held. The whole term tab.
 *
 * **The cohort picker narrows this tab and nothing else.** Attendance is taken for everybody in
 * the room, so Today reads everybody: `resolveCohort` falls back to an instructor's *remembered*
 * grading filter, and somebody who narrowed the gradebook to their fifteen last Tuesday would
 * otherwise open Today at 9:00 and read "11 of 15" — a number that is wrong about the room while
 * looking entirely correct. The term is read at a desk, as the gradebook is, by an instructor
 * asking about their own fellows, and it narrows the same way. The grid and the export both
 * follow the picker, so the file somebody downloads describes the fellows on the screen
 * they downloaded it from.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
export default function AttendanceTermPage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={8} width="full" />}>
      <Term params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Term({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string }>;
  searchParams: Promise<{ cohort?: string }>;
}) {
  const { programId } = await params;
  const query = await searchParams;
  const queryClient = getQueryClient();

  const [history, cohorts] = await Promise.all([
    queryClient.fetchQuery(trpc.attendance.history.queryOptions({ programId })),
    resolveCohort(programId, query.cohort),
  ]);

  /*
    Narrowed here, once, and every reading on this tab is built from the narrowed lists: the
    grid, the removed table and the export. The procedure returns the whole roster, because the
    cohort is a reading of it rather than a different question.
  */
  const selection = parseCohortSelection(cohorts.cohort);
  const inSelection = (summary: FellowSummary) =>
    inCohortSelection(selection, history.cohorts[summary.fellow.enrollmentId] ?? null);
  const active = history.active.filter(inSelection);
  const removed = history.removed.filter(inSelection);
  const setName =
    selection.kind === "all" ? "the program" : cohortSelectionLabel(selection, cohorts.cohorts);

  /*
    A session whose check-in has not opened is reported the same way an open one is — nothing about
    it is settled. It is the stronger case, in fact: an open morning might yet be missed, while a
    prepared one could not have been attended by anybody. Collapsing the two here is what stops the
    export printing ABSENT against every fellow for a day whose code was made and never used, which
    would be a wrong number in the file a funder reads.
  */
  const sessions = history.sessions.map((session) => ({
    id: session.id,
    day: session.day,
    unsettled: stateIsUnsettled(session.state),
  }));

  /*
    Active first, then removed, matching the screen — and each carries its enrollment as a column,
    because a column survives being sorted and a section heading does not.
  */
  const csvData = {
    sessions,
    fellows: [
      ...active.map((summary) => ({
        enrollmentId: summary.fellow.enrollmentId,
        person: summary.fellow,
        enrollment: "Active",
      })),
      ...removed.map((summary) => ({
        enrollmentId: summary.fellow.enrollmentId,
        person: summary.fellow,
        enrollment: "Removed",
      })),
    ],
    records: history.records,
  };

  const days = sessions.map((session) => session.day);

  return (
    <AttendancePage
      programId={programId}
      programName={history.program.name}
      cohortParam={query.cohort}
      active="term"
    >
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-sm font-medium">
              {sessions.length} {sessions.length === 1 ? "session" : "sessions"}
            </h2>
            <p className="text-xs text-muted-foreground">
              Every fellow in {setName} against every day the program has held.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CohortPicker choice={cohorts} />
            {attendanceCsvIsEmpty(csvData) ? null : (
              <CsvDownload
                csv={attendanceCsv(csvData)}
                filename={attendanceCsvFilename({
                  term: history.program.term,
                  from: days[0] ?? null,
                  to: days[days.length - 1] ?? null,
                })}
                dated={false}
              />
            )}
          </div>
        </div>

        {history.openSessions.length > 0 && (
          <p className="rounded-lg border border-amber-500/40 px-4 py-3 text-xs text-amber-700 dark:text-amber-300">
            {history.openSessions.length}{" "}
            {history.openSessions.length === 1 ? "session is" : "sessions are"} still open. Nobody
            is counted absent for {history.openSessions.length === 1 ? "it" : "them"} yet, and the
            daily rates skip {history.openSessions.length === 1 ? "it" : "them"} until somebody ends{" "}
            {history.openSessions.length === 1 ? "it" : "them"}.
          </p>
        )}

        <AttendanceTerm
          programId={programId}
          data={{
            sessions,
            active,
            removed,
            openDays: history.openSessions,
            arrivals: history.arrivals,
          }}
        />
      </div>
    </AttendancePage>
  );
}
