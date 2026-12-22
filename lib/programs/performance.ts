import { DRIFT_RULE, type RecentAttendance } from "@/lib/attendance/summary";
import { isMissing, type RecentAssignment, type RecentCell } from "@/lib/gradebook/summary";
import { CATEGORY_META } from "@/lib/course-units";
import type { GcfReading } from "@/lib/gcf";
import type { CourseUnitCategory } from "@/lib/generated/prisma/enums";
import { handedIn } from "@/lib/status";
import { lateness } from "@/lib/submissions/hand-in";

import { underBar, type Bars } from "./bars";

/**
 * Where each fellow on a roster stands over the dates chosen: meeting the bar or not.
 *
 * **Every figure is counted over one span of dates**, the last two weeks unless the instructor
 * chose others: the mornings attended and arrived at on time, the deadlines hit, the work handed
 * in, and the work graded complete, each over the sessions and deadlines that fell inside those
 * dates. One span for every column means a row answers one question, how the fellow did over
 * these days, and the whole term is one of the spans an instructor can choose.
 *
 * **The same figures are also summed over the whole term**, and never read by the rule. They are
 * what a cell compares itself against, so a narrower span can show where a fellow is doing better
 * or worse than usual without a second set of columns; see `comparison`.
 *
 * **Every coloured cell on the row is red or green, and any red decides the group.** A red cell is
 * a figure under the program's bar for it, and a green one is at or over it; see `Bars`. Any red
 * puts a fellow in not meeting the bar, and all green in meeting it. The fellow's Trends section
 * reads the same bars, so over the default two weeks the two screens read the same line. They count
 * one case differently: work the fellow has not handed in and still has time for under an
 * extension is not yet due here, as in every term figure, where Trends counts it as a deadline hit.
 *
 * **Not enough to read is not a bucket of the three**, deliberately. A fellow none of whose cells
 * has enough behind it to be coloured has not given the rule anything to read. Reading that
 * silence as passing would put them in meeting the bar, and reading it as failing would put them
 * in not meeting it; both are wrong about somebody. A fellow with some cells coloured is placed by
 * those: a fortnight with no deadlines in it says nothing about anybody's attendance.
 *
 * **Read against the courses and the measures being looked at.** The Performance tab can narrow
 * to some of a program's courses and to some families of coloured columns, and the groups follow.
 * `standingAcross` is that computation, and it is the only one.
 *
 * **Browser-safe and pure.** The server sends one reading per course, over the dates and over the
 * term, and the browser combines whichever courses are shown, so changing the selection asks the
 * server nothing.
 */
export const PERFORMANCE_RULE = {
  /**
   * How far a share over the chosen dates has to sit from the whole term's before a cell marks it
   * as above or below, as a difference of shares. Closer than this is about the same, and gets no
   * mark, so the cells that moved are the only ones marked.
   */
  movedAtLeast: 0.1,
} as const;

/** The colour of one cell: green meets the bar, red is under it. */
export type Band = "green" | "red";

/** The band a share falls in against a bar in whole percent, or null for a share with too little behind it to be read. */
export function shareBand(share: number | null, bar: number): Band | null {
  if (share === null) return null;
  return underBar(share, bar) ? "red" : "green";
}

/**
 * A count of work as a share of what it is out of, or null when it is out of nothing.
 *
 * **One assignment is enough to be read.** A fellow takes few projects and assessments in a term,
 * and a minimum would leave those columns empty for most of it. The attendance shares keep a
 * minimum of their own; see `sessionShareOf`.
 */
export function shareOf(done: number, of: number): number | null {
  return of === 0 ? null : done / of;
}

/** A count of sessions as a share, or null under the attendance drift rule's minimum. */
export function sessionShareOf(done: number, of: number): number | null {
  return of < DRIFT_RULE.windowNeedsAtLeast ? null : done / of;
}

/** Of the sessions counted, the share attended. Excused sessions are not counted; see `summarize`. */
export function attendedShare(attendance: RecentAttendance): number | null {
  return sessionShareOf(attendance.missedOf - attendance.missed, attendance.missedOf);
}

