"use client";

import Link from "next/link";
import * as React from "react";

import { CsvDownload, tableCsv } from "@/components/csv-download";
import {
  ariaSort,
  compareValues,
  ExpandButton,
  readingOf,
  SortButton,
  STANDING_FILL,
  StandingCell,
  standingSummary,
  type Sort,
} from "@/components/instructor/program-skills";
import { points, scoreColumn } from "@/components/instructor/section-scores";
import { SummaryRows, type SummaryColumn } from "@/components/instructor/summary-rows";
import { Button } from "@/components/ui/button";
import { ExpandableFrame } from "@/components/ui/expandable-frame";
import {
  stickyColumn,
  stickyColumnLines,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { classSpread, standingOf } from "@/lib/class-spread";
import { slugifyCourse } from "@/lib/courses/course-slug";
import { fellowsHref, fellowsSkillHref, programStudentSkillHref, studentHref } from "@/lib/links";
import { displayNameOf } from "@/lib/people";
import { formatSchoolDay, schoolDayOf } from "@/lib/school-time";
import { WRITING_SKILL } from "@/lib/skills";
import { formatPercent } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

type Data = NonNullable<RouterOutputs["programs"]["skillBreakdown"]>;
type Assignment = Data["assignments"][number];
type Section = Assignment["sections"][number];
type Fellow = Data["fellows"][number];

/** A column of figures: a closed assignment's points toward the skill, or one open section's. */
type Column =
  | { kind: "assignment"; key: string; assignment: Assignment; possible: number }
  | {
      kind: "section";
      key: string;
      assignment: Assignment;
      section: Section;
      possible: number;
      /** The first section of its assignment, which draws the line that starts the group. */
      first: boolean;
    };

/** What one fellow has in one column. */
type Value =
  | { kind: "score"; value: number; submissionId: string | null }
  | { kind: "missing" }
  | { kind: "waiting"; submissionId: string | null }
  | { kind: "extended" }
  | { kind: "none" };

/**
 * One skill or sub-skill across the roster: a row per fellow, their Total for the skill, and a
 * column per assignment whose sections count toward it.
 *
 * **Assignments first, sections on request.** Python Programming rests on two dozen sections, and
 * a column for each reads as nothing, so each assignment starts as one column holding the points
 * its sections gave the skill. Its chevron opens it into a column per section beneath its heading,
 * as a group opens on the Skills grid, so the assignment's name is written once above them. The
 * lowest and highest section averages are named above the table whichever assignments are open.
 *
 * **No heading line wraps.** An assignment's heading is three lines — its due date, its title,
 * its section count and points — and a section's is its label, its points and its sub-skill.
 * A long title widens its column and the table scrolls sideways under the frozen names, which
 * reads better than a heading six lines tall.
 *
 * **The Total is the grid's cell.** The figure, the bar, the color and the hover text are drawn
 * by the Skills grid's own `StandingCell` in its Percent view, from the same figures and the same
 * class spread, so a fellow reads the same here and on the grid.
 *
 * **Each cell says what is behind it.** A score opens the fellow's report on that assignment;
 * Grade pending opens the work handed in; Missing and Extended have no report to open. A dash is
 * work with nothing to show yet, such as a section the round left unscored.
 */
export function SkillBreakdown({
  programId,
  data,
  cohortName,
  cohortParam,
}: {
  programId: string;
  data: Data;
  cohortName: Map<string, string>;
  /** The `?cohort=` value as it stands in the address, carried onto the links back. */
  cohortParam: string | undefined;
}) {
  const { skill, assignments, fellows } = data;
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set());
  const [sort, setSort] = React.useState<Sort | null>(null);
  const tableRef = React.useRef<HTMLTableElement>(null);
  const query = cohortParam ? `?cohort=${encodeURIComponent(cohortParam)}` : "";
  const subSkillName = new Map(skill.subSkills.map((sub) => [sub.id, sub.name]));

  const columns: Column[] = assignments.flatMap((assignment): Column[] => {
    if (!open.has(assignment.id)) {
      return [
        {
          kind: "assignment",
          key: assignment.id,
          assignment,
          possible: sum(assignment.sections.map((section) => section.possible)),
        },
      ];
    }
    return assignment.sections.map((section, index) => ({
      kind: "section",
      key: `${assignment.id}:${section.key}`,
      assignment,
      section,
      possible: section.possible,
      first: index === 0,
    }));
  });
  const depth = assignments.some((assignment) => open.has(assignment.id)) ? 2 : 1;

  // The Total column, read and compared as the grid's Percent view reads it.
  const readings = new Map(
    fellows.map((fellow) => [
      fellow.enrollmentId,
      readingOf("share", fellow.figure, fellow.outstanding ?? undefined),
    ]),
  );
  const compared = fellows.flatMap((fellow) => {
    const reading = readings.get(fellow.enrollmentId)!;
    return reading.value !== null && reading.excluded === null ? [reading.value] : [];
  });
  const spread = classSpread(compared);

  const sortValue = (fellow: Fellow, key: string): number | null => {
    if (key === "total") return readings.get(fellow.enrollmentId)!.value;
    const column = columns.find((candidate) => candidate.key === key);
    if (!column) return null;
    const value = valueOf(fellow, column);
    return value.kind === "score" ? value.value : null;
  };
  const sorted = [...fellows].sort((a, b) => {
    const byName = nameOf(a).localeCompare(nameOf(b));
    if (sort === null) return byName;
    if (sort.key === "name") return sort.direction === "asc" ? byName : -byName;
    return compareValues(sortValue(a, sort.key), sortValue(b, sort.key), sort.direction) || byName;
  });

  function toggle(assignmentId: string) {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(assignmentId)) next.delete(assignmentId);
      else next.add(assignmentId);
      return next;
    });
  }

  const sectionCount = sum(assignments.map((assignment) => assignment.sections.length));
  const extremes = sectionExtremes(assignments, fellows);
  const counts = { missing: 0, waiting: 0, extended: 0 };
  for (const fellow of fellows) {
    for (const cell of Object.values(fellow.cells)) {
      if (cell.state !== "graded") counts[cell.state] += 1;
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <nav aria-label="Where this skill sits" className="text-xs text-muted-foreground">
          <Link href={`${fellowsHref(programId, "skills")}${query}`} className="hover:underline">
            Skills
          </Link>
          <span aria-hidden="true"> › </span>
          {skill.groupName}
          {skill.parent && (
            <>
              <span aria-hidden="true"> › </span>
              <Link
                href={`${fellowsSkillHref(programId, skill.parent.id)}${query}`}
                className="hover:underline"
              >
                {skill.parent.name}
              </Link>
            </>
          )}
        </nav>
        <h2 className="text-lg font-semibold">{skill.name}</h2>
        {skill.definition !== "" && (
          <p className="max-w-3xl text-sm text-muted-foreground">{skill.definition}</p>
        )}
      </div>

      {/* An empty roster first: with nobody to read, no assignment has anything to show. */}
      {fellows.length === 0 ? (
        <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
          Nobody to read yet.
        </p>
      ) : assignments.length === 0 ? (
        <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
          No section tagged with this skill has been graded, handed in or missed yet.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2 text-sm">
            <p>
              <span className="text-muted-foreground">Sections: </span>
              <span className="font-medium">
                {sectionCount} in {assignments.length}{" "}
                {assignments.length === 1 ? "assignment" : "assignments"}
              </span>
              , oldest first
            </p>
            {extremes === null ? (
              <p className="text-muted-foreground">No section has a score yet.</p>
            ) : "only" in extremes ? (
              <p>
                <span className="text-muted-foreground">Average: </span>
                <span className="font-medium">{extremes.only.label}</span>, {extremes.only.text}
              </p>
            ) : (
              <>
                <p>
                  <span className="text-muted-foreground">Lowest average: </span>
                  <span className="font-medium">{extremes.lowest.label}</span>,{" "}
                  {extremes.lowest.text}
                </p>
                <p>
                  <span className="text-muted-foreground">Highest average: </span>
                  <span className="font-medium">{extremes.highest.label}</span>,{" "}
                  {extremes.highest.text}
                </p>
              </>
            )}
            <p className="text-xs text-muted-foreground">
              {counts.missing} missing, {counts.waiting} waiting for a grade and {counts.extended}{" "}
              under an extension, counted by fellow and assignment. Each assignment shows the points
              its sections gave this skill; its chevron opens it into its sections.
            </p>
          </div>

          <ExpandableFrame
            title={skill.name}
            fit
            actions={
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setOpen(new Set(assignments.map((a) => a.id)))}
                >
                  Open all
                </Button>
                <Button variant="outline" size="sm" onClick={() => setOpen(new Set())}>
                  Close all
                </Button>
                <CsvDownload
                  csv={() => tableCsv(tableRef.current!)}
                  filename={`skill-${slugifyCourse(skill.name)}`}
                />
              </>
            }
          >
            <div className="w-fit max-w-full overflow-hidden rounded-lg border border-border">
              <Table ref={tableRef}>
                <TableHeader>
                  {/*
                    Two rows once an assignment is open: its heading across its sections, and the
                    sections beneath. A closed assignment, the names and the Total run down both.
                  */}
                  <TableRow>
                    <TableHead
                      rowSpan={depth}
                      className={cn(stickyColumn, "align-bottom")}
                      aria-sort={ariaSort(sort, "name")}
                      data-csv="Fellow"
                    >
                      <SortButton
                        label={`Fellow (${fellows.length})`}
                        sortLabel="Fellow"
                        sortKey="name"
                        sort={sort}
                        onSort={setSort}
                      />
                    </TableHead>
                    <TableHead
                      rowSpan={depth}
                      className="h-auto py-1.5 align-bottom text-xs font-normal"
                      aria-sort={ariaSort(sort, "total")}
                      data-csv="Total"
                    >
                      <SortButton label="Total" sortKey="total" sort={sort} onSort={setSort} />
                    </TableHead>
                    {assignments.map((assignment) =>
                      open.has(assignment.id) ? (
                        <TableHead
                          key={assignment.id}
                          colSpan={assignment.sections.length}
                          className="h-auto border-l border-border bg-muted/40 py-1.5 align-bottom text-xs font-normal"
                          data-csv={assignment.title}
                        >
                          <AssignmentLines
                            assignment={assignment}
                            open
                            onToggle={() => toggle(assignment.id)}
                          />
                        </TableHead>
                      ) : (
                        <TableHead
                          key={assignment.id}
                          rowSpan={depth}
                          className="h-auto py-1.5 align-bottom text-xs font-normal"
                          aria-sort={ariaSort(sort, assignment.id)}
                          data-csv={assignment.title}
                        >
                          <AssignmentLines
                            assignment={assignment}
                            open={false}
                            onToggle={() => toggle(assignment.id)}
                            sort={{ sort, onSort: setSort }}
                          />
                        </TableHead>
                      ),
                    )}
                  </TableRow>
                  {depth === 2 && (
                    <TableRow>
                      {columns.flatMap((column) =>
                        column.kind === "section"
                          ? [
                              <TableHead
                                key={column.key}
                                className={cn(
                                  "h-auto bg-muted/40 py-1.5 align-bottom text-xs font-normal",
                                  column.first && "border-l border-border",
                                )}
                                aria-sort={ariaSort(sort, column.key)}
                                data-csv={column.section.label}
                              >
                                <div className="flex flex-col items-end">
                                  <div className={capped} title={column.section.label}>
                                    <SortButton
                                      label={column.section.label}
                                      sortKey={column.key}
                                      sort={sort}
                                      onSort={setSort}
                                    />
                                  </div>
                                  <span className="text-muted-foreground">
                                    {pointsText(column.possible)}
                                  </span>
                                  <span className={cn(capped, "text-muted-foreground")}>
                                    {column.section.subSkillIds.length > 0
                                      ? `› ${column.section.subSkillIds
                                          .map((id) => subSkillName.get(id) ?? "")
                                          .join(", ")}`
                                      : "\u00a0"}
                                  </span>
                                </div>
                              </TableHead>,
                            ]
                          : [],
                      )}
                    </TableRow>
                  )}
                </TableHeader>
                <TableBody>
                  <SummaryRows
                    rows={["average", "distribution"]}
                    emptyText="Nobody has a score here yet."
                    columns={[
                      totalColumn(compared, spread),
                      ...columns.map((column) => ({
                        ...scoreColumn(
                          column.key,
                          fellows.flatMap((fellow) => {
                            const value = valueOf(fellow, column);
                            return value.kind === "score" ? [value.value] : [];
                          }),
                          column.possible,
                        ),
                        className: cn("text-right", columnTone(column)),
                      })),
                    ]}
                  />
                  {sorted.map((fellow) => {
                    const name = nameOf(fellow);
                    return (
                      <TableRow key={fellow.enrollmentId}>
                        <TableCell className={stickyColumn} data-csv={name}>
                          <div className={cn(stickyColumnLines, "max-w-40")}>
                            <Link
                              href={programStudentSkillHref(programId, fellow.student.id, skill.id)}
                              className="font-medium hover:underline"
                            >
                              {name}
                            </Link>
                            <span className="text-xs text-muted-foreground">
                              {fellow.cohortId === null
                                ? "No cohort"
                                : (cohortName.get(fellow.cohortId) ?? "Unknown cohort")}
                            </span>
                          </div>
                        </TableCell>
                        <StandingCell
                          className=""
                          view="share"
                          figure={fellow.figure}
                          outstanding={fellow.outstanding ?? undefined}
                          reading={readings.get(fellow.enrollmentId)!}
                          scale={1}
                          spread={spread}
                          detailFlags={skill.canonicalId === WRITING_SKILL}
                        />
                        {columns.map((column) => (
                          <ValueCell
                            key={column.key}
                            className={columnTone(column)}
                            value={valueOf(fellow, column)}
                            courseId={column.assignment.courseId}
                            studentId={fellow.student.id}
                          />
                        ))}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </ExpandableFrame>
        </>
      )}
    </div>
  );
}

/**
 * An assignment's heading: its due date, its title, and its section count and points, one line
 * each and none wrapping. The chevron opens or closes its sections; a closed assignment's title
 * also sorts the roster by its column. The button is the Skills grid's, so opening an assignment
 * here looks and reads like opening a group there.
 */
function AssignmentLines({
  assignment,
  open,
  onToggle,
  sort,
}: {
  assignment: Assignment;
  open: boolean;
  onToggle: () => void;
  sort?: { sort: Sort | null; onSort: (sort: Sort | null) => void };
}) {
  const possible = sum(assignment.sections.map((section) => section.possible));
  const count = assignment.sections.length;
  return (
    <div className={cn("flex flex-col", open ? "items-start" : "items-end")}>
      <span className="text-muted-foreground">
        Due {formatSchoolDay(schoolDayOf(assignment.dueAt))}
      </span>
      <span className="flex items-center gap-1">
        <ExpandButton
          open={open}
          what={`the sections of ${assignment.title}`}
          onToggle={onToggle}
        />
        <div className={capped} title={assignment.title}>
          {sort ? (
            <SortButton
              label={assignment.title}
              sortKey={assignment.id}
              sort={sort.sort}
              onSort={sort.onSort}
            />
          ) : (
            <span className="font-medium text-foreground">{assignment.title}</span>
          )}
        </div>
      </span>
      <span className="text-muted-foreground">
        {count} {count === 1 ? "section" : "sections"} · {pointsText(possible)}
      </span>
    </div>
  );
}

/**
 * One fellow's work in one column. A score links to their report on the assignment, Grade pending
 * to the work they handed in; Missing and Extended have nothing to open.
 */
function ValueCell({
  className,
  value,
  courseId,
  studentId,
}: {
  className: string;
  value: Value;
  courseId: string;
  studentId: string;
}) {
  const base = cn("text-right tabular-nums", className);
  switch (value.kind) {
    case "score":
      return (
        <TableCell className={base} data-csv={points(value.value)}>
          {value.submissionId ? (
            <Link
              href={studentHref(courseId, studentId, value.submissionId, "report")}
              className="hover:underline"
            >
              {points(value.value)}
            </Link>
          ) : (
            points(value.value)
          )}
        </TableCell>
      );
    case "missing":
      return (
        <TableCell className={base} data-csv="Missing">
          <span className="text-xs font-medium text-red-700 dark:text-red-400">Missing</span>
        </TableCell>
      );
    case "waiting":
      return (
        <TableCell className={base} data-csv="Grade pending">
          {value.submissionId ? (
            <Link
              href={studentHref(courseId, studentId, value.submissionId)}
              className="text-xs text-muted-foreground hover:underline"
            >
              Grade pending
            </Link>
          ) : (
            <span className="text-xs text-muted-foreground">Grade pending</span>
          )}
        </TableCell>
      );
    case "extended":
      return (
        <TableCell className={base} data-csv="Extended">
          <span className="text-xs text-muted-foreground">Extended</span>
        </TableCell>
      );
    default:
      return (
        <TableCell className={base} data-csv="—">
          <span className="text-muted-foreground">—</span>
        </TableCell>
      );
  }
}

/**
 * A title or label that would widen its column past 12rem scrolls sideways inside its heading
 * instead, with the whole of it on hover, so one long repository name does not push the rest of
 * the table off the screen. `no-scrollbar` because the bar is drawn across the title itself.
 */
const capped = "no-scrollbar max-w-48 overflow-x-auto whitespace-nowrap";

/** What a fellow has in a column: a closed assignment adds up its sections' scores. */
function valueOf(fellow: Fellow, column: Column): Value {
  const cell = fellow.cells[column.assignment.id];
  if (!cell) return { kind: "none" };
  if (cell.state === "missing") return { kind: "missing" };
  if (cell.state === "extended") return { kind: "extended" };
  if (cell.state === "waiting") return { kind: "waiting", submissionId: cell.submissionId };
  if (column.kind === "section") {
    const score = cell.scores[column.section.key];
    return typeof score === "number"
      ? { kind: "score", value: score, submissionId: cell.submissionId }
      : { kind: "none" };
  }
  const scored = column.assignment.sections
    .map((section) => cell.scores[section.key])
    .filter((score): score is number => typeof score === "number");
  if (scored.length === 0) return { kind: "none" };
  return { kind: "score", value: sum(scored), submissionId: cell.submissionId };
}

/** An open assignment's columns are shaded, and its first draws the line that starts it. */
function columnTone(column: Column): string {
  if (column.kind === "assignment") return "";
  return cn("bg-muted/30", column.first && "border-l border-border");
}

/** The Total column as the Average and Distribution rows read it, colored by class standing. */
function totalColumn(compared: readonly number[], spread: ReturnType<typeof classSpread>) {
  return {
    key: "total",
    dots: compared.map((value) => ({
      value,
      fill: STANDING_FILL[(spread && standingOf(value, spread)?.standing) || "none"],
    })),
    range: [0, 1],
    format: (value: number) => formatPercent(value),
    csv: (value: number) => formatPercent(value),
    describe: (dots) => standingSummary(dots, spread),
    spread,
  } satisfies SummaryColumn;
}

/**
 * The section with the lowest and the highest average share of its points, across every
 * assignment whether open or not; the one section's average where only one has scores; or null
 * with none scored.
 */
function sectionExtremes(
  assignments: readonly Assignment[],
  fellows: readonly Fellow[],
): { lowest: Extreme; highest: Extreme } | { only: Extreme } | null {
  const read: (Extreme & { share: number })[] = [];
  for (const assignment of assignments) {
    for (const section of assignment.sections) {
      if (section.possible <= 0) continue;
      const scores = fellows.flatMap((fellow) => {
        const cell = fellow.cells[assignment.id];
        const score = cell?.state === "graded" ? cell.scores[section.key] : undefined;
        return typeof score === "number" ? [score] : [];
      });
      if (scores.length === 0) continue;
      const average = sum(scores) / scores.length;
      read.push({
        label: `${assignment.title} › ${section.label}`,
        text: `${points(average)} of ${points(section.possible)} (${formatPercent(
          average / section.possible,
        )})`,
        share: average / section.possible,
      });
    }
  }
  if (read.length === 0) return null;
  if (read.length === 1) return { only: read[0]! };
  const lowest = read.reduce((a, b) => (b.share < a.share ? b : a));
  const highest = read.reduce((a, b) => (b.share > a.share ? b : a));
  return { lowest, highest };
}

type Extreme = { label: string; text: string };

function nameOf(fellow: Fellow): string {
  return displayNameOf(fellow.student, "Unnamed");
}

function pointsText(value: number): string {
  return `${points(value)} ${value === 1 ? "point" : "points"}`;
}

function sum(values: readonly number[]): number {
  return Math.round(values.reduce((total, value) => total + value, 0) * 100) / 100;
}
