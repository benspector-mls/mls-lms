import type { ReactNode } from "react";

import { LinkTabs } from "@/components/link-tabs";
import { PageHeader } from "@/components/page-header";
import {
  ATTENDANCE_TAB_LABEL,
  ATTENDANCE_TABS,
  attendanceHref,
  type AttendanceTab,
} from "@/lib/links";

/**
 * The frame every tab of the Attendance screen renders inside: the title and the tab strip, with
 * the open tab's content beneath.
 *
 * **Three tabs, because the screen answers three questions asked at different times.** Taking
 * attendance happens once, in the first minutes of class, and wants one board and nothing else in
 * the way. Reading the record — how a fellow's mornings went, what to send a funder — happens at a
 * desk, later, and wants the whole term at once. The schedule is set at the start of a term and
 * changed on the days it snows.
 *
 * **Each tab is a page, as the Fellows screen's tabs are**, so a link, a bookmark, search and the
 * back button can each name one. Each page fetches only what its own tab shows, which keeps Today —
 * the one opened every morning — from waiting on a term of records it does not draw.
 *
 * The tab links carry the chosen cohort, so that leaving The whole term for Today and coming back
 * keeps the filter. Only The whole term reads it; see that page for why.
 */
export function AttendancePage({
  programId,
  programName,
  cohortParam,
  active,
  children,
}: {
  programId: string;
  programName: string;
  /** The `?cohort=` value as it stands in the address, carried onto every tab link. */
  cohortParam: string | undefined;
  active: AttendanceTab;
  children: ReactNode;
}) {
  const query = cohortParam ? `?cohort=${encodeURIComponent(cohortParam)}` : "";

  return (
    <div className="mx-auto flex w-full flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Attendance" description={programName} />
      <div className="flex flex-col gap-4">
        <LinkTabs
          active={active}
          tabs={ATTENDANCE_TABS.map((tab) => ({
            value: tab,
            label: ATTENDANCE_TAB_LABEL[tab],
            href: `${attendanceHref(programId, tab)}${query}`,
          }))}
        />
        {children}
      </div>
    </div>
  );
}
