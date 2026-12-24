"use client";

import { CircleAlert, CircleCheck, CircleX } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { CsvDownload, tableCsv } from "@/components/csv-download";
import { CourseFilter } from "@/components/instructor/course-filter";
import { HelpTip } from "@/components/help-tip";
import { ariaSortFor, SortButton, SortMenu, useHeaderSort } from "@/components/sort-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { ExpandableFrame } from "@/components/ui/expandable-frame";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  stickyColumn,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { CourseUnitCategory } from "@/lib/generated/prisma/enums";
import { DRIFT_RULE } from "@/lib/attendance/summary";
import { programStudentHref } from "@/lib/links";
import { displayNameOf, initials } from "@/lib/people";
import { underBar } from "@/lib/programs/bars";
import { COURSES_PARAM } from "@/lib/programs/performance";
import {
  allowanceLabel,
  crossingAfter,
  daysBetween,
  shareAfter,
  spareOf,
  TOTAL_MAX,
  TOTAL_PARAMS,
  TRAJECTORY_RULE,
  TRAJECTORY_STATE_LABEL,
  trajectorySentence,
  type Projection,
  type Tally,
  type TrajectoryState,
  gcfSentence,
  gcfState,
} from "@/lib/programs/trajectory";
import type { GcfReading } from "@/lib/gcf";
import { addSchoolDays, formatSchoolDayShort, type SchoolDay } from "@/lib/school-time";
import {
  offeredLevels,
  sortRows,
  type SortLevel,
  type SortOption,
  type SortValue,
} from "@/lib/table-sort";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

type Trajectory = RouterOutputs["programs"]["trajectory"];
type Figure = Trajectory["fellows"][number]["figures"][number];
type Detail = NonNullable<Trajectory["detail"]>;

const percent = (share: number) => `${Math.round(share * 100)}%`;
const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;

/** Projects and assessments have too few pieces of work for a share over time to mean anything. */
const COUNTED_ONE_BY_ONE: readonly CourseUnitCategory[] = ["PROJECT", "ASSESSMENT"];

/** What each total input is called: the work it counts, as instructors name it. */
const TOTAL_LABEL: Record<CourseUnitCategory, string> = {
  MODULE: "Assignments this year",
  PROJECT: "Project deliverables this year",
  ASSESSMENT: "Assessment parts this year",
};

const STATE_ICON: Record<TrajectoryState, typeof CircleCheck> = {
  "on-pace": CircleCheck,
  reachable: CircleAlert,
  "out-of-reach": CircleX,
};

const STATE_TONE: Record<TrajectoryState, string> = {
  "on-pace": "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  reachable: "bg-amber-500/15 text-amber-900 dark:text-amber-200",
  "out-of-reach": "bg-destructive/10 text-destructive",
};

/** A figure's state as a word with an icon, so the state never rests on color alone. */
export function StatePill({ state }: { state: TrajectoryState }) {
  const Icon = STATE_ICON[state];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        STATE_TONE[state],
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {TRAJECTORY_STATE_LABEL[state]}
    </span>
  );
}

/**
 * The course filter and the totals for the year that the projections are made with.
 *
 * **The totals are estimates until an instructor changes them.** Work a course has not released is
 * not in the database, so each total starts as the work due so far carried forward at the rate it
 * has come due; see `estimatedTotal`. A changed total is kept in the address, like the course
 * filter, so it survives a reload and can be linked, and it is saved nowhere else.
 */
export function TrajectoryFilters({
  data,
  states = false,
}: {
  data: Trajectory;
  /** Whether to list the three states under the totals, for the Fellows › Trends table. */
  states?: boolean;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium">Filters</h2>
      <div>
        <CourseFilter
          courses={data.courses}
          programArchived={data.programArchived}
          remember={false}
        />
      </div>
      {data.totals.length > 0 && (
        <div className="flex flex-wrap items-end gap-3">
          {data.totals.map((entry) => (
            // Keyed on the total too, so a new estimate from the server replaces what the box holds.
            <TotalInput key={`${entry.category}:${entry.total}`} entry={entry} />
          ))}
        </div>
      )}
      {data.totals.length > 0 && (
        <p className="max-w-2xl text-xs text-muted-foreground">
          Change a total to the number you expect, and every projection uses it.
        </p>
      )}
      {states && (
        <p className="flex flex-wrap gap-2 text-xs">
          <StatePill state="on-pace" />
          <StatePill state="reachable" />
          <StatePill state="out-of-reach" />
        </p>
      )}
      {data.totals.length > 0 && (
        <p className="max-w-2xl text-xs text-muted-foreground">
          Estimated from the work due so far. Recent pace is a fellow&apos;s performance over the
          last {TRAJECTORY_RULE.recentWeeks} weeks, up to today.
        </p>
      )}
    </section>
  );
}

