"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, CircleHelp, Gauge } from "lucide-react";
import * as React from "react";

import { CsvDownload, tableCsv } from "@/components/csv-download";
import type { GradebookTab } from "@/components/instructor/gradebook";
import { EmptyState } from "@/components/list-states";
import { ariaSortFor, SortButton, SortMenu, useHeaderSort } from "@/components/sort-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ExpandableFrame } from "@/components/ui/expandable-frame";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  stickyColumn,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DRIFT_RULE, type RecentAttendance } from "@/lib/attendance/summary";
import { CATEGORY_LABEL, type CheckCategory } from "@/lib/checks/levels";
import { UNIT_CATEGORIES } from "@/lib/course-units";
import type { CourseUnitCategory } from "@/lib/generated/prisma/enums";
import { gradebookHref, programSettingsHref, programStudentHref } from "@/lib/links";
import { initials } from "@/lib/people";
import {
  attendedShare,
  chosenMeasures,
  comparison,
  completedTitle,
  COURSES_PARAM,
  gcfBand,
  MEASURE_LABEL,
  MEASURES,
  MEASURES_PARAM,
  meetingShares,
  PERFORMANCE_BUCKET_LABEL,
  PERFORMANCE_BUCKETS,
  PERFORMANCE_RULE,
  shareBand,
  sessionShareOf,
  shareOf,
  shownCourseIds,
  standingAcross,
  type Band as CellBand,
  type Measure,
  type MeetingCount,
  type MeetingShare,
  type PerformanceBucket,
  type Standing,
  type WorkFigures,
} from "@/lib/programs/performance";
import type { Bars } from "@/lib/programs/bars";
import { formatRecentWindow } from "@/lib/recent-window";
import { formatPercent } from "@/lib/status";
import { offeredLevels, sortRows, type SortLevel, type SortOption } from "@/lib/table-sort";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

type Payload = RouterOutputs["programs"]["performance"];
/** A fellow as the server sends them: attendance, and one reading per course. */
type Reading = Payload["fellows"][number];
/** The same fellow with their standing across the shown courses, which is what the grid draws. */
type Fellow = Reading & { standing: Standing };
type Course = Payload["courses"][number];

/**
 * The Performance tab of the Fellows screen: every real fellow either meeting the bar or not, and
 * the few there is not enough to say about, with the figures behind the group laid out across the row.
 *
 * **Every figure is counted over the dates chosen in the filters**, the last two weeks unless
 * somebody chose others. One span for every column means a row answers one question, how the
 * fellow did over these days, and the whole term is one of the spans to choose.
 *
 * **A small arrow marks where a fellow moved.** When the dates are not the whole term, a cell
 * whose share sits at least `PERFORMANCE_RULE.movedAtLeast` above or below the fellow's whole term
 * carries an arrow, and a cell about the same carries nothing, so the cells that moved are the
 * only ones marked. Every column counts what went right, so up is always better. The tooltip names
 * the whole-term figure whether or not the cell is marked.
 *
 * **Read against the courses and the measures chosen in the filters.** The groups, the All courses
 * figures and the bands follow the course filter, and the measure filter leaves out families of
 * coloured columns: a column of a measure left out stays on the grid with its figure and is never
 * coloured, and the groups, the worst-first order and the summary read only the chosen measures.
 * `standingAcross` in lib/programs/performance.ts is the computation.
 *
 * **A grid for the whole roster.** A count of the row's red cells comes first, under Flags, so
 * how much is wrong with a row is read before which figures. Attendance follows, then the figures summed across the
 * shown courses — deadlines hit, assignments submitted, and the share of each kind of work
 * completed — then the same columns per course with the average understanding level beside them.
 * A cell is filled green or red against the program's bar for its figure, and any red cell decides
 * the group, so the reason a fellow is where they are is on the row rather than a click away.
 * Understanding is a figure to look at and never coloured, and an attendance share with fewer
 * than `DRIFT_RULE.windowNeedsAtLeast` sessions behind it is printed in grey, since one miss of
 * one is not a pattern.
 *
 * **A table above the grid says how much of the roster is at or above the bar** in each coloured
 * column, so the question "how is the cohort doing" has an answer before the question "who".
 * `meetingShares` is the count.
 *
 * **One table, with each group's heading as a row across it**, so a single header stays in view
 * from the first group to the last and the columns line up by construction. Each group is its own
 * `<tbody>` with the heading as its first row, which is what lets a screen reader say which group a
 * row is in.
 *
 * **Every column sorts, and the sort stays inside each group**: a reader sorting by a course's
 * deadlines wants that order in every group, and the groups are the order the screen is acted on
 * in. Pressing a column's name sorts by it, and the Sort panel combines up to three columns. Each
 * group opens sorted by Red Cells, most first, because the screen is read from the top and acted
 * on until somebody runs out of afternoon. The opening sort is a column like any other, so its
 * header shows the arrow and the table says why its rows are in this order. Rows that tie on every
 * chosen column are put worst first (see `worstFirst`).
 *
 * **The grouping can be switched off**, which sorts the whole roster as one list — for the
 * question the groups cannot answer, such as who across the program has the lowest attendance.
 * The choice is in the query string as the filters are, so it survives a reload.
 */
