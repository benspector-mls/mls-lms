"use client";

import { ArrowDown, ArrowUp, ChevronsLeft, ChevronsRight, ChevronsUpDown } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";

import { SkillRuleNote } from "@/components/instructor/skill-figure";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { CodeSpans } from "@/components/code-spans";
import { CsvDownload, tableCsv } from "@/components/csv-download";
import { ExpandableFrame } from "@/components/ui/expandable-frame";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
import {
  CLASS_SPREAD_RULE,
  classSpread,
  standingOf,
  type ClassSpread,
  type Standing,
} from "@/lib/class-spread";
import { programStudentHref } from "@/lib/links";
import { displayNameOf, initials } from "@/lib/people";
import { skillShare, WRITING_SKILL, type Outstanding, type SkillFigure } from "@/lib/skills";
import { formatPercent } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

type Data = RouterOutputs["programs"]["skills"];
type Fellow = Data["fellows"][number];
type Group = Data["groups"][number];

/** The width of the fellow column, of a group's column, and of a skill's column, in rem. */
const FELLOW_REM = 10;
const GROUP_REM = 10;
const SKILL_REM = 9;

/**
 * Fewer sections than this behind a fellow's figure and the figure is not compared with the
 * class, nor counted in the class's median and spread. One 3-point question scored 2 reads as 67%,
 * so a figure resting on one or two sections swings with a single answer, and a fellow who joined
 * late would be colored for it.
 */
const COMPARED_SECTIONS = 3;

/**
 * The share of the points due behind a cell that must be readable before the cell is compared
 * with the class: graded rather than missing in the share view, released rather than waiting for
 * grading in the points view. Three quarters, the default completion threshold, so a cell is gray
 * once a quarter of its work cannot be read.
 */
const READABLE_SHARE = 0.75;

/** The points view's floor on the spread, as a share of the column's most points due. */
const POINTS_FLOOR = 0.05;

/** Where the chosen view is kept in the address; the share view is no parameter at all. */
const VIEW_PARAM = "view";

/**
 * `share` reads how well a fellow did on the work that was graded, and is labelled **Percent**;
 * `points` reads how much of the skill they have shown, so missing work counts as nothing earned.
 */
type View = "share" | "points";

/**
 * The roster's skills grid: a row per fellow, a column per group of the program's taxonomy, each
 * cell that fellow's term figure for the group — its skills' figures added together.
 *
 * **Each cell is judged against the class, not a bar.** No program sets a bar for a skill, so the
 * only judgment available is where a fellow sits among the classmates on screen. Each cell's bar
 * is marked at the column's median, with the range one spread either side of it shaded behind,
 * and filled in the color of the fellow's standing: two or more spreads below the median, one to
 * two below, within one, or one or more above. The rule and its reasons are in
 * `lib/class-spread.ts`. The cohort picker narrows the roster, so the class a fellow is compared
 * with is the one on screen.
 *
 * **Two views of the same work.** **Percent**, the default, is points earned over points possible on
 * the graded sections: how well the fellow did on what they handed in. It says nothing about work
 * they skipped, so a fellow who skipped half and aced the rest reads high; the hover text gives
 * their missing work, and the cell is gray once a quarter of the points due are missing, or with
 * fewer than `COMPARED_SECTIONS` sections graded. **Points** is points earned, where missing work
 * earns nothing, so it reads completeness and quality together; its bar runs to the most points
 * due to any fellow in the column. Work handed in and waiting for grading is the school's delay
 * rather than the fellow's, and work inside an extension is not late, so in the points view a cell
 * is gray once a quarter of its points are either. A gray cell is left out of the median and the spread in either view. The view is kept
 * in the address, so a link can open either.
 *
 * **Groups across the top, and each opens into its skills.** A taxonomy has fifty skills, and a
 * grid that wide reads as nothing, so the grid starts with one column per group. The chevron on a
 * group's heading opens the group: its name moves to a row of its own across the top, and
 * beneath it sit a Total column and a column per skill. A skill that holds sub-skills opens the
 * same way, into a third row holding its Total and a column per sub-skill, so a reader three
 * columns into Python Programming's sub-skills still sees which skill and which group they are
 * in. Which groups and skills are open is held here and forgotten when the page is left.
 *
 * **Every column sorts.** A heading pressed once orders the roster by that column's figure in the
 * view shown,
 * lowest first; pressed again, highest first; pressed a third time, the roster returns to name
 * order. A fellow with nothing graded in that column sorts last either way, because a reader
 * sorting a column is reading its figures. The fellow column stays put while the others scroll
 * beneath it, as every grid here does, so a row of figures is never read without the name beside
 * it.
 *
 * **A Median row and a Distribution row sit above the fellows**, and stay there whatever the sort.
 * Each is read from the fellows compared in that column, leaving out gray cells and dashes. The
 * median is the mark on every bar beneath it, because one very low figure moves it least. The
 * Distribution row draws every compared fellow as a dot, so a reader sees the shape of the class
 * that a single figure hides: whether a low median is the whole class or a few fellows far below
 * the rest. See `DistributionCell`.
 * The Median row does not say how many fellows it is read from: beside a percentage the count read
 * as the number of fellows who scored it, so the roster's size is in the Fellow heading instead.
 *
 * **A cell is two lines: the figure and its bar.** The section count, missing and waiting work,
 * the other view's figure and, beside Technical Writing, the proofreading count are in the hover
 * text rather than on lines of their own, so a row is only as tall as the fellow's name and cohort.
 *
 * **The grid can fill the window**, through the same frame as the Performance and Coaching grids,
 * because an opened group or skill is wider than the page leaves room for.
 */