function TotalInput({ entry }: { entry: Trajectory["totals"][number] }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const param = TOTAL_PARAMS[entry.category];
  const [value, setValue] = useState(String(entry.total));
  const id = `total-${param}`;

  /*
    The estimate is written as no parameter at all, so a total nobody chose keeps following the
    work as it comes due. A blank box, or a total under the work already due, goes back to it.
  */
  function commit() {
    const params = new URLSearchParams(searchParams.toString());
    const total = value.trim() === "" ? NaN : Number(value);
    const chosen =
      Number.isInteger(total) &&
      total > 0 &&
      total <= TOTAL_MAX &&
      total >= entry.dueSoFar &&
      total !== entry.estimate;
    if (chosen) params.set(param, String(total));
    else {
      params.delete(param);
      setValue(String(entry.estimate));
    }
    if (params.toString() === searchParams.toString()) return;
    const query = params.toString();
    router.replace(query ? `?${query}` : "?", { scroll: false });
  }

  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
        {TOTAL_LABEL[entry.category]}
      </Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={entry.dueSoFar}
        max={TOTAL_MAX}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => event.key === "Enter" && commit()}
        className="h-8 w-28"
      />
    </div>
  );
}

/**
 * One fellow's whole-program figures: each one over the year so far and carried to the end.
 *
 * **A line chart for the figures counted many times**, attendance and the assignments, and a row
 * of boxes for projects and assessments, where a share of four is one piece of work and a rate
 * would describe nothing. Each figure's sentence says what reaching its bar takes.
 */