export function ProgramPerformance({
  programId,
  data,
  cohortName,
  wholeTerm,
}: {
  programId: string;
  data: Payload;
  /** Cohort id to name, so a row prints a name rather than searching the list for one. */
  cohortName: Map<string, string>;
  /** The dates are the whole term, so there is nothing to compare a cell against. */
  wholeTerm: boolean;
}) {
  const [sort, setSort] = React.useState<SortLevel[]>(DEFAULT_SORT);
  const tableRef = React.useRef<HTMLTableElement>(null);

  /*
    The course filter decides which courses everything is read against: the bands drawn, the All
    courses figures, and each fellow's group. The payload holds every course's reading, so a change
    of selection is arithmetic here rather than a request.
  */
  const searchParams = useSearchParams();
  const param = searchParams.get(COURSES_PARAM);
  const courses = React.useMemo(() => {
    const shown = shownCourseIds(param, data.courses, data.programArchived);
    return data.courses.filter((course) => shown.has(course.id));
  }, [param, data.courses, data.programArchived]);

  // The measure filter, read the same way: arithmetic here, not a request.
  const measuresParam = searchParams.get(MEASURES_PARAM);
  /*
    Only the measures this program has: GCF is one only while the program asks for the GCF. A
    remembered choice holding nothing this program has reads every measure it has instead, as an
    address naming no measure does.
  */
  const gcfRequired = data.bars.gcf.required;
  const measures = React.useMemo(() => {
    const offered = MEASURES.filter((measure) => measure !== "gcf" || gcfRequired);
    const chosen = chosenMeasures(measuresParam);
    const kept = offered.filter((measure) => chosen.has(measure));
    return new Set(kept.length > 0 ? kept : offered);
  }, [measuresParam, gcfRequired]);

  const grouped = searchParams.get(GROUPS_PARAM) !== UNGROUPED;
  const cohortParam = searchParams.get("cohort");

  const fellows = React.useMemo(
    () =>
      data.fellows.map((fellow): Fellow => ({
        ...fellow,
        standing: standingAcross(
          fellow.attendance,
          courses,
          fellow.courses,
          data.bars,
          measures,
          fellow.gcf,
        ),
      })),
    [data.fellows, courses, data.bars, measures],
  );

  // The kinds of unit any shown course has released work in, in the gradebook's order.
  const categories = React.useMemo(
    () =>
      UNIT_CATEGORIES.filter((category) =>
        courses.some((course) => course.categories.includes(category)),
      ),
    [courses],
  );
  /*
    A column with no figure for anybody hides, so a grid over two quiet weeks is not a run of
    dashes under headings like Graded Projects Completed. It is judged against the whole roster
    rather than each group, so every group's table keeps the same columns and they still line up.
  */
  const columns = React.useMemo(
    () =>
      columnsFor(courses, categories, measures, data.bars, wholeTerm, cohortParam).filter(
        (column) => fellows.some((fellow) => column.render(fellow).value !== NO_FIGURE),
      ),
    [courses, categories, measures, data.bars, wholeTerm, cohortParam, fellows],
  );
  const shares = React.useMemo(
    () => meetingShares(fellows, categories, data.bars, measures, courses),
    [fellows, categories, data.bars, measures, courses],
  );

  /*
    The columns the Sort panel offers, under the band each sits in. Every column opens lowest first,
    so the fellows furthest under a bar come to the top.

    A column hidden for having no figures, or by the course filter, drops out of the sort, and the
    rows follow the columns that remain. Its place in the sort comes back if the column does.
  */
  const sortOptions: SortOption[] = [
    { key: "name", label: "Fellow", kind: "text", opens: "asc" },
    ...columns.map((column): SortOption => ({
      key: column.key,
      label: column.title,
      group: column.band.name,
      kind: "number",
      opens: "asc",
    })),
  ];
  const appliedSort = offeredLevels(sort, sortOptions);
  const { press: sortBy, confirmation: sortConfirmation } = useHeaderSort({
    options: sortOptions,
    levels: appliedSort,
    onChange: setSort,
  });

  if (fellows.length === 0) {
    return (
      <EmptyState
        icon={<Gauge />}
        title="Nobody to read yet"
        description="Fellows appear here once they are on the roster. Test students and removed fellows are never measured."
      />
    );
  }

  const valueOf = Object.fromEntries([
    ["name", fellowName] as const,
    ...columns.map((column) => [column.key, column.sortValue] as const),
  ]);
  const order = (rows: Fellow[]) => sortRows(rows, appliedSort, valueOf, worstFirst);

  const sections: Section[] = grouped
    ? PERFORMANCE_BUCKETS.map((bucket) => ({
        key: bucket,
        bucket,
        fellows: order(fellows.filter((fellow) => fellow.standing.bucket === bucket)),
      })).filter((section) => section.fellows.length > 0)
    : [{ key: "all", bucket: null, fellows: order(fellows) }];

  return (
    <div className="flex flex-col gap-6">
      {sortConfirmation}
      <MeetingSummary shares={shares} courses={courses} />

      <ExpandableFrame
        title="Performance"
        actions={
          <>
            <GroupingHelp
              window={formatRecentWindow(data.window)}
              measures={measures}
              bars={data.bars}
              programId={programId}
            />
            <GroupingToggle grouped={grouped} />
            <SortMenu
              options={sortOptions}
              levels={appliedSort}
              defaults={DEFAULT_SORT}
              onChange={setSort}
              emptyText="No columns chosen, so each group is in order of the most red cells, then the lowest share of deadlines hit, then the lowest attendance."
            />
            <CsvDownload csv={() => tableCsv(tableRef.current!)} filename="performance" />
          </>
        }
      >
        <PerformanceGrid
          tableRef={tableRef}
          programId={programId}
          columns={columns}
          sections={sections}
          cohortName={cohortName}
          sort={appliedSort}
          onSort={sortBy}
        />
      </ExpandableFrame>
    </div>
  );
}

/** The query string key that switches the grouping off, and the one value it takes. */
/**
 * The grid opens with the most red cells first. The key is the Flags band's Red Cells column, which
 * counts the same red cells `worstFirst` ranks by first.
 */
const DEFAULT_SORT: SortLevel[] = [{ key: "flags", direction: "desc" }];

const GROUPS_PARAM = "groups";
const UNGROUPED = "off";

/**
 * Whether the grid is split into groups or read as one list.
 *
 * Grouped is written as no parameter at all, so the plain address stays the screen as it was.
 */