export function ProgramSkills({
  programId,
  data,
  cohortName,
}: {
  programId: string;
  data: Data;
  cohortName: Map<string, string>;
}) {
  const [sort, setSort] = React.useState<Sort | null>(null);
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set());
  const tableRef = React.useRef<HTMLTableElement>(null);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const view: View = searchParams.get(VIEW_PARAM) === "points" ? "points" : "share";

  /*
    The address alone, without a navigation: the view only changes how figures already on the page
    are drawn, and a navigation would run the roster's reads on the server again. Next keeps
    `useSearchParams` in step with `replaceState`.
  */
  function chooseView(next: View) {
    const params = new URLSearchParams(searchParams.toString());
    if (next === "share") params.delete(VIEW_PARAM);
    else params.set(VIEW_PARAM, next);
    const query = params.toString();
    window.history.replaceState(null, "", query ? `?${query}` : pathname);
  }

  const groups = data.groups.filter((group) => group.skills.length > 0);
  const writingGroup = data.groups.find((group) =>
    group.skills.some((skill) => skill.canonicalId === WRITING_SKILL),
  );

  if (groups.length === 0) {
    return (
      <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
        This program&apos;s discipline has no skills taxonomy yet. An admin writes one under Admin →
        Skills.
      </p>
    );
  }

  if (data.fellows.length === 0) {
    return (
      <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
        Nobody to read yet.
      </p>
    );
  }

  /*
    Each fellow's figures, by skill id and by group id, computed once rather than in every cell
    and again in every comparison the sort makes.
  */
  const rows: Row[] = data.fellows.map((fellow) => {
    const bySkill = new Map(Object.entries(fellow.figures) as [string, SkillFigure][]);
    const byGroup = new Map(Object.entries(fellow.groupFigures) as [string, SkillFigure][]);
    const outstandingBySkill = new Map(Object.entries(fellow.outstanding));
    const outstandingByGroup = new Map(Object.entries(fellow.groupOutstanding));
    return { fellow, bySkill, byGroup, outstandingBySkill, outstandingByGroup };
  });

  const columns: Column[] = groups.flatMap((group) => {
    const own: Column = {
      key: `group:${group.id}`,
      title: group.name,
      definition: "",
      kind: "group",
      group,
      detailFlags: group.id === writingGroup?.id,
      figure: (row) => row.byGroup.get(group.id),
      outstanding: (row) => row.outstandingByGroup.get(group.id),
    };
    if (!open.has(group.id)) return [own];
    return [
      own,
      ...group.skills.flatMap((skill): Column[] => {
        const column = (
          item: { id: string; name: string; canonicalId: string; definition: string },
          kind: "skill" | "subSkill",
        ): Column => ({
          key: `${kind}:${item.id}`,
          title: item.name,
          definition: item.definition,
          kind,
          group,
          detailFlags: item.canonicalId === WRITING_SKILL,
          figure: (row) => row.bySkill.get(item.id),
          outstanding: (row) => row.outstandingBySkill.get(item.id),
        });
        if (!open.has(skill.id)) return [column(skill, "skill")];
        return [column(skill, "skill"), ...skill.subSkills.map((sub) => column(sub, "subSkill"))];
      }),
    ];
  });

  const columnByKey = new Map(columns.map((column) => [column.key, column]));
  const readingFor = (row: Row, column: Column) =>
    readingOf(view, column.figure(row), column.outstanding(row));
  /**
   * Each column's scale, median and spread, read once. The scale is what a bar runs to: 100% in
   * the share view, and the most points due to any fellow in the points view.
   */
  const scaleByKey = new Map(
    columns.map((column) => [
      column.key,
      view === "share"
        ? 1
        : Math.max(0, ...rows.map((row) => duePoints(column.figure(row), column.outstanding(row)))),
    ]),
  );
  /** Each column's compared figures: every fellow's, less the gray cells and the dashes. */
  const comparedByKey = new Map(
    columns.map((column) => [
      column.key,
      rows.flatMap((row) => {
        const reading = readingFor(row, column);
        return reading.value !== null && reading.excluded === null ? [reading.value] : [];
      }),
    ]),
  );
  const spreadByKey = new Map(
    columns.map((column) => {
      const floor = view === "share" ? undefined : POINTS_FLOOR * scaleByKey.get(column.key)!;
      return [column.key, classSpread(comparedByKey.get(column.key)!, floor)];
    }),
  );
  /** A skill's columns while its group is open: itself, and its sub-skills when it is open too. */
  const skillLeaves = (skill: Group["skills"][number]) =>
    open.has(skill.id) ? skill.subSkills.length + 1 : 1;
  /** An open group's columns: its total, and every skill's. */
  const leafCount = (group: Group) =>
    1 + group.skills.reduce((sum, skill) => sum + skillLeaves(skill), 0);
  const openGroups = groups.filter((group) => open.has(group.id));
  /** How many rows the header has: one, two with a group open, three with a skill open in it. */
  const depth = openGroups.some((group) =>
    group.skills.some((skill) => open.has(skill.id) && skill.subSkills.length > 0),
  )
    ? 3
    : openGroups.length > 0
      ? 2
      : 1;

  const sorted = [...rows].sort((a, b) => {
    const byName = nameOf(a.fellow).localeCompare(nameOf(b.fellow));
    if (sort === null) return byName;
    if (sort.key === "name") return sort.direction === "asc" ? byName : -byName;
    const column = columns.find((candidate) => candidate.key === sort.key);
    if (!column) return byName;
    return (
      compareValues(readingFor(a, column).value, readingFor(b, column).value, sort.direction) ||
      byName
    );
  });

  /** Opens or closes a group's skill columns, or a skill's sub-skill columns, by its id. */
  function toggle(id: string) {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const width =
    FELLOW_REM +
    columns.reduce((sum, column) => sum + (column.kind === "group" ? GROUP_REM : SKILL_REM), 0);

  return (
    <div className="flex flex-col gap-3">
      <SkillRuleNote />
      <StandingKey view={view} />
      <ExpandableFrame
        title="Skills"
        fit
        actions={
          <>
            <ToggleGroup
              variant="outline"
              size="sm"
              spacing={0}
              value={[view]}
              onValueChange={(value) => {
                // Pressing the option already chosen empties the group; that changes nothing here.
                if (value.length > 0) chooseView(value[0] as View);
              }}
              aria-label="Figure shown"
            >
              <ToggleGroupItem value="share">Percent</ToggleGroupItem>
              <ToggleGroupItem value="points">Points</ToggleGroupItem>
            </ToggleGroup>
            <CsvDownload csv={() => tableCsv(tableRef.current!)} filename={`skills-${view}`} />
          </>
        }
      >
        <div className="w-fit max-w-full overflow-hidden rounded-lg border border-border">
          <Table ref={tableRef} className="table-fixed" style={{ width: `${width}rem` }}>
            <colgroup>
              <col style={{ width: `${FELLOW_REM}rem` }} />
              {columns.map((column) => (
                <col
                  key={column.key}
                  style={{ width: `${column.kind === "group" ? GROUP_REM : SKILL_REM}rem` }}
                />
              ))}
            </colgroup>
            <TableHeader>
              {/*
              Up to three rows. A closed group is one cell the height of the whole header. An open
              group's name spans its columns in the first row, with "Total" and its skills beneath
              it; an open skill's name spans its columns in the second row, with "Total" and its
              sub-skills in the third. A name that spans columns opens and closes them, and the
              cells beneath it sort.
            */}
              <TableRow>
                <TableHead
                  rowSpan={depth}
                  className={cn(stickyColumn, "align-middle")}
                  aria-sort={ariaSort(sort, "name")}
                  data-csv="Fellow"
                >
                  {/* The roster's size once, here, rather than in every Median cell. */}
                  <SortButton
                    label={`Fellow (${rows.length})`}
                    sortLabel="Fellow"
                    sortKey="name"
                    sort={sort}
                    onSort={setSort}
                  />
                </TableHead>
                {groups.map((group) =>
                  open.has(group.id) ? (
                    <SpanningHead
                      key={group.id}
                      title={group.name}
                      span={leafCount(group)}
                      what={`the skills in ${group.name}`}
                      className="border-l-2 border-border"
                      onToggle={() => toggle(group.id)}
                    />
                  ) : (
                    <LeafHead
                      key={group.id}
                      column={columnByKey.get(`group:${group.id}`)!}
                      label={group.name}
                      rowSpan={depth}
                      sort={sort}
                      onSort={setSort}
                      expand={{
                        what: `the skills in ${group.name}`,
                        onToggle: () => toggle(group.id),
                      }}
                    />
                  ),
                )}
              </TableRow>
              {depth >= 2 && (
                <TableRow>
                  {groups
                    .filter((group) => open.has(group.id))
                    .flatMap((group) => [
                      <LeafHead
                        key={`group:${group.id}`}
                        column={columnByKey.get(`group:${group.id}`)!}
                        label="Total"
                        rowSpan={depth - 1}
                        sort={sort}
                        onSort={setSort}
                      />,
                      ...group.skills.map((skill) =>
                        open.has(skill.id) && skill.subSkills.length > 0 ? (
                          <SpanningHead
                            key={skill.id}
                            title={skill.name}
                            definition={skill.definition}
                            span={skill.subSkills.length + 1}
                            what={`the sub-skills in ${skill.name}`}
                            className="bg-muted/30"
                            onToggle={() => toggle(skill.id)}
                          />
                        ) : (
                          <LeafHead
                            key={skill.id}
                            column={columnByKey.get(`skill:${skill.id}`)!}
                            label={skill.name}
                            rowSpan={depth - 1}
                            sort={sort}
                            onSort={setSort}
                            expand={
                              skill.subSkills.length > 0
                                ? {
                                    what: `the sub-skills in ${skill.name}`,
                                    onToggle: () => toggle(skill.id),
                                  }
                                : undefined
                            }
                          />
                        ),
                      ),
                    ])}
                </TableRow>
              )}
              {depth === 3 && (
                <TableRow>
                  {groups
                    .filter((group) => open.has(group.id))
                    .flatMap((group) => group.skills)
                    .filter((skill) => open.has(skill.id) && skill.subSkills.length > 0)
                    .flatMap((skill) => [
                      <LeafHead
                        key={`skill:${skill.id}`}
                        column={columnByKey.get(`skill:${skill.id}`)!}
                        label="Total"
                        rowSpan={1}
                        sort={sort}
                        onSort={setSort}
                      />,
                      ...skill.subSkills.map((sub) => (
                        <LeafHead
                          key={sub.id}
                          column={columnByKey.get(`subSkill:${sub.id}`)!}
                          label={sub.name}
                          rowSpan={1}
                          sort={sort}
                          onSort={setSort}
                        />
                      )),
                    ])}
                </TableRow>
              )}
            </TableHeader>
            <TableBody>
              <TableRow className="bg-muted/40">
                <TableCell className={cn(stickyColumn, "font-medium")}>Median</TableCell>
                {columns.map((column) => (
                  <SummaryCell
                    key={column.key}
                    className={columnTone(column)}
                    view={view}
                    value={spreadByKey.get(column.key)?.center ?? null}
                  />
                ))}
              </TableRow>
              {/* A picture has no figure a spreadsheet could hold, so the file leaves this row out. */}
              <TableRow className="bg-muted/40" data-csv-skip>
                <TableCell className={cn(stickyColumn, "font-medium")}>Distribution</TableCell>
                {columns.map((column) => (
                  <DistributionCell
                    key={column.key}
                    className={columnTone(column)}
                    values={comparedByKey.get(column.key)!}
                    scale={scaleByKey.get(column.key)!}
                    spread={spreadByKey.get(column.key) ?? null}
                  />
                ))}
              </TableRow>
              {sorted.map((row) => (
                <TableRow key={row.fellow.enrollmentId}>
                  <TableCell className={stickyColumn} data-csv={nameOf(row.fellow)}>
                    <FellowCell programId={programId} fellow={row.fellow} cohortName={cohortName} />
                  </TableCell>
                  {columns.map((column) => (
                    <StandingCell
                      key={column.key}
                      className={columnTone(column)}
                      view={view}
                      figure={column.figure(row)}
                      outstanding={column.outstanding(row)}
                      reading={readingFor(row, column)}
                      scale={scaleByKey.get(column.key)!}
                      spread={spreadByKey.get(column.key) ?? null}
                      detailFlags={column.detailFlags}
                    />
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </ExpandableFrame>
    </div>
  );
}

/** The fill of a bar for each standing, and for a figure not compared with the class. */
const STANDING_FILL: Record<Standing | "none", string> = {
  outlier: "bg-red-500",
  behind: "bg-amber-400",
  expected: "bg-green-400",
  ahead: "bg-green-700 dark:bg-green-600",
  none: "bg-muted-foreground/40",
};

const STANDING_LABEL: Record<Standing, string> = {
  outlier: "2 or more spreads below the median",
  behind: "1 to 2 spreads below",
  expected: "within 1 spread",
  ahead: "1 or more spreads above",
};

/** What the colors, the mark on each bar, and a dash mean in the view shown, above the grid. */
function StandingKey({ view }: { view: View }) {
  const gray =
    view === "share"
      ? `Fewer than ${COMPARED_SECTIONS} sections graded, a quarter or more of the points due missing, or fewer than ${CLASS_SPREAD_RULE.minimumFellows} fellows to compare with`
      : `Fewer than ${COMPARED_SECTIONS} sections due, a quarter or more of the points due waiting for grading or under an extension, or fewer than ${CLASS_SPREAD_RULE.minimumFellows} fellows to compare with`;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <span className="relative inline-block h-2.5 w-10 rounded-sm bg-muted" aria-hidden>
          <span className="absolute inset-y-0 left-2.5 w-5 bg-foreground/15" />
          <span className="absolute -top-[3px] left-[19px] h-4 w-0.5 rounded-full bg-foreground" />
        </span>
        Class median, and one spread either side
      </span>
      {(Object.keys(STANDING_LABEL) as Standing[]).map((standing) => (
        <span key={standing} className="flex items-center gap-1.5">
          <span className={cn("size-3 rounded-sm", STANDING_FILL[standing])} aria-hidden />
          {STANDING_LABEL[standing]}
        </span>
      ))}
      <span className="flex items-center gap-1.5">
        <span className={cn("size-3 rounded-sm", STANDING_FILL.none)} aria-hidden />
        {gray}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="w-3 text-center text-sm text-foreground" aria-hidden>
          —
        </span>
        {view === "share" ? "Nothing graded yet" : "Nothing due yet"}
      </span>
    </div>
  );
}

/**
 * A figure drawn as a bar running to the column's scale: the track, the range one spread either
 * side of the median shaded on it, the figure filled in its standing's color, and the median as a
 * mark across it.
 */
function FigureBar({
  value,
  scale,
  spread,
  fill,
}: {
  value: number;
  scale: number;
  spread: ClassSpread | null;
  fill: string;
}) {
  const at = (x: number) => (scale > 0 ? Math.min(1, Math.max(0, x / scale)) * 100 : 0);
  const low = spread ? at(spread.center - spread.spread) : 0;
  const high = spread ? at(spread.center + spread.spread) : 0;
  return (
    <span className="relative mt-1 block h-2.5 rounded-sm bg-muted" aria-hidden>
      {spread && (
        <span
          className="absolute inset-y-0 bg-foreground/15"
          style={{ left: `${low}%`, width: `${high - low}%` }}
        />
      )}
      <span
        className={cn("absolute top-[3px] left-0 h-1 rounded-full", fill)}
        style={{ width: `${at(value)}%` }}
      />
      {spread && (
        <span
          className="absolute -top-[3px] h-4 w-0.5 rounded-full bg-foreground"
          style={{ left: `calc(${at(spread.center)}% - 1px)` }}
        />
      )}
    </span>
  );
}

/** One cell as the chosen view reads it. */
type Reading = {
  /** The figure drawn and compared: a share, or points earned. Null draws a dash. */
  value: number | null;
  /** Why the figure is left out of the comparison and drawn gray, or null when it is compared. */
  excluded: string | null;
};

/** The points a fellow has due behind a cell: graded, missing, waiting and extended together. */
function duePoints(figure: SkillFigure | undefined, outstanding: Outstanding | undefined): number {
  return (
    (figure?.possible ?? 0) +
    (outstanding?.missingPossible ?? 0) +
    (outstanding?.waitingPossible ?? 0) +
    (outstanding?.extendedPossible ?? 0)
  );
}

/** Whether a part of a whole reaches a quarter of it, the share that cannot be read. */
function quarterOrMore(part: number, whole: number): boolean {
  return part >= (1 - READABLE_SHARE) * whole - 1e-9;
}

/** What a cell draws in each view, and whether it is compared with the class. */
function readingOf(
  view: View,
  figure: SkillFigure | undefined,
  outstanding: Outstanding | undefined,
): Reading {
  if (view === "share") {
    const share = figure === undefined || figure.sections === 0 ? null : skillShare(figure);
    if (figure === undefined || share === null) return { value: null, excluded: "" };
    const missing = outstanding?.missingPossible ?? 0;
    if (figure.sections < COMPARED_SECTIONS) {
      return {
        value: share,
        excluded: `Fewer than ${COMPARED_SECTIONS} sections graded, too few to compare with the class.`,
      };
    }
    if (missing > 0 && quarterOrMore(missing, figure.possible + missing)) {
      return {
        value: share,
        excluded:
          "A quarter or more of the points due here are missing, so the percentage rests on too little of the work to compare with the class.",
      };
    }
    return { value: share, excluded: null };
  }

  const due = duePoints(figure, outstanding);
  if (due === 0) return { value: null, excluded: "" };
  const earned = figure?.earned ?? 0;
  const sectionsDue =
    (figure?.sections ?? 0) +
    (outstanding?.missing ?? 0) +
    (outstanding?.waiting ?? 0) +
    (outstanding?.extended ?? 0);
  // The share view's reason, so the two views never disagree about a thin column.
  if (sectionsDue < COMPARED_SECTIONS) {
    return {
      value: earned,
      excluded: `Fewer than ${COMPARED_SECTIONS} sections due, too few to compare with the class.`,
    };
  }
  const unread = (outstanding?.waitingPossible ?? 0) + (outstanding?.extendedPossible ?? 0);
  if (unread > 0 && quarterOrMore(unread, due)) {
    return {
      value: earned,
      excluded:
        "A quarter or more of the points due here are waiting for grading or under an extension, so this is not compared with the class until they have a score.",
    };
  }
  return { value: earned, excluded: null };
}

/** A figure as the view prints it: "89%" or "31 pts". */
function figureText(view: View, value: number): string {
  return view === "share" ? formatPercent(value) : `${roundTenth(value)} pts`;
}

/** The class's typical range as words: "87% to 97%", or "34 to 42 points". */
function rangeText(view: View, spread: ClassSpread, scale: number): string {
  const low = Math.max(0, spread.center - spread.spread);
  const high = Math.min(scale, spread.center + spread.spread);
  return view === "share"
    ? `${formatPercent(low)} to ${formatPercent(high)}`
    : `${roundTenth(low)} to ${roundTenth(high)} points`;
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * A figure as a downloaded file holds it: a percentage, or the points as a bare number. "31 pts"
 * is text to a spreadsheet, which cannot sum it, so the unit goes in the file's name instead.
 */
function csvFigure(view: View, value: number): string {
  return view === "share" ? formatPercent(value) : String(roundTenth(value));
}

function sectionsText(count: number): string {
  return count === 1 ? "1 section" : `${count} sections`;
}

/**
 * One fellow's figure in a column, and a bar colored by where it sits among the class.
 *
 * **The hover text carries everything the cell leaves off**, as on the Performance grid: what the
 * figure rests on, the fellow's missing and waiting work, the median and its range, how far from
 * it the fellow sits, the other view's figure, and the proofreading count beside Technical
 * Writing. The standing is also written out for a screen reader, so the color is never the only
 * way to know it.
 */
function StandingCell({
  className,
  view,
  figure,
  outstanding,
  reading,
  scale,
  spread,
  detailFlags,
}: {
  className: string;
  view: View;
  figure: SkillFigure | undefined;
  outstanding: Outstanding | undefined;
  reading: Reading;
  scale: number;
  spread: ClassSpread | null;
  /** Whether the hover text gives the proofreading count: Technical Writing and its group only. */
  detailFlags: boolean;
}) {
  const graded =
    figure === undefined || figure.sections === 0
      ? "Nothing graded yet."
      : `${figure.earned} of ${figure.possible} points graded, from ${sectionsText(figure.sections)}.`;
  const missing =
    outstanding && outstanding.missing > 0
      ? `${sectionsText(outstanding.missing)} past due and not handed in, worth ${outstanding.missingPossible} points.`
      : null;
  const waiting =
    outstanding && outstanding.waiting > 0
      ? `${sectionsText(outstanding.waiting)} handed in and waiting for grading, worth ${outstanding.waitingPossible} points.`
      : null;
  const extended =
    outstanding && outstanding.extended > 0
      ? `${sectionsText(outstanding.extended)} under an extension that has not run out, worth ${outstanding.extendedPossible} points.`
      : null;
  const proofreading =
    detailFlags && figure !== undefined && figure.flaggable > 0
      ? `Proofreading flagged ${figure.flagged} of ${figure.flaggable}.`
      : null;

  // What the other view would say, so either view can be checked against the other.
  let other: string | null = null;
  if (view === "share" && figure !== undefined && missing !== null) {
    const counted = figure.possible + outstanding!.missingPossible;
    other = `Counting missing work as zero: ${figure.earned} of ${counted} points, ${formatPercent(figure.earned / counted)}.`;
  } else if (view === "points" && figure !== undefined && figure.sections > 0) {
    const share = skillShare(figure);
    if (share !== null) other = `Percent of the graded points: ${formatPercent(share)}.`;
  }

  const standing =
    reading.value !== null && reading.excluded === null && spread
      ? standingOf(reading.value, spread)
      : null;
  let comparison: string | null = null;
  if (reading.value !== null) {
    if (reading.excluded) comparison = reading.excluded;
    else if (standing === null || spread === null) {
      comparison = `Fewer than ${CLASS_SPREAD_RULE.minimumFellows} fellows can be compared here, too few to compare with.`;
    } else {
      const distance = Math.abs(standing.spreads).toFixed(1);
      comparison = `Class median ${figureText(view, spread.center)}, typical range ${rangeText(view, spread, scale)}. ${distance} spreads ${standing.spreads < 0 ? "below" : "above"} the median.`;
    }
  }
  const title = [graded, missing, waiting, extended, comparison, other, proofreading]
    .filter(Boolean)
    .join("\n");

  if (reading.value === null) {
    // Graded, but every section behind it is worth no points, so there is no share to draw.
    const zeroPoints = view === "share" && figure !== undefined && figure.sections > 0;
    return (
      <TableCell className={cn("align-top", className)} title={title}>
        <span className="text-sm tabular-nums">{zeroPoints ? "0/0" : "—"}</span>
      </TableCell>
    );
  }

  return (
    <TableCell
      className={cn("align-top", className)}
      title={title}
      // The figure alone, so the column sorts and sums; the earned/possible beside it is left out.
      data-csv={csvFigure(view, reading.value)}
    >
      <span className="flex items-baseline gap-1.5 text-sm tabular-nums">
        <span className="font-medium">{figureText(view, reading.value)}</span>
        {view === "share" && figure !== undefined && (
          <span className="text-xs text-muted-foreground">
            {figure.earned}/{figure.possible}
          </span>
        )}
      </span>
      <FigureBar
        value={reading.value}
        scale={scale}
        spread={spread}
        fill={STANDING_FILL[standing?.standing ?? "none"]}
      />
      <span className="sr-only">
        {standing ? `${STANDING_LABEL[standing.standing]}.` : "Not compared with the class."}
      </span>
    </TableCell>
  );
}

/** A column's median over the fellows compared in it: the mark on every bar beneath it. */
function SummaryCell({
  className,
  view,
  value,
}: {
  className: string;
  view: View;
  value: number | null;
}) {
  if (value === null) {
    return (
      <TableCell className={cn("align-top", className)} title="Nobody here can be compared yet.">
        <span className="text-sm tabular-nums">—</span>
      </TableCell>
    );
  }
  return (
    <TableCell className={cn("align-top", className)} data-csv={csvFigure(view, value)}>
      <span className="text-sm font-medium tabular-nums">{figureText(view, value)}</span>
    </TableCell>
  );
}

/** How many equal steps a distribution divides its column's scale into: 5% each. */
const DISTRIBUTION_BINS = 20;

/**
 * The tallest a distribution's stack of dots is drawn, in pixels, and the step between dots below
 * that. A column where many fellows share one step packs its dots closer rather than making the
 * row taller than the rows of fellows it sits above.
 */
const DISTRIBUTION_MAX_PX = 40;
const DOT_STEP_PX = 6;

/**
 * Every compared fellow in a column, as a dot histogram drawn on the same scale as the bars
 * beneath it.
 *
 * Each dot is one fellow, placed in the 5% step of the column's scale that holds their figure and
 * stacked on the fellows already in that step, and filled in their standing's color. The range
 * one spread either side of the median is shaded behind the dots and the median is a line through
 * them, at the same positions as on every bar below, so a reader can run their eye from a step in
 * the picture down to the fellows in it.
 *
 * The figures behind it are the ones the median is read from, so gray cells and dashes are left
 * out of both. A screen reader hears how many fellows sit in each standing, which is what the
 * colors say to a sighted reader.
 */
function DistributionCell({
  className,
  values,
  scale,
  spread,
}: {
  className: string;
  values: readonly number[];
  scale: number;
  spread: ClassSpread | null;
}) {
  if (values.length === 0 || scale <= 0) {
    return (
      <TableCell className={cn("align-top", className)} title="Nobody here can be compared yet.">
        <span className="text-sm tabular-nums">—</span>
      </TableCell>
    );
  }

  const at = (x: number) => Math.min(1, Math.max(0, x / scale)) * 100;
  const dots = [...values]
    .sort((a, b) => a - b)
    .map((value) => ({
      value,
      bin: Math.min(DISTRIBUTION_BINS - 1, Math.floor((value / scale) * DISTRIBUTION_BINS)),
      standing: (spread ? (standingOf(value, spread)?.standing ?? "none") : "none") as
        | Standing
        | "none",
    }));

  const perBin = new Array<number>(DISTRIBUTION_BINS).fill(0);
  const placed = dots.map((dot) => {
    const level = perBin[dot.bin];
    perBin[dot.bin] += 1;
    return { ...dot, level };
  });
  const tallest = Math.max(...perBin);
  const step = Math.min(DOT_STEP_PX, DISTRIBUTION_MAX_PX / tallest);
  const dotPx = Math.max(2, step - 1);

  const counts = (Object.keys(STANDING_LABEL) as Standing[])
    .map((standing) => ({
      standing,
      count: placed.filter((dot) => dot.standing === standing).length,
    }))
    .filter((entry) => entry.count > 0);
  const fellowsText = values.length === 1 ? "1 fellow" : `${values.length} fellows`;
  const summary =
    counts.length === 0
      ? `${fellowsText} compared, too few to color by standing.`
      : `${fellowsText} compared: ${counts
          .map((entry) => `${entry.count} ${STANDING_LABEL[entry.standing]}`)
          .join(", ")}.`;

  return (
    <TableCell
      className={cn("align-bottom", className)}
      title={`${summary}\nEach dot is one fellow, placed in steps of 5% of the column's scale.`}
    >
      <div
        role="img"
        aria-label={summary}
        className="relative"
        style={{ height: `${tallest * step + 1}px` }}
      >
        {spread && (
          <>
            <span
              className="absolute inset-y-0 bg-foreground/10"
              style={{
                left: `${at(spread.center - spread.spread)}%`,
                width: `${at(spread.center + spread.spread) - at(spread.center - spread.spread)}%`,
              }}
            />
            <span
              className="absolute inset-y-0 w-0.5 rounded-full bg-foreground"
              style={{ left: `calc(${at(spread.center)}% - 1px)` }}
            />
          </>
        )}
        {placed.map((dot, index) => (
          <span
            key={index}
            className={cn(
              "absolute -translate-x-1/2 rounded-full ring-1 ring-background",
              STANDING_FILL[dot.standing],
            )}
            style={{
              left: `${((dot.bin + 0.5) / DISTRIBUTION_BINS) * 100}%`,
              bottom: `${dot.level * step}px`,
              width: `${dotPx}px`,
              height: `${dotPx}px`,
            }}
          />
        ))}
      </div>
    </TableCell>
  );
}

/** One fellow with their figures looked up once: by skill, and summed by group. */
type Row = {
  fellow: Fellow;
  bySkill: ReadonlyMap<string, SkillFigure>;
  byGroup: ReadonlyMap<string, SkillFigure>;
  /** Missing and waiting work, present only where there is some. */
  outstandingBySkill: ReadonlyMap<string, Outstanding>;
  outstandingByGroup: ReadonlyMap<string, Outstanding>;
};

/**
 * One column of the grid: a group's total, one skill of a group that has been opened, or one
 * sub-skill of a skill that has been opened. The
 * header, the cells and the sort all read this one list, so a column cannot be drawn under one
 * heading and sorted by another's figure.
 */
type Column = {
  key: string;
  title: string;
  /** The skill's definition from the taxonomy, shown on hovering its heading. Empty for a group. */
  definition: string;
  kind: "group" | "skill" | "subSkill";
  group: Group;
  /** Whether the cell prints the proofreading count: Technical Writing and its group only. */
  detailFlags: boolean;
  figure: (row: Row) => SkillFigure | undefined;
  outstanding: (row: Row) => Outstanding | undefined;
};

/** A group's column starts a block; skills and sub-skills are shaded in two steps beneath it. */
function columnTone(column: Column): string {
  if (column.kind === "group") return "border-l-2 border-border";
  return column.kind === "skill" ? "bg-muted/30" : "bg-muted/60";
}

/**
 * The heading of one column of figures: a name that sorts, and for a closed group or a closed
 * skill with sub-skills, the button that opens it.
 */
function LeafHead({
  column,
  label,
  rowSpan,
  sort,
  onSort,
  expand,
}: {
  column: Column;
  /** What the cell reads: the column's own name, or "Total" beneath a name that spans it. */
  label: string;
  rowSpan: number;
  sort: Sort | null;
  onSort: (sort: Sort | null) => void;
  expand?: { what: string; onToggle: () => void };
}) {
  return (
    <TableHead
      rowSpan={rowSpan}
      aria-sort={ariaSort(sort, column.key)}
      className={cn(
        "h-auto py-1.5 align-bottom text-xs font-normal whitespace-normal",
        columnTone(column),
      )}
    >
      <span className="flex items-center justify-between gap-1">
        {/* "Total" sits beneath a heading that already shows the skill's definition. */}
        <DefinitionTip definition={label === column.title ? column.definition : ""}>
          <SortButton
            label={label}
            sortLabel={column.title}
            sortKey={column.key}
            sort={sort}
            onSort={onSort}
          />
        </DefinitionTip>
        {expand && <ExpandButton open={false} what={expand.what} onToggle={expand.onToggle} />}
      </span>
    </TableHead>
  );
}

/** The name of an open group or an open skill, across the columns beneath it, with the button that closes it. */
function SpanningHead({
  title,
  definition = "",
  span,
  what,
  className,
  onToggle,
}: {
  title: string;
  /** The open skill's definition, shown on hovering its name. Empty for a group. */
  definition?: string;
  span: number;
  what: string;
  className?: string;
  onToggle: () => void;
}) {
  return (
    <TableHead
      colSpan={span}
      className={cn("h-auto py-1 align-middle text-xs font-medium text-foreground", className)}
    >
      {/*
        Stuck just right of the frozen fellow column while the table scrolls sideways, so the name
        stays readable for as long as any of its columns is on screen. The cell is the box the
        name sticks inside, so the next group's or skill's name takes its place once this cell
        has scrolled away.
      */}
      <span
        className="sticky flex w-fit items-center gap-1"
        style={{ left: `${FELLOW_REM + 0.5}rem` }}
      >
        <DefinitionTip definition={definition}>
          <span>{title}</span>
        </DefinitionTip>
        <ExpandButton open what={what} onToggle={onToggle} />
      </span>
    </TableHead>
  );
}

/**
 * A skill's definition on hovering its heading, so a reader can check what a column measures
 * without leaving the grid. The heading's sort button stays the element that is pressed, inside
 * the wrapper that the tooltip is attached to, because a button cannot hold another button.
 */
function DefinitionTip({
  definition,
  children,
}: {
  definition: string;
  children: React.ReactNode;
}) {
  if (definition === "") return children;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex min-w-0" />}>{children}</TooltipTrigger>
      <TooltipContent className="block max-w-sm text-left">
        <CodeSpans text={definition} codeClassName="bg-background/20" />
      </TooltipContent>
    </Tooltip>
  );
}

function ExpandButton({
  open,
  what,
  onToggle,
}: {
  open: boolean;
  /** What the button shows or hides, as the end of a sentence: "the skills in Implementation". */
  what: string;
  onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="size-7 shrink-0"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={`${open ? "Hide" : "Show"} ${what}`}
      title={`${open ? "Hide" : "Show"} ${what}`}
    >
      {open ? <ChevronsLeft /> : <ChevronsRight />}
    </Button>
  );
}

// ===========================================================================
// Sorting
// ===========================================================================

/** A column key, or "name" for the fellow column, and which way. */
type Sort = { key: string; direction: "asc" | "desc" };

/** Empty cells last in either direction, since a reader sorting a column is reading its figures. */
function compareValues(a: number | null, b: number | null, direction: Sort["direction"]): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction === "asc" ? a - b : b - a;
}

/** The first press sorts ascending, the next descending, and a third returns to name order. */
function nextSort(current: Sort | null, key: string): Sort | null {
  if (current?.key !== key) return { key, direction: "asc" };
  if (current.direction === "asc") return { key, direction: "desc" };
  return null;
}

function ariaSort(sort: Sort | null, key: string): "ascending" | "descending" | undefined {
  if (sort?.key !== key) return undefined;
  return sort.direction === "asc" ? "ascending" : "descending";
}

function nameOf(fellow: Fellow): string {
  return displayNameOf(fellow.student, "Unnamed");
}

function SortButton({
  label,
  sortLabel,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  /** What a screen reader hears the column called, where `label` is only "Total". */
  sortLabel?: string;
  sortKey: string;
  sort: Sort | null;
  onSort: (sort: Sort | null) => void;
}) {
  const active = sort?.key === sortKey;

  return (
    <button
      type="button"
      onClick={() => onSort(nextSort(sort, sortKey))}
      aria-label={`Sort by ${(sortLabel ?? label).toLowerCase()}`}
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-sm text-left transition-colors hover:text-foreground",
        active ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <span>{label}</span>
      {!active ? (
        <ChevronsUpDown className="size-3 shrink-0" aria-hidden />
      ) : sort.direction === "asc" ? (
        <ArrowUp className="size-3 shrink-0" aria-hidden />
      ) : (
        <ArrowDown className="size-3 shrink-0" aria-hidden />
      )}
    </button>
  );
}

/** The name, linking to the fellow's own Skills tab, with their cohort beneath it. */
function FellowCell({
  programId,
  fellow,
  cohortName,
}: {
  programId: string;
  fellow: Fellow;
  cohortName: Map<string, string>;
}) {
  return (
    <div className="flex items-center gap-3">
      <Avatar className="size-8">
        <AvatarFallback className="bg-primary/10 text-xs font-medium text-primary">
          {initials(fellow.student.displayName)}
        </AvatarFallback>
      </Avatar>
      <div className={stickyColumnLines}>
        <Link
          href={programStudentHref(programId, fellow.student.id, "skills")}
          className="font-medium hover:underline"
        >
          {nameOf(fellow)}
        </Link>
        <span className="text-xs text-muted-foreground">
          {fellow.cohortId === null
            ? "No cohort"
            : (cohortName.get(fellow.cohortId) ?? "Unknown cohort")}
        </span>
      </div>
    </div>
  );
}
