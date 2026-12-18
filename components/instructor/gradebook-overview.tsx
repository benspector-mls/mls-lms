"use client";

import Link from "next/link";
import * as React from "react";

import { SortableHead, VerdictMark } from "@/components/instructor/gradebook-grid";
import { SortMenu, useHeaderSort } from "@/components/sort-menu";
import { TestStudentBadge } from "@/components/test-student-badge";
import { ExpandableFrame } from "@/components/ui/expandable-frame";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
  stickyColumn,
  stickyColumnContent,
} from "@/components/ui/table";
import { CATEGORY_META, UNIT_CATEGORIES, type CourseUnitCategory } from "@/lib/course-units";
import { GCF_TARGET, PROCTORED_SCALE, targetLabel } from "@/lib/gcf";
import {
  allUnits,
  countedUnits,
  courseVerdictByStudent,
  unitCompletionByStudent,
  workOf,
  type GroupedCourse,
  type UnitVerdict,
} from "@/lib/gradebook/categories";
import { studentLabel } from "@/lib/gradebook/filters";
import {
  awaitingByStudent,
  completionByStudent,
  completionLabel,
  lateByStudent,
  missingByStudent,
  type Completion,
} from "@/lib/gradebook/summary";
import { studentHref } from "@/lib/links";
import {
  offeredLevels,
  sortRows,
  type SortLevel,
  type SortOption,
  type SortValue,
} from "@/lib/table-sort";
import type { RouterOutputs } from "@/trpc/types";
import { cn } from "@/lib/utils";

type Gradebook = RouterOutputs["courses"]["gradebook"];
type Gcf = RouterOutputs["gcf"]["forCourse"];
type Assignment = Gradebook["assignments"][number];
type Cell = Gradebook["cells"][number];
type Student = Gradebook["activeEnrollments"][number]["student"];

/**
 * One row per student: how many units of each category they have finished, their course-wide
 * figures, and whether the course itself is finished.
 *
 * **The point of the tab**: the figures side by side, so "strong on modules and behind on
 * projects" is one glance rather than three. Every figure is the same one its own tab shows,
 * computed from the same functions over the same cells, so the tabs cannot disagree.
 *
 * **Two scales, deliberately, and the headings say which is which.** The three per-category
 * columns count *units* — an assignment is complete when it is marked so, a unit when all its
 * published assignments are, a course when all its units are — which is the reading the Course
 * roll-up beside them is built on. The three course-wide columns count *assignments and
 * hand-ins* across every category: completed assignments, handed in late, and missing are the
 * per-tab summary figures summed over the whole course, and the CSV export has always carried
 * exactly these totals under exactly these words.
 *
 * **Sortable, with no search box.** The Overview answers "who, across everything" — sorting any
 * column is that question ordered; filtering it is the grids' job, where the work being filtered
 * is on screen. Which is also why this is a client component where the rest of the gradebook
 * frame stays on the server: the sort, chosen by pressing a header or in the Sort panel, is the only
 * state here, and the removed students' table follows the same sort as the table above it.
 */
export function Overview({
  courseId,
  grouped,
  active,
  removed,
  cells,
  removedCells,
  gcf,
  now,
}: {
  courseId: string;
  grouped: GroupedCourse<Assignment>;
  active: Student[];
  removed: Student[];
  cells: Cell[];
  removedCells: Cell[];
  gcf: Gcf | null;
  /** The page's one clock, serialized across the boundary — what "missing" is measured at. */
  now: string;
}) {
  const [sort, setSort] = React.useState<SortLevel[]>(DEFAULT_SORT);

  /*
    The columns the Sort panel offers, in the table's order. A number opens highest first, because
    the question behind sorting by "missing" is who has the most.
  */
  const sortOptions: SortOption[] = [
    { key: "name", label: "Student", kind: "text", opens: "asc" },
    ...UNIT_CATEGORIES.map((category): SortOption => ({
      key: categoryKey(category),
      label: `Completed ${CATEGORY_META[category].pluralNoun}`,
      kind: "number",
      opens: "desc",
    })),
    { key: "completed", label: "Completed assignments", kind: "number", opens: "desc" },
    { key: "late", label: "Handed in late", kind: "number", opens: "desc" },
    { key: "missing", label: "Missing", kind: "number", opens: "desc" },
    { key: "waiting", label: "Waiting on you", kind: "number", opens: "desc" },
    { key: "course", label: "Course", kind: "number", opens: "desc" },
    ...(gcf !== null
      ? [{ key: "gcf", label: "Best GCF", kind: "number", opens: "desc" } satisfies SortOption]
      : []),
  ];
  const appliedSort = offeredLevels(sort, sortOptions);
  const { press: sortBy, confirmation: sortConfirmation } = useHeaderSort({
    options: sortOptions,
    levels: appliedSort,
    onChange: setSort,
  });

  return (
    <div className="flex flex-col gap-6">
      {sortConfirmation}
      {active.length > 0 && (
        <ExpandableFrame
          title="Gradebook · Overview"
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
          <OverviewTable
            courseId={courseId}
            grouped={grouped}
            students={active}
            cells={cells}
            countWaiting
            gcf={gcf}
            now={now}
            sort={appliedSort}
            onSort={sortBy}
          />
        </ExpandableFrame>
      )}

      {removed.length > 0 && (
        <section className="flex flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <h3 className="text-sm font-medium">Removed students</h3>
            <p className="text-xs text-muted-foreground">
              Not counted in any figure above.
            </p>
          </div>
          <OverviewTable
            courseId={courseId}
            grouped={grouped}
            students={removed}
            cells={removedCells}
            countWaiting={false}
            gcf={gcf}
            now={now}
            sort={appliedSort}
            onSort={sortBy}
          />
        </section>
      )}
    </div>
  );
}