function GroupingToggle({ grouped }: { grouped: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();

  function choose(next: boolean) {
    const params = new URLSearchParams(searchParams.toString());
    if (next) params.delete(GROUPS_PARAM);
    else params.set(GROUPS_PARAM, UNGROUPED);
    const query = params.toString();
    router.replace(query ? `?${query}` : "?", { scroll: false });
  }

  return (
    <ToggleGroup
      variant="outline"
      size="sm"
      spacing={0}
      value={[grouped ? "grouped" : "list"]}
      onValueChange={(value) => {
        // Pressing the option already chosen empties the group; that changes nothing here.
        if (value.length > 0) choose(value[0] === "grouped");
      }}
      aria-label="Rows"
    >
      <ToggleGroupItem value="grouped">By group</ToggleGroupItem>
      <ToggleGroupItem value="list">One list</ToggleGroupItem>
    </ToggleGroup>
  );
}

/** A run of rows under one heading, or the whole roster under none when grouping is off. */
type Section = { key: string; bucket: PerformanceBucket | null; fellows: Fellow[] };

const BUCKET_DESCRIPTION: Record<PerformanceBucket, string> = {
  "not-meeting":
    "At least one red cell: a figure under its bar over these dates. Worth a conversation.",
  meeting: "Every colored cell green: every figure read is at or over its bar.",
  "not-enough": `No cell of the measures read has enough behind it to color: under ${DRIFT_RULE.windowNeedsAtLeast} sessions, and nothing due or graded, in these dates.`,
};

/**
 * Every rule behind the screen, in one place: how a fellow lands in each group, and what each
 * column divides.
 *
 * **Ordered by the question an instructor opens it with**: why a fellow is in a group, what the
 * colors mean, and what to do with a row come first, and the calculation behind each column comes
 * last. Each calculation is one division with its exceptions listed beneath it.
 */
function GroupingHelp({
  window,
  measures,
  bars,
  programId,
}: {
  window: string;
  measures: ReadonlySet<Measure>;
  bars: Bars;
  programId: string;
}) {
  // Against the measures this program has, so a program without the GCF is not read as narrowed.
  const narrowed = measures.size < MEASURES.filter((m) => m !== "gcf" || bars.gcf.required).length;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button type="button" variant="outline" size="sm">
            <CircleHelp data-icon="inline-start" />
            {/*
              Words for screen readers only on a phone, for the reason the Full screen button
              beside it gives: the full-screen bar does not wrap, and cannot hold them all.
            */}
            <span className="max-sm:sr-only">How does grouping work?</span>
          </Button>
        }
      />
      <PopoverContent
        align="start"
        className="flex max-h-[70vh] w-[min(30rem,calc(100vw-2rem))] flex-col gap-3 overflow-y-auto text-xs"
      >
        <HelpSection title="Why a fellow is in a group">
          <HelpRule name={PERFORMANCE_BUCKET_LABEL["not-meeting"]}>At least one red cell.</HelpRule>
          <HelpRule name={PERFORMANCE_BUCKET_LABEL.meeting}>Every colored cell is green.</HelpRule>
          <HelpRule name={PERFORMANCE_BUCKET_LABEL["not-enough"]}>
            No cell is colored: fewer than {DRIFT_RULE.windowNeedsAtLeast} sessions were held and no
            assignments were due in these dates.
          </HelpRule>
          <p className="text-muted-foreground">
            The red cell may be in one course’s columns, so scroll right if the All courses columns
            are all green.
          </p>
        </HelpSection>

        <HelpSection title="What the colors mean">
          <HelpRule name="Red">Under the figure’s bar.</HelpRule>
          <HelpRule name="Green">At or over the figure’s bar.</HelpRule>
          <HelpRule name="No color">
            An attendance figure with fewer than {DRIFT_RULE.windowNeedsAtLeast} sessions behind it,
            which is too few to judge. A column left out by the Measures filter also has no color.
          </HelpRule>

          {narrowed && (
            <p className="text-muted-foreground">
              The Measures filter is set to{" "}
              {MEASURES.filter((measure) => measures.has(measure))
                .map((measure) => MEASURE_LABEL[measure])
                .join(", ")}{" "}
              only. Columns of the other measures show their figures without color and do not affect
              a fellow’s group.
            </p>
          )}
        </HelpSection>

        <HelpSection title="Bar for each figure">
          <HelpRule name="Attendance">{bars.attendance}% or more</HelpRule>
          <HelpRule name="On-time Arrivals">{bars.arrivals}% or more</HelpRule>
          <HelpRule name="Deadlines Hit">{bars.deadlines}% or more</HelpRule>
          <HelpRule name="Assignments Submitted">{bars.submitted}% or more</HelpRule>
          {UNIT_CATEGORIES.map((category) => (
            <HelpRule key={category} name={completedTitle(category)}>
              {bars.completion[category]}% or more
            </HelpRule>
          ))}
          <p className="text-muted-foreground">
            Change these in the program’s{" "}
            <Link href={programSettingsHref(programId)} className="underline underline-offset-2">
              Settings
            </Link>
            .
          </p>
        </HelpSection>

        <HelpSection title="What to do with a row">
          <ul className="flex list-disc flex-col gap-1 pl-4 text-muted-foreground">
            <li>
              Find the red cells; the Flags column counts them. Each red cell names the topic of the
              conversation: attendance, deadlines, handing work in, or completing it.
            </li>
            <li>Hover over a cell to see the fellow’s figure for the whole term.</li>
            <li>
              An arrow (↓ or ↑) means the figure for these dates is at least{" "}
              {Math.round(PERFORMANCE_RULE.movedAtLeast * 100)} percentage points below or above the
              fellow’s whole term. A red cell with ↓ is a recent change. A red cell with no arrow
              has been the pattern all term.
            </li>
            <li>
              Each group opens with the most red cells first. Press a column name to sort each group
              by it, and press it again to reverse it. Choose Sort to combine up to three columns,
              or to return to the opening order. Choose One list to sort everybody together.
            </li>
          </ul>
        </HelpSection>

        <HelpSection title="Dates">
          <p className="text-muted-foreground">
            Every figure counts the sessions and deadlines from {window}. Change the dates in the
            filters above the table.
          </p>
        </HelpSection>

        <HelpSection title="How each figure is calculated">
          <p className="text-muted-foreground">
            An assignment is due when its deadline fell inside these dates and has passed, including
            any extension the fellow was given.
          </p>
          <HelpRule name="Attendance" notes={["Excused sessions are left out."]}>
            sessions attended ÷ sessions held
          </HelpRule>
          <HelpRule
            name="On-time Arrivals"
            notes={[
              "Excused sessions are left out.",
              "An absence is not a late arrival, so a fellow who missed every session is on time 100% of the time.",
            ]}
          >
            sessions not marked late ÷ sessions held
          </HelpRule>
          <HelpRule name="Deadlines Hit" notes={["Ungraded assignments count."]}>
            assignments handed in by the deadline (or by the extension) ÷ assignments due
          </HelpRule>
          <HelpRule name="Assignments Submitted">
            assignments handed in (late or on time) ÷ assignments due
          </HelpRule>
          <HelpRule
            name="Graded … Completed"
            notes={[
              "An assignment never handed in counts as not complete.",
              "An assignment waiting for a grade is left out of both numbers.",
            ]}
          >
            assignments graded complete ÷ assignments that are due and have a grade
          </HelpRule>
          <HelpRule name="Understanding" notes={["This column is never colored."]}>
            the average level of the checks for understanding answered in these dates
          </HelpRule>
          <p className="text-muted-foreground">All courses adds together the courses shown.</p>
        </HelpSection>
      </PopoverContent>
    </Popover>
  );
}

function HelpSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 border-t border-border pt-2.5 first:border-t-0 first:pt-0">
      <h3 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** One column or group: its name in a fixed column, what it means beside it, so the eye scans down the names. */
function HelpRule({
  name,
  notes,
  children,
}: {
  name: string;
  /** Exceptions to the rule, listed beneath it. */
  notes?: string[];
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-x-3">
      <span className="font-medium">{name}</span>
      <div className="text-muted-foreground">
        {children}
        {notes && (
          <ul className="mt-0.5 list-disc pl-4">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// Columns
// ===========================================================================

/** A figure to sort by: a number, or null for a cell with nothing in it yet, which sorts last. */
type SortValue = number | null;

/**
 * One column of the grid: which band it sits in, what it is called, how it sorts, and what it
 * draws. The header rows, the cells, and the sort all read this one list, so a column cannot be
 * drawn under one heading and sorted by another's figure.
 */
type Column = {
  key: string;
  /** The band heading this column sits under; consecutive columns with the same band share it. */
  band: Band;
  /** What a coloured column measures; absent on a column that is never coloured. */
  measure?: Measure;
  /** A column holding a small whole number, drawn narrower than a figure column and centered. */
  narrow?: boolean;
  title: string;
  sortValue: (fellow: Fellow) => SortValue;
  render: (fellow: Fellow) => CellContent;
};

/**
 * A heading over a run of columns. `archived` marks a finished course's band, drawn with a dotted
 * edge and a marker, because it is only on the screen when somebody chose to read it. `name` is
 * the heading as plain text, for the Sort panel's list of columns.
 */
type Band = { key: string; label: React.ReactNode; name: string; archived?: boolean };

/**
 * What a cell holds: a figure, the line under it, why it is coloured, and how it compares with
 * the whole term.
 *
 * `band` is the cell's colour and `reason` names the rule that gave it, for a screen reader and
 * the tooltip. `mark` is the arrow, and `term` the whole-term figure the tooltip names. A cell with
 * too little behind it to be read has no band and no mark.
 */
type CellContent = {
  value: string;
  detail: string;
  band?: CellBand;
  reason?: string;
  mark?: "above" | "below";
  term?: string;
  title?: string;
};

const NO_FIGURE = "—";
const EMPTY = (detail: string): CellContent => ({ value: NO_FIGURE, detail });

/** A count over one span of dates: how many went right, of how many. */
type Counted = { done: number; of: number };

/**
 * A coloured share cell: the percentage, the counts under it, its band, and its arrow.
 *
 * `term` is null when the dates are the whole term, which leaves nothing to compare against.
 * `share` is the function the rule reads the same figure with, so a cell is never coloured by a
 * different minimum than the group was decided by: `shareOf` for work, `sessionShareOf` for
 * attendance.
 */
function shareCell({
  dates,
  term,
  bar,
  describe,
  empty,
  detail,
  share: read = shareOf,
}: {
  dates: Counted;
  term: Counted | null;
  /** In whole percent. */
  bar: number;
  describe: (under: number) => string;
  empty: string;
  detail?: string;
  share?: (done: number, of: number) => number | null;
}): CellContent {
  const whole = term ? termText(term) : undefined;
  if (dates.of === 0) return { ...EMPTY(empty), term: whole };

  const share = read(dates.done, dates.of);
  const band = shareBand(share, bar);
  const mark = term ? comparison(share, read(term.done, term.of)) : null;

  return {
    value: formatPercent(dates.done / dates.of),
    detail: detail ?? `${dates.done} of ${dates.of}`,
    ...(band === null
      ? {}
      : {
          band,
          reason: band === "green" ? `${bar} percent or over` : describe(bar),
        }),
    mark: mark ?? undefined,
    term: whole,
  };
}

function termText(term: Counted): string | undefined {
  if (term.of === 0) return undefined;
  return `Whole term: ${formatPercent(term.done / term.of)} (${term.done} of ${term.of})`;
}

function fraction(done: number, of: number): SortValue {
  return of === 0 ? null : done / of;
}

/** The sessions a fellow attended, as a count to divide. Excused sessions are in neither number. */
function attended(attendance: RecentAttendance): Counted {
  return { done: attendance.missedOf - attendance.missed, of: attendance.missedOf };
}

/** The sessions a fellow arrived at on time, as a count to divide. */
function arrivedOnTime(attendance: RecentAttendance): Counted {
  return { done: attendance.lateOf - attendance.late, of: attendance.lateOf };
}

/**
 * The work columns of one band: Deadlines Hit, Assignments Submitted, and a Graded … Completed for
 * each kind of work. All courses and each course draw the same columns from different figures, so
 * the two cannot come to divide different things.
 */
function workColumns(
  band: Band,
  categories: readonly CourseUnitCategory[],
  figuresOf: (fellow: Fellow) => { dates: WorkFigures; term: WorkFigures } | undefined,
  bars: Bars,
  wholeTerm: boolean,
): Column[] {
  const column = (
    key: string,
    measure: Measure,
    title: string,
    count: (figures: WorkFigures) => Counted | undefined,
    bar: number,
    describe: (under: number) => string,
    empty: string,
  ): Column => {
    // The fellow's count over the dates and over the term, or null where this band has no figure.
    const counts = (fellow: Fellow) => {
      const figures = figuresOf(fellow);
      const dates = figures && count(figures.dates);
      if (!figures || !dates) return null;
      return { dates, term: wholeTerm ? null : (count(figures.term) ?? null) };
    };

    return {
      key: `${band.key}:${key}`,
      band,
      measure,
      title,
      sortValue: (f) => {
        const counted = counts(f);
        return counted ? fraction(counted.dates.done, counted.dates.of) : null;
      },
      render: (f) => {
        const counted = counts(f);
        if (!counted) return EMPTY(empty);
        return shareCell({ ...counted, bar, describe, empty });
      },
    };
  };

  return [
    column(
      "deadlines",
      "deadlines",
      "Deadlines Hit",
      (figures) => ({ done: figures.onTime.onTime, of: figures.onTime.due }),
      bars.deadlines,
      (under) => `Under ${under} percent of deadlines hit`,
      "nothing due in these dates",
    ),
    column(
      "submitted",
      "submissions",
      "Assignments Submitted",
      (figures) => ({ done: figures.onTime.submitted, of: figures.onTime.due }),
      bars.submitted,
      (under) => `Under ${under} percent of assignments submitted`,
      "nothing due in these dates",
    ),
    ...categories.map((category) =>
      column(
        category,
        "completion",
        completedTitle(category),
        (figures) => {
          const completion = figures.completion[category];
          return completion && { done: completion.complete, of: completion.possible };
        },
        bars.completion[category],
        (under) => `Under ${under} percent of ${completedTitle(category).toLowerCase()}`,
        "nothing graded yet",
      ),
    ),
  ];
}

function columnsFor(
  courses: Course[],
  categories: CourseUnitCategory[],
  measures: ReadonlySet<Measure>,
  bars: Bars,
  wholeTerm: boolean,
  /** The cohort chosen in the address, carried to the gradebook so it opens on the same fellows. */
  cohortParam: string | null,
): Column[] {
  const flags = { key: "flags", label: "Flags", name: "Flags" };
  const attendance = { key: "attendance", label: "Attendance", name: "Attendance" };
  const allCourses = { key: "all", label: "All courses", name: "All courses" };

  const columns: Column[] = [
    /*
      The red cells on the row, counted from the same bands that decided the group, so the count
      follows the course and measure filters as the colors do. It has no measure, so it is never
      colored itself.
    */
    {
      key: "flags",
      band: flags,
      title: "Red Cells",
      narrow: true,
      sortValue: (f) => counted(f, "red"),
      render: (f) => ({ value: String(counted(f, "red")), detail: "" }),
    },
    {
      key: "attendance",
      band: attendance,
      measure: "attendance",
      title: "Attendance",
      sortValue: (f) => fraction(attended(f.attendance.dates).done, f.attendance.dates.missedOf),
      /*
        The excused count sits beside the figure because excused sessions are left out of it, and a
        reader who sees "9 of 10" over a fortnight of eleven sessions should be told where the
        eleventh went.
      */
      render: (f) => {
        const dates = attended(f.attendance.dates);
        const { excused } = f.attendance.dates;
        return shareCell({
          dates,
          term: wholeTerm ? null : attended(f.attendance.term),
          bar: bars.attendance,
          describe: (under) => `Under ${under} percent of sessions attended`,
          empty: "no sessions in these dates",
          share: sessionShareOf,
          detail: excused > 0 ? `${dates.done} of ${dates.of} · ${excused} excused` : undefined,
        });
      },
    },
    {
      key: "arrivals",
      band: attendance,
      measure: "attendance",
      title: "On-time Arrivals",
      sortValue: (f) => fraction(arrivedOnTime(f.attendance.dates).done, f.attendance.dates.lateOf),
      render: (f) =>
        shareCell({
          dates: arrivedOnTime(f.attendance.dates),
          term: wholeTerm ? null : arrivedOnTime(f.attendance.term),
          bar: bars.arrivals,
          describe: (under) => `Under ${under} percent of sessions arrived at on time`,
          empty: "no sessions in these dates",
          share: sessionShareOf,
        }),
    },
    /*
      Passing sittings against what the program asks for so far: the smaller of the sittings taken
      and its minimum, so one sitting passed reads "1 of 1". Over the fellow's whole record
      whatever the dates, so it carries no arrow. Drawn only for a program that asks for the GCF.
    */
    ...(bars.gcf.required
      ? [
          {
            key: "gcf",
            band: { key: "gcf", label: "GCF", name: "GCF" },
            measure: "gcf" as const,
            title: "Passing Sittings",
            // Furthest short of what is needed so far first, then fewest passing among equals.
            sortValue: (f: Fellow) =>
              f.gcf && f.gcf.taken > 0 ? f.gcf.passing - f.gcf.of + f.gcf.passing / 1000 : null,
            render: (f: Fellow): CellContent => {
              const reading = f.gcf;
              if (!reading || reading.taken === 0) return EMPTY("not sat yet");
              const band = gcfBand(reading);
              return {
                value: `${reading.passing} of ${reading.of}`,
                detail: `${reading.taken} ${reading.taken === 1 ? "sitting" : "sittings"}`,
                ...(band === null
                  ? {}
                  : {
                      band,
                      reason:
                        band === "green"
                          ? `At or above ${bars.gcf.proctored} proctored or ${bars.gcf.mock} mock in every sitting needed so far`
                          : `Fewer sittings at or above ${bars.gcf.proctored} proctored or ${bars.gcf.mock} mock than needed so far`,
                    }),
              };
            },
          },
        ]
      : []),
    ...workColumns(allCourses, categories, (f) => f.standing, bars, wholeTerm),
  ];

  courses.forEach((course) => {
    /*
      The course's name opens its gradebook on the Assignments tab. A course with no assignments
      opens on the first kind of work it has instead, and one with only checks for understanding on
      the Overview, because an empty tab would read as grades gone missing.
    */
    let tab: GradebookTab = "overview";
    if (course.categories.includes("MODULE")) tab = "MODULE";
    else if (course.categories.length > 0) tab = course.categories[0]!;
    const params = new URLSearchParams();
    if (tab !== "overview") params.set("tab", tab);
    if (cohortParam) params.set("cohort", cohortParam);
    const query = params.toString();
    const band: Band = {
      key: `course:${course.id}`,
      name: course.name,
      archived: course.archived,
      label: (
        <>
          <Link
            href={query ? `${gradebookHref(course.id)}?${query}` : gradebookHref(course.id)}
            className="truncate hover:underline"
          >
            {course.name}
          </Link>
          {course.archived && (
            <span className="shrink-0 rounded-sm border border-dotted border-muted-foreground/60 px-1 text-[10px] font-normal text-muted-foreground">
              Archived
            </span>
          )}
        </>
      ),
    };
    const reading = (f: Fellow) => f.courses[course.id];

    if (course.hasWork) {
      columns.push(...workColumns(band, course.categories, reading, bars, wholeTerm));
    }

    if (course.hasChecks) {
      columns.push({
        key: `course:${course.id}:understanding`,
        band,
        title: "Understanding",
        sortValue: (f) => reading(f)?.checks?.averageLevel ?? null,
        render: (f) => {
          const checks = reading(f)?.checks;
          if (!checks || checks.checks === 0) return EMPTY("none answered in these dates");
          if (checks.averageLevel === null) return EMPTY("waiting on a review");
          return {
            value: checks.averageLevel.toFixed(1),
            detail: CATEGORY_LABEL[Math.round(checks.averageLevel) as CheckCategory],
            title: `${checks.checks} ${checks.checks === 1 ? "check" : "checks"} answered in these dates`,
          };
        },
      });
    }
  });

  /*
    A coloured column of a measure left out keeps its figure and its arrow and loses its colour, so
    a row shows only the reasons that placed the fellow. The rule text goes with the colour, since
    the rule was not read.
  */
  return columns.map((column) => {
    if (!column.measure || measures.has(column.measure)) return column;
    return {
      ...column,
      render: (fellow) => {
        const { value, detail, mark, term, title } = column.render(fellow);
        return { value, detail, mark, term, title };
      },
    };
  });
}

// ===========================================================================
// The summary
// ===========================================================================

/**
 * One row per coloured column of the attendance and All courses bands: how much of the roster is
 * at or above the bar in it, across the shown courses and in each course alone.
 *
 * **A share of the fellows with a figure**, and the cell says how many that is, because "80
 * percent" over three fellows and over thirty are different findings. A column nobody has a figure
 * in yet shows a dash rather than a percentage of nobody.
 *
 * **One column per shown course with released work, beside All courses**, so a row answers
 * whether one course is going better than another. With one such course its column would repeat
 * All courses, so it is not drawn. Attendance belongs to the program, so its rows sit under their own heading and leave
 * the course columns empty.
 */
function MeetingSummary({ shares, courses }: { shares: MeetingShare[]; courses: Course[] }) {
  const groups = [
    {
      title: "Program",
      shares: shares.filter((share) => share.measure === "attendance" || share.measure === "gcf"),
    },
    {
      title: "Coursework",
      shares: shares.filter((share) => share.measure !== "attendance" && share.measure !== "gcf"),
    },
  ].filter((group) => group.shares.length > 0);
  /*
    A course with no released work has no figure on any row, and the attendance rows have none in
    any course, so neither is given columns that would stand empty from top to bottom.
  */
  const withWork = courses.filter((course) => course.hasWork);
  const courseworkShown = groups.some((group) => group.title === "Coursework");
  const courseColumns = courseworkShown && withWork.length > 1 ? withWork : [];

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-medium">Performance Summary</h2>
        <p className="text-xs text-muted-foreground">Share of fellows meeting the bar</p>
      </div>
      <div className="w-fit max-w-full overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={stickyColumn}>
                <span className="sr-only">Measure</span>
              </TableHead>
              <TableHead className="text-right">All courses</TableHead>
              {courseColumns.map((course) => (
                <TableHead key={course.id} className="text-right">
                  {/* Capped on a phone and wrapped as the row titles are; see the note there. */}
                  <div className="no-scrollbar max-sm:ml-auto max-sm:max-w-32 max-sm:overflow-x-auto max-sm:whitespace-normal">
                    <TwoLines label={course.name} />
                  </div>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          {groups.map((group, index) => (
            <TableBody key={group.title}>
              <TableRow className={cn("hover:bg-transparent", index > 0 && "border-t")}>
                <TableHead
                  scope="rowgroup"
                  colSpan={courseColumns.length + 2}
                  className="h-auto bg-muted/40 py-1.5 text-xs"
                >
                  {/* Sticky so the heading stays readable while the course columns scroll sideways. */}
                  <span className="sticky left-2">{group.title}</span>
                </TableHead>
              </TableRow>
              {group.shares.map((share) => (
                <TableRow key={share.key}>
                  <TableHead
                    scope="row"
                    className={cn(stickyColumn, "font-medium text-foreground")}
                  >
                    {/*
                      On a phone the title is capped, so a long title cannot widen the column past
                      the figures beside it. It may wrap at the one space `halves` chooses, and a
                      half still too wide scrolls sideways inside its cell, as a fellow's name does
                      in the grid. The cap sits on this block because a table cell's own max-width
                      does not hold against text that cannot wrap.
                    */}
                    <div className="no-scrollbar max-sm:max-w-36 max-sm:overflow-x-auto max-sm:whitespace-normal">
                      <TwoLines label={share.title} />
                    </div>
                  </TableHead>
                  <MeetingCell count={share} />
                  {courseColumns.map((course) => (
                    <MeetingCell key={course.id} count={share.courses[course.id]} />
                  ))}
                </TableRow>
              ))}
            </TableBody>
          ))}
        </Table>
      </div>
    </section>
  );
}

/** One figure of the summary: the share, and the count behind it. Empty where the row has no figure for the column. */
function MeetingCell({ count }: { count: MeetingCount | undefined }) {
  if (!count) return <TableCell />;
  if (count.counted === 0) {
    return <TableCell className="text-right text-muted-foreground">—</TableCell>;
  }
  return (
    <TableCell className="text-right tabular-nums">
      <div>{formatPercent(count.meeting / count.counted)}</div>
      <div className="text-xs text-muted-foreground">
        {count.meeting} of {count.counted}
      </div>
    </TableCell>
  );
}

// ===========================================================================
// Sorting
// ===========================================================================

/**
 * More red cells first, then the lower share of deadlines hit, then the lower attendance. Every coloured cell the group read is counted, so a fellow placed by one cell sorts
 * by it as well.
 */
function worstFirst(a: Fellow, b: Fellow): number {
  return (
    counted(b, "red") - counted(a, "red") ||
    deadlineShare(a) - deadlineShare(b) ||
    (attendedShare(a.attendance.dates) ?? 1) - (attendedShare(b.attendance.dates) ?? 1)
  );
}

function counted(fellow: Fellow, band: CellBand): number {
  return fellow.standing.bands.filter((candidate) => candidate === band).length;
}

function deadlineShare(fellow: Fellow): number {
  const { onTime, due } = fellow.standing.dates.onTime;
  return due === 0 ? 1 : onTime / due;
}

function fellowName(fellow: Fellow): string {
  const { student } = fellow;
  return student.displayName ?? student.githubUsername ?? student.email ?? "Unnamed";
}

/**
 * A label that can break at the one space `halves` chooses and nowhere else. The parent decides
 * whether it breaks at all, through its own `white-space`.
 */
function TwoLines({ label }: { label: string }) {
  return (
    <>
      {halves(label).map((half, index) => (
        <React.Fragment key={`${index}:${half}`}>
          {index > 0 && " "}
          <span className="whitespace-nowrap">{half}</span>
        </React.Fragment>
      ))}
    </>
  );
}

/**
 * A label (a fellow's name, a title in the summary, or a course's name) cut in two at the space
 * that leaves the longer part shortest, or the whole label when it has no space. Its longer line is
 * the shortest, in characters, that any split into two lines allows, so a label that can fit its
 * column in two lines almost always does.
 */
function halves(name: string): string[] {
  const words = name.split(" ");
  if (words.length < 2) return [name];

  const longerPart = (cut: number) =>
    Math.max(words.slice(0, cut).join(" ").length, words.slice(cut).join(" ").length);
  let best = 1;
  for (let cut = 2; cut < words.length; cut += 1) {
    if (longerPart(cut) < longerPart(best)) best = cut;
  }
  return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
}

// ===========================================================================
// The table
// ===========================================================================

/**
 * The width of the fellow column, of every figure column, and of a count column, as variables the
 * `<col>`s and the table's own width read.
 */
const COLUMN_WIDTHS =
  "[--fellow-w:7rem] [--figure-w:6.5rem] [--narrow-w:4.5rem] sm:[--fellow-w:13rem] sm:[--figure-w:8.5rem]";

/** The width variable of one column. */
function widthOf(column: Column): string {
  return column.narrow ? "var(--narrow-w)" : "var(--figure-w)";
}

/**
 * A band's edge in the header, painted by the header cell itself.
 *
 * The table collapses its borders, and in that model a border belongs to the table's grid rather
 * than to the cell, so when the header sticks to the top Safari leaves a `border-l` behind and the
 * rows scrolling beneath show through the gap, group headings included. A pseudo-element is part
 * of the cell and travels with it. `relative` gives the pseudo-element the cell to sit in, and
 * `pointer-events-none` keeps it from swallowing a press on the sort button underneath.
 * `-left-px` centres the two-pixel line on the line between the columns, where the body's
 * collapsed border sits half in each column; at `left-0` the header's line sat a pixel to the
 * right of the body's.
 */
const HEADER_EDGE =
  "relative before:pointer-events-none before:absolute before:inset-y-0 before:-left-px before:border-l-2";
const HEADER_EDGE_SOLID = `${HEADER_EDGE} before:border-border`;
const HEADER_EDGE_DOTTED = `${HEADER_EDGE} before:border-dotted before:border-muted-foreground/60`;
const HEADER_BRACKET = `${HEADER_EDGE_DOTTED} before:-right-px before:border-r-2 before:border-t-2`;

/** The grid: one table, its groups as runs of rows under a heading row each. */
function PerformanceGrid({
  tableRef,
  programId,
  columns,
  sections,
  cohortName,
  sort,
  onSort,
}: {
  /** The `<table>` the Download CSV button above the grid reads. */
  tableRef: React.Ref<HTMLTableElement>;
  programId: string;
  columns: Column[];
  sections: Section[];
  cohortName: Map<string, string>;
  sort: SortLevel[];
  /** A press on a column's header, by the column's key. */
  onSort: (key: string) => void;
}) {
  // Consecutive columns under one band heading, in order.
  const bands: (Band & { span: number })[] = [];
  for (const column of columns) {
    const last = bands[bands.length - 1];
    if (last?.key === column.band.key) last.span += 1;
    else bands.push({ ...column.band, span: 1 });
  }
  const bandStarts = new Set(
    columns.filter((column, i) => columns[i - 1]?.band.key !== column.band.key).map((c) => c.key),
  );
  /*
    The line a column draws on its left: solid where a band begins, dotted where an archived
    course's band begins, and none inside a band. The band after an archived one keeps its own
    solid line, so the dotted run reads as one bracket around the finished course. The body's rows
    never stick to the top, so their cells keep a plain border; the header's are painted by the
    cell, see `HEADER_EDGE`.
  */
  const edgeOf = (column: Column) =>
    bandStarts.has(column.key)
      ? column.band.archived
        ? "border-l-2 border-dotted border-muted-foreground/60"
        : "border-l-2 border-border"
      : null;
  const headerEdgeOf = (column: Column) =>
    bandStarts.has(column.key)
      ? column.band.archived
        ? HEADER_EDGE_DOTTED
        : HEADER_EDGE_SOLID
      : null;

  return (
    // As wide as the grid and no wider, so a program with one course is not a narrow table inside
    // a page-wide border; the table scrolls sideways inside it once it outgrows the page.
    <div className="w-fit max-w-full overflow-hidden rounded-lg border border-border">
      <Table
        ref={tableRef}
        className={cn("table-fixed", COLUMN_WIDTHS)}
        style={{
          width: `calc(${["var(--fellow-w)", ...columns.map(widthOf)].join(" + ")})`,
        }}
      >
        <colgroup>
          <col style={{ width: "var(--fellow-w)" }} />
          {columns.map((column) => (
            <col key={column.key} style={{ width: widthOf(column) }} />
          ))}
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead
              rowSpan={2}
              className={cn(stickyColumn, "align-bottom")}
              aria-sort={ariaSortFor(sort, "name")}
            >
              <SortButton label="Fellow" sortKey="name" sort={sort} onSort={onSort} />
            </TableHead>
            {bands.map((band) => (
              <TableHead
                key={band.key}
                colSpan={band.span}
                className={cn("h-8 text-xs", band.archived ? HEADER_BRACKET : HEADER_EDGE_SOLID)}
              >
                <span className="flex min-w-0 items-center gap-1.5">{band.label}</span>
              </TableHead>
            ))}
          </TableRow>
          <TableRow>
            {columns.map((column) => (
              <TableHead
                key={column.key}
                aria-sort={ariaSortFor(sort, column.key)}
                className={cn(
                  "h-auto py-1.5 align-bottom text-xs font-normal whitespace-normal",
                  headerEdgeOf(column),
                )}
              >
                <SortButton label={column.title} sortKey={column.key} sort={sort} onSort={onSort} />
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        {sections.map((section, index) => (
          <TableBody key={section.key}>
            {section.bucket !== null && (
              /*
                The group's heading, across the whole row. The text is sticky at the left edge so it
                stays readable while the course bands scroll sideways, as the fellow column does.
                An `h2`, as each group's heading was before the groups became one table, so a
                screen reader's list of headings still reaches every group.
              */
              <TableRow className={cn("hover:bg-transparent", index > 0 && "border-t")}>
                <TableHead
                  scope="rowgroup"
                  colSpan={columns.length + 1}
                  className="h-auto bg-muted/40 py-2 font-normal whitespace-normal"
                  data-csv={`${PERFORMANCE_BUCKET_LABEL[section.bucket]} · ${section.fellows.length}`}
                >
                  <div className="sticky left-2 flex w-fit max-w-[min(42rem,80vw)] flex-col gap-0.5">
                    <h2 className="text-sm font-medium">
                      {PERFORMANCE_BUCKET_LABEL[section.bucket]} · {section.fellows.length}
                    </h2>
                    <span className="text-xs text-muted-foreground max-sm:hidden">
                      {BUCKET_DESCRIPTION[section.bucket]}
                    </span>
                  </div>
                </TableHead>
              </TableRow>
            )}
            {section.fellows.map((fellow) => (
              <TableRow key={fellow.enrollmentId}>
                {/*
                  The fellow column stays put while the course bands scroll beneath it, because a
                  row of figures without a name beside it is a row nobody can act on.
                */}
                {/*
                  On a phone the name may wrap at one space only, the one `halves` chooses, so it
                  takes at most two lines; a half too wide for the column scrolls sideways inside
                  the link. A name with no spaces, such as an email address standing in for a
                  missing display name, is one half and scrolls.
                */}
                <TableCell className={stickyColumn} data-csv={fellowName(fellow)}>
                  <div className="flex items-center gap-3">
                    <Avatar className="size-8 max-sm:hidden">
                      <AvatarFallback className="bg-primary/10 text-xs font-medium text-primary">
                        {initials(fellow.student.displayName)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="flex min-w-0 flex-col">
                      <Link
                        href={programStudentHref(programId, fellow.student.id)}
                        className="no-scrollbar font-medium whitespace-normal hover:underline max-sm:overflow-x-auto sm:truncate"
                      >
                        <TwoLines label={fellowName(fellow)} />
                      </Link>
                      <span className="truncate text-xs text-muted-foreground max-sm:hidden">
                        {fellow.cohortId === null
                          ? "No cohort"
                          : (cohortName.get(fellow.cohortId) ?? "Unknown cohort")}
                      </span>
                    </div>
                  </div>
                </TableCell>
                {columns.map((column) => (
                  <Cell
                    key={column.key}
                    edge={edgeOf(column)}
                    centered={column.narrow}
                    content={column.render(fellow)}
                  />
                ))}
              </TableRow>
            ))}
          </TableBody>
        ))}
      </Table>
    </div>
  );
}

/**
 * One figure in the grid, with its cell filled green or red by its band, and an arrow
 * where the figure sits well above or below the fellow's whole term.
 *
 * **No rule text on the screen**, so a row of coloured cells stays as compact as a row of plain
 * ones and the figure is what the eye lands on. The rule and the whole-term figure are still in the
 * cell for a screen reader, and in the tooltip for anybody who hovers, so neither the colour nor
 * the arrow is the only way to know what it says.
 */
function Cell({
  edge,
  centered,
  content,
}: {
  edge: string | null;
  centered?: boolean;
  content: CellContent;
}) {
  const { value, detail, band, reason, mark, term, title } = content;
  const tooltip = [title ?? reason, term].filter(Boolean).join("\n") || undefined;

  return (
    <TableCell
      className={cn(
        edge,
        band === "red" && "bg-destructive/10 text-destructive",
        band === "green" && "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
      )}
      title={tooltip}
      // The figure alone, so the column sorts and sums; the detail line beneath it is left out.
      data-csv={value}
    >
      <div className={cn("flex min-w-0 flex-col", centered && "items-center")}>
        <span className="flex items-center gap-1 text-sm tabular-nums">
          {value}
          {mark === "above" && <ArrowUp className="size-3.5 shrink-0" aria-hidden />}
          {mark === "below" && <ArrowDown className="size-3.5 shrink-0" aria-hidden />}
        </span>
        <span className="truncate text-xs opacity-70">{detail}</span>
        {band === "red" && <span className="sr-only">Red: {reason}</span>}
        {band === "green" && <span className="sr-only">Green: {reason}</span>}
        {mark === "above" && <span className="sr-only">Above the whole term. {term}</span>}
        {mark === "below" && <span className="sr-only">Below the whole term. {term}</span>}
      </div>
    </TableCell>
  );
}