/** Of the sessions counted, the share not arrived at late. */
export function arrivedOnTimeShare(attendance: RecentAttendance): number | null {
  return sessionShareOf(attendance.lateOf - attendance.late, attendance.lateOf);
}

/**
 * Whether a share over the chosen dates sits above or below the same share over the whole term, by
 * at least `PERFORMANCE_RULE.movedAtLeast`. Null when the two are about the same, or when either has
 * too little behind it to be read.
 *
 * The comparison is done in whole percentage points, so that 80 percent against 90 percent counts
 * as the ten points it prints as, rather than falling a rounding error short of it.
 */
export function comparison(dates: number | null, term: number | null): "above" | "below" | null {
  if (dates === null || term === null) return null;
  const points = Math.round(dates * 100) - Math.round(term * 100);
  const moved = Math.round(PERFORMANCE_RULE.movedAtLeast * 100);
  if (points >= moved) return "above";
  if (points <= -moved) return "below";
  return null;
}

export type PerformanceBucket = "not-meeting" | "meeting" | "not-enough";

/** In the order the screen reads them. */
export const PERFORMANCE_BUCKETS: readonly PerformanceBucket[] = [
  "not-meeting",
  "meeting",
  "not-enough",
];

export const PERFORMANCE_BUCKET_LABEL: Record<PerformanceBucket, string> = {
  "not-meeting": "Not meeting the bar",
  meeting: "Meeting the bar",
  "not-enough": "Not enough to read",
};

/**
 * What a coloured column measures. The measure filter chooses among these and the rule reads only
 * the chosen ones. Attendance is Attendance and On-time Arrivals; deadlines is every Deadlines
 * Hit; submissions is every Assignments Submitted; completion is every Graded … Completed.
 */
export type Measure = "attendance" | "gcf" | "deadlines" | "submissions" | "completion";

/** Every measure, in the order the grid draws their columns. */
export const MEASURES: readonly Measure[] = [
  "attendance",
  "gcf",
  "deadlines",
  "submissions",
  "completion",
];

export const MEASURE_LABEL: Record<Measure, string> = {
  attendance: "Attendance",
  gcf: "GCF",
  deadlines: "Deadlines",
  submissions: "Submissions",
  completion: "Completion",
};

const EVERY_MEASURE: ReadonlySet<Measure> = new Set(MEASURES);

/**
 * Of the past-due assignments, how many were handed in by their deadline, how many were handed in
 * at all, and how many came due.
 */
export type OnTime = { onTime: number; submitted: number; due: number };

/** Graded complete, of a fellow's past-due graded work of one kind. See `gradedCompletionByStudent`. */
export type Completion = { complete: number; possible: number };

/** One fellow's work over one span of dates: in one course, or summed over several. */
export type WorkFigures = {
  /** See `onTimeByStudent`. */
  onTime: OnTime;
  /** By the kind of unit, for each kind with released work: see `gradedCompletionByStudent`. */
  completion: Partial<Record<CourseUnitCategory, Completion>>;
};

/** What one course contributes to a fellow's standing: its work over the dates, and over the term. */
export type CourseStanding = { dates: WorkFigures; term: WorkFigures };

/** A fellow's standing across the courses being looked at. */
export type Standing = {
  bucket: PerformanceBucket;
  /** Summed over the shown courses, over the chosen dates. */
  dates: WorkFigures;
  /** Summed over the shown courses, over the whole term, for the comparison marks only. */
  term: WorkFigures;
  /** The band of every coloured cell of a chosen measure on the row, for the worst-first order. */
  bands: Band[];
};

function emptyWork(): WorkFigures {
  return { onTime: { onTime: 0, submitted: 0, due: 0 }, completion: {} };
}

function addWork(total: WorkFigures, figures: WorkFigures): void {
  total.onTime.onTime += figures.onTime.onTime;
  total.onTime.submitted += figures.onTime.submitted;
  total.onTime.due += figures.onTime.due;
  for (const [category, completion] of Object.entries(figures.completion) as [
    CourseUnitCategory,
    Completion,
  ][]) {
    const sum = (total.completion[category] ??= { complete: 0, possible: 0 });
    sum.complete += completion.complete;
    sum.possible += completion.possible;
  }
}