/**
 * Sorting by the course column ranks the verdicts, further along first. "Pending" ranks lowest
 * rather than null: a fellow who has not finished is an answer, where a fellow with no GCF
 * sitting is the absence of one.
 */
const VERDICT_RANK: Record<UnitVerdict, number> = { complete: 2, incomplete: 1, pending: 0 };

/** The table opens in name order, which is the roster's own order. */
const DEFAULT_SORT: SortLevel[] = [{ key: "name", direction: "asc" }];

/** The key of a category's completion column, for the sort. */
const categoryKey = (category: CourseUnitCategory) => `category:${category}`;

function OverviewTable({
  courseId,
  grouped,
  students,
  cells,
  countWaiting,
  gcf,
  now,
  sort,
  onSort,
}: {
  courseId: string;
  grouped: GroupedCourse<Assignment>;
  students: Student[];
  cells: Cell[];
  /** The cohort's GCF results, for the one column here that is not this course's own work. */
  gcf: Gcf | null;
  /**
   * Whether an ungraded submission counts as work outstanding.
   *
   * False for the removed students' table: their work is out of triage and out of the queue, so
   * nobody is going to grade it, and a count of it would claim a task that cannot be cleared.
   */
  countWaiting: boolean;
  now: string;
  sort: SortLevel[];
  /** A press on a column's header, by the column's key. */
  onSort: (key: string) => void;
}) {
  const byCategory: Record<CourseUnitCategory, Map<string, Completion>> = {
    MODULE: unitCompletionByStudent(cells, grouped.MODULE),
    PROJECT: unitCompletionByStudent(cells, grouped.PROJECT),
    ASSESSMENT: unitCompletionByStudent(cells, grouped.ASSESSMENT),
  };

  /*
    **Units that hold released work, not every unit of the category.** A project whose deliverables
    are all still drafts cannot be finished by anybody, so counting it turns "2 of 2 projects" into
    "2 of 3" for a whole cohort the moment an instructor starts writing the next one — a figure that
    falls the day work is *authored* rather than the day anything changes about the fellow.

    `unitHasVerdict` rather than a count written here, because it is the rule the numerator beside
    this already uses: `unitCompletionByStudent` measures against the units that have a verdict, and
    the two halves of one fraction reading different sets of units is how "3 of 2" appears. It is
    also what the course roll-up counts, so the three figures in a row agree.
  */
  const possible: Record<CourseUnitCategory, number> = {
    MODULE: countedUnits(grouped.MODULE),
    PROJECT: countedUnits(grouped.PROJECT),
    ASSESSMENT: countedUnits(grouped.ASSESSMENT),
  };

  /*
    The course-wide three, over every assignment of every category. The gradebook payload holds
    released work only, so there is no draft to filter out of the denominator here — and the cells
    are already course-wide, so no `cellsFor` narrowing either. `lateByStudent` and
    `missingByStudent` are the CSV's own calls; the file and this table show one set of totals.
  */
  const at = new Date(now);
  const work = workOf(allUnits(grouped));
  const completedAssignments = completionByStudent(cells, work.length);
  const late = lateByStudent(cells, work);
  const missing = missingByStudent(
    students.map((student) => student.id),
    work,
    cells,
    at,
  );

  /*
    The one figure that exists nowhere else in the application: whether a student has finished the
    course. Computed over every unit of every category, from the same cells the columns beside it
    read, so the roll-up and its parts cannot disagree.
  */
  const courseVerdicts = courseVerdictByStudent(
    cells,
    allUnits(grouped),
    students.map((student) => student.id),
  );

  const awaiting = countWaiting ? awaitingByStudent(cells) : null;

  /*
    The one figure here that is not about this course's own work: a fellow's best proctored GCF.
    Best rather than latest, and the same reading the GCF tab uses — a later, weaker sitting does
    not take away a score somebody has already achieved.
  */
  const proctoredBest = new Map<string, number>();
  for (const attempt of gcf?.attempts ?? []) {
    if (attempt.kind !== "PROCTORED") continue;
    const current = proctoredBest.get(attempt.studentId);
    if (current === undefined || attempt.score > current) {
      proctoredBest.set(attempt.studentId, attempt.score);
    }
  }

  const valueOf: Record<string, (student: Student) => SortValue> = {
    name: (student) => studentLabel(student),
    completed: (student) => completedAssignments.get(student.id)?.complete ?? 0,
    waiting: (student) => awaiting?.get(student.id) ?? 0,
    late: (student) => late.get(student.id) ?? 0,
    missing: (student) => missing.get(student.id) ?? 0,
    course: (student) => VERDICT_RANK[courseVerdicts.get(student.id) ?? "pending"],
    gcf: (student) => proctoredBest.get(student.id) ?? null,
  };
  for (const category of UNIT_CATEGORIES) {
    valueOf[categoryKey(category)] = (student) =>
      byCategory[category].get(student.id)?.complete ?? 0;
  }
  const sorted = sortRows(students, sort, valueOf, (a, b) =>
    studentLabel(a).localeCompare(studentLabel(b)),
  );

  const heading = (top: string, bottom: string) => (
    <span className="block max-w-28 text-xs leading-tight">
      {top}
      <br />
      {bottom}
    </span>
  );

  /*
    The border's `overflow-hidden` is not a scroller: the container inside `Table` scrolls both
    axes now, and this div's overflow only clips the opaque sticky cells to the rounded corner.
  */
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <SortableHead
              onSort={onSort}
              label="Student"
              sort={sort}
              columnKey="name"
              className={stickyColumn}
            />
            {UNIT_CATEGORIES.map((category) => (
              <SortableHead
                onSort={onSort}
                key={category}
                label={heading("Completed", CATEGORY_META[category].pluralNoun)}
                sort={sort}
                columnKey={categoryKey(category)}
                center
                className="text-center"
              />
            ))}
            <SortableHead
              onSort={onSort}
              label={heading("Completed", "assignments")}
              sort={sort}
              columnKey="completed"
              center
              className="text-center"
            />
            <SortableHead
              onSort={onSort}
              label={heading("Handed in", "late")}
              sort={sort}
              columnKey="late"
              center
              className="text-center"
            />
            <SortableHead
              onSort={onSort}
              label={<span className="block max-w-28 text-xs leading-tight">Missing</span>}
              sort={sort}
              columnKey="missing"
              center
              className="text-center"
            />
            <SortableHead
              onSort={onSort}
              label={heading("Waiting", "on you")}
              sort={sort}
              columnKey="waiting"
              center
              className="text-center"
            />
            <SortableHead
              onSort={onSort}
              label={<span className="block max-w-28 text-xs leading-tight">Course</span>}
              sort={sort}
              columnKey="course"
              center
              className="text-center"
            />
            {gcf !== null && (
              <SortableHead
                onSort={onSort}
                label={
                  /*
                    The scale and the target both said once in the heading, so the numbers beneath
                    are bare — the same convention the GCF tab uses, since a reader moving between
                    the two should not find one column of `512` and another of `512/600`.
                  */
                  <span className="block max-w-28 text-xs leading-tight">
                    Best GCF
                    <br />
                    <span className="font-normal opacity-70">
                      out of {PROCTORED_SCALE.max} · target {targetLabel("PROCTORED")}
                    </span>
                  </span>
                }
                sort={sort}
                columnKey="gcf"
                center
                className="text-center"
              />
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((student) => (
            <TableRow key={student.id}>
              <TableCell className={cn(stickyColumn, "font-medium")}>
                <div className={stickyColumnContent}>
                  {student.testStudentNumber !== null && <TestStudentBadge />}
                  <Link href={studentHref(courseId, student.id)} className="hover:underline">
                    {studentLabel(student)}
                  </Link>
                </div>
              </TableCell>

              {UNIT_CATEGORIES.map((category) => (
                <TableCell
                  key={category}
                  className="text-center text-sm font-medium tabular-nums text-muted-foreground"
                >
                  {completionLabel(byCategory[category].get(student.id), possible[category])}
                </TableCell>
              ))}

              <TableCell className="text-center text-sm font-medium tabular-nums text-muted-foreground">
                {completionLabel(completedAssignments.get(student.id), work.length)}
              </TableCell>

              {/*
                Late carries weight but no colour and missing is red, the grids' own reading. Zero
                is muted rather than hidden: "nothing late" is worth reading, and a blank cell says
                only that something failed to render.
              */}
              <TableCell
                className={cn(
                  "text-center text-sm tabular-nums",
                  late.get(student.id) ? "font-medium" : "text-muted-foreground",
                )}
              >
                {late.get(student.id) ?? 0}
              </TableCell>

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

              {/*
                Amber when there is anything, and the same amber as the dots it counts on the
                other tabs. Zero is muted rather than hidden, as above.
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

              <TableCell className="text-center">
                <VerdictMark verdict={courseVerdicts.get(student.id) ?? "pending"} />
              </TableCell>

              {gcf !== null && (
                <TableCell
                  className={cn(
                    "text-center text-sm font-medium tabular-nums",
                    (proctoredBest.get(student.id) ?? 0) >= GCF_TARGET.PROCTORED
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-muted-foreground",
                  )}
                >
                  {proctoredBest.get(student.id) ?? "—"}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
