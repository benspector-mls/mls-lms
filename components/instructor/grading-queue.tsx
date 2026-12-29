"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { ArrowUpDown, CalendarClock, Inbox, Pencil, Table2, UserMinus, Users } from "lucide-react";
import { toast } from "sonner";

import { AssignmentPicker } from "@/components/instructor/assignment-picker";
import { BatchGenerate } from "@/components/instructor/batch-generate";
import {
  GradingModeBar,
  GradingModeButton,
  useGradingMode,
} from "@/components/instructor/grading-mode";
import { GradingReview, readReviewAhead, roundsOf } from "@/components/instructor/grading-review";
import type { DraftList } from "@/components/instructor/review/shared";
import { ExtensionsSheet } from "@/components/instructor/extensions-sheet";
import { FellowConversation, TaskReview } from "@/components/instructor/task-review";
import { taskIsSelfMarked } from "@/lib/assignments/spec";
import { CohortPicker } from "@/components/instructor/cohort-picker";
import { SubmissionRow } from "@/components/instructor/submission-row";
import { TRIAGE_SORT_PARAM, TriageSortMenu } from "@/components/instructor/triage-sort-menu";
import { DraftStatusBadge, LatenessBadge, SubmissionStatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { BatchState } from "@/hooks/use-batch-generate";
import { useReleaseGrade } from "@/hooks/use-release-grade";
import {
  DEFAULT_QUEUE_SORT,
  parseQueueSort,
  QUEUE_SORTS,
  sortQueueRows,
  type QueueSort,
} from "@/lib/grade/queue-sort";
import { groupByAssignment, parseTriageSort, sortGroups } from "@/lib/grade/triage-groups";
import { editAssignmentHref, gradingQueueHref, sectionScoresHref, studentHref } from "@/lib/links";
import type { CohortChoice } from "@/lib/programs/cohorts";
import { displayNameOf } from "@/lib/people";
import { draftStatusAddsSomething, formatDueDateShort } from "@/lib/status";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";
import type { RouterOutputs } from "@/trpc/types";

/**
 * Every submission for one assignment, with the selected one open beside the list.
 *
 * Two panes rather than a list that navigates: grading is done in a sitting, one student
 * after another, and losing the queue on every selection would make that a chore.
 * Selection lives in the query string so a particular review can be linked to — which is
 * how the triage screen sends you here.
 *
 * **Or every ungraded submission in the course**, across its assignments, when the picker's
 * "All ungraded submissions" is chosen. That list is only ever worked down, so it has no tabs:
 * it is permanently To do, and a released grade leaves it on the next refresh. The controls that
 * act on one assignment — its edit form and its extensions — are left out, and a header row is
 * drawn wherever the assignment changes. Each header links to that assignment's own queue.
 */

type Data = RouterOutputs["submissions"]["listForAssignment"];
type UngradedData = RouterOutputs["submissions"]["listUngraded"];
type UngradedRow = UngradedData["submissions"][number];
/** A row of either list. An ungraded row is a queue row with its assignment attached. */
type Row = Data["submissions"][number] | UngradedRow;

/** What a row and the review pane read of the assignment a submission belongs to. */
type RowAssignment = {
  id: string;
  title: string;
  dueAt: Date | null;
  kind: Data["assignment"]["kind"];
  completionThreshold: number;
};

type Filter = "needs_review" | "graded" | "all";

/** One key for every assignment's queue, because the order is how an instructor likes to read any list. */
const SORT_STORAGE_KEY = "grading-queue-sort";

const QUEUE_SORT_LABEL: Record<QueueSort, string> = {
  status: "Status",
  handed_in_oldest: "First handed in, oldest first",
  handed_in_newest: "First handed in, newest first",
  name: "Name, A to Z",
};

/**
 * What a row is called everywhere this screen names it — the list, the grading mode bar, and the
 * batch's failure list. A team's work is the team's, so its row is the team's name; heading it with
 * whichever member claimed it would name somebody the work is not about.
 */
function rowLabel(row: Row): string {
  return row.team ? row.team.name : displayNameOf(row.student, "Unknown student");
}

/**
 * Who is on a team, by first name, for the muted text beside the team's name.
 *
 * First names because the list is 360px wide and shares the line with the score, and three full
 * names do not fit in it. Full names for everybody when two members share a first name, because
 * "Ana, Ana, Ben" cannot be told apart. The full names, each linked to its fellow's record, are on
 * the review pane's team line either way.
 */
function teamMembers(team: NonNullable<Row["team"]>): string {
  const names = team.members.map((member) => displayNameOf(member, "Unknown"));
  const firstNames = names.map((name) => name.trim().split(/\s+/)[0] || name);
  return (new Set(firstNames).size === firstNames.length ? firstNames : names).join(", ");
}

export function GradingQueue({
  queue,
  cohorts,
  now,
}: {
  /**
   * What the list holds: one assignment's submissions, or every ungraded submission in a course.
   * The completion threshold comes with the single assignment because it decides whether a score
   * passes and is not on the submission list; an ungraded row carries its own.
   */
  queue:
    | { kind: "assignment"; data: Data; completionThreshold: number }
    | { kind: "ungraded"; courseId: string; data: UngradedData };
  /** The picker's options and the selection this queue was built for, from `resolveCohort`. */
  cohorts: CohortChoice;
  now: Date;
}) {
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const selectedId = searchParams.get("submission");
  const grading = useGradingMode();

  const ungraded = queue.kind === "ungraded";
  /** The one assignment this queue is open on, or null when it is open on every ungraded submission. */
  const assignment = queue.kind === "assignment" ? queue.data.assignment : null;
  const courseId = queue.kind === "assignment" ? queue.data.assignment.courseId : queue.courseId;

  /**
   * The assignment a row belongs to. On one assignment's queue that is the page's own; on the
   * ungraded list each row carries it, because neighboring rows may belong to different ones.
   */
  function assignmentOf(row: Row): RowAssignment {
    if (queue.kind === "assignment") {
      return { ...queue.data.assignment, completionThreshold: queue.completionThreshold };
    }
    return (row as UngradedRow).assignment;
  }

  // Fellows with no row and work outside the cohort exist only on one assignment's queue.
  const notStartedAll = queue.kind === "assignment" ? queue.data.notStarted : [];
  const asideSubmissions = queue.kind === "assignment" ? queue.data.asideSubmissions : [];

  /*
    Whether the list is slid over the pane as a sheet. The sheet is the list's only form below the
    `lg` breakpoint and its grading-mode form above it; picking a row closes it, and so do Escape
    and the dimmed pane behind it. While the docked two-pane layout is on screen this is inert —
    the aside ignores it there by media query rather than by mount, so the tab and the scroll
    survive every change of form.
  */
  const [listOpen, setListOpen] = React.useState(false);
  const [extending, setExtending] = React.useState(false);
  React.useEffect(() => {
    if (!listOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setListOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [listOpen]);

  /*
    All, and it is the first tab as well as the opening one — a leftmost tab that is not the one
    selected reads as a control somebody has already touched.

    The queue opens on the whole assignment rather than on what is outstanding. Both are defensible
    and the difference is what the screen is for: "what do I do next" against "how is this cohort
    doing on this piece of work". The second is the one an instructor cannot get anywhere else,
    since To do is a click away and is also what triage already answers a cohort at a time.

    A tab picked once holds for the sitting: it is kept in sessionStorage per assignment, and read
    back in an effect rather than in the initializer because this component is rendered on the
    server first, where "all" is the only answer — an initializer reading storage would hydrate
    against different markup. Not in the URL, deliberately: a colleague's link to a submission
    should not impose the sender's tab, and the sidebar's links carry no parameters anyway.

    The ungraded list is To do and nothing else, so it opens there. Its key is never written,
    because it has no tabs to pick.
  */
  const tabStorageKey = `grading-tab:${assignment?.id ?? "ungraded"}`;
  const [filter, setFilterState] = React.useState<Filter>(ungraded ? "needs_review" : "all");
  React.useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem(tabStorageKey);
      if (stored === "all" || stored === "needs_review" || stored === "graded") {
        setFilterState(stored);
      }
    } catch {
      // Storage can be unavailable (private windows, blocked site data); the default stands.
    }
  }, [tabStorageKey]);
  function setFilter(next: Filter) {
    setFilterState(next);
    try {
      window.sessionStorage.setItem(tabStorageKey, next);
    } catch {
      // Remembering the tab is a convenience; failing to is not worth interrupting anything.
    }
  }

  /*
    The order of the rows on one assignment's queue, remembered in localStorage for all of them.
    Read back in an effect for the reason the tab is: the server renders first and can only know
    the default.

    The ungraded list is ordered by `assignmentSort` instead, the order of its assignments, which
    `TriageSortMenu` keeps in the address and shares with triage.
  */
  const assignmentSort = parseTriageSort(searchParams.get(TRIAGE_SORT_PARAM));
  // The order the address named when the list opened, which decides the submission opened first.
  const [openingAssignmentSort] = React.useState(assignmentSort);
  const [sort, setSortState] = React.useState<QueueSort>(DEFAULT_QUEUE_SORT);
  React.useEffect(() => {
    try {
      setSortState(parseQueueSort(window.localStorage.getItem(SORT_STORAGE_KEY)));
    } catch {
      // Storage can be unavailable; the default stands.
    }
  }, []);
  function setSort(next: QueueSort) {
    setSortState(next);
    try {
      if (next === DEFAULT_QUEUE_SORT) window.localStorage.removeItem(SORT_STORAGE_KEY);
      else window.localStorage.setItem(SORT_STORAGE_KEY, next);
    } catch {
      // The order still holds for this visit.
    }
  }

  /*
    The batch's state, lifted here only so the rows can draw a spinner on what is in flight.

    This list is a prop from a server component, so nothing on it moves until the run finishes
    and refreshes. Without this, pressing Generate on twelve submissions would leave twelve rows
    looking untouched for several minutes.
  */
  const [batch, setBatch] = React.useState<BatchState | null>(null);

  /*
    Releases run up here rather than in the review pane, because the pane is keyed on the
    submission and unmounts the moment the selection advances — which is the first thing a release
    now does. The failure toasts' "Open" action routes back through the same `select` every row
    uses.
  */
  const releasing = useReleaseGrade({ reopen: (submissionId) => select(submissionId) });

  /**
   * Whether this screen is a roster rather than a queue.
   *
   * A task is not graded and never waits on anybody, so "what is left to grade" is a question it
   * cannot answer. What its queue is for instead is "who has done this", so it has no tabs and no
   * report to generate.
   *
   * Never on the ungraded list: a task never enters a triage bucket, so none is ever on it.
   */
  const taskAssignment = assignment?.kind === "TASK" ? assignment : null;
  const isTask = taskAssignment !== null;

  /*
    Whether fellows may mark this task themselves. Read once for the page, like `isTask` beside it,
    because it is a property of the assignment rather than of a row — and passed to the pane so it
    can say what an unmarked task means, which differs by the answer.
  */
  const selfMarked = taskAssignment !== null && taskIsSelfMarked(taskAssignment);

  /*
    Every row on the assignment, whatever its status. A fellow who has accepted but not handed in,
    or who has a row only because somebody commented, is listed beside the work that is ready to
    grade, so an instructor can scan the whole assignment from here and start a conversation with
    anybody on it. Those rows have a null `bucket`, so To do leaves them out and they count under
    All.
  */
  const submissions: Row[] = queue.data.submissions;

  /*
    "Needs review" is the same question the triage screen asks, answered by the same
    field. A submission cannot be outstanding work on one screen and finished on the
    other.
  */
  const needsReview = (row: Row) => row.bucket !== null && row.bucket !== "generating";

  /*
    Fellows on the roster with no submission row at all — see `notStarted` in
    `submissions.listForAssignment`.

    Listed under All and nowhere else on graded work, because the other two tabs are answers to
    "what is left to grade" and somebody who has not begun has nothing on either. A task has no
    tabs, so its list always carries them.
  */
  const notStarted = isTask || filter === "all" ? notStartedAll : [];

  const counts = {
    needs_review: submissions.filter(needsReview).length,
    graded: submissions.filter((row) => row.status === "GRADED").length,
    // The fellows with no row as well, so the number on the tab matches the list beneath it.
    all: submissions.length + notStartedAll.length,
  };
  // Deliberately outside `needs_review`: a question is not work to grade, and `bucket` is null on
  // a row nobody has submitted. It counts under All, which is where the record is looked for.

  /*
    A burst of confetti when the instructor releases the last waiting submission of an assignment.

    On the ungraded list that happens once per assignment, as each one empties, rather than once
    when the whole course is done. An instructor works that list an assignment at a time, and
    finishing the course can take days, so a celebration saved for the end would rarely be seen.

    Only after an approval made in this sitting, and only for the assignments approvals were made
    in. An assignment also has nothing waiting when the page opens on finished work or when a
    cohort with nothing outstanding is picked, and celebrating either would congratulate the
    instructor for work they did not just do. `approvedIn` holds the assignments approved in, with
    the assignment and cohort the list was open on, and picking another cohort or assignment clears
    it. It holds every assignment approved in rather than the last, because an instructor can
    approve the last of one assignment and the first of the next before the refresh lands.

    Not while any report for that assignment is still being written. A row whose report is
    generating is left out of To do, so a batch running beside the instructor's approvals can leave
    an assignment with nothing waiting while work is still about to arrive in it.

    The toast says the same thing in words, because canvas-confetti draws nothing for somebody
    whose system asks for reduced motion. The library is imported only at that moment, so nobody
    downloads it until there is something to celebrate.
  */
  const scope = `${assignment?.id ?? "ungraded"}:${cohorts.cohort}`;
  const approvedIn = React.useRef<{ scope: string; titles: Map<string, string> }>({
    scope,
    titles: new Map(),
  });
  // A row with any bucket is waiting for a grade or for its report, which `needsReview` and the
  // generating bucket together cover.
  const outstandingAssignmentIds = [
    ...new Set(submissions.filter((row) => row.bucket !== null).map((row) => assignmentOf(row).id)),
  ]
    .sort()
    .join(",");
  React.useEffect(() => {
    if (approvedIn.current.scope !== scope) {
      approvedIn.current = { scope, titles: new Map() };
      return;
    }
    const outstanding = new Set(outstandingAssignmentIds.split(","));
    const finished = [...approvedIn.current.titles].filter(([id]) => !outstanding.has(id));
    if (finished.length === 0) return;
    for (const [id, title] of finished) {
      approvedIn.current.titles.delete(id);
      toast.success(
        ungraded
          ? `Nothing is left to grade in ${title}. Well done!`
          : "Nothing is left in To do. Well done!",
      );
    }
    void import("canvas-confetti").then(({ default: confetti }) =>
      confetti({
        particleCount: 150,
        spread: 90,
        origin: { y: 0.7 },
        disableForReducedMotion: true,
      }),
    );
  }, [scope, outstandingAssignmentIds, ungraded]);

  // Filtering a cohort's worth of rows is not work worth memoizing, and `submissions` is
  // a fresh array on every render anyway, so a memo here would recompute regardless.
  const matching = submissions.filter((row) => {
    /*
      Every row on the ungraded list, including a report still being written. The server sends
      only waiting work, and hiding the rows in generation would leave a list reading "Nothing is
      waiting" — and an assignment with no header — while those reports are still on their way.
    */
    if (ungraded) return true;
    if (filter === "needs_review") return needsReview(row);
    if (filter === "graded") return row.status === "GRADED";
    return true;
  });

  /*
    The matching rows in the chosen order, and the list everything below reads: what is drawn,
    which submission Previous and Next move to in grading mode, and where the selection goes after
    a release. One list for all three, so moving through the queue follows the order on screen.

    The sort never moves a row across a boundary the list draws. On one assignment's queue the
    open work stays above the grades, and each half is sorted on its own. On the ungraded list the
    assignments are put in the order chosen, by the same `sortGroups` triage uses, and the rows
    under each header stay in the server's order, first handed in first. The server sends both
    lists already arranged in their default order, so the default changes nothing.
  */
  // `groupByAssignment` reads the course from each row's assignment, which this list's rows do
  // not carry, because every row belongs to the one course the page is open on.
  const ungradedGroups =
    queue.kind === "ungraded"
      ? groupByAssignment(
          (matching as UngradedRow[]).map((row) => ({
            ...row,
            assignment: { ...row.assignment, courseId: queue.courseId },
          })),
        )
      : [];
  const liveAssignmentOrder = sortGroups(ungradedGroups, assignmentSort);

  /*
    The order of the assignments on the ungraded list is recorded when the list opens, and again
    whenever an order or a cohort is chosen, and the list keeps that order while the instructor
    works down it.

    Three of the orders rank an assignment by its waiting work: how many submissions, how many are
    late, and how long the oldest has waited. Every release changes those numbers. Ranked again on
    each refresh, the assignment being graded would sink as it emptied, and by its last submission
    it would sit at the bottom of the list. `advanceAfterApproval` would then find nothing below the
    released row and search upward, onto the last row of the assignment above it, so the instructor
    would land at the end of the list instead of on the next assignment in the order they chose.

    An assignment the record does not hold, because its first submission arrived after the list
    opened, goes after the ones it does hold, in the chosen order.
  */
  const orderKey = `${assignmentSort}:${cohorts.cohort}`;
  const [recordedOrder, setRecordedOrder] = React.useState(() => ({
    key: orderKey,
    assignmentIds: liveAssignmentOrder.map((group) => group.assignmentId),
  }));
  if (recordedOrder.key !== orderKey) {
    setRecordedOrder({
      key: orderKey,
      assignmentIds: liveAssignmentOrder.map((group) => group.assignmentId),
    });
  }

  let filtered: Row[];
  let ungradedOpening: Row | null = null;
  if (queue.kind === "ungraded") {
    const recordedIds = recordedOrder.assignmentIds;
    const recorded = liveAssignmentOrder
      .filter((group) => recordedIds.includes(group.assignmentId))
      .sort((a, b) => recordedIds.indexOf(a.assignmentId) - recordedIds.indexOf(b.assignmentId));
    const arrived = liveAssignmentOrder.filter(
      (group) => !recordedIds.includes(group.assignmentId),
    );
    filtered = [...recorded, ...arrived].flatMap((group) => group.rows);
    ungradedOpening = sortGroups(ungradedGroups, openingAssignmentSort)[0]?.rows[0] ?? null;
  } else {
    const arrange = (rows: Row[]) => sortQueueRows(rows, sort, rowLabel);
    filtered = [
      ...arrange(matching.filter((row) => row.status !== "GRADED")),
      ...arrange(matching.filter((row) => row.status === "GRADED")),
    ];
  }

  /**
   * The row a release from position `at` moves to: the next row still needing review below it, and
   * failing that the nearest above it. Searching forward first steps over the graded rows between
   * on All. Read by `advanceAfterApproval` and by the read-ahead, which loads that row in advance.
   */
  function awaitingAfter(at: number): Row | undefined {
    return (
      filtered.slice(at + 1).find(needsReview) ?? filtered.slice(0, at).reverse().find(needsReview)
    );
  }

  /*
    The list in two halves, because the fellows with no row at all belong between them.

    `QUEUE_STATUS_ORDER` puts a finished grade last, behind work not begun, so that what is left to
    do is at the top and what is done is out of the way. A fellow who has no submission row is in
    exactly that state — nothing has happened — and drawing every one of them after the grades
    would put the people most worth chasing below the work that needs nothing. So the rows that are
    still open are drawn, then those fellows, then the grades.

    Splitting on `GRADED` rather than on a rank, because this is the one boundary the screen cares
    about and a number compared here would have to be kept in step with a table in another file.
  */
  const open = filtered.filter((row) => row.status !== "GRADED");
  const done = filtered.filter((row) => row.status === "GRADED");

  /*
    One row of the list, named so that each half of it is drawn by the same thing. The two halves
    are the same rows in the same shape — what separates them is only where the fellows with no row
    at all belong — so a second copy of this markup would be two places for a change to be made in
    and one place for it to be forgotten.
  */
  const submissionRow = (row: Row) => (
    <SubmissionRow
      key={row.id}
      row={row}
      dueAt={assignmentOf(row).dueAt}
      completionThreshold={assignmentOf(row).completionThreshold}
      /*
        A team's row is headed by the team, because that is what the pile is a pile of: one piece
        of work per team, not one per member. Its members follow on the same line, so an instructor
        can tell which team is which without opening it, and the line under the name goes on saying
        when the work last moved.
      */
      primary={rowLabel(row)}
      primaryDetail={row.team ? teamMembers(row.team) : undefined}
      /*
        The name leads to the fellow's record in this course, which answers the question a name in
        a queue prompts: what else has this person handed in, and how did it go. A team's row is
        headed by the team, and a team has no record of its own — sending it to whichever member
        claimed the work would name somebody the work is not about — so that row's heading stays
        plain text and the members are linked from the review pane instead.
      */
      primaryHref={row.team ? undefined : studentHref(courseId, row.student.id)}
      active={selected?.id === row.id}
      onSelect={() => select(row.id)}
      now={now}
      pending={(batch?.inFlight.has(row.id) ?? false) || releasing.inFlight.has(row.id)}
    />
  );

  /*
    The selection survives a filter that no longer contains it, so switching tabs does not
    quietly swap the student being read.

    `asideSubmissions` is searched too, and only here. It holds the work this queue never lists —
    a fellow who has left the program, a fellow outside the cohort currently selected, and one
    member's copy of their team's grade — and all three are things a link can legitimately name. The gradebook's Removed table links straight to
    one, and a colleague's link or a stale tab names the other. Falling through to `filtered[0]`
    for either would show a different student's report under a URL that named one, which is worse
    than an empty pane because nothing about it looks wrong.
  */
  /*
    Which fellow with no submission row is open, when one is.

    **A second selection parameter rather than a second meaning for the first.** `?submission=`
    names a row, and these fellows have none — there is nothing for it to hold. Naming the fellow
    instead keeps every existing link working and makes a link to one of these rows work too,
    which is the property this screen has always had.

    Read before `selected` below, and it is what makes the fallback there conditional: without
    that, opening a fellow with no row would land on whichever submission happened to be first and
    the pane would quietly show somebody else.

    Marking such a fellow done creates their row, and the refresh that follows moves them into
    `submissions` — at which point this names somebody no longer here, `selectedFellow` is null,
    and the fallback lands on a real row again.
  */
  const selectedFellowId = searchParams.get("fellow");
  const selectedFellow = notStartedAll.find((student) => student.id === selectedFellowId) ?? null;

  /*
    The ungraded list has no aside to find a finished submission in: a grade released a moment ago,
    or one a stale link names, is simply gone from it. Falling through to the first row would then
    show another fellow's work under a URL naming somebody else, so a named submission that is not
    here opens nothing, and the pane asks for a pick.
  */
  /*
    The fallback never follows a change of order made after the list opened, because a fallback
    that did would replace the report an instructor is reading with another fellow's.

    On one assignment's queue it comes from `matching`, the rows before the sort is applied: that
    queue's remembered sort is read from storage after the first render. On the ungraded list it
    is the first row under the order the address named when the list opened. Triage's button
    carries its order in the address, so the list opened from triage starts at the top of the
    order chosen there. An address with no order starts at the default's first row, and stays on
    it when `TriageSortMenu` then restores a remembered order.
  */
  const fallback =
    ungraded && selectedId !== null ? null : ((ungraded ? ungradedOpening : matching[0]) ?? null);

  const selected: Row | null =
    selectedFellow !== null
      ? null
      : (submissions.find((row) => row.id === selectedId) ??
        asideSubmissions.find((row) => row.id === selectedId) ??
        fallback);

  /*
    The list opens with the open submission at its middle. A link from triage, a fellow's record or
    a colleague can name a row far down a long roster, and a list that opened at the top would
    leave the instructor scrolling to find the row whose report is already showing beside it.

    The list checks the open row again whenever the tab or the order changes, because each change
    can move the row. The remembered tab and order are read from storage after the first render,
    so the scroll made on opening can already be out of date one render later. The list also checks
    whenever the open submission changes, because Next in grading mode, a release, or a toast's Open
    button can open a row the list is not showing.

    A row the list already shows, even in part, is left where it is, so a row the instructor has
    just clicked does not move out from under the pointer.

    Only the list's own box is scrolled. `scrollIntoView` would also scroll every scrollable box
    around it, and could move the page.
  */
  const listRef = React.useRef<HTMLDivElement>(null);
  const openRowId = selected?.id ?? selectedFellow?.id ?? null;
  React.useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>("[data-active]");
    if (!list || !row) return;
    const listBox = list.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const listBottom = listBox.top + list.clientHeight;
    if (rowBox.bottom > listBox.top && rowBox.top < listBottom) return;
    list.scrollTop += rowBox.top + rowBox.height / 2 - (listBox.top + list.clientHeight / 2);
  }, [filter, sort, recordedOrder, openRowId]);

  /*
    The page rendered again on the server each time the address names another row, which keeps the
    list current with work released or generated elsewhere and moves `now` forward.

    Two reasons it runs here, after the new selection is on screen, rather than inside `select`.
    `router.refresh()` hands React a promise as the router's next state, and called in the same
    moment as `replaceState`, the two updates are rendered together, so the screen would wait on
    the server again. And Next.js discards a refresh that is still loading whenever the address
    changes, so a release's refresh would be lost if the instructor moved on before it came back.
    Refreshing after every move replaces it.

    Only after a move `select` or `selectFellow` made. Any other change of address, such as picking
    a cohort, is a navigation, and the server has just rendered the page for it.
  */
  const addressedRow = `${selectedId ?? ""}:${selectedFellowId ?? ""}`;
  const movedByQueue = React.useRef(false);
  React.useEffect(() => {
    if (!movedByQueue.current) return;
    movedByQueue.current = false;
    router.refresh();
  }, [addressedRow, router]);

  /*
    The rows a step or a release would open next, read ahead so that the pane they open already has
    its data. Without this the pane shows a skeleton until its grading rounds arrive, on every step
    through the queue and after every release. Three rows at most: the ones on either side of the
    open one, for Previous and Next, and the one a release would move to, which on All can be
    further down, past graded rows.

    `readReviewAhead` uses the pane's own query options, so the pane finds the answers in the cache
    under the same keys. `prefetchQuery` does nothing while a cached answer is younger than the
    client's `staleTime`, so stepping back and forth does not repeat the reads.

    The reads wait for the open row's rounds. The tRPC client sends every query asked for at the
    same moment as one request and answers none of them until all are done, so reading ahead
    alongside the open pane would make the open pane wait for its neighbors.

    Left out:
    - A row whose report is still generating. Nothing polls for the report, so a cached
      "generating" answer would stay on screen after the report had finished.
    - Everything while a batch is running. The list's statuses do not change until the batch ends,
      so a neighbor the batch is about to write cannot be told apart from one it will not touch.
    - The diff, except for the row a release would open, and that one only while the open row has
      a round ready to release. Each diff is a request to GitHub, which limits how many this app
      may make. Stepping through the queue without grading reads no diffs ahead, and a round
      ready to release is the one moment the instructor is likely to move to that row next.
    - A task's queue, which opens `TaskReview` and reads none of these.
  */
  const openIndex = selected === null ? -1 : filtered.findIndex((row) => row.id === selected.id);
  const previousRow = openIndex > 0 ? filtered[openIndex - 1] : null;
  const nextRow = openIndex === -1 ? null : (filtered[openIndex + 1] ?? null);
  const releaseRow =
    selected !== null && openIndex !== -1 && needsReview(selected)
      ? (awaitingAfter(openIndex) ?? null)
      : null;
  React.useEffect(() => {
    if (selected === null || taskAssignment !== null || batch?.running) return;
    let cancelled = false;

    function readAhead(openRounds: DraftList) {
      if (cancelled) return;
      const onScreen = roundsOf(openRounds.drafts).draft;
      const readyToRelease =
        onScreen?.status === "READY" || onScreen?.status === "NEEDS_MANUAL_REVIEW";
      for (const row of [releaseRow, nextRow, previousRow]) {
        if (row === null || row.bucket === "generating") continue;
        const rowAssignment = assignmentOf(row);
        readReviewAhead(
          queryClient,
          trpc,
          { submission: row, assignmentId: rowAssignment.id, assignmentKind: rowAssignment.kind },
          { withDiff: readyToRelease && row === releaseRow },
        );
      }
    }

    // The pane has already asked for these rounds, so this waits on its request rather than
    // making a second one. A failed read is the pane's to report, and nothing is read ahead.
    queryClient
      .ensureQueryData(
        trpc.gradingDrafts.listForSubmission.queryOptions({ submissionId: selected.id }),
      )
      .then(readAhead, () => {});

    return () => {
      cancelled = true;
    };
    // Keyed on the ids: the ungraded list builds new row objects on every render, so depending on
    // the rows themselves would run this after every render rather than after every step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, previousRow?.id, nextRow?.id, releaseRow?.id, batch?.running]);

  /*
    The assignment whose extensions the button grants, or null when there is no button.
    `grantExtensions` refuses an assignment that has not been given out or has no due date, so the
    button is hidden in those cases rather than opening a sheet where every grant fails. Hidden on
    the ungraded list too, where the rows belong to many assignments.
  */
  const extendable =
    assignment !== null && assignment.distributedAt !== null && assignment.dueAt !== null
      ? assignment
      : null;

  /** Why the open submission is not in the list beside it, or null when it is. */
  const asideReason =
    selected === null
      ? null
      : (asideSubmissions.find((row) => row.id === selected.id)?.asideReason ?? null);

  /*
    `history.replaceState` moves the address, and Next.js updates `useSearchParams` from it at once,
    which is what moves the selection. With `router.replace`, the new pane could not mount until the
    server had rendered the page again — the auth check, the cohort, the whole submission list and
    the assignment — so every row pressed waited on that round trip. The page is still rendered
    again, by the effect below, but in the background.
  */
  function select(id: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("submission", id);
    params.delete("fellow");
    // Only a real change of address runs the refresh effect, which is what clears this flag again.
    movedByQueue.current = params.toString() !== searchParams.toString();
    window.history.replaceState(null, "", `?${params.toString()}`);
    // Picking a row is what the sheet was opened for, so picking one closes it.
    setListOpen(false);
  }

  /*
    The moment a release is asked for, the selection moves to the next student still waiting —
    computed here, before any request has gone out, which is what makes it reliable: `filtered`
    still contains the approved row, so its index says where "next" is, and the URL names the next
    student before the server refresh lands, so the refresh finds the selection already pointing
    at a row it still lists and never falls through to `filtered[0]`.

    On any tab, not only To do: the next row *still needing review* is searched forward from the
    released one and then backward, so on All the graded rows in between are stepped over. With
    nothing left to grade the selection stays put and the pane shows the released report — except
    on the ungraded list, where the released row leaves with the refresh and the pane asks for a
    pick.
  */
  function advanceAfterApproval() {
    // Read by the celebration above once the refresh shows this assignment with nothing waiting.
    if (approvedIn.current.scope !== scope) approvedIn.current = { scope, titles: new Map() };
    if (selected) {
      const approved = assignmentOf(selected);
      approvedIn.current.titles.set(approved.id, approved.title);
    }
    const at = filtered.findIndex((row) => row.id === selected?.id);
    if (at === -1) return;
    const next = awaitingAfter(at);
    if (next) select(next.id);
  }

  /*
    What the grading mode bar says beside the open name, muted: who is on a team, and on the
    ungraded list which assignment the work is for. The assignment is needed there because in
    grading mode the list and its headers are put away, and nothing else on the screen says which
    assignment is open.
  */
  const detailParts: string[] = [];
  if (selected?.team) detailParts.push(teamMembers(selected.team));
  if (selected && ungraded) detailParts.push(assignmentOf(selected).title);
  const selectedDetail = detailParts.length > 0 ? detailParts.join(" · ") : undefined;

  /*
    Where an assignment's header on the ungraded list leads: that assignment's own queue, opened on
    whichever tab that queue would open on anyway.

    The cohort filter follows, as it does through the picker. `?fellow=` does not, because it names
    a fellow on a list that has none. The open submission follows only when it belongs to the
    assignment being opened: the same row is on that assignment's queue, so the instructor keeps
    reading the fellow they were reading. A submission on another assignment would name a row the
    new queue does not hold.
  */
  function assignmentQueueHref(assignmentId: string): string {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("fellow");
    if (selected === null || assignmentOf(selected).id !== assignmentId) {
      params.delete("submission");
    }
    const query = params.toString();
    const href = gradingQueueHref(courseId, assignmentId);
    return query ? `${href}?${query}` : href;
  }

  /** Opens a fellow who has no submission row. The mirror of `select` above. */
  function selectFellow(studentId: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("fellow", studentId);
    params.delete("submission");
    // Only a real change of address runs the refresh effect, which is what clears this flag again.
    movedByQueue.current = params.toString() !== searchParams.toString();
    window.history.replaceState(null, "", `?${params.toString()}`);
    setListOpen(false);
  }

  /*
    No page heading. The shell's breadcrumb already reads "Triage · Grading · {title}"
    with Triage linked, so a heading here would repeat the assignment name and spend a
    fifth of the viewport doing it. This screen is worked down, not read — the list and
    the submission get the whole height.
  */
  return (
    <div className="flex h-[calc(100svh-3.5rem)] flex-col">
      {/*
        In grading mode the list is not narrowed, it is put away: what an instructor wanted from it
        is two buttons, and those are on the other side of the divider.

        One aside element in every layout, and only its presentation changes: docked as the left
        column while the wide two-pane layout is on (`lg:static` overrides every sheet class), and
        a fixed sheet slid in from the left everywhere else — below `lg`, and in grading mode at
        any width. The same element rather than two, so the tab and the scroll survive entering
        the mode or narrowing the window; and off-screen rather than unmounted,
        for the same reason.
      */}
      <div
        className={cn("grid min-h-0 flex-1 grid-cols-1", !grading.on && "lg:grid-cols-[360px_1fr]")}
      >
        {listOpen && (
          <div
            aria-hidden
            onClick={() => setListOpen(false)}
            className={cn("fixed inset-0 z-40 bg-black/40", !grading.on && "lg:hidden")}
          />
        )}
        <aside
          className={cn(
            "fixed inset-y-0 left-0 z-50 flex min-h-0 w-[85vw] max-w-80 flex-col border-r border-border bg-background shadow-lg transition-transform duration-300 motion-reduce:transition-none",
            listOpen ? "translate-x-0" : "-translate-x-full",
            !grading.on &&
              "lg:static lg:z-auto lg:w-auto lg:max-w-none lg:translate-x-0 lg:shadow-none lg:transition-none",
          )}
        >
          <div className="flex flex-col gap-3 border-b border-border p-3">
            {/*
              Above the assignment picker and the tabs, because it decides what those two are
              counting. The three tabs beneath it count the cohort, not the roster — which is why
              it cannot sit somewhere a reader might not have noticed it.
            */}
            <CohortPicker choice={cohorts} className="w-full" />
            {/*
              The pen beside the picker opens the authoring form for the assignment the picker
              names, which is where a section's points or its rubric are changed when a report
              shows the declaration was wrong. An icon alone, because the row beneath is already
              full at the width grading mode leaves this column. Absent on the ungraded list, which
              is not open on any one assignment.
            */}
            <div className="flex items-center gap-2">
              <AssignmentPicker
                courseId={courseId}
                assignmentId={assignment?.id ?? null}
                assignmentTitle={assignment?.title ?? null}
                className="flex-1"
              />
              {assignment && (
                <Button
                  variant="outline"
                  size="icon"
                  className="size-8 shrink-0"
                  aria-label={`Edit ${assignment.title}`}
                  title="Edit assignment"
                  render={<Link href={editAssignmentHref(courseId, assignment.id)} />}
                >
                  <Pencil />
                </Button>
              )}
              {/* A task has no sections to score, so the table of section scores has nothing in it. */}
              {assignment && !isTask && (
                <Button
                  variant="outline"
                  size="icon"
                  className="size-8 shrink-0"
                  aria-label={`Section scores for ${assignment.title}`}
                  title="Section scores"
                  render={<Link href={sectionScoresHref(courseId, assignment.id)} />}
                >
                  <Table2 />
                </Button>
              )}
            </div>
            {/*
              The three tabs are three answers to "what is left to grade", which a task does not
              ask: `To do` is permanently zero because a task never enters a triage bucket, and
              `Graded` counts both verdicts together, so it would read as "done" over a fellow
              whose task came back. One view, unlabelled, is the honest shape for a roster.

              Absent on the ungraded list as well, which is To do and nothing else.
            */}
            {!isTask && !ungraded && (
              <div className="flex items-center gap-1 rounded-lg bg-muted p-1">
                {(
                  [
                    { key: "all", label: `All`, count: counts.all },
                    {
                      key: "needs_review",
                      label: `To do`,
                      count: counts.needs_review,
                    },
                    { key: "graded", label: `Graded`, count: counts.graded },
                  ] as { key: Filter; label: string; count: number }[]
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setFilter(tab.key)}
                    className={cn(
                      "flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                      filter === tab.key
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {tab.label} ({tab.count})
                  </button>
                ))}
              </div>
            )}

            {ungraded ? (
              <TriageSortMenu
                courseId={courseId}
                sort={assignmentSort}
                className="w-full justify-start"
              />
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button variant="outline" size="sm" className="w-full justify-start">
                      <ArrowUpDown data-icon="inline-start" />
                      Sort: {QUEUE_SORT_LABEL[sort]}
                    </Button>
                  }
                />
                <DropdownMenuContent align="start" className="w-64">
                  {/* The label sits inside the group, which Base UI requires. See `WorkFilter`. */}
                  <DropdownMenuRadioGroup
                    value={sort}
                    onValueChange={(value) => setSort(parseQueueSort(value))}
                  >
                    <DropdownMenuLabel>Sort submissions by</DropdownMenuLabel>
                    {QUEUE_SORTS.map((option) => (
                      <DropdownMenuRadioItem key={option} value={option}>
                        {QUEUE_SORT_LABEL[option]}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/*
              Grant extensions and Grading mode share one row, with Grading mode on the right. Both
              are `flex-1`, so either one fills the row when the other is absent. Grant extensions
              is absent when the assignment cannot have extensions, and Grading mode hides itself
              below `lg`. When both are missing below `lg`, the row hides too, so it leaves no empty
              gap.

              Grant extensions opens the same sheet as the curriculum view, which grants deadlines
              to several students at once and lists the ones already agreed.
            */}
            <div className={cn("flex gap-2", extendable === null && "max-lg:hidden")}>
              {extendable !== null && (
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => setExtending(true)}
                >
                  <CalendarClock data-icon="inline-start" />
                  Grant extensions
                </Button>
              )}
              <GradingModeButton onEnter={grading.enter} className="flex-1" />
            </div>

            {/*
              Scoped to what the list is currently showing rather than to the whole assignment,
              because that is what the instructor is looking at: the Graded tab offers nothing to
              generate. A button above a list of twelve that quietly acted on forty would be worse
              than one that acted on nothing.
            */}
            {/*
              Absent for a task rather than disabled, the same rule the authoring form applies to
              the test runner: there is no report a task could ever have, so this is not a run with
              nothing to do, it is a question that does not apply. Left in, every row's null bucket
              would render it permanently greyed with a label explaining why.
            */}
            {!isTask && (
              <BatchGenerate
                candidates={filtered.map((row) => ({
                  submissionId: row.id,
                  label: rowLabel(row),
                  bucket: row.bucket,
                }))}
                // One assignment, one rubric, one set of answer keys — so every subject shares a
                // system prompt and the first run warms the cache the rest read from. Not on the
                // ungraded list, whose subjects belong to many assignments and share no prompt.
                warmFirst={!ungraded}
                onStateChange={setBatch}
              />
            )}
          </div>

          {/*
            `relative` for the reason the review pane's scrollers carry it: the rows hold
            `sr-only` spans, which are absolutely positioned and would otherwise resolve against
            the shell and stretch the window past a long roster instead of scrolling with it.
          */}
          <div ref={listRef} className="relative min-h-0 flex-1 overflow-y-auto p-2">
            {filtered.length === 0 && notStarted.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
                <Inbox className="size-8 text-muted-foreground" />
                <p className="text-sm font-medium">Nothing here</p>
                <p className="text-xs text-muted-foreground">
                  {ungraded
                    ? "Nothing is waiting to be graded."
                    : filter === "needs_review"
                      ? "Every submission for this assignment has been dealt with."
                      : "No submissions match."}
                </p>
              </div>
            ) : ungraded ? (
              /*
                The ungraded list in the server's order — oldest due date first — with a header
                wherever the assignment changes. Not split into open and graded halves like the list
                below, because a grade whose report went stale belongs under its own assignment
                rather than at the bottom of the whole course.
              */
              <ul className="flex flex-col gap-1">
                {filtered.map((row, index) => {
                  const rowAssignment = assignmentOf(row);
                  const startsGroup =
                    index === 0 || assignmentOf(filtered[index - 1]!).id !== rowAssignment.id;
                  return (
                    <React.Fragment key={row.id}>
                      {startsGroup && (
                        <li className="mt-3 first:mt-0">
                          <Link
                            href={assignmentQueueHref(rowAssignment.id)}
                            className="group flex items-baseline justify-between gap-2 bg-table-head px-3 py-1.5"
                          >
                            <span
                              className="min-w-0 truncate text-sm font-semibold group-hover:underline"
                              title={rowAssignment.title}
                            >
                              {rowAssignment.title}
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">
                              {rowAssignment.dueAt === null
                                ? "No due date"
                                : `Due ${formatDueDateShort(rowAssignment.dueAt)}`}
                            </span>
                          </Link>
                        </li>
                      )}
                      {submissionRow(row)}
                    </React.Fragment>
                  );
                })}
              </ul>
            ) : (
              <ul className="flex flex-col gap-1">
                {open.map(submissionRow)}

                {/*
                  Fellows with nothing on record, between the work still open and the work already
                  graded.

                  Their own row rather than a `SubmissionRow` fed a blank, because every line that
                  component draws — when the work last moved, whether it was late, what it scored —
                  is a fact about a submission, and these have none. What is worth saying about them
                  is their name and that nothing has happened, which is one line.

                  **Here because this is where the list says nothing has happened.** A row whose
                  status is `NOT_STARTED` sits immediately above them and means the same thing to a
                  reader, so the two kinds read as one group. Drawn after the grades instead, the
                  people most worth chasing would be below the work that needs nothing done to it.

                  Together rather than interleaved through the roster, so an instructor scanning for
                  who to chase finds them in one place.
                */}
                {notStarted.map((student) => (
                  <li
                    key={student.id}
                    data-active={selectedFellow?.id === student.id || undefined}
                    className="relative"
                  >
                    {/*
                      Selecting behind, the name linking above — the arrangement `SubmissionRow`
                      uses, and for the same reason: a link inside a button is not valid HTML.
                      A fellow with nothing on record is the one most worth reading up on, so
                      their name leads to their record here as it does on every row above.
                    */}
                    <button
                      type="button"
                      onClick={() => selectFellow(student.id)}
                      aria-label={`Open ${displayNameOf(student, "Unknown student")}`}
                      className={cn(
                        "absolute inset-0 rounded-md transition-colors",
                        selectedFellow?.id === student.id ? "bg-muted" : "hover:bg-muted/60",
                      )}
                    />
                    <div className="pointer-events-none relative flex flex-col items-start gap-0.5 px-3 py-2 text-left">
                      <span className="text-sm font-medium">
                        <Link
                          href={studentHref(courseId, student.id)}
                          className="pointer-events-auto hover:underline"
                        >
                          {displayNameOf(student, "Unknown student")}
                        </Link>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {isTask ? "Not marked" : "Not started"}
                      </span>
                    </div>
                  </li>
                ))}

                {/*
                  The grades, last. They are the record of what this screen has already done, so
                  they are kept where they can be found and never where they are in the way.
                */}
                {done.map(submissionRow)}
              </ul>
            )}
          </div>
        </aside>

        {extendable !== null && (
          <ExtensionsSheet
            assignmentId={extendable.id}
            title={extendable.title}
            open={extending}
            onOpenChange={setExtending}
          />
        )}

        <section className="flex min-h-0 flex-col overflow-hidden bg-muted/20">
          {/*
            Always rendered, shown by width: below `lg` the bar is the layout's own header, and at
            `lg` and up it belongs to grading mode alone — the docked list holds everything it
            says.
          */}
          <GradingModeBar
            className={grading.on ? undefined : "lg:hidden"}
            // Named the way the row beside it was named, members included.
            submissions={filtered.map((row) => ({ id: row.id, label: rowLabel(row) }))}
            currentId={selected?.id ?? null}
            currentLabel={
              selected
                ? rowLabel(selected)
                : selectedFellow
                  ? displayNameOf(selectedFellow, "Unknown student")
                  : null
            }
            currentDetail={selectedDetail}
            /*
                The same record the rows in the list link to, which is why it is here at all: in
                this mode the list is put away, so the bar carries the only name on the screen and
                has to carry the way to that name's record with it. A team name leads nowhere, as
                in the list.
              */
            currentHref={
              selected
                ? selected.team
                  ? undefined
                  : studentHref(courseId, selected.student.id)
                : selectedFellow
                  ? studentHref(courseId, selectedFellow.id)
                  : undefined
            }
            /*
                The pane below draws no header — the list this bar stands in for is what named the
                open student's state, so the state stands here instead, beside the name. A task's
                pane names its own state (done, or not), so only graded work sends badges up.
              */
            badges={
              selected && !isTask ? (
                <span className="flex flex-wrap items-center gap-2">
                  <SubmissionStatusBadge status={selected.status} />
                  <LatenessBadge dueAt={assignmentOf(selected).dueAt} submission={selected} />
                  {/*
                      The draft's own state, on the same rule the hidden row applies: shown only
                      where it says something the submission's status does not. Writing a report
                      does not move the submission, so a draft waiting for approval is a fact
                      this bar would otherwise leave to a list that is no longer on the screen.
                    */}
                  {selected.activeDraft &&
                    draftStatusAddsSomething(selected.activeDraft.status) && (
                      <DraftStatusBadge
                        status={selected.activeDraft.status}
                        score={selected.activeDraft.score}
                        completionThreshold={assignmentOf(selected).completionThreshold}
                      />
                    )}
                </span>
              ) : null
            }
            listLabel={
              ungraded
                ? "Ungraded"
                : filter === "needs_review"
                  ? "To do"
                  : filter === "graded"
                    ? "Graded"
                    : "All students"
            }
            onSelect={select}
            onOpenList={() => setListOpen(true)}
            onExit={grading.on ? grading.exit : undefined}
          />

          {/*
            Said before the work rather than left to be noticed. This submission is not in the
            list beside it, and an instructor who read a report and approved it without knowing
            the fellow had left the program would be grading somebody who is not there.

            The three reasons are told apart because they are different kinds of fact. Leaving
            the program is about the fellow; being outside the cohort currently selected is about
            the picker, which the sentence names so the fix is obvious; and being one member's
            copy of their team's work is about neither — there is nothing to fix, and what the
            instructor wants is a way to the row the work is actually on.
          */}
          {asideReason && selected && (
            <div className="flex shrink-0 items-start gap-2 border-b border-border bg-muted/60 px-4 py-2.5 text-sm">
              {asideReason === "removed" ? (
                <UserMinus className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              ) : (
                <Users className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              )}
              <p className="text-muted-foreground">
                <span className="font-medium text-foreground">
                  {selected.student.displayName ??
                    selected.student.githubUsername ??
                    selected.student.email ??
                    "This student"}
                </span>{" "}
                {asideReason === "removed" ? (
                  "has been removed from this program, so this submission is not listed in the queue. Their work stays readable here and in the gradebook."
                ) : asideReason === "team_mirror" ? (
                  <>
                    has a copy of their team&apos;s grade. The work, the report, and the feedback
                    are on the team&apos;s own submission.{" "}
                    {selected.teamSubmissionId && (
                      /*
                        The link is the point of this case. An instructor arriving from a mirror's
                        gradebook cell would otherwise be parked in a pane with nothing to do and
                        no indication of where to go.
                      */
                      <button
                        type="button"
                        className="font-medium text-foreground underline underline-offset-4"
                        onClick={() => select(selected.teamSubmissionId!)}
                      >
                        Open the team&apos;s submission
                      </button>
                    )}
                  </>
                ) : (
                  "is not in the selected cohort, so this submission is not listed in the queue. Switch to All fellows to see it with the rest."
                )}
              </p>
            </div>
          )}

          {/*
            `min-h-0 flex-1` because the review pane sizes itself with `h-full` and scrolls
            inside. Without it, the banner above would push the bottom of the pane — the approve
            button among it — off the screen.
          */}
          <div className="min-h-0 flex-1">
            {/*
              A task takes a different pane, and takes it in two situations rather than one: a
              fellow with a row, and a fellow with none. `GradingReview` is built around a
              submission — drafts, test runs, a diff, a score — so a task would be a branch
              suppressing nearly all of it, and the rowless fellow could not be passed to it at all.
            */}
            {taskAssignment && selectedFellow ? (
              <TaskReview
                key={selectedFellow.id}
                assignmentId={taskAssignment.id}
                student={selectedFellow}
                // Nothing on record, which is what having no row means.
                isComplete={null}
                markedAt={null}
                markedBy={null}
                selfMarked={selfMarked}
                now={now}
              />
            ) : taskAssignment && selected ? (
              <TaskReview
                key={selected.id}
                assignmentId={taskAssignment.id}
                student={selected.student}
                isComplete={selected.isComplete}
                markedAt={selected.gradedAt}
                markedBy={selected.gradedBy}
                selfMarked={selfMarked}
                now={now}
              />
            ) : assignment && selectedFellow ? (
              /*
                A fellow with no row on graded work. There is no report, test run, or diff to show,
                so the pane says that nothing has been handed in and offers the conversation, which
                is what an instructor opens a fellow who has not started to do. Posting the first
                comment creates their row, and the refresh that follows moves them into
                `submissions`. Only ever on one assignment's queue, which is the only list that
                holds these fellows.
              */
              <div
                key={selectedFellow.id}
                // `relative` for the reason `TaskReview` gives: the thread's `sr-only` live region.
                className="relative flex h-full flex-col gap-4 overflow-y-auto p-4"
              >
                <p className="text-sm text-muted-foreground">
                  {displayNameOf(selectedFellow, "This fellow")} has not started this assignment.
                </p>
                <FellowConversation
                  assignmentId={assignment.id}
                  studentId={selectedFellow.id}
                  studentName={displayNameOf(selectedFellow, "this fellow")}
                  now={now}
                />
              </div>
            ) : selected ? (
              // Keyed on the submission so switching students resets the editor rather
              // than carrying one student's unsaved edits onto another's report.
              <GradingReview
                key={selected.id}
                submission={selected}
                assignmentId={assignmentOf(selected).id}
                assignmentDueAt={assignmentOf(selected).dueAt}
                // Links each member of a team's line to their own record — "what else has this
                // person done" is the question a report prompts about a member.
                studentHref={studentHref(courseId, selected.student.id)}
                // Read here rather than by the review pane, which would have to wait on its
                // own request to find out whether this assignment can have tests at all.
                assignmentKind={assignmentOf(selected).kind}
                completionThreshold={assignmentOf(selected).completionThreshold}
                now={now}
                onApproved={advanceAfterApproval}
                release={releasing.release}
                releasing={releasing.inFlight.has(selected.id)}
                split={grading.on}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
                <Inbox className="size-10 text-muted-foreground" />
                <p className="text-base font-medium">Pick a student</p>
                <p className="max-w-sm text-sm text-muted-foreground">
                  {isTask
                    ? "Whether they have done this, and the comments about it, open here."
                    : "Their report, test results, and repository open here."}
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