/** The bands of one set of work figures, for the chosen measures: the work columns of one band of the grid. */
function workBands(
  figures: WorkFigures,
  measures: ReadonlySet<Measure>,
  bars: Bars,
): (Band | null)[] {
  const bands: (Band | null)[] = [];
  const { onTime, completion } = figures;
  if (measures.has("deadlines")) {
    bands.push(shareBand(shareOf(onTime.onTime, onTime.due), bars.deadlines));
  }
  if (measures.has("submissions")) {
    bands.push(shareBand(shareOf(onTime.submitted, onTime.due), bars.submitted));
  }
  if (measures.has("completion")) {
    for (const [category, figures] of Object.entries(completion) as [
      CourseUnitCategory,
      Completion,
    ][]) {
      bands.push(shareBand(shareOf(figures.complete, figures.possible), bars.completion[category]));
    }
  }
  return bands;
}

/**
 * The band of a fellow's GCF cell, for a program that asks for the GCF.
 *
 * **Green once the passing sittings reach `of`**, which is the smaller of the sittings taken and
 * the program's minimum; see `gcfReading`. A fellow who has sat once and passed is meeting the bar
 * so far, and one who has sat twice and passed once is not. A fellow who has not sat yet has no
 * band, because nothing has been asked of them yet.
 */
export function gcfBand(reading: GcfReading | null | undefined): Band | null {
  if (!reading || reading.taken === 0) return null;
  return reading.passing >= reading.of ? "green" : "red";
}

/**
 * Which bucket a fellow belongs in, from the bands of every coloured cell of the chosen measures:
 * any red is not meeting the bar, and all green is meeting it. A work share with nothing due behind
 * it, or an attendance share under its minimum of sessions, has no band, and a row with no band at
 * all is not enough to read rather than meeting the bar, since silence is not a pass.
 */
export function performanceBucket(bands: readonly (Band | null)[]): PerformanceBucket {
  const read = bands.filter((band): band is Band => band !== null);
  if (read.length === 0) return "not-enough";
  if (read.includes("red")) return "not-meeting";
  return "meeting";
}

/**
 * Where a fellow stands over the chosen dates, reading attendance and only the courses given.
 *
 * **Every coloured cell is read**: the two attendance shares, the shares summed across the shown
 * courses, and each course's own. Each course is read on its own as well as summed, because a kind
 * of work a fellow is failing in one course can hide inside a sum the other courses hold up. A
 * summed share lies between the shares of the courses it adds up, so summing never makes a small
 * slip in each of two courses into a large one.
 *
 * **Sums rather than recomputes**, which is sound because every figure is a count over assignments
 * and each assignment belongs to one course. Attendance belongs to the program rather than to any
 * course, so it counts whichever courses are shown.
 *
 * **Only the chosen measures are read**, for the group and for the worst-first order alike, so a
 * band from a measure left out cannot push a fellow up a group they are not in for that reason.
 */
export function standingAcross(
  attendance: { dates: RecentAttendance },
  courses: readonly { id: string }[],
  readings: Readonly<Record<string, CourseStanding>>,
  bars: Bars,
  measures: ReadonlySet<Measure> = EVERY_MEASURE,
  /** The fellow's GCF reading, or null for a program that does not ask for the GCF. */
  gcf: GcfReading | null = null,
): Standing {
  const dates = emptyWork();
  const term = emptyWork();
  const bands: (Band | null)[] = [];

  if (measures.has("attendance")) {
    bands.push(
      shareBand(attendedShare(attendance.dates), bars.attendance),
      shareBand(arrivedOnTimeShare(attendance.dates), bars.arrivals),
    );
  }
  if (measures.has("gcf") && bars.gcf.required) bands.push(gcfBand(gcf));

  for (const course of courses) {
    const reading = readings[course.id];
    if (!reading) continue;
    addWork(dates, reading.dates);
    addWork(term, reading.term);
    bands.push(...workBands(reading.dates, measures, bars));
  }
  bands.push(...workBands(dates, measures, bars));

  const read = bands.filter((band): band is Band => band !== null);
  return { bucket: performanceBucket(read), dates, term, bands: read };
}