export function FellowTrajectory({ data, id }: { data: Trajectory; id?: string }) {
  const fellow = data.fellows[0];
  const detail = data.detail;

  return (
    <section id={id} className="flex scroll-mt-(--outline-offset) flex-col gap-3">
      <h2 className="flex items-center gap-1.5 text-lg font-semibold">
        Whole program
        <HelpTip>
          Each figure over every week so far, and where it finishes if the pace of the last{" "}
          {TRAJECTORY_RULE.recentWeeks} weeks holds. Sessions still to come are counted from the
          schedule. Work still to come is the total for the year less the work due so far.
        </HelpTip>
      </h2>
      <TrajectoryFilters data={data} />
      {!fellow || !detail ? (
        <p className="text-sm">This fellow is not on the roster.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {fellow.figures.map((figure) =>
            figure.category && COUNTED_ONE_BY_ONE.includes(figure.category) ? (
              <ItemsCard
                key={figure.key}
                figure={figure}
                items={detail.items[figure.category] ?? []}
                weeksRemaining={data.weeksRemaining}
                rate={detail.rates[figure.key]}
              />
            ) : (
              <ChartCard
                key={figure.key}
                figure={figure}
                detail={detail}
                data={data}
                rate={figure.repairable ? detail.rates[figure.key] : undefined}
              />
            ),
          )}
          {fellow.gcf && (
            <GcfCard
              reading={fellow.gcf}
              requirement={data.gcf}
              sittings={detail.sittings}
              weeksRemaining={data.weeksRemaining}
            />
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The fellow's GCF against the program's requirement: one box per sitting in the order sat, and a
 * dashed box for each passing sitting still needed. A sitting with an integrity flag is drawn and
 * marked, and never counts.
 */
function GcfCard({
  reading,
  requirement,
  sittings,
  weeksRemaining,
}: {
  reading: GcfReading;
  requirement: Trajectory["gcf"];
  sittings: Detail["sittings"];
  weeksRemaining: number;
}) {
  const needed = Math.max(0, requirement.minimum - reading.passing);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">GCF</h3>
        <StatePill state={gcfState(reading, weeksRemaining)} />
      </div>
      <ul className="flex flex-wrap gap-1.5" aria-label="GCF sittings, one box each">
        {sittings.map((sitting, index) => {
          const label = `${sitting.kind === "PROCTORED" ? "Proctored" : "Mock"}, ${formatSchoolDayShort(sitting.takenOn)}: ${sitting.score}${
            sitting.integrityFlagged
              ? ", integrity flag, not counted"
              : sitting.passed
                ? ", reached the score"
                : ", under the score"
          }`;
          return (
            <li key={`${sitting.takenOn}:${sitting.kind}:${index}`}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={label}
                      className={cn(
                        "grid size-8 place-items-center rounded-md text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring",
                        sitting.integrityFlagged
                          ? "bg-muted"
                          : sitting.passed
                            ? "bg-emerald-500/15"
                            : "bg-destructive/15",
                      )}
                    />
                  }
                >
                  {sitting.integrityFlagged ? "!" : sitting.passed ? "✓" : "✕"}
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            </li>
          );
        })}
        {Array.from({ length: needed }, (_, index) => (
          <li
            key={`needed-${index}`}
            className="grid size-8 place-items-center rounded-md border border-dashed border-border text-xs text-muted-foreground"
            aria-label="A passing sitting still needed"
          >
            {reading.passing + index + 1}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        ✓ reached the score · ✕ under it · ! integrity flag, not counted · dashed: still needed
      </p>
      <p className="text-sm">{gcfSentence(reading, requirement)}</p>
    </div>
  );
}

/**
 * One figure on a fellow's record: the roster cell's count as its first line, so the record and
 * the Fellows › Trends grid say the same thing, then the chart or boxes, then the sentence.
 */
function FigureCard({
  figure,
  sentence,
  children,
}: {
  figure: Figure;
  sentence: string;
  children: React.ReactNode;
}) {
  const allowance = allowanceLabel(figure);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{figure.title}</h3>
        {figure.projection && <StatePill state={figure.projection.state} />}
      </div>
      {allowance && (
        <p className="text-2xl font-semibold tabular-nums">
          {allowance.charAt(0).toUpperCase() + allowance.slice(1)}
        </p>
      )}
      {children}
      <p className="text-sm">{sentence}</p>
    </div>
  );
}

function ChartCard({
  figure,
  detail,
  data,
  rate,
}: {
  figure: Figure;
  detail: Detail;
  data: Trajectory;
  rate: number | undefined;
}) {
  return (
    <FigureCard figure={figure} sentence={trajectorySentence(figure, data.weeksRemaining, rate)}>
      <TrajectoryChart
        figure={figure}
        days={detail.days}
        history={detail.history[figure.key] ?? []}
        termStart={data.termStart}
        today={data.today}
        programEnd={data.programEnd}
      />
    </FigureCard>
  );
}

const ITEM_STYLE = {
  complete: { mark: "✓", tone: "bg-emerald-500/15", label: "graded complete" },
  incomplete: { mark: "✕", tone: "bg-destructive/15", label: "graded incomplete" },
  missing: { mark: "✕", tone: "bg-destructive/15", label: "not handed in" },
  ungraded: { mark: "…", tone: "bg-muted", label: "handed in, waiting for a grade" },
  extended: { mark: "…", tone: "bg-muted", label: "not handed in, under an extension" },
} as const;

/** The most boxes drawn for work still to come; any more are counted in words. */
const LATER_DRAWN = 30;

function ItemsCard({
  figure,
  items,
  weeksRemaining,
  rate,
}: {
  figure: Figure;
  items: Detail["items"][CourseUnitCategory] & object;
  weeksRemaining: number;
  rate: number | undefined;
}) {
  // Work waiting on a grade or an extension is drawn among the items and counted as still to come.
  const waiting = items.filter((item) => item.state === "ungraded" || item.state === "extended");
  const later = Math.max(0, (figure.projection?.remaining ?? 0) - waiting.length);
  return (
    <FigureCard figure={figure} sentence={trajectorySentence(figure, weeksRemaining, rate)}>
      <ul className="flex flex-wrap gap-1.5" aria-label={`${figure.title}, one box each`}>
        {items.map((item) => {
          const style = ITEM_STYLE[item.state];
          return (
            <li key={item.id}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`${item.title}: ${style.label}`}
                      className={cn(
                        "grid size-8 place-items-center rounded-md text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring",
                        style.tone,
                      )}
                    />
                  }
                >
                  {style.mark}
                </TooltipTrigger>
                <TooltipContent>
                  {item.title}: {style.label}
                </TooltipContent>
              </Tooltip>
            </li>
          );
        })}
        {Array.from({ length: Math.min(later, LATER_DRAWN) }, (_, index) => (
          <li
            key={`later-${index}`}
            className="grid size-8 place-items-center rounded-md border border-dashed border-border text-xs text-muted-foreground"
            aria-label="Expected later in the program"
          >
            {items.length + index + 1}
          </li>
        ))}
        {later > LATER_DRAWN && (
          <li className="flex h-8 items-center px-1 text-xs text-muted-foreground">
            +{later - LATER_DRAWN} more expected
          </li>
        )}
      </ul>
      <p className="text-xs text-muted-foreground">
        ✓ complete · ✕ incomplete or not handed in · … waiting · dashed: expected later
      </p>
    </FigureCard>
  );
}

/** One point the chart can be read at: a week behind today, or a week ahead of it. */
type Reading =
  | { kind: "past"; day: SchoolDay; share: number; tally: Tally }
  | { kind: "future"; day: SchoolDay; pace: number; best: number };

const W = 360;
const H = 200;
const PAD = { left: 38, right: 56, top: 14, bottom: 24 };

/**
 * One figure as a line over the year, with its bar, and two dashed lines from today to the end:
 * the recent pace kept up, and a perfect record. A dot on the bar marks the earliest the fellow
 * could meet it, when they are under it today.
 *
 * **Hovering or pressing the arrow keys reads any week** in the line under the chart, which
 * otherwise reads today.
 */
export function TrajectoryChart({
  figure,
  days,
  history,
  termStart,
  today,
  programEnd,
}: {
  figure: Figure;
  days: SchoolDay[];
  history: Tally[];
  termStart: SchoolDay;
  today: SchoolDay;
  programEnd: SchoolDay;
}) {
  const projection: Projection | null = figure.projection;
  const span = Math.max(1, daysBetween(termStart, programEnd));
  const daysLeft = Math.max(0, daysBetween(today, programEnd));

  const readings: Reading[] = [];
  days.forEach((day, index) => {
    const tally = history[index];
    if (tally && tally.of > 0)
      readings.push({ kind: "past", day, share: tally.done / tally.of, tally });
  });
  if (projection && daysLeft > 0) {
    for (let step = 7; step < daysLeft + 7; step += 7) {
      const day = addSchoolDays(today, Math.min(step, daysLeft));
      const extra = (projection.remaining * Math.min(step, daysLeft)) / daysLeft;
      readings.push({
        kind: "future",
        day,
        pace: shareAfter(figure.term, extra, projection.pace),
        best: shareAfter(figure.term, extra, 1),
      });
    }
  }

  const todayIndex = readings.findLastIndex((reading) => reading.kind === "past");
  const [active, setActive] = useState<number | null>(null);

  if (readings.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing counted yet.</p>;
  }
  if (!projection) {
    // Only the attendance figures go unread with something counted: they keep a minimum of sessions.
    return (
      <p className="text-sm text-muted-foreground">
        {plural(figure.term.of, figure.unit)} counted so far. A share is read once{" "}
        {DRIFT_RULE.windowNeedsAtLeast} have been.
      </p>
    );
  }

  const lowest = Math.min(
    figure.bar / 100,
    projection.finish,
    ...readings.map((reading) => (reading.kind === "past" ? reading.share : reading.pace)),
  );
  const floor = Math.max(0, Math.min(0.4, Math.floor((lowest - 0.05) * 5) / 5));
  const x = (day: SchoolDay) =>
    PAD.left + ((W - PAD.left - PAD.right) * daysBetween(termStart, day)) / span;
  const y = (share: number) =>
    PAD.top + (H - PAD.top - PAD.bottom) * (1 - (share - floor) / (1 - floor));
  const path = (points: [SchoolDay, number][]) =>
    points
      .map(
        ([day, share], index) =>
          `${index === 0 ? "M" : "L"}${x(day).toFixed(1)} ${y(share).toFixed(1)}`,
      )
      .join("");

  const past = readings.filter((reading) => reading.kind === "past");
  const future = readings.filter((reading) => reading.kind === "future");
  const now = shareAfter(figure.term, 0, 1);
  const pacePath = path([
    [today, now],
    ...future.map((r) => [r.day, r.pace] as [SchoolDay, number]),
  ]);
  const bestPath = path([
    [today, now],
    ...future.map((r) => [r.day, r.best] as [SchoolDay, number]),
  ]);
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].filter((tick) => tick >= floor);

  const crossing = underBar(now, figure.bar)
    ? crossingAfter(figure.term, projection.remaining, figure.bar)
    : null;
  const crossDay =
    crossing !== null && crossing > 0 && projection.remaining > 0
      ? addSchoolDays(today, Math.ceil((crossing / projection.remaining) * daysLeft))
      : null;

  const barY = y(figure.bar / 100);
  const endY = y(projection.finish);
  const endLabelY = Math.abs(endY - barY) < 13 ? (endY > barY ? barY + 17 : barY - 9) : endY + 4;

  const shown = readings[active ?? todayIndex] ?? readings[0];

  function pick(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * W;
    let nearest = 0;
    readings.forEach((reading, index) => {
      if (Math.abs(x(reading.day) - at) < Math.abs(x(readings[nearest].day) - at)) nearest = index;
    });
    setActive(nearest);
  }

  function step(event: KeyboardEvent<SVGSVGElement>) {
    const from = active ?? todayIndex;
    if (event.key === "ArrowLeft") setActive(Math.max(0, from - 1));
    else if (event.key === "ArrowRight") setActive(Math.min(readings.length - 1, from + 1));
    else return;
    event.preventDefault();
  }

  return (
    <div className="flex flex-col gap-1">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-pan-y rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
        role="img"
        aria-label={`${figure.title}: ${percent(now)} today, ${percent(projection.finish)} at the end at the recent pace, bar ${figure.bar}%. Use the arrow keys to read each week.`}
        tabIndex={0}
        onPointerMove={pick}
        onPointerLeave={() => setActive(null)}
        onKeyDown={step}
        onBlur={() => setActive(null)}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(tick)}
              y2={y(tick)}
              className="stroke-border"
            />
            <text
              x={PAD.left - 6}
              y={y(tick) + 4}
              textAnchor="end"
              className="fill-muted-foreground text-[11px] tabular-nums"
            >
              {percent(tick)}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={H - 6} className="fill-muted-foreground text-[11px]">
          {formatSchoolDayShort(termStart)}
        </text>
        <text
          x={x(today)}
          y={H - 6}
          textAnchor="middle"
          className="fill-muted-foreground text-[11px]"
        >
          today
        </text>
        <text
          x={W - PAD.right}
          y={H - 6}
          textAnchor="end"
          className="fill-muted-foreground text-[11px]"
        >
          {formatSchoolDayShort(programEnd)}
        </text>
        <line
          x1={x(today)}
          x2={x(today)}
          y1={PAD.top}
          y2={H - PAD.bottom}
          className="stroke-border"
        />
        <line
          x1={PAD.left}
          x2={W - PAD.right}
          y1={barY}
          y2={barY}
          strokeWidth={1.5}
          className="stroke-foreground"
        />
        <text x={W - PAD.right + 8} y={barY + 4} className="fill-muted-foreground text-[11px]">
          bar {figure.bar}%
        </text>
        {future.length > 0 && (
          <>
            <path
              d={bestPath}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray="2 3"
              className="stroke-muted-foreground"
            />
            <path
              d={pacePath}
              fill="none"
              strokeWidth={2}
              strokeDasharray="4 3"
              strokeLinecap="round"
              className="stroke-sky-600 dark:stroke-sky-400"
            />
          </>
        )}
        <path
          d={path(past.map((reading) => [reading.day, reading.share]))}
          fill="none"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          className="stroke-sky-600 dark:stroke-sky-400"
        />
        <circle
          cx={x(today)}
          cy={y(now)}
          r={4}
          strokeWidth={2}
          className="fill-sky-600 stroke-background dark:fill-sky-400"
        />
        {future.length > 0 && (
          <>
            <circle
              cx={x(programEnd)}
              cy={endY}
              r={4}
              strokeWidth={2}
              className="fill-background stroke-sky-600 dark:stroke-sky-400"
            />
            <text
              x={W - PAD.right + 8}
              y={endLabelY}
              className="fill-foreground text-[11px] font-semibold tabular-nums"
            >
              {percent(projection.finish)}
            </text>
          </>
        )}
        {crossDay && (
          <>
            <circle
              cx={x(crossDay)}
              cy={barY}
              r={4.5}
              strokeWidth={2}
              className="fill-foreground stroke-background"
            />
            <text
              x={x(crossDay) - 7}
              y={barY - 8}
              textAnchor="end"
              className="fill-foreground text-[11px] font-semibold"
            >
              {formatSchoolDayShort(crossDay)}
            </text>
          </>
        )}
        {active !== null && (
          <line
            x1={x(shown.day)}
            x2={x(shown.day)}
            y1={PAD.top}
            y2={H - PAD.bottom}
            className="stroke-muted-foreground"
            strokeDasharray="1 2"
          />
        )}
      </svg>
      <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
        {shown.kind === "past"
          ? `${shown.day === today ? "Today" : `Week ending ${formatSchoolDayShort(shown.day)}`}: ${percent(shown.share)} (${shown.tally.done} of ${shown.tally.of})`
          : `By ${formatSchoolDayShort(shown.day)}: ${percent(shown.pace)} at the recent pace, ${percent(shown.best)} with a perfect record`}
      </p>
      <ChartKey crossing={crossDay !== null} />
    </div>
  );
}

function ChartKey({ crossing }: { crossing: boolean }) {
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <svg viewBox="0 0 20 6" className="h-1.5 w-5" aria-hidden>
          <line
            x1="0"
            x2="20"
            y1="3"
            y2="3"
            strokeWidth={2}
            className="stroke-sky-600 dark:stroke-sky-400"
          />
        </svg>
        So far
      </span>
      <span className="inline-flex items-center gap-1">
        <svg viewBox="0 0 20 6" className="h-1.5 w-5" aria-hidden>
          <line
            x1="0"
            x2="20"
            y1="3"
            y2="3"
            strokeWidth={2}
            strokeDasharray="4 3"
            className="stroke-sky-600 dark:stroke-sky-400"
          />
        </svg>
        Recent pace
      </span>
      <span className="inline-flex items-center gap-1">
        <svg viewBox="0 0 20 6" className="h-1.5 w-5" aria-hidden>
          <line
            x1="0"
            x2="20"
            y1="3"
            y2="3"
            strokeWidth={1.5}
            strokeDasharray="2 3"
            className="stroke-muted-foreground"
          />
        </svg>
        Perfect record
      </span>
      {crossing && <span>● Earliest the bar can be met</span>}
    </p>
  );
}

/**
 * Every fellow by every figure: on pace, able to reach the bar, or out of reach.
 *
 * **A cell says how many more failures the bar allows**, such as "can miss 22", or how far past it
 * the fellow is: "4 too many", or the earlier work to repair for a figure that can be repaired. The
 * count reads no pace, so the cell's color carries the pace: an amber "can miss 22" is a fellow
 * whose last four weeks, kept up, would use more than 22. Its sentence is one hover away.
 *
 * **Sorted by the shared table rules**, as the Performance and Coaching tables are: press a header
 * to sort by it, or build a sort of several columns in the Sort panel. The table opens with the
 * fewest figures on track first, the count shown in its own column, and ties in name order.
 */
export function RosterTrajectory({
  data,
  programId,
  cohortName,
}: {
  data: Trajectory;
  programId: string;
  /** Cohort id to name, so a row prints a name rather than searching the list for one. */
  cohortName: Map<string, string>;
}) {
  const [sort, setSort] = useState<SortLevel[]>(ROSTER_DEFAULT_SORT);
  const tableRef = useRef<HTMLTableElement>(null);

  /*
    The courses and totals chosen here go with the link to each record, so the record's Trends tab
    projects with the same numbers as the cell that was clicked. The cohort stays behind, since a
    record is one fellow.
  */
  const searchParams = useSearchParams();
  const kept = new URLSearchParams();
  for (const key of [COURSES_PARAM, ...Object.values(TOTAL_PARAMS)]) {
    const value = searchParams.get(key);
    if (value) kept.set(key, value);
  }
  const carried = kept.size > 0 ? `?${kept.toString()}` : "";
  const figures = data.fellows[0]?.figures ?? [];
  // The GCF column and its group are drawn only for a program that asks for the GCF.
  const gcfOn = data.gcf.required;

  const sortOptions: SortOption[] = [
    { key: NAME, label: "Fellow", kind: "text", opens: "asc" },
    { key: ON_TRACK, label: "Figures On Track", kind: "number", opens: "asc" },
    ...figures.map((figure): SortOption => ({
      key: figure.key,
      label: figure.title,
      kind: "number",
      opens: "asc",
    })),
    ...(gcfOn
      ? [{ key: GCF, label: "GCF", kind: "number", opens: "asc" } satisfies SortOption]
      : []),
  ];
  const appliedSort = offeredLevels(sort, sortOptions);
  const { press: sortBy, confirmation: sortConfirmation } = useHeaderSort({
    options: sortOptions,
    levels: appliedSort,
    onChange: setSort,
  });

  if (data.fellows.length === 0) return <p className="text-sm">No fellows on this roster.</p>;

  type Fellow = Trajectory["fellows"][number];
  const nameOf = (fellow: Fellow) => displayNameOf(fellow.student, "Unnamed");
  const valueOf: Record<string, (fellow: Fellow) => SortValue> = {
    [NAME]: nameOf,
    [ON_TRACK]: onTrack,
    // By state, as a figure's column is, then by how many of the minimum are passed.
    [GCF]: (fellow) =>
      fellow.gcf === null
        ? null
        : STATE_RANK[gcfState(fellow.gcf, data.weeksRemaining)] +
          fellow.gcf.passing / Math.max(1, data.gcf.minimum),
  };
  for (const [index, figure] of figures.entries()) {
    valueOf[figure.key] = (fellow) => figureOrder(fellow.figures[index]?.projection ?? null);
  }
  const rows = sortRows(data.fellows, appliedSort, valueOf, (a, b) =>
    nameOf(a).localeCompare(nameOf(b)),
  );

  /*
    The run of columns under each group heading. The figures arrive in group order, so each group is
    one run; a group with no figure, such as Content Mastery in a program with no projects or
    assessments, draws no heading.
  */
  const groups: { title: string; span: number }[] = [];
  const groupStarts = new Set<string>();
  for (const figure of figures) {
    const title = FIGURE_GROUP[figure.key] ?? "Other";
    const last = groups[groups.length - 1];
    if (last && last.title === title) last.span += 1;
    else {
      groups.push({ title, span: 1 });
      groupStarts.add(figure.key);
    }
  }
  if (gcfOn) {
    groups.push({ title: "Timed Problem Solving", span: 1 });
    groupStarts.add(GCF);
  }

  const columnCount = figures.length + (gcfOn ? 1 : 0);
  const width = `calc(var(--fellow-w) + var(--narrow-w) + ${columnCount} * var(--figure-w))`;

  return (
    <div className="flex flex-col gap-3">
      {sortConfirmation}
      <ExpandableFrame
        title="Trends"
        fit
        actions={
          <>
            <SortMenu
              options={sortOptions}
              levels={appliedSort}
              defaults={ROSTER_DEFAULT_SORT}
              onChange={setSort}
              emptyText="No columns chosen, so the rows are in name order."
            />
            <CsvDownload csv={() => tableCsv(tableRef.current!)} filename="trends" />
          </>
        }
      >
        {/*
          `overflow-hidden` clips the table to this rounded border; without it the frozen column paints
          square over the corners.
        */}
        <div className="w-fit max-w-full overflow-hidden rounded-lg border border-border">
          <Table ref={tableRef} className={cn("table-fixed", COLUMN_WIDTHS)} style={{ width }}>
            <colgroup>
              <col style={{ width: "var(--fellow-w)" }} />
              <col style={{ width: "var(--narrow-w)" }} />
              {figures.map((figure) => (
                <col key={figure.key} style={{ width: "var(--figure-w)" }} />
              ))}
              {gcfOn && <col style={{ width: "var(--figure-w)" }} />}
            </colgroup>
            <TableHeader>
              <TableRow>
                <TableHead
                  rowSpan={2}
                  aria-sort={ariaSortFor(appliedSort, NAME)}
                  className={cn(stickyColumn, "align-bottom")}
                >
                  <SortButton label="Fellow" sortKey={NAME} sort={appliedSort} onSort={sortBy} />
                </TableHead>
                <TableHead
                  rowSpan={2}
                  aria-sort={ariaSortFor(appliedSort, ON_TRACK)}
                  className="h-auto py-1.5 align-bottom text-xs font-normal whitespace-normal"
                >
                  <SortButton
                    label="Figures On Track"
                    sortKey={ON_TRACK}
                    sort={appliedSort}
                    onSort={sortBy}
                  />
                </TableHead>
                {groups.map((group) => (
                  <TableHead
                    key={group.title}
                    colSpan={group.span}
                    scope="colgroup"
                    className={cn("h-7 text-xs", HEADER_EDGE)}
                  >
                    {group.title}
                  </TableHead>
                ))}
              </TableRow>
              <TableRow>
                {figures.map((figure) => (
                  <TableHead
                    key={figure.key}
                    aria-sort={ariaSortFor(appliedSort, figure.key)}
                    className={cn(
                      "h-auto py-1.5 align-bottom text-xs font-normal whitespace-normal",
                      groupStarts.has(figure.key) && HEADER_EDGE,
                    )}
                  >
                    <SortButton
                      label={figure.title}
                      sortKey={figure.key}
                      sort={appliedSort}
                      onSort={sortBy}
                    />
                    <span className="block text-muted-foreground">bar {figure.bar}%</span>
                  </TableHead>
                ))}
                {gcfOn && (
                  <TableHead
                    aria-sort={ariaSortFor(appliedSort, GCF)}
                    className={cn(
                      "h-auto py-1.5 align-bottom text-xs font-normal whitespace-normal",
                      HEADER_EDGE,
                    )}
                  >
                    <SortButton label="GCF" sortKey={GCF} sort={appliedSort} onSort={sortBy} />
                    <span className="block text-muted-foreground">
                      {data.gcf.minimum} at {data.gcf.proctored} or {data.gcf.mock} mock
                    </span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((fellow) => (
                <TableRow key={fellow.enrollmentId}>
                  <TableCell className={stickyColumn} data-csv={nameOf(fellow)}>
                    <div className="flex items-center gap-3">
                      <Avatar className="size-8 max-sm:hidden">
                        <AvatarFallback className="bg-primary/10 text-xs font-medium text-primary">
                          {initials(fellow.student.displayName)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="flex min-w-0 flex-col">
                        <Link
                          href={`${programStudentHref(programId, fellow.student.id, "trends")}${carried}`}
                          className="truncate font-medium hover:underline"
                        >
                          {nameOf(fellow)}
                        </Link>
                        <span className="truncate text-xs text-muted-foreground max-sm:hidden">
                          {fellow.cohortId === null
                            ? "No cohort"
                            : (cohortName.get(fellow.cohortId) ?? "Unknown cohort")}
                        </span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-sm tabular-nums">
                    {onTrack(fellow)} of {fellow.figures.length + (fellow.gcf ? 1 : 0)}
                  </TableCell>
                  {fellow.figures.map((figure) => (
                    <RosterCell
                      key={figure.key}
                      figure={figure}
                      weeksRemaining={data.weeksRemaining}
                      edge={groupStarts.has(figure.key)}
                    />
                  ))}
                  {fellow.gcf && (
                    <GcfCell
                      reading={fellow.gcf}
                      requirement={data.gcf}
                      weeksRemaining={data.weeksRemaining}
                    />
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </ExpandableFrame>
    </div>
  );
}

const COLUMN_WIDTHS =
  "[--fellow-w:7rem] [--figure-w:6.5rem] [--narrow-w:4.5rem] sm:[--fellow-w:13rem] sm:[--figure-w:8.5rem]";

/**
 * The line before each group of figure columns, drawn in the header as the Performance grid draws its
 * band lines: a border on a cell of a sticky header is left behind when the header sticks, so the
 * cell paints the line itself; see `HEADER_EDGE` in components/instructor/performance.tsx.
 */
const HEADER_EDGE =
  "relative before:pointer-events-none before:absolute before:inset-y-0 before:-left-px before:border-l-2 before:border-border";

/** The heading each figure's column sits under in the table's top row. */
const FIGURE_GROUP: Record<string, string> = {
  attendance: "Reliable Presence",
  arrivals: "Reliable Presence",
  deadlines: "Reliable Delivery",
  submitted: "Reliable Delivery",
  "completion:MODULE": "Reliable Delivery",
  "completion:PROJECT": "Content Mastery",
  "completion:ASSESSMENT": "Content Mastery",
};

const NAME = "name";
const GCF = "gcf";
const ON_TRACK = "on-track";

/** The table opens with the fellows who have the fewest figures on track first. */
const ROSTER_DEFAULT_SORT: SortLevel[] = [{ key: ON_TRACK, direction: "asc" }];

/** How many of a fellow's figures are on pace to finish at or over their bar, the GCF included. */
function onTrack(fellow: {
  figures: { projection: Projection | null }[];
  gcf: GcfReading | null;
}): number {
  const figures = fellow.figures.filter((figure) => figure.projection?.state === "on-pace").length;
  return figures + (fellow.gcf?.met ? 1 : 0);
}

const STATE_RANK: Record<TrajectoryState, number> = {
  "out-of-reach": 0,
  reachable: 1,
  "on-pace": 2,
};

/** Larger than any count of sessions or work, so a figure's state always sorts before its count. */
const STATE_STRIDE = 1_000_000;

/**
 * A figure's place in its column's sort: by state first, out of reach before can reach the bar
 * before on pace, then within a state by the count the cell shows, fewest failures left first. The
 * state goes first because the count reads no pace: a fellow with 22 absences left whose recent
 * pace would use 28 needs attention before one with 5 left who has missed none this month. A figure
 * with nothing to read is null, which the shared rules place last in either direction.
 */
function figureOrder(projection: Projection | null): SortValue {
  if (projection === null) return null;
  const spare = spareOf(projection);
  // A bar met with nothing left to come has a spare of 0, so it is placed after every other count.
  const count = projection.remaining === 0 && spare >= 0 ? STATE_STRIDE - 1 : spare;
  return STATE_RANK[projection.state] * STATE_STRIDE + count;
}

function RosterCell({
  figure,
  weeksRemaining,
  edge,
}: {
  figure: Figure;
  weeksRemaining: number;
  /** The first column of a group, which draws a line on its left. */
  edge: boolean;
}) {
  const projection = figure.projection;
  const line = edge && "border-l-2 border-border";
  if (!projection) {
    return (
      <TableCell className={cn(line, "text-xs text-muted-foreground")}>Not enough yet</TableCell>
    );
  }

  const Icon = STATE_ICON[projection.state];

  return (
    // `whitespace-normal` undoes the table cell's no-wrap rule, so a label longer than the column, such
    // as "can leave ~14 incomplete", wraps inside its cell instead of running into the next column.
    <TableCell
      className={cn(line, "p-0 whitespace-normal tabular-nums", STATE_TONE[projection.state])}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="flex w-full items-center gap-1 p-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
            />
          }
        >
          <Icon
            className="size-3.5 shrink-0"
            aria-label={TRAJECTORY_STATE_LABEL[projection.state]}
          />
          <span className="min-w-0">{allowanceLabel(figure)}</span>
        </TooltipTrigger>
        <TooltipContent className="max-w-sm text-left">
          {trajectorySentence(figure, weeksRemaining)}
        </TooltipContent>
      </Tooltip>
    </TableCell>
  );
}

/**
 * A fellow's GCF against the program's requirement by its end: passing sittings of the minimum,
 * on pace once it is met. Its sentence is one hover away, as every other cell's is.
 */
function GcfCell({
  reading,
  requirement,
  weeksRemaining,
}: {
  reading: GcfReading;
  requirement: Trajectory["gcf"];
  weeksRemaining: number;
}) {
  const state = gcfState(reading, weeksRemaining);
  const Icon = STATE_ICON[state];

  return (
    <TableCell className={cn("border-l-2 border-border p-0 tabular-nums", STATE_TONE[state])}>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="flex w-full items-center gap-1 p-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
            />
          }
        >
          <Icon className="size-3.5 shrink-0" aria-label={TRAJECTORY_STATE_LABEL[state]} />
          {reading.passing} of {requirement.minimum}
        </TooltipTrigger>
        <TooltipContent className="max-w-sm text-left">
          {gcfSentence(reading, requirement)}
        </TooltipContent>
      </Tooltip>
    </TableCell>
  );
}
