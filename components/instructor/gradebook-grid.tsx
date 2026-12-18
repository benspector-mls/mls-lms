"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as React from "react";
import { Search, X } from "lucide-react";

import { ariaSortFor, SortIndicator, SortMenu, useHeaderSort } from "@/components/sort-menu";
import { ExpandableFrame } from "@/components/ui/expandable-frame";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  stickyColumn,
  stickyColumnContent,
} from "@/components/ui/table";
import { TestStudentBadge } from "@/components/test-student-badge";
import { WorkFilter } from "@/components/instructor/work-filter";
import { CATEGORY_META, type CourseUnitCategory } from "@/lib/course-units";
import { cellsFor, type UnitVerdict, type UnitWithWork } from "@/lib/gradebook/categories";
import {
  filterAssignments,
  type ColumnFilter,
  filterIsActive,
  parseColumnFilter,
  searchStudents,
  studentLabel,
} from "@/lib/gradebook/filters";
import {
  awaitingByStudent,
  completionByAssignment,
  completionByStudent,
  completionLabel,
  isMissing,
  lateByStudent,
  missingByStudent,
  type Completion,
} from "@/lib/gradebook/summary";
import { gradingQueueHref, studentHref } from "@/lib/links";
import { formatDueDate, scoreLabel, scorePercent, SUBMISSION_STATUS_META } from "@/lib/status";
import { lateness } from "@/lib/submissions/hand-in";
import {
  offeredLevels,
  sortRows,
  type SortLevel,
  type SortOption,
  type SortValue,
} from "@/lib/table-sort";
import { cn } from "@/lib/utils";
import type { AssignmentKind } from "@/lib/generated/prisma/enums";
import type { RouterOutputs } from "@/trpc/types";

/**
 * One category of a course, as a grid: every student against every piece of work in it.
 *
 * **The units are bands of columns rather than separate tables.** A module, a project, and an
 * assessment are all course units now, so all three categories draw the same grid — and a reader
 * comparing two modules should be able to read across one row rather than scroll between two
 * tables that happen to share a student column. Each band opens with the unit's own verdict, so
 * "has this student finished Mod 4" is readable beside the deliverables that answer it.
 *
 * **A client component, and the only one in the gradebook.** The controls are the reason: a search
 * box that round-tripped to the server would rebuild the whole grid per keystroke. It receives one
 * category's assignments and cells rather than the whole payload, which is what keeps the other
 * three tabs' work out of the browser — the same reason the tab itself is an address.
 *
 * Every figure is computed from the array this render already holds, never a second read, so a
 * total and the cells beneath it cannot describe different sets of work.
 */

type Gradebook = RouterOutputs["courses"]["gradebook"];
type Assignment = Gradebook["assignments"][number];
type Cell = Gradebook["cells"][number];
type Student = Gradebook["activeEnrollments"][number]["student"];

/** Whether an ungraded submission is work outstanding, or simply never got graded. */
type Pending = "waiting" | "not-graded";

/** The grid opens in name order, which is the roster's own order. */
const DEFAULT_SORT: SortLevel[] = [{ key: "name", direction: "asc" }];

/** The key of an assignment's column, for the sort. */
const assignmentKey = (assignmentId: string) => `assignment:${assignmentId}`;