/** How many fellows are at or above the bar in one column, of how many have a figure there. */
export type MeetingCount = { meeting: number; counted: number };

/** One row of the summary: the count over the shown courses summed, and over each course alone. */
export type MeetingShare = MeetingCount & {
  key: string;
  measure: Measure;
  title: string;
  /** By course id, for the courses given. Empty on the attendance rows; see `meetingShares`. */
  courses: Record<string, MeetingCount>;
};

/**
 * For each coloured column of the attendance and All courses bands, how many fellows meet the bar
 * in it.
 *
 * **The summary at the top of the Performance tab.** Each row counts only the fellows with a
 * figure in that column: a fellow with too few sessions is in no attendance row, and one with
 * nothing due is in no work row, since a fellow the rule has not read is neither meeting the bar
 * nor short of it. The bands are the cells' own, so a row's count is the number of green cells in
 * its column.
 *
 * **Each work row is also counted once per course given**, from that course's own figures, so the
 * summary can set one course beside another. A fellow with nothing due in a course is not counted
 * in that course, so the courses' counts need not add up to the summed one. Attendance belongs to
 * the program rather than to any course, so the attendance rows carry no course counts.
 *
 * One Completed row per kind of work, in the gradebook's order, for the kinds given. Only the
 * chosen measures' columns are listed, since a column the rule is not reading has no bar to be at.
 */
export function meetingShares(
  rows: readonly {
    attendance: { dates: RecentAttendance };
    standing: Standing;
    courses: Readonly<Record<string, CourseStanding>>;
    /** Null or absent for a program that does not ask for the GCF. */
    gcf?: GcfReading | null;
  }[],
  categories: readonly CourseUnitCategory[],
  bars: Bars,
  measures: ReadonlySet<Measure> = EVERY_MEASURE,
  courses: readonly { id: string }[] = [],
): MeetingShare[] {
  const count = (bands: readonly (Band | null)[]): MeetingCount => {
    let meeting = 0;
    let counted = 0;
    for (const band of bands) {
      if (band === null) continue;
      counted += 1;
      if (band !== "red") meeting += 1;
    }
    return { meeting, counted };
  };

  const attendanceRow = (
    key: string,
    title: string,
    bandOf: (attendance: RecentAttendance) => Band | null,
  ): MeetingShare => ({
    key,
    measure: "attendance",
    title,
    ...count(rows.map((row) => bandOf(row.attendance.dates))),
    courses: {},
  });

  // A fellow with no reading in a course has no figure there, which `bandOf` is handed as undefined.
  const workRow = (
    key: string,
    measure: Measure,
    title: string,
    bandOf: (figures: WorkFigures | undefined) => Band | null,
  ): MeetingShare => ({
    key,
    measure,
    title,
    ...count(rows.map((row) => bandOf(row.standing.dates))),
    courses: Object.fromEntries(
      courses.map((course) => [
        course.id,
        count(rows.map((row) => bandOf(row.courses[course.id]?.dates))),
      ]),
    ),
  });

  const shares: MeetingShare[] = [
    attendanceRow("attendance", "Attendance", (attendance) =>
      shareBand(attendedShare(attendance), bars.attendance),
    ),
    attendanceRow("arrivals", "On-time Arrivals", (attendance) =>
      shareBand(arrivedOnTimeShare(attendance), bars.arrivals),
    ),
    ...(bars.gcf.required
      ? [
          {
            key: "gcf",
            measure: "gcf" as const,
            title: "GCF",
            ...count(rows.map((row) => gcfBand(row.gcf))),
            courses: {},
          },
        ]
      : []),
    workRow("deadlines", "deadlines", "Deadlines Hit", (figures) =>
      figures
        ? shareBand(shareOf(figures.onTime.onTime, figures.onTime.due), bars.deadlines)
        : null,
    ),
    workRow("submitted", "submissions", "Assignments Submitted", (figures) =>
      figures
        ? shareBand(shareOf(figures.onTime.submitted, figures.onTime.due), bars.submitted)
        : null,
    ),
    ...categories.map((category) =>
      workRow(`completion:${category}`, "completion", completedTitle(category), (figures) => {
        const completion = figures?.completion[category];
        return shareBand(
          completion ? shareOf(completion.complete, completion.possible) : null,
          bars.completion[category],
        );
      }),
    ),
  ];

  return shares.filter((share) => measures.has(share.measure));
}

