"use client";

import {
  ArrowDown,
  ArrowUp,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUpDown,
  Rows3,
} from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { SkillRuleNote } from "@/components/instructor/skill-figure";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { CodeSpans } from "@/components/code-spans";
import { ExpandableFrame } from "@/components/ui/expandable-frame";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  stickyColumn,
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
import { skillShare, WRITING_SKILL, type SkillFigure } from "@/lib/skills";
import { formatPercent } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

type Data = RouterOutputs["programs"]["skills"];
type Fellow = Data["fellows"][number];
type Group = Data["groups"][number];

/** The width of the fellow column, of a group's column, and of a skill's column, in rem. */
const FELLOW_REM = 13;
const GROUP_REM = 10;
const SKILL_REM = 9;

/**
 * Fewer sections than this behind a fellow's figure and the figure is not compared with the
 * class, nor counted in the class's median and spread. One 3-point question scored 2 reads as 67%,
 * so a figure resting on one or two sections swings with a single answer, and a fellow who joined
 * late would be colored for it.
 */
const COMPARED_SECTIONS = 3;

/** Where the compact-rows choice is kept in the browser, so it holds from one visit to the next. */
const COMPACT_KEY = "skills-grid-compact";

/**
 * The roster's skills grid: a row per fellow, a column per group of the program's taxonomy, each
 * cell that fellow's term figure for the group — its skills' figures added together.
 *
 * **Each cell is judged against the class, not a bar.** No program sets a bar for a skill, so the
 * only judgment available is where a fellow sits among the classmates on screen. Each cell's bar
 * is marked at the column's median, with the range one spread either side of it shaded behind,
 * and filled in the color of the fellow's standing: two or more spreads below the median, one to
 * two below, within one, or one or more above. The rule and its reasons are in
 * `lib/class-spread.ts`. A figure resting on fewer than `COMPARED_SECTIONS` sections is drawn in
 * gray and left out of the median and the spread. The cohort picker narrows the roster, so the
 * class a fellow is compared with is the one on screen.
 *
 * **Groups across the top, and each opens into its skills.** A taxonomy has fifty skills, and a
 * grid that wide reads as nothing, so the grid starts with one column per group. The chevron on a
 * group's heading opens the group: its name moves to a row of its own across the top, and
 * beneath it sit a Total column and a column per skill. A skill that holds sub-skills opens the
 * same way, into a third row holding its Total and a column per sub-skill, so a reader three
 * columns into Python Programming's sub-skills still sees which skill and which group they are
 * in. Which groups and skills are open is held here and forgotten when the page is left.
 *
 * **Every column sorts.** A heading pressed once orders the roster by that column's share,
 * lowest first; pressed again, highest first; pressed a third time, the roster returns to name
 * order. A fellow with nothing graded in that column sorts last either way, because a reader
 * sorting a column is reading its figures. The fellow column stays put while the others scroll
 * beneath it, as every grid here does, so a row of figures is never read without the name beside
 * it.
 *
 * **A Median row sits above the fellows**, and stays there whatever the sort. Each cell is the
 * median share of the fellows compared in that column, which is the mark on every bar beneath it,
 * and says how many fellows that is. A fellow with nothing graded yet neither counts as zero nor
 * moves the median. A median of shares rather than all points added together, because fellows can
 * have different points behind the same column, and pooling the points would let one fellow with
 * many sections outweigh the rest.
 *
 * **Compact rows** drop the avatar, the cohort and the proofreading line, so a fellow takes one
 * line and more of the roster fits on screen. The section count and the proofreading count are in
 * every cell's hover text either way.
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
  /*
    Read after the first render, so the server's markup and the browser's first pass agree, as the
    lesson text size is.
  */
  const [compact, setCompact] = React.useState(false);
  React.useEffect(() => {
    try {
      setCompact(localStorage.getItem(COMPACT_KEY) === "true");
    } catch {
      // Storage refused; rows stay full height.
    }
  }, []);
  function chooseCompact(value: boolean) {
    setCompact(value);
    try {
      localStorage.setItem(COMPACT_KEY, String(value));
    } catch {
      // Storage refused; the choice holds until the page is left.
    }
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
    return { fellow, bySkill, byGroup };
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
        });
        if (!open.has(skill.id)) return [column(skill, "skill")];
        return [column(skill, "skill"), ...skill.subSkills.map((sub) => column(sub, "subSkill"))];
      }),
    ];
  });

  const columnByKey = new Map(columns.map((column) => [column.key, column]));
  /** Each column's median and spread, read once from the fellows with enough sections in it. */
  const spreadByKey = new Map(
    columns.map((column) => [
      column.key,
      classSpread(
        rows.flatMap((row) => {
          const figure = column.figure(row);
          const share = figure === undefined ? null : skillShare(figure);
          return figure !== undefined && figure.sections >= COMPARED_SECTIONS && share !== null
            ? [share]
            : [];
        }),
      ),
    ]),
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
      compareShares(shareOf(column.figure(a)), shareOf(column.figure(b)), sort.direction) || byName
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
      <StandingKey />
      <ExpandableFrame
        title="Skills"
        fit
        actions={
          <Toggle variant="outline" size="sm" pressed={compact} onPressedChange={chooseCompact}>
            <Rows3 data-icon="inline-start" />
            Compact rows
          </Toggle>
        }
      >
        <div className="w-fit max-w-full overflow-hidden rounded-lg border border-border">
          <Table className="table-fixed" style={{ width: `${width}rem` }}>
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
                >
                  <SortButton label="Fellow" sortKey="name" sort={sort} onSort={setSort} />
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
                  <MedianCell
                    key={column.key}
                    className={columnTone(column)}
                    spread={spreadByKey.get(column.key) ?? null}
                    anyGraded={rows.some((row) => column.figure(row) !== undefined)}
                  />
                ))}
              </TableRow>
              {sorted.map((row) => (
                <TableRow key={row.fellow.enrollmentId}>
                  <TableCell className={stickyColumn}>
                    <FellowCell
                      programId={programId}
                      fellow={row.fellow}
                      cohortName={cohortName}
                      compact={compact}
                    />
                  </TableCell>
                  {columns.map((column) => (
                    <StandingCell
                      key={column.key}
                      className={columnTone(column)}
                      figure={column.figure(row)}
                      spread={spreadByKey.get(column.key) ?? null}
                      detailFlags={column.detailFlags}
                      compact={compact}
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

/** What the colors, the mark on each bar, and a dash mean, above the grid. */
function StandingKey() {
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
        Fewer than {COMPARED_SECTIONS} sections, or fewer than {CLASS_SPREAD_RULE.minimumFellows}{" "}
        fellows to compare with
      </span>
      <span className="flex items-center gap-1.5">
        <span className="w-3 text-center text-sm text-foreground" aria-hidden>
          —
        </span>
        Nothing graded yet, or in the Median row, nobody with {COMPARED_SECTIONS} sections yet
      </span>
    </div>
  );
}

/**
 * A share drawn as a bar: the track, the range one spread either side of the median shaded on it,
 * the fellow's share filled in their standing's color, and the median as a mark across it.
 */
function ShareBar({
  share,
  spread,
  fill,
}: {
  share: number;
  spread: ClassSpread | null;
  fill: string;
}) {
  const low = spread ? Math.max(0, spread.center - spread.spread) : 0;
  const high = spread ? Math.min(1, spread.center + spread.spread) : 0;
  return (
    <span className="relative mt-1 block h-2.5 rounded-sm bg-muted" aria-hidden>
      {spread && (
        <span
          className="absolute inset-y-0 bg-foreground/15"
          style={{ left: `${low * 100}%`, width: `${(high - low) * 100}%` }}
        />
      )}
      <span
        className={cn("absolute top-[3px] left-0 h-1 rounded-full", fill)}
        style={{ width: `${share * 100}%` }}
      />
      {spread && (
        <span
          className="absolute -top-[3px] h-4 w-0.5 rounded-full bg-foreground"
          style={{ left: `calc(${spread.center * 100}% - 1px)` }}
        />
      )}
    </span>
  );
}

/** The class's typical range as words: "87% to 97%". */
function rangeText(spread: ClassSpread): string {
  return `${formatPercent(Math.max(0, spread.center - spread.spread))} to ${formatPercent(
    Math.min(1, spread.center + spread.spread),
  )}`;
}

/**
 * One fellow's figure in a column: the share and the points, and a bar colored by where the share
 * sits among the class.
 *
 * **The hover text carries everything the cell leaves off**, as on the Performance grid: the
 * section count, the median and its range, how far from it the fellow sits, and the proofreading
 * count beside Technical Writing. The standing is also written out for a screen reader, so the
 * color is never the only way to know it.
 */
function StandingCell({
  className,
  figure,
  spread,
  detailFlags,
  compact,
}: {
  className: string;
  figure: SkillFigure | undefined;
  spread: ClassSpread | null;
  /** Whether to print the proofreading count: true beside Technical Writing and its group only. */
  detailFlags: boolean;
  compact: boolean;
}) {
  if (figure === undefined || figure.sections === 0) {
    return (
      <TableCell className={cn("align-top", className)} title="Nothing graded yet">
        <span className="text-sm tabular-nums">—</span>
      </TableCell>
    );
  }
  const sections = figure.sections === 1 ? "1 section" : `${figure.sections} sections`;
  const share = skillShare(figure);
  // Graded, but every section behind it is worth no points, so there is no share to draw.
  if (share === null) {
    return (
      <TableCell
        className={cn("align-top", className)}
        title={`${sections} graded, worth no points, so there is no share to compare.`}
      >
        <span className="text-sm tabular-nums">0/0</span>
        {!compact && <span className="block text-xs text-muted-foreground">{sections}</span>}
      </TableCell>
    );
  }

  const enough = figure.sections >= COMPARED_SECTIONS;
  const standing = enough && spread ? standingOf(share, spread) : null;
  const proofreading =
    detailFlags && figure.flaggable > 0
      ? `Proofreading flagged ${figure.flagged} of ${figure.flaggable}.`
      : null;

  let comparison: string;
  if (!enough) {
    comparison = `Too few sections to compare with the class; ${COMPARED_SECTIONS} are needed.`;
  } else if (standing === null || spread === null) {
    comparison = `Fewer than ${CLASS_SPREAD_RULE.minimumFellows} fellows have ${COMPARED_SECTIONS} or more sections here, too few to compare with.`;
  } else {
    const distance = Math.abs(standing.spreads).toFixed(1);
    comparison = `Class median ${formatPercent(spread.center)}, typical range ${rangeText(spread)}. ${distance} spreads ${standing.spreads < 0 ? "below" : "above"} the median.`;
  }
  const title = [
    `${figure.earned} of ${figure.possible} points from ${sections}.`,
    comparison,
    proofreading,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <TableCell className={cn("align-top", className)} title={title}>
      <span className="flex items-baseline gap-1.5 text-sm tabular-nums">
        <span className="font-medium">{formatPercent(share)}</span>
        <span className="text-xs text-muted-foreground">
          {figure.earned}/{figure.possible}
        </span>
      </span>
      <ShareBar share={share} spread={spread} fill={STANDING_FILL[standing?.standing ?? "none"]} />
      {!compact && proofreading && (
        // Wraps, because table cells do not, and this line is wider than a grid column.
        <span className="mt-1 block text-xs whitespace-normal text-muted-foreground">
          proofreading flagged {figure.flagged} of {figure.flaggable}
        </span>
      )}
      <span className="sr-only">
        {standing ? `${STANDING_LABEL[standing.standing]}.` : "Not compared with the class."}
      </span>
    </TableCell>
  );
}

/** A column's median over the fellows compared in it, the mark on every bar beneath it. */
function MedianCell({
  className,
  spread,
  anyGraded,
}: {
  className: string;
  spread: ClassSpread | null;
  /** Whether any fellow has something graded here, to tell "nothing yet" from "too few sections". */
  anyGraded: boolean;
}) {
  if (spread === null) {
    const why = anyGraded ? `Nobody has ${COMPARED_SECTIONS} sections yet` : "Nothing graded yet";
    return (
      <TableCell className={cn("align-top", className)} title={why}>
        <span className="text-sm tabular-nums">—</span>
      </TableCell>
    );
  }
  const fellows = spread.fellows === 1 ? "1 fellow" : `${spread.fellows} fellows`;
  return (
    <TableCell
      className={cn("align-top", className)}
      title={`Median of ${fellows}, typical range ${rangeText(spread)}.`}
    >
      <span className="flex items-baseline gap-1.5 text-sm tabular-nums">
        <span className="font-medium">{formatPercent(spread.center)}</span>
        <span className="text-xs text-muted-foreground">{fellows}</span>
      </span>
    </TableCell>
  );
}

/** One fellow with their figures looked up once: by skill, and summed by group. */
type Row = {
  fellow: Fellow;
  bySkill: ReadonlyMap<string, SkillFigure>;
  byGroup: ReadonlyMap<string, SkillFigure>;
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

/** The share to sort a cell by, or null for a cell with nothing in it yet. */
function shareOf(figure: SkillFigure | undefined): number | null {
  return figure === undefined ? null : skillShare(figure);
}

/** Empty cells last in either direction, since a reader sorting a column is reading its figures. */
function compareShares(a: number | null, b: number | null, direction: Sort["direction"]): number {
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

/** The name, linking to the fellow's own Skills tab, with their cohort beneath it unless compact. */
function FellowCell({
  programId,
  fellow,
  cohortName,
  compact,
}: {
  programId: string;
  fellow: Fellow;
  cohortName: Map<string, string>;
  compact: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      {!compact && (
        <Avatar className="size-8">
          <AvatarFallback className="bg-primary/10 text-xs font-medium text-primary">
            {initials(fellow.student.displayName)}
          </AvatarFallback>
        </Avatar>
      )}
      <div className="flex min-w-0 flex-col">
        <Link
          href={programStudentHref(programId, fellow.student.id, "skills")}
          className="truncate font-medium hover:underline"
        >
          {nameOf(fellow)}
        </Link>
        {!compact && (
          <span className="truncate text-xs text-muted-foreground">
            {fellow.cohortId === null
              ? "No cohort"
              : (cohortName.get(fellow.cohortId) ?? "Unknown cohort")}
          </span>
        )}
      </div>
    </div>
  );
}