export function GradebookGrid({
  courseId,
  category,
  units,
  active,
  removed,
  cells,
  removedCells,
  now,
}: {
  courseId: string;
  category: CourseUnitCategory;
  /** Every unit of this category, in course order, with its assignments attached. */
  units: UnitWithWork<Assignment>[];
  active: Student[];
  removed: Student[];
  cells: Cell[];
  removedCells: Cell[];
  /**
   * When the page was rendered, as an ISO string.
   *
   * From the server rather than read here, so the due-date windows do not shift between the
   * markup React sent and the markup it hydrates — and so "past due" means the same instant for
   * the heading and for the columns beneath it.
   */
  now: string;
}) {
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<SortLevel[]>(DEFAULT_SORT);

  const at = React.useMemo(() => new Date(now), [now]);

  /*
    The filter is read from the address rather than held here, which is what makes a narrowed
    gradebook a link somebody can send and what survives a reload. `WorkFilter` writes it back
    shallowly, so a tick of a checkbox re-renders this grid and fetches nothing.

    A unit id the open tab does not have is discarded on the way in — switching tab drops the
    filter, and an address carried across by hand would otherwise empty the grid.
  */
  const searchParams = useSearchParams();
  const filter = React.useMemo(
    () => parseColumnFilter(searchParams, { unitIds: new Set(units.map((e) => e.unit.id)) }),
    [searchParams, units],
  );

  /**
   * The units that hold any work at all, which is every band this grid can draw.
   *
   * **A unit with no assignments is omitted.** A band is a verdict column and the assignments it
   * is a verdict on; with nothing in it there is no verdict to give and no column to give it
   * beside, so it contributes a heading, an "Overall" that reads "Not finished" for the whole
   * cohort, and nothing else — a column of grey dots claiming a term's students have not finished
   * something that does not exist.
   *
   * This is where the gradebook parts company with the Coursework screen, which keeps its empty
   * units deliberately: there, an instructor who has just created a project needs to see it where
   * they put it, or the act of creating it looks like it failed. That is a screen about what a
   * course *contains*. This one is about what students have *done*, and there is nothing to have
   * done yet.
   */
  const filled = React.useMemo(() => units.filter((entry) => entry.work.length > 0), [units]);

  /*
    The bands as the filter leaves them. A unit whose work the filter emptied drops out for the
    same reason an empty one never appeared.
  */
  const visible = React.useMemo(() => {
    if (!filterIsActive(filter)) return filled;

    return filled
      .map((entry) => ({ ...entry, work: filterAssignments(entry.work, filter, at) }))
      .filter((entry) => entry.work.length > 0);
  }, [filled, filter, at]);

  const work = React.useMemo(() => visible.flatMap((entry) => entry.work), [visible]);

  /*
    The columns the Sort panel offers: the student, the four summary figures, and every assignment
    the filter leaves on screen, under its unit's name. A number opens highest first, because the
    question behind sorting by "waiting on you" is who has the most.
  */
  const sortOptions = React.useMemo(
    (): SortOption[] => [
      { key: "name", label: "Student", kind: "text", opens: "asc" },
      {
        key: "completed",
        label: "Completed work",
        group: "Summary",
        kind: "number",
        opens: "desc",
      },
      { key: "waiting", label: "Waiting on you", group: "Summary", kind: "number", opens: "desc" },
      { key: "late", label: "Handed in late", group: "Summary", kind: "number", opens: "desc" },
      { key: "missing", label: "Missing", group: "Summary", kind: "number", opens: "desc" },
      ...visible.flatMap((entry) =>
        entry.work.map((assignment): SortOption => ({
          key: assignmentKey(assignment.id),
          label: assignment.title,
          group: entry.unit.name,
          kind: "number",
          opens: "desc",
        })),
      ),
    ],
    [visible],
  );
  const appliedSort = React.useMemo(() => offeredLevels(sort, sortOptions), [sort, sortOptions]);
  const { press: sortBy, confirmation: sortConfirmation } = useHeaderSort({
    options: sortOptions,
    levels: appliedSort,
    onChange: setSort,
  });

  const meta = CATEGORY_META[category];

  if (units.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">No {meta.pluralNoun} in this cohort yet.</p>
    );
  }

  /*
    Units exist, and none of them holds anything. Said differently from "no modules yet", because
    it is a different situation with a different thing to do about it: the units are there and the
    work has still to be written.
  */
  if (filled.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No {meta.partPluralNoun} in any of this cohort&apos;s {meta.pluralNoun} yet.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Controls
        query={query}
        onQuery={setQuery}
        filter={filter}
        units={filled}
        columns={work.length}
        totalColumns={filled.reduce((sum, entry) => sum + entry.work.length, 0)}
      />

      {work.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
          Nothing matches that filter. Clear it to see every {meta.partNoun} again.
        </p>
      ) : (
        <>
          <ExpandableFrame
            title={`Gradebook · ${meta.tabLabel}`}
            actions={
              <SortMenu
                options={sortOptions}
                levels={appliedSort}
                defaults={DEFAULT_SORT}
                onChange={setSort}
                emptyText="No columns chosen, so the rows are in name order."
              />
            }
          >
            <Band
              courseId={courseId}
              units={visible}
              allUnits={filled}
              students={searchStudents(active, query)}
              cells={cells}
              work={work}
              pending="waiting"
              at={at}
              sort={appliedSort}
              onSort={sortBy}
              emptySearch={active.length > 0}
            />
          </ExpandableFrame>

          {removed.length > 0 && (
            <section className="flex flex-col gap-2">
              <div className="flex flex-col gap-0.5">
                <h3 className="text-sm font-medium">Removed students</h3>
                <p className="text-xs text-muted-foreground">
                  Not counted in any figure above. Their work and feedback stay readable.
                </p>
              </div>
              {/*
                The one thing the two tables differ by. An ungraded submission from a student who
                has left is not waiting on anybody: it is out of triage and out of the queue, so
                nobody is going to grade it. The amber "waiting on you" dot here would claim an
                outstanding task that does not exist and cannot be cleared.
              */}
              <Band
                courseId={courseId}
                units={visible}
                allUnits={filled}
                students={searchStudents(removed, query)}
                cells={removedCells}
                work={work}
                pending="not-graded"
                at={at}
                sort={appliedSort}
                onSort={sortBy}
                emptySearch={removed.length > 0}
              />
            </section>
          )}
        </>
      )}

      <CellLegend />
      {sortConfirmation}
    </div>
  );
}

/**
 * The search box and the column filter, above the grid.
 *
 * Two controls answering two different questions, which is why they are not one. Searching
 * narrows *rows* — "how is this student doing" — and the filter narrows *columns* — "how did the
 * cohort do on this work". Folding them into one box would mean a query that sometimes hid
 * students and sometimes hid assignments, and no way to say which was meant.
 */