/**
 * Per student: of the released assignments whose deadline has passed, how many they handed in by
 * it, and how many they handed in at all.
 *
 * **`submitted` counts a hand-in whenever it arrived**, late or on time, so the Assignments
 * Submitted column can say how much of the past-due work exists at all, where Deadlines Hit says
 * how much of it arrived when asked. The two share one denominator, so a reader can subtract one
 * from the other and get the work handed in late.
 *
 * **On time means handed in by the class deadline or by an agreed extension**, which is `lateness`
 * reading `onTime` or `extended` — the same test the late count and the grading screen's badge run,
 * so a fellow counted late here is counted late everywhere. No grading verdict is consulted: work
 * that is handed in on time and not yet graded is on time, and whether it fell short is the
 * "Falling short" flag's question.
 *
 * **The deadline window is the class's, with one exception per fellow.** An assignment counts as
 * due once its class deadline has passed, the same three-way test `recentWorkByStudent` applies:
 * released, dated, and strictly before `at`. A fellow still inside an extension who has handed
 * nothing in is left out of their own denominator, because their deadline has not passed and
 * `isMissing` says so. Counting it would mark them down for keeping the arrangement they made.
 *
 * Every id asked about gets an entry, `{ onTime: 0, submitted: 0, due: 0 }` when nothing has come
 * due, so the caller can tell "nothing due" from "not asked".
 */
export function onTimeByStudent(
  studentIds: readonly string[],
  work: readonly RecentAssignment[],
  cells: readonly RecentCell[],
  at: Date,
): Map<string, OnTime> {
  const pastDue = work.filter(
    (assignment) =>
      assignment.dueAt != null &&
      assignment.distributedAt != null &&
      new Date(assignment.dueAt).getTime() < at.getTime(),
  );

  const cellByKey = new Map(cells.map((cell) => [`${cell.assignmentId}:${cell.studentId}`, cell]));

  return new Map(
    studentIds.map((studentId) => {
      let onTime = 0;
      let submitted = 0;
      let due = 0;

      for (const assignment of pastDue) {
        const cell = cellByKey.get(`${assignment.id}:${studentId}`);

        if (cell && handedIn(cell.status)) {
          due += 1;
          submitted += 1;
          if (lateness({ ...cell, dueAt: assignment.dueAt }) !== "late") onTime += 1;
          continue;
        }

        // Nothing handed in: due only once their own deadline has passed as well.
        if (isMissing(assignment, cell, at)) due += 1;
      }

      return [studentId, { onTime, submitted, due }];
    }),
  );
}

/**
 * Per student: of their past-due work that has been graded, how much was graded complete.
 *
 * **The denominator is the fellow's own, and it leaves out only work waiting on an instructor.**
 * A share over everything released would mark a fellow down for work not yet due and for work
 * sitting in the grading queue, neither of which says anything about them. So an assignment enters
 * a fellow's denominator once its deadline has passed for them and either their submission has a
 * verdict or they handed nothing in. Missing work is counted, as incomplete: a fellow who hands
 * nothing in has not completed it, and leaving it out would let them vanish from their own figure.
 * A revision handed back for another look has its verdict cleared and waits again.
 *
 * **Past due is the same test `onTimeByStudent` runs**, extension included, so the denominators of
 * the three term shares differ only by the work still waiting on a grade.
 *
 * Every id asked about gets an entry, `{ complete: 0, possible: 0 }` when nothing is graded yet.
 * The gradebook's own Completed column keeps everything released as its denominator, because it
 * sits beside the cells it counts; this share is for reading a fellow's standing.
 */
export function gradedCompletionByStudent(
  studentIds: readonly string[],
  work: readonly RecentAssignment[],
  cells: readonly RecentCell[],
  at: Date,
): Map<string, Completion> {
  const pastDue = work.filter(
    (assignment) =>
      assignment.dueAt != null &&
      assignment.distributedAt != null &&
      new Date(assignment.dueAt).getTime() < at.getTime(),
  );

  const cellByKey = new Map(cells.map((cell) => [`${cell.assignmentId}:${cell.studentId}`, cell]));

  return new Map(
    studentIds.map((studentId) => {
      let complete = 0;
      let possible = 0;

      for (const assignment of pastDue) {
        const cell = cellByKey.get(`${assignment.id}:${studentId}`);

        if (cell && handedIn(cell.status)) {
          // Handed in and not yet graded: nothing to read, so it is not counted either way.
          if (cell.isComplete === null) continue;
          possible += 1;
          if (cell.isComplete) complete += 1;
          continue;
        }

        // Nothing handed in: incomplete once their own deadline has passed as well.
        if (isMissing(assignment, cell, at)) possible += 1;
      }

      return [studentId, { complete, possible }];
    }),
  );
}

/** What a Completed column is called, by the kind of work it counts. */
export function completedTitle(category: CourseUnitCategory): string {
  return `Graded ${CATEGORY_META[category].tabLabel} Completed`;
}

/** The query string key holding the shown courses, comma separated. Absent means every course. */
export const COURSES_PARAM = "courses";

/** The query string key holding the chosen measures, comma separated. Absent means every measure. */
export const MEASURES_PARAM = "measures";

/**
 * Which measures the address asks the rule to read.
 *
 * **Absent means every measure**, so the plain address is the tab as it has always been. A name
 * that is no measure is ignored rather than refused. A parameter naming no measure at all also
 * means every measure: a rule reading nothing would file every fellow under too early to say,
 * which answers no question, and the filter never writes such an address.
 */
export function chosenMeasures(param: string | null): Set<Measure> {
  if (param === null) return new Set(MEASURES);
  const asked = new Set(param.split(","));
  const chosen = MEASURES.filter((measure) => asked.has(measure));
  return new Set(chosen.length === 0 ? MEASURES : chosen);
}

/**
 * Which courses the Performance tab reads when nobody has chosen.
 *
 * **The courses still running.** An archived course is over, and its last few deadlines stop being
 * recent the day it ends — a fellow who missed Prework's final week would otherwise carry that
 * flag, and that group, for the rest of the year. Archiving a course is how an instructor says it
 * has finished, so it leaves the default without anybody touching the filter. It stays one tick
 * away in the filter's menu.
 *
 * **Every course, once the program itself is archived.** A finished program is read as a whole
 * term, and every one of its courses is over, so leaving the archived ones out would leave nothing.
 * The same fallback covers a running program all of whose courses are archived, for the same
 * reason: an empty default would read every fellow as too early to say.
 */
export function defaultCourseIds(
  courses: readonly { id: string; archived: boolean }[],
  programArchived: boolean,
): Set<string> {
  const running = courses.filter((course) => !course.archived);
  const chosen = programArchived || running.length === 0 ? courses : running;
  return new Set(chosen.map((course) => course.id));
}

/**
 * Which of these courses the address asks to show.
 *
 * **Absent means the default**, `defaultCourseIds`, so the plain address follows the program as it
 * changes: a course published next week appears without anybody choosing it, and one archived next
 * week leaves. A link that names courses keeps naming them. An id that names no course here — one
 * since unpublished, or from another program's link — is ignored rather than refused.
 */
export function shownCourseIds(
  param: string | null,
  courses: readonly { id: string; archived: boolean }[],
  programArchived: boolean,
): Set<string> {
  if (param === null) return defaultCourseIds(courses, programArchived);
  const asked = new Set(param.split(",").filter(Boolean));
  return new Set(courses.filter((course) => asked.has(course.id)).map((course) => course.id));
}