function Controls({
  query,
  onQuery,
  filter,
  units,
  columns,
  totalColumns,
}: {
  query: string;
  onQuery: (value: string) => void;
  filter: ColumnFilter;
  units: UnitWithWork<Assignment>[];
  columns: number;
  totalColumns: number;
}) {
  /*
    The kinds this tab's work actually uses, not all three. An option that would select every
    column is not a question anybody has, and `WorkFilter` drops the whole group below two of them.
    Read from `units` — the unfiltered work — so ticking a kind cannot remove its own option.
  */
  const kinds = React.useMemo(() => {
    const present = new Set<AssignmentKind>();
    for (const entry of units) for (const item of entry.work) present.add(item.kind);
    return [...present];
  }, [units]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full max-w-xs">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="Search students"
          aria-label="Search students by name"
          className="pl-8"
        />
        {query !== "" && (
          <button
            type="button"
            onClick={() => onQuery("")}
            aria-label="Clear the search"
            className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      <WorkFilter
        filter={filter}
        units={units.map((entry) => entry.unit)}
        kinds={kinds}
        trigger="Columns"
        unitsLabel="Show columns for"
      />

      {/*
        What was narrowed to, in words. A grid of four columns is a different claim depending on
        whether the course has four assignments or forty, and nothing else on screen says which.
      */}
      {filterIsActive(filter) && (
        <p className="text-xs text-muted-foreground">
          {columns} of {totalColumns} columns
        </p>
      )}
    </div>
  );
}

/**
 * The grid itself: students down, units across, each unit opening with its own verdict.
 *
 * `pending` is the whole of what the two callers differ by — whether a submission with no score
 * yet is work outstanding or simply something that never got graded.
 */
function Band({
  courseId,
  units,
  allUnits,
  students,
  cells,
  work,
  pending,
  at,
  sort,
  onSort,
  emptySearch,
}: {
  courseId: string;
  /** The units as filtered, which is what the columns are drawn from. */
  units: UnitWithWork<Assignment>[];
  /**
   * The same units before the column filter, which is what the verdicts are computed from.
   *
   * Units the filter emptied are still in here, so ticking one deliverable off in the menu
   * narrows the columns without changing whether a student has completed the project.
   */
  allUnits: UnitWithWork<Assignment>[];
  students: Student[];
  cells: Cell[];
  work: Assignment[];
  pending: Pending;
  /** When the page was rendered, which is the instant "past due" is judged against. */
  at: Date;
  sort: SortLevel[];
  /** A press on a column's header, by the column's key. */
  onSort: (key: string) => void;
  emptySearch: boolean;
}) {
  const shown = React.useMemo(() => cellsFor(cells, work), [cells, work]);

  const byKey = React.useMemo(
    () => new Map(shown.map((cell) => [`${cell.assignmentId}:${cell.studentId}`, cell])),
    [shown],
  );

  const downColumn = completionByAssignment(shown, students.length);
  const acrossRow = completionByStudent(shown, work.length);

  /*
    **From `shown` rather than `cells`, so the figure counts the columns beside it.** `cells` is
    every submission in the course; counting those here gave every tab the same number — a student
    with five pieces of work outstanding across the whole course read as five on the Modules tab,
    five on Projects, and five on Assessments, while the row beside it held two amber dots. The
    column has to be the amber dots in that row, or it is a different claim wearing their colour.

    Null where a pending submission is not work outstanding. In the removed students' table it is
    not: that work is out of triage and out of the queue, so nobody is going to grade it — the
    same reason the amber dot is suppressed there.
  */
  const awaiting = pending === "waiting" ? awaitingByStudent(shown) : null;

  /*
    From `shown` for the same reason, so the figure counts the marks in its own row rather than
    every late hand-in in the course.

    Not suppressed for removed students, unlike the waiting count. That column is null there
    because nobody is going to grade the work — it names a task that cannot be cleared. This one
    names no task at all: it is a record of deadlines already missed, and it stays true after a
    student leaves the cohort.
  */
  const late = lateByStudent(shown, work);

  /*
    From `work` and `shown` for the same reason again: the figure has to count the red rings in
    its own row, which are the visible columns' — not every missed deadline in the course.

    Not suppressed for removed students, like the late count and unlike the waiting one: a
    deadline that passed with nothing handed in stays true after the student leaves, and it names
    no task of the instructor's.
  */
  const missing = missingByStudent(
    students.map((student) => student.id),
    work,
    shown,
    at,
  );

  /**
   * How much of each unit each student has finished: "3/5", per unit, per student.
   *
   * **A fraction rather than a word.** The cell used to read "Complete", "Incomplete", or "Not
   * finished", and the middle two were a distinction only the code knew — one meant every
   * assignment had been marked and at least one fell short, the other that something was still
   * with an instructor. Nobody reading a grid can be expected to hold that apart, and a red word
   * for "marked and fell short" beside a grey one for "not marked yet" made the pair look like a
   * judgment and a lesser judgment. A count says what is actually known: how many of the unit's
   * assignments this student has finished, out of how many there are.
   *
   * **Published work only, on both halves of the fraction**, which needs no filtering here: the
   * gradebook payload holds released work only. A student cannot finish what has not been handed
   * out, so counting drafts would mean an instructor writing next week's assignment turning "5/5"
   * into "5/6" for everyone who had finished the unit. It is the same rule the course roll-up and
   * the student's own course page use, so all three agree.
   *
   * Computed from every assignment in the unit — from `allUnits`, never from the filtered columns.
   * Otherwise ticking one deliverable off in the filter menu would change how much of the project
   * a student had done, which is a different fact from the one the reader narrowed.
   */
  const unitProgress = React.useMemo(() => {
    const map = new Map<string, Map<string, Completion>>();

    for (const entry of allUnits) {
      map.set(entry.unit.id, completionByStudent(cellsFor(cells, entry.work), entry.work.length));
    }

    return map;
  }, [allUnits, cells]);

  /** Whether a student has finished a whole unit, which is the only thing the colour says. */
  const isUnitComplete = (unitId: string, studentId: string): boolean => {
    const progress = unitProgress.get(unitId)?.get(studentId);
    return progress != null && progress.possible > 0 && progress.complete === progress.possible;
  };

  /*
    An assignment's column sorts by the score as a fraction, and a student with no score on it has
    an empty cell, which goes last whichever way the column points: a missing score is not a low
    one, the same distinction the cells draw between an empty ring and a zero.
  */
  const rows = React.useMemo(() => {
    const valueOf: Record<string, (student: Student) => SortValue> = {
      name: (student) => studentLabel(student),
      completed: (student) => acrossRow.get(student.id)?.complete ?? 0,
      waiting: (student) => awaiting?.get(student.id) ?? 0,
      late: (student) => late.get(student.id) ?? 0,
      missing: (student) => missing.get(student.id) ?? 0,
    };
    for (const assignment of work) {
      valueOf[assignmentKey(assignment.id)] = (student) => {
        const cell = byKey.get(`${assignment.id}:${student.id}`);
        if (!cell || cell.finalScore == null) return null;
        return scorePercent(cell.finalScore, cell.finalScorePossible) ?? cell.finalScore;
      };
    }
    return sortRows(students, sort, valueOf, (a, b) =>
      studentLabel(a).localeCompare(studentLabel(b)),
    );
  }, [students, sort, work, acrossRow, awaiting, late, missing, byKey]);

  if (students.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
        {emptySearch ? "No student matches that search." : "Nobody in this cohort yet."}
      </p>
    );
  }

  /*
    The border's `overflow-hidden` is not a scroller: the container inside `Table` scrolls both
    axes now, and this div's overflow only clips the opaque sticky cells to the rounded corner.
  */
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Table>
        <TableHeader>
          {/*
            The bands: one heading over each group of columns beneath it.

            **The frozen cell is the student column and nothing else.** It used to span the two
            summary columns as well, which made the pinned block three columns wide — so scrolling
            across left a broad empty area frozen at the left edge with the unit names starting
            somewhere off to the right of it. Only the name has to stay visible while reading
            across; the summary figures scroll with the work they count.

            So the summary columns get a band of their own rather than sitting under the frozen
            cell. That is what they are — a summary of the whole tab, not part of any one unit —
            and the divider between it and the first unit is the point rather than a cost.
          */}
          <TableRow className="hover:bg-transparent">
            <TableHead className={stickyColumn} />
            <TableHead
              colSpan={4}
              className="border-l-2 border-border text-center text-xs font-medium"
            >
              Summary
            </TableHead>
            {units.map((entry) => (
              <TableHead
                key={entry.unit.id}
                colSpan={1 + entry.work.length}
                className="border-l-2 border-border text-center text-xs font-medium"
              >
                {entry.unit.name}
              </TableHead>
            ))}
          </TableRow>

          <TableRow>
            <SortableHead
              onSort={onSort}
              className={stickyColumn}
              label="Student"
              sort={sort}
              columnKey="name"
            />
            <SortableHead
              onSort={onSort}
              className="border-l-2 border-border"
              label={
                <span className="mx-auto block max-w-28 text-xs leading-tight">
                  Completed
                  <br />
                  work
                </span>
              }
              sort={sort}
              columnKey="completed"
              center
            />
            <SortableHead
              onSort={onSort}
              label={
                <span className="mx-auto block max-w-28 text-xs leading-tight">
                  Waiting
                  <br />
                  on you
                </span>
              }
              sort={sort}
              columnKey="waiting"
              center
            />
            {/*
              **"Handed in late" rather than "Late".** On its own the word is the attendance
              vocabulary this application already uses for a student arriving after a session
              started, and a gradebook column headed "Late" beside an attendance screen headed
              "Late" invites reading one as the other. The phrase says which of the two is meant.
            */}
            <SortableHead
              onSort={onSort}
              label={
                <span className="mx-auto block max-w-28 text-xs leading-tight">
                  Handed in
                  <br />
                  late
                </span>
              }
              sort={sort}
              columnKey="late"
              center
            />
            <SortableHead
              onSort={onSort}
              label={<span className="mx-auto block max-w-28 text-xs leading-tight">Missing</span>}
              sort={sort}
              columnKey="missing"
              center
            />

            {units.map((entry) => (
              <React.Fragment key={entry.unit.id}>
                <TableHead className="border-l-2 border-border py-2 text-center align-middle">
                  <span className="mx-auto block max-w-28 text-xs leading-tight">Overall</span>
                </TableHead>
                {/*
                  **Wrapped rather than truncated.** Assignment titles in this course are long and
                  share prefixes — `swe-checkpoint-summative-1-4` and `swe-checkpoint-summative-1-5`
                  are the same twenty characters until the end — so a column clipped to one line
                  showed every one of them as the same word followed by an ellipsis, and the only
                  way to tell two apart was to hover each in turn.

                  `whitespace-normal` is doing real work: `TableHead` sets `whitespace-nowrap` for
                  every other table in the application, and without overriding it here the titles
                  ran straight through their neighbours instead of wrapping. A fixed width is what
                  gives the wrap somewhere to happen.

                  Centred in the cell, so a one-line title and a three-line one share a middle
                  rather than a top or a bottom edge — which is what keeps a row of mixed lengths
                  from reading as ragged.

                  **6rem on a phone and 10rem from `sm` up.** The width is set by the title in this
                  heading and never by the cells, which hold a dot or two and would sit happily in
                  half of it — so on a small screen the column can give most of that width back and
                  let the title take another line instead. Two assignments fit beside the name
                  there rather than none, and comparing one against the next is most of what the
                  grid is read for.
                */}
                {entry.work.map((assignment) => (
                  <TableHead
                    key={assignment.id}
                    aria-sort={ariaSortFor(sort, assignmentKey(assignment.id))}
                    className="w-24 min-w-24 py-2 text-center align-middle whitespace-normal sm:w-40 sm:min-w-40"
                  >
                    <div className="flex items-start justify-center gap-1">
                      {/*
                        No point value here: every cell below already reads earned/possible, so a
                        column total would be the same number said twice.
                      */}
                      <Link
                        href={gradingQueueHref(courseId, assignment.id)}
                        className="min-w-0 text-xs leading-tight break-words hover:underline"
                        title={
                          assignment.dueAt
                            ? `${assignment.title} · due ${formatDueDate(assignment.dueAt)}`
                            : assignment.title
                        }
                      >
                        {assignment.title}
                      </Link>
                      {/* A button of its own beside the title, so the title stays a link. */}
                      <button
                        type="button"
                        onClick={() => onSort(assignmentKey(assignment.id))}
                        aria-label={`Sort by ${assignment.title}`}
                        className="flex h-4 shrink-0 items-center justify-center rounded-sm transition-colors hover:text-foreground"
                      >
                        <SortIndicator levels={sort} columnKey={assignmentKey(assignment.id)} />
                      </button>
                    </div>
                  </TableHead>
                ))}
              </React.Fragment>
            ))}
          </TableRow>
        </TableHeader>

        <TableBody>
          {/*
            How many finished each column, directly under its name and above the students.

            **Cells that describe their columns, at the top of the body.** They stay `<th>`s, so
            each one still says what its column is about rather than naming a student, and the row
            takes no hover — a summary sitting among the students would otherwise read as one, and
            on a cohort of five that matters.

            **It scrolls away with the students rather than staying under the frozen headings.**
            What is held at the top of the table is what each column *is*, which is true however
            the table is narrowed. These figures are not: they count whoever the search box and the
            column filter have left in the table, so they are a reading of the rows beneath them
            and they belong with those rows.
          */}
          <TableRow className="hover:bg-transparent">
            <TableHead className={cn(stickyColumn, "text-xs font-normal text-muted-foreground")}>
              Completed
            </TableHead>
            {/*
              The band divider runs the whole height of the table, not only across its heading.
              Every unit band draws it on its own first column; the Summary band has to as well,
              or the frozen student column runs straight into the figures beside it while every
              other group on the row is fenced.
            */}
            <TableHead className="border-l-2 border-border" />
            <TableHead />
            <TableHead />
            <TableHead />
            {units.map((entry) => {
              // How many students have finished the whole unit, which is a different question
              // from the fraction each student's own cell below shows.
              const complete = students.filter((student) =>
                isUnitComplete(entry.unit.id, student.id),
              ).length;

              return (
                <React.Fragment key={entry.unit.id}>
                  <TableHead className="border-l-2 border-border text-center text-xs font-medium tabular-nums text-muted-foreground">
                    {completionLabel({ complete, possible: students.length }, students.length)}
                  </TableHead>
                  {entry.work.map((assignment) => (
                    <TableHead
                      key={assignment.id}
                      className="text-center text-xs font-medium tabular-nums text-muted-foreground"
                    >
                      {completionLabel(downColumn.get(assignment.id), students.length)}
                    </TableHead>
                  ))}
                </React.Fragment>
              );
            })}
          </TableRow>

          {rows.map((student) => (
            <TableRow key={student.id}>
              <TableCell className={cn(stickyColumn, "font-medium")}>
                {/* Into their record for this cohort. A row of scores prompts "what happened
                    with this person", and the name is where a reader already points. */}
                <div className={stickyColumnContent}>
                  {student.testStudentNumber !== null && <TestStudentBadge />}
                  <Link href={studentHref(courseId, student.id)} className="hover:underline">
                    {studentLabel(student)}
                  </Link>
                </div>
              </TableCell>

              <TableCell className="border-l-2 border-border text-center text-sm font-medium tabular-nums text-muted-foreground">
                {completionLabel(acrossRow.get(student.id), work.length)}
              </TableCell>

              {/*
                Amber when there is anything, and the same amber as the dots it counts, so a reader
                scanning this column for the students who need attention is looking for the colour
                the cells beside it already use. Zero is muted rather than hidden: "nothing waiting"
                is worth reading, and a blank cell says only that something failed to render.
              */}
              <TableCell
                className={cn(
                  "text-center text-sm tabular-nums",
                  awaiting?.get(student.id)
                    ? "font-medium text-amber-600 dark:text-amber-400"
                    : "text-muted-foreground",
                )}
              >
                {awaiting === null ? "—" : (awaiting.get(student.id) ?? 0)}
              </TableCell>

              {/*
                **Not coloured when there is something, unlike the columns either side of it.**
                Amber is a task an instructor can clear, and red — the Missing column next door —
                is a claim that is still live: hand the work in and the figure falls. This one is
                neither: it is a record of hand-ins that already happened, nothing anybody does
                will empty it, and a coloured figure would read as a verdict on the student that
                the gradebook has not made. Weight alone is enough to find the rows worth looking
                at, and the number is the whole of what is being claimed.

                Zero is printed rather than blanked, for the same reason it is next door: "nothing
                late" is worth reading, where an empty cell says only that something failed.
              */}
              <TableCell
                className={cn(
                  "text-center text-sm tabular-nums",
                  late.get(student.id) ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {late.get(student.id) ?? 0}
              </TableCell>

              {/*
                Red when there is anything, and the same red as the rings it counts — the waiting
                column's argument: a reader scanning for the students in trouble looks for the
                colour the cells beside it already use. Zero is printed and muted for the reason
                its neighbours print theirs.
              */}
              <TableCell
                className={cn(
                  "text-center text-sm tabular-nums",
                  missing.get(student.id)
                    ? "font-medium text-destructive"
                    : "text-muted-foreground",
                )}
              >
                {missing.get(student.id) ?? 0}
              </TableCell>

              {units.map((entry) => (
                <React.Fragment key={entry.unit.id}>
                  {/*
                    Green only when the whole unit is finished, and muted otherwise. One thing the
                    colour says, so it can be read without a legend — a second colour for "marked
                    and fell short" was the half of the old three-state mark that nobody could
                    tell from "not marked yet".
                  */}
                  <TableCell
                    className={cn(
                      "border-l-2 border-border text-center text-sm font-medium tabular-nums",
                      isUnitComplete(entry.unit.id, student.id)
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-muted-foreground",
                    )}
                  >
                    {completionLabel(
                      unitProgress.get(entry.unit.id)?.get(student.id),
                      entry.work.length,
                    )}
                  </TableCell>
                  {entry.work.map((assignment) => {
                    const cell = byKey.get(`${assignment.id}:${student.id}`);
                    return (
                      <ScoreCell
                        key={assignment.id}
                        courseId={courseId}
                        assignmentId={assignment.id}
                        cell={cell}
                        pending={pending}
                        // The same predicate the Missing column counts with, so the column
                        // equals the red rings in its row by construction.
                        missing={isMissing(assignment, cell, at)}
                        late={
                          cell ? lateness({ ...cell, dueAt: assignment.dueAt }) === "late" : false
                        }
                      />
                    );
                  })}
                </React.Fragment>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * A header of a column the rows can be sorted by, with the arrow and position the sort gives it.
 *
 * Pressing it sorts by this column alone, or reverses it if it already decides the order; see
 * `pressColumn`. Exported for the Overview and GCF tables, which sort by the same gesture — the
 * `VerdictMark` precedent for a piece of this grid that the gradebook's other tables render too.
 */
export function SortableHead({
  label,
  sort,
  columnKey,
  onSort,
  className,
  center,
}: {
  label: React.ReactNode;
  sort: readonly SortLevel[];
  columnKey: string;
  onSort: (key: string) => void;
  className?: string;
  center?: boolean;
}) {
  const active = sort.some((level) => level.key === columnKey);

  return (
    <TableHead className={className} aria-sort={ariaSortFor(sort, columnKey)}>
      <button
        type="button"
        onClick={() => onSort(columnKey)}
        className={cn(
          "flex items-center gap-1 rounded-sm transition-colors hover:text-foreground",
          center && "mx-auto",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
        <SortIndicator levels={sort} columnKey={columnKey} />
      </button>
    </TableHead>
  );
}

/**
 * Whether a student has finished the whole course: done, or not yet.
 *
 * **Two states on screen, not three.** The underlying verdict still distinguishes "incomplete" —
 * every unit marked and one fell short — from "pending", something still with an instructor, and
 * that distinction is real. It was not *legible*: a red word and a grey word sat side by side in
 * a column with no legend, and the pair read as a judgment and a lesser judgment rather than as
 * "finished badly" against "not finished yet". So the two share an appearance here, and the red
 * is gone: this column answers one question, and the answer is yes or not yet.
 *
 * Green is the same green completion uses everywhere else in the interface, which is why nothing
 * else in this file is allowed to be.
 */
const VERDICT_META: Record<UnitVerdict, { label: string; dot: string; text: string }> = {
  complete: {
    label: "Complete",
    dot: "bg-emerald-500",
    text: "text-emerald-600 dark:text-emerald-400",
  },
  incomplete: {
    label: "Not complete",
    dot: "bg-muted-foreground/40",
    text: "text-muted-foreground",
  },
  pending: {
    label: "Not complete",
    dot: "bg-muted-foreground/40",
    text: "text-muted-foreground",
  },
};

export function VerdictMark({ verdict }: { verdict: UnitVerdict }) {
  const meta = VERDICT_META[verdict];

  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", meta.text)}>
      <span className={cn("size-2 shrink-0 rounded-full", meta.dot)} aria-hidden />
      {meta.label}
    </span>
  );
}

/**
 * The marks a cell carries when it has no score, drawn from one definition.
 *
 * **One shape, rather than unrelated symbols.** A ring, a grey dot, and an amber dot are one
 * scale, in the order work actually moves: nothing taken up, taken up, handed in. The ring has a
 * second state — red once the assignment's deadline has passed with nothing handed in — which is
 * the same step of the scale with the clock run out, not a fourth step.
 *
 * The same distinction is drawn the same way on the student's progress bar, where "not accepted" is
 * outlined and "accepted" is filled. Two screens describing one fact should not need two visual
 * languages to do it.
 *
 * **Fill against outline rather than two colours**, which is what keeps "not handed in" apart from
 * "handed in" for a reader who cannot tell the hues apart — the missing ring stays an outline for
 * exactly that reason — and every mark carries its label as text besides.
 */
const CELL_MARK = {
  notStarted: "border border-muted-foreground/50",
  missing: "border border-destructive",
  accepted: "bg-muted-foreground/40",
  waiting: "bg-amber-500",
} as const;

function CellMark({ kind, label }: { kind: keyof typeof CELL_MARK; label?: string }) {
  return (
    <span
      className={cn("size-2 shrink-0 rounded-full", CELL_MARK[kind])}
      aria-label={label}
      title={label}
      // Decoration wherever the label is already beside it in text, which is the legend.
      aria-hidden={label === undefined ? true : undefined}
    />
  );
}

/**
 * The mark on a cell whose work was handed in after the deadline.
 *
 * **A square, where every other mark in this grid is a circle.** The three in `CELL_MARK` are one
 * scale — nothing taken up, taken up, handed in — and lateness is not a fourth step along it. It is
 * a different kind of fact about the same cell, true at the same time as any of the three and
 * changing none of them, so it is drawn as a different kind of thing rather than as another point
 * on a scale it does not belong to.
 *
 * **Muted rather than amber or red.** Amber is "waiting on you", and the two marks appear together
 * on a resubmitted cell — a second amber dot beside the first would read as more of the same task.
 * Red is a judgment: a failing score, or a deadline passed with nothing handed in at all. Work that
 * was eventually handed in, however late, is neither of those, and colouring it as one would say
 * something this grid does not know.
 */
function LateMark() {
  return (
    <span
      className="size-1.5 shrink-0 rounded-[1px] bg-muted-foreground/70"
      aria-label="Handed in late"
      title="Handed in late"
    />
  );
}

/**
 * What a cell that is not a score means.
 *
 * **Five marks that are not self-explanatory, and the grid is where they appear.** A number is
 * read without help, where a mark is a convention — and the one the grid most needs to keep apart
 * is the empty ring against the grey dot, since never having started is not the same as having
 * scored nothing.
 *
 * **The labels come from `SUBMISSION_STATUS_META` rather than being written here.** That map is the
 * instructor's vocabulary, read by the triage list, the queue, and every badge in the application,
 * so a legend naming these states itself would be a second set of words for them, free to drift
 * from the badges a reader sees the moment they follow a cell.
 *
 * **The sentences beside them are written here, and deliberately not taken from the same map.**
 * Those descriptions are about repositories — "No repository created yet", "Repository created; no
 * pull request opened yet" — which is true of a `REPO` assignment and false of the other three
 * kinds. A gradebook mixes kinds freely, so a legend explaining every em dash in a column of Google
 * Docs as a missing repository would be confidently wrong. These say the same thing without naming
 * a mechanism.
 *
 * `NOT_STARTED` is the empty ring and `ACCEPTED` the grey dot, which is what those cells mean in
 * practice: the row exists only once a student has taken the work up, so its absence is a student
 * who has not. The ring turns red once the deadline has passed with nothing handed in — `isMissing`,
 * built on the same `handedIn` rule that fills the student's own overdue list, so the two screens
 * name one fact. The amber dot has no status behind it, because it is not a status — `bucket` is a
 * triage question, and "Waiting on you" is the phrase the cell itself already uses. The last
 * entry is the one that carries a score *and* a dot, which is the state below.
 */
function CellLegend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
      <LegendItem
        mark={<CellMark kind="notStarted" />}
        label={SUBMISSION_STATUS_META.NOT_STARTED.label}
        description="never accepted"
      />
      <LegendItem
        mark={<CellMark kind="accepted" />}
        label={SUBMISSION_STATUS_META.ACCEPTED.label}
        description="accepted, not yet submitted"
      />
      <LegendItem
        mark={<CellMark kind="waiting" />}
        label="Waiting on you"
        description="submitted (or resubmitted), not yet graded"
      />
      <LegendItem
        mark={<CellMark kind="missing" />}
        label="Missing"
        description="past the due date, nothing handed in"
      />
      {/*
        The one entry that is not a state the cell is *in*. It sits beside a score or beside any of
        the three marks above, which is the thing the legend most needs to say about it — a reader
        who has taken the marks for a scale would otherwise expect it to replace them.
      */}
      <LegendItem
        mark={<LateMark />}
        label="Handed in late"
        description="first submitted after the due date"
      />
    </ul>
  );
}

function LegendItem({
  mark,
  label,
  description,
}: {
  mark: React.ReactNode;
  label: string;
  description: string;
}) {
  return (
    <li className="flex items-center gap-1.5">
      {/* A fixed width so the marks line up, since a score and a dot are different sizes. */}
      <span className="flex shrink-0 items-center justify-center">{mark}</span>
      <span className="font-medium text-foreground">{label}</span>
      {/*
        The description beside the label rather than in a tooltip. They are one clause each, and a
        legend that has to be hovered to be read is a legend nobody reads — which is the whole
        failure it exists to prevent.
      */}
      <span>— {description}</span>
    </li>
  );
}

/**
 * One student against one assignment: a score, or the mark that says why there is not one.
 *
 * **A scored cell that is back in triage shows its score and an amber dot together.** This is the
 * state a grid of scores could not previously express: a student who was graded and then handed in
 * improved work read exactly like a student who was graded and stopped — and the first is the one
 * an instructor most needs to catch. The score stays because the last grade is still the standing
 * one; the dot is the same amber as every other "waiting on you" mark, because it is the same
 * fact, and it is drawn from the same `bucket` the column beside it counts.
 */
function ScoreCell({
  courseId,
  assignmentId,
  cell,
  pending,
  missing,
  late,
}: {
  courseId: string;
  assignmentId: string;
  cell: Cell | undefined;
  pending: Pending;
  /** Past the due date with nothing handed in — `isMissing`, precomputed where the column is. */
  missing: boolean;
  /**
   * Handed in after the deadline and not by one agreed instead — `lateness`, precomputed where the
   * column is, for the same reason `missing` is: both need the assignment, and the cell is not it.
   */
  late: boolean;
}) {
  if (!cell) {
    /*
      No submission row at all, which is the same fact as `NOT_STARTED` and drawn the same way.
      An empty ring rather than an em dash: the dash was a typographic mark for "no value"
      sitting among two interface dots, and it read as a different kind of thing rather than as
      the first step of the same scale. The ring is red once the deadline has passed, because
      "not taken up, due next week" and "not taken up, due last month" are the two facts this
      grid most needs to keep apart.
    */
    return (
      <TableCell className="text-center">
        <span className="flex items-center justify-center">
          <CellMark
            kind={missing ? "missing" : "notStarted"}
            label={missing ? "Missing" : SUBMISSION_STATUS_META.NOT_STARTED.label}
          />
        </span>
      </TableCell>
    );
  }

  const graded = cell.finalScore != null;

  /*
    **Any cell that is in a triage bucket carries the amber dot, scored or not.** The bucket is
    the same fact the "Waiting on you" column counts, so drawing the dot on exactly the bucketed
    cells is what makes the column equal the dots in its row rather than a number a reader has to
    take on trust. It also covers the resubmission case without naming it: work that was graded
    and handed in again is back in triage, which is precisely when the dot should return.

    Suppressed in the removed students' table for the reason that column is: nobody is going to
    grade that work, so a mark claiming it is waiting would name a task that cannot be cleared.
  */
  const waiting = cell.bucket != null && pending === "waiting";

  return (
    <TableCell className="p-0 text-center">
      <Link
        href={gradingQueueHref(courseId, assignmentId, cell.id)}
        className="flex h-11 items-center justify-center gap-1 px-3 transition-colors hover:bg-muted/60"
      >
        {graded ? (
          <>
            {/*
              **Green means complete, not "high".** The colour used to turn at 90%, which is a
              number this application decides nothing else by — so an assignment whose threshold
              is 75% could be comfortably passed and still read as plain black, while the row's
              own verdict beside it said complete. `isComplete` is the assignment's own threshold
              applied by `approveDraft`, so the cell now agrees with the verdict, the student's
              progress bar, and every other place completion is claimed.

              Null is neither: a score with no completion decision recorded is uncoloured rather
              than guessed at.
            */}
            <span
              className={cn(
                "text-sm font-medium tabular-nums",
                cell.isComplete === false
                  ? "text-destructive"
                  : cell.isComplete === true
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-foreground",
              )}
            >
              {scoreLabel(cell.finalScore, cell.finalScorePossible)}
            </span>
            {waiting && <CellMark kind="waiting" label="Waiting on you" />}
          </>
        ) : pending === "not-graded" && !missing ? (
          // In words rather than as a dot. A dot needs a legend, and the one thing worth
          // knowing about a removed student's ungraded work is exactly that: it was never graded.
          // A missing cell falls through to the mark instead — work never handed in was not
          // "never graded", and the ring is what keeps the Missing column equal to its row.
          <span className="text-xs text-muted-foreground">Not graded</span>
        ) : (
          /*
            Accepted or submitted but not graded. A mark rather than a number, because there is
            no number yet — and the same mark the legend draws, from `CELL_MARK`, so the two
            cannot come to disagree. An accepted cell past its deadline is missing — `handedIn`
            counts `ACCEPTED` as not handed in — so the ring is red there too, and the Missing
            column stays equal to the marks in its row. A bucketed cell cannot be missing, since
            triage holds only work that was handed in.

            The label goes through `SUBMISSION_STATUS_META` rather than the raw column, which put
            `NOT_STARTED` in a tooltip. The legend names these states in the instructor's
            vocabulary, and a cell answering in database values would not match the words a
            reader had just been given.
          */
          <CellMark
            kind={cell.bucket ? "waiting" : missing ? "missing" : "accepted"}
            label={
              cell.bucket
                ? "Waiting on you"
                : missing
                  ? "Missing"
                  : SUBMISSION_STATUS_META[cell.status].label
            }
          />
        )}

        {/*
          After whatever the cell already says, in every one of the three branches above: a late
          hand-in can be graded, ungraded, or a removed student's work that nobody will mark, and
          it is equally true in all three. Work handed in by a deadline agreed with the fellow is
          not marked, and nor is work nobody has handed in — neither is a missed deadline.
        */}
        {late && <LateMark />}
      </Link>
    </TableCell>
  );
}
