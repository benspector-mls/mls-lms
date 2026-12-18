import {
  arrivedOnTimeShare,
  attendedShare,
  chosenMeasures,
  comparison,
  defaultCourseIds,
  gcfBand,
  gradedCompletionByStudent,
  meetingShares,
  onTimeByStudent,
  performanceBucket,
  shareBand,
  shareOf,
  shownCourseIds,
  standingAcross,
  type Completion,
  type CourseStanding,
  type Measure,
  type WorkFigures,
} from "@/lib/programs/performance";
import { barsInput, barsOf, DEFAULT_BARS, type Bars } from "@/lib/programs/bars";
import type { RecentAssignment, RecentCell } from "@/lib/gradebook/summary";
import type { RecentAttendance } from "@/lib/attendance/summary";
import type { CourseUnitCategory } from "@/lib/generated/prisma/enums";

/**
 * The roster's Performance rule.
 *
 * What these protect is the promise the tab makes to the instructor reading it: that every figure
 * is counted over the dates chosen, that the group is the worst band on the row, so a fellow in
 * meeting the bar has nothing red anywhere, and that the whole term is compared against and
 * never read by the rule.
 */

const AT = new Date("2026-10-15T12:00:00Z");
const PAST = "2026-10-01T12:00:00Z";
const LATER_PAST = "2026-10-10T12:00:00Z";
const FUTURE = "2026-10-20T12:00:00Z";

/** Ten sessions, every one attended on time. */
const here: RecentAttendance = { missed: 0, missedOf: 10, late: 0, lateOf: 10, excused: 0 };

function work(
  onTime: number,
  submitted: number,
  due: number,
  completion: Partial<Record<CourseUnitCategory, Completion>> = {},
): WorkFigures {
  return { onTime: { onTime, submitted, due }, completion };
}

const only = (...measures: Measure[]) => new Set(measures);

describe("shareOf", () => {
  it("is a share from one assignment up, and null out of nothing", () => {
    expect(shareOf(3, 4)).toBe(0.75);
    expect(shareOf(1, 1)).toBe(1);
    expect(shareOf(0, 1)).toBe(0);
    expect(shareOf(0, 0)).toBeNull();
  });
});

describe("attendedShare and arrivedOnTimeShare", () => {
  // Excused sessions are already out of both counts it is given; the excused count beside them is
  // for the reader and changes nothing here.
  it("divides by the sessions that were not excused", () => {
    expect(attendedShare({ ...here, missed: 1, missedOf: 8, excused: 2 })).toBe(0.875);
  });

  it("counts what went right, so a higher share is always better", () => {
    expect(arrivedOnTimeShare({ ...here, late: 2 })).toBe(0.8);
  });

  it("reads nothing under the minimum", () => {
    expect(attendedShare({ missed: 0, missedOf: 3, late: 0, lateOf: 3, excused: 0 })).toBeNull();
    expect(
      arrivedOnTimeShare({ missed: 0, missedOf: 0, late: 0, lateOf: 0, excused: 0 }),
    ).toBeNull();
  });
});

describe("comparison", () => {
  it("marks a share ten points or more above or below the whole term", () => {
    expect(comparison(1, 0.9)).toBe("above");
    expect(comparison(0.7, 0.8)).toBe("below");
  });

  // 0.9 - 0.8 is a hair under 0.1 in floating point; the screen prints it as ten points.
  it("counts exactly ten points as moved", () => {
    expect(comparison(0.9, 0.8)).toBe("above");
  });

  it("marks nothing about the same", () => {
    expect(comparison(0.8, 0.89)).toBeNull();
    expect(comparison(0.85, 0.85)).toBeNull();
  });

  it("marks nothing when either share is too small to read", () => {
    expect(comparison(null, 0.9)).toBeNull();
    expect(comparison(0.5, null)).toBeNull();
  });
});

describe("performanceBucket", () => {
  it("is not meeting the bar on any red, and meeting it when every band is green", () => {
    expect(performanceBucket(["green", "green"])).toBe("meeting");
    expect(performanceBucket(["green", "red", "green"])).toBe("not-meeting");
  });

  it("ignores a share too small to read", () => {
    expect(performanceBucket([null, "green"])).toBe("meeting");
  });

  it("is not enough to read when nothing has a band, rather than meeting the bar", () => {
    expect(performanceBucket([])).toBe("not-enough");
    expect(performanceBucket([null, null])).toBe("not-enough");
  });
});

describe("standingAcross", () => {
  const prework = { id: "prework" };
  const fundamentals = { id: "fundamentals" };

  const readings: Record<string, CourseStanding> = {
    // A course gone badly over the dates: most deadlines missed, and red for it.
    prework: {
      dates: work(2, 4, 10, { MODULE: { complete: 3, possible: 10 } }),
      term: work(12, 16, 20, { MODULE: { complete: 13, possible: 20 } }),
    },
    // A course going well.
    fundamentals: {
      dates: work(10, 10, 10, {
        MODULE: { complete: 9, possible: 10 },
        PROJECT: { complete: 1, possible: 1 },
      }),
      term: work(20, 20, 20, { MODULE: { complete: 19, possible: 20 } }),
    },
  };
  const attendance = { dates: here };

  it("sums every course given, over the dates and over the term separately", () => {
    const standing = standingAcross(attendance, [prework, fundamentals], readings, DEFAULT_BARS);
    expect(standing.dates).toEqual(
      work(12, 14, 20, {
        MODULE: { complete: 12, possible: 20 },
        PROJECT: { complete: 1, possible: 1 },
      }),
    );
    expect(standing.term).toEqual(work(32, 36, 40, { MODULE: { complete: 32, possible: 40 } }));
  });

  /*
    The case the course filter exists for: one course is the only reason a fellow needs support,
    and leaving it out reads them against the rest.
  */
  it("a fellow held back only by one course moves when it is left out", () => {
    expect(standingAcross(attendance, [prework, fundamentals], readings, DEFAULT_BARS).bucket).toBe(
      "not-meeting",
    );
    expect(standingAcross(attendance, [fundamentals], readings, DEFAULT_BARS).bucket).toBe(
      "meeting",
    );
  });

  it("a red attendance share needs support, however good the work is", () => {
    const late = { dates: { ...here, late: 3 } };
    expect(standingAcross(late, [fundamentals], readings, DEFAULT_BARS).bucket).toBe("not-meeting");
  });

  it("counts every coloured cell it read, course and sum alike, for the worst-first order", () => {
    const standing = standingAcross(attendance, [prework, fundamentals], readings, DEFAULT_BARS);
    // Prework's three cells are red; the sums of deadlines and submissions and modules are red too.
    expect(standing.bands.filter((band) => band === "red")).toHaveLength(6);
  });

  // The whole term is what a cell compares itself against, and is never read by the rule.
  it("never reads the whole term", () => {
    const badTerm: Record<string, CourseStanding> = {
      fundamentals: { ...readings.fundamentals!, term: work(0, 0, 20) },
    };
    expect(standingAcross(attendance, [fundamentals], badTerm, DEFAULT_BARS).bucket).toBe(
      "meeting",
    );
  });

  /*
    Two deadlines slipped in each of two courses is one small slip twice. The summed share lies
    between the two courses' shares, so it reads as a small slip as well, and the fellow is meeting.
  */
  it("a small slip in each of two courses is meeting, not under the bar", () => {
    const slipped: Record<string, CourseStanding> = {
      prework: { dates: work(8, 10, 10), term: work(8, 10, 10) },
      fundamentals: { dates: work(8, 10, 10), term: work(8, 10, 10) },
    };
    expect(standingAcross(attendance, [prework, fundamentals], slipped, DEFAULT_BARS).bucket).toBe(
      "meeting",
    );
  });

  // The program's own bars decide, so a slip that meets one program's bar can miss another's.
  it("reads the program's bars", () => {
    const slipped: Record<string, CourseStanding> = {
      fundamentals: { dates: work(8, 10, 10), term: work(8, 10, 10) },
    };
    const strict: Bars = { ...DEFAULT_BARS, deadlines: 85 };
    expect(standingAcross(attendance, [fundamentals], slipped, strict).bucket).toBe("not-meeting");
  });

  // Projects and assessments default to a bar of 100 percent, so one incomplete deliverable is red.
  it("reads each kind of work against its own bar", () => {
    const halfProject: Record<string, CourseStanding> = {
      fundamentals: {
        dates: work(10, 10, 10, {
          MODULE: { complete: 8, possible: 10 },
          PROJECT: { complete: 1, possible: 2 },
        }),
        term: work(10, 10, 10),
      },
    };
    const standing = standingAcross(attendance, [fundamentals], halfProject, DEFAULT_BARS);
    expect(standing.bucket).toBe("not-meeting");
    // The course's project share and the summed one; the module share is green at 80 percent.
    expect(standing.bands.filter((band) => band === "red")).toHaveLength(2);
  });

  /*
    One project or one assessment is all a fellow has for much of a term, so a single graded item
    is read: complete is green, and incomplete is red and a reason to need support.
  */
  it("reads a kind of work with one graded item behind it", () => {
    const one = (complete: number): Record<string, CourseStanding> => {
      const dates = work(10, 10, 10, { ASSESSMENT: { complete, possible: 1 } });
      return { fundamentals: { dates, term: dates } };
    };
    expect(standingAcross(attendance, [fundamentals], one(1), DEFAULT_BARS).bucket).toBe("meeting");
    expect(standingAcross(attendance, [fundamentals], one(0), DEFAULT_BARS).bucket).toBe(
      "not-meeting",
    );
  });

  const few = { dates: { missed: 0, missedOf: 3, late: 0, lateOf: 3, excused: 0 } };

  it("places a fellow with too few sessions in the dates by their work", () => {
    expect(standingAcross(few, [prework], readings, DEFAULT_BARS).bucket).toBe("not-meeting");
    expect(standingAcross(few, [fundamentals], readings, DEFAULT_BARS).bucket).toBe("meeting");
  });

  /*
    The case a fortnight with no deadlines produces: attendance is red, and nothing due says
    nothing about it.
  */
  it("places a fellow with nothing due in the dates by their attendance", () => {
    const absent = { dates: { ...here, missed: 5 } };
    expect(standingAcross(absent, [], readings, DEFAULT_BARS).bucket).toBe("not-meeting");
  });

  it("is not enough to read when too few sessions were held and nothing came due", () => {
    expect(standingAcross(few, [], readings, DEFAULT_BARS).bucket).toBe("not-enough");
    const nothingDue: Record<string, CourseStanding> = {
      fundamentals: { dates: work(0, 0, 0), term: work(1, 2, 3) },
    };
    expect(standingAcross(few, [fundamentals], nothingDue, DEFAULT_BARS).bucket).toBe("not-enough");
  });

  it("reads only the chosen measures, for the group and the worst-first order alike", () => {
    const late = { dates: { ...here, late: 3 } };
    const standing = standingAcross(
      late,
      [prework, fundamentals],
      readings,
      DEFAULT_BARS,
      only("completion"),
    );
    // Prework's module share, and the summed one, and nothing of attendance or deadlines.
    expect(standing.bands.filter((band) => band === "red")).toHaveLength(2);
    expect(standing.bucket).toBe("not-meeting");
    expect(
      standingAcross(late, [fundamentals], readings, DEFAULT_BARS, only("deadlines")).bucket,
    ).toBe("meeting");
  });
});

describe("meetingShares", () => {
  /*
    The table above the grid: of the fellows with a figure in a column, how many are not red there.
    A fellow the rule has not read is in neither number.
  */
  const fundamentals = { id: "fundamentals" };
  const row = (attendance: RecentAttendance, dates: WorkFigures) => {
    const courses = { fundamentals: { dates, term: dates } };
    return {
      attendance: { dates: attendance },
      standing: standingAcross({ dates: attendance }, [fundamentals], courses, DEFAULT_BARS),
      courses,
    };
  };

  const rows = [
    // Green everywhere.
    row(here, work(9, 10, 10, { MODULE: { complete: 8, possible: 10 } })),
    // Red on every work share, and absent lately.
    row({ ...here, missed: 3 }, work(2, 5, 10, { MODULE: { complete: 1, possible: 4 } })),
    // Nothing to read: no sessions and nothing due.
    row({ missed: 0, missedOf: 0, late: 0, lateOf: 0, excused: 0 }, work(0, 0, 0)),
  ];

  it("counts the fellows not red in each column, of those with a figure", () => {
    const byKey = Object.fromEntries(
      meetingShares(rows, ["MODULE"], DEFAULT_BARS).map((s) => [s.key, s]),
    );
    expect(byKey.attendance).toMatchObject({ meeting: 1, counted: 2 });
    expect(byKey.arrivals).toMatchObject({ meeting: 2, counted: 2 });
    expect(byKey.deadlines).toMatchObject({ meeting: 1, counted: 2 });
    expect(byKey.submitted).toMatchObject({ meeting: 1, counted: 2 });
    expect(byKey["completion:MODULE"]).toMatchObject({
      title: "Graded Assignments Completed",
      meeting: 1,
      counted: 2,
    });
  });

  it("lists the columns in the grid's order, one Completed row per kind of work given", () => {
    expect(meetingShares(rows, ["MODULE", "PROJECT"], DEFAULT_BARS).map((s) => s.key)).toEqual([
      "attendance",
      "arrivals",
      "deadlines",
      "submitted",
      "completion:MODULE",
      "completion:PROJECT",
    ]);
  });

  // The summary row that read "nobody to read yet" while every fellow had one assessment graded.
  it("counts a fellow with one graded item of a kind", () => {
    const one = (complete: number) =>
      row(here, work(10, 10, 10, { ASSESSMENT: { complete, possible: 1 } }));
    const shares = meetingShares([one(1), one(1), one(0)], ["ASSESSMENT"], DEFAULT_BARS);
    expect(shares.find((s) => s.key === "completion:ASSESSMENT")).toMatchObject({
      meeting: 2,
      counted: 3,
    });
  });

  it("lists only the chosen measures' columns, in the same order", () => {
    expect(
      meetingShares(rows, ["MODULE"], DEFAULT_BARS, only("attendance", "completion")).map(
        (s) => s.key,
      ),
    ).toEqual(["attendance", "arrivals", "completion:MODULE"]);
  });

  /*
    The course columns of the summary. One fellow is on time in Prework and late in Fundamentals,
    and the other has work due in Prework only, so each course's count has to come from that
    course's own figures and from the fellows with something due in it.
  */
  describe("per course", () => {
    const prework = { id: "prework" };
    const across = (readings: Record<string, WorkFigures>) => {
      const courses = Object.fromEntries(
        Object.entries(readings).map(([id, dates]) => [id, { dates, term: dates }]),
      );
      return {
        attendance: { dates: here },
        standing: standingAcross({ dates: here }, [prework, fundamentals], courses, DEFAULT_BARS),
        courses,
      };
    };
    const split = [
      across({ prework: work(10, 10, 10), fundamentals: work(2, 10, 10) }),
      across({ prework: work(1, 10, 10) }),
    ];
    const every = only("attendance", "deadlines", "submissions", "completion");
    const byKey = Object.fromEntries(
      meetingShares(split, ["MODULE"], DEFAULT_BARS, every, [prework, fundamentals]).map((s) => [
        s.key,
        s,
      ]),
    );

    it("counts each course from its own figures, beside the count over the courses summed", () => {
      // Summed: 12 of 20 and 1 of 10 on time, both red.
      expect(byKey.deadlines).toMatchObject({ meeting: 0, counted: 2 });
      expect(byKey.deadlines.courses.prework).toEqual({ meeting: 1, counted: 2 });
      expect(byKey.submitted.courses.prework).toEqual({ meeting: 2, counted: 2 });
    });

    it("leaves a fellow with nothing due in a course out of that course's count", () => {
      expect(byKey.deadlines.courses.fundamentals).toEqual({ meeting: 0, counted: 1 });
      expect(byKey["completion:MODULE"].courses.fundamentals).toEqual({ meeting: 0, counted: 0 });
    });

    it("gives the attendance rows no course counts", () => {
      expect(byKey.attendance.courses).toEqual({});
      expect(byKey.arrivals.courses).toEqual({});
    });

    it("gives no course counts when no courses are asked for", () => {
      expect(
        meetingShares(split, ["MODULE"], DEFAULT_BARS).find((s) => s.key === "deadlines")?.courses,
      ).toEqual({});
    });
  });
});

describe("shareBand", () => {
  it("a share is red under the bar, and green at it and over", () => {
    expect(shareBand(0.74, 75)).toBe("red");
    expect(shareBand(0.75, 75)).toBe("green");
    expect(shareBand(1, 100)).toBe("green");
    expect(shareBand(0.99, 100)).toBe("red");
    // Compared as the whole percent the cell prints, so "67%" is never red against a bar of 67.
    expect(shareBand(29 / 100, 29)).toBe("green");
    expect(shareBand(2 / 3, 67)).toBe("green");
    expect(shareBand(2 / 3, 68)).toBe("red");
  });

  it("a share too small to read has no band", () => {
    expect(shareBand(null, 75)).toBeNull();
  });
});

describe("onTimeByStudent", () => {
  const assignment = (
    id: string,
    dueAt: string | null,
    distributedAt: string | null = PAST,
  ): RecentAssignment => ({ id, dueAt, distributedAt });

  const cell = (assignmentId: string, overrides: Partial<RecentCell> = {}): RecentCell => ({
    assignmentId,
    studentId: "s1",
    status: "SUBMITTED",
    submittedAt: PAST,
    extendedDueAt: null,
    isComplete: null,
    ...overrides,
  });

  const onTimeOf = (work: RecentAssignment[], cells: RecentCell[]) =>
    onTimeByStudent(["s1"], work, cells, AT).get("s1");

  it("counts work handed in by the deadline, graded or not", () => {
    expect(onTimeOf([assignment("a1", LATER_PAST)], [cell("a1")])).toEqual({
      onTime: 1,
      submitted: 1,
      due: 1,
    });
  });

  it("counts late work as due and not on time", () => {
    expect(onTimeOf([assignment("a1", PAST)], [cell("a1", { submittedAt: LATER_PAST })])).toEqual({
      onTime: 0,
      submitted: 1,
      due: 1,
    });
  });

  it("counts work handed in by an agreed extension as on time", () => {
    expect(
      onTimeOf(
        [assignment("a1", PAST)],
        [cell("a1", { submittedAt: LATER_PAST, extendedDueAt: LATER_PAST })],
      ),
    ).toEqual({ onTime: 1, submitted: 1, due: 1 });
  });

  it("counts work never taken up as due and not on time", () => {
    expect(onTimeOf([assignment("a1", PAST)], [])).toEqual({ onTime: 0, submitted: 0, due: 1 });
  });

  it("counts accepted-but-not-handed-in work as due and not on time", () => {
    expect(
      onTimeOf([assignment("a1", PAST)], [cell("a1", { status: "ACCEPTED", submittedAt: null })]),
    ).toEqual({ onTime: 0, submitted: 0, due: 1 });
  });

  /*
    The one place the denominator is the fellow's rather than the class's: their deadline has not
    passed, so the assignment is not yet due for them.
  */
  it("leaves out work inside an unexpired extension with nothing handed in", () => {
    expect(
      onTimeOf(
        [assignment("a1", PAST)],
        [cell("a1", { status: "ACCEPTED", submittedAt: null, extendedDueAt: FUTURE })],
      ),
    ).toEqual({ onTime: 0, submitted: 0, due: 0 });
  });

  it("leaves out work whose deadline has not passed", () => {
    expect(onTimeOf([assignment("a1", FUTURE)], [])).toEqual({ onTime: 0, submitted: 0, due: 0 });
  });

  it("leaves out drafts and undated work", () => {
    expect(onTimeOf([assignment("a1", PAST, null), assignment("a2", null)], [])).toEqual({
      onTime: 0,
      submitted: 0,
      due: 0,
    });
  });

  it("gives every student asked about an entry", () => {
    const result = onTimeByStudent(["s1", "s2"], [assignment("a1", PAST)], [cell("a1")], AT);
    expect(result.get("s2")).toEqual({ onTime: 0, submitted: 0, due: 1 });
  });
});

describe("gradedCompletionByStudent", () => {
  /*
    The Completed share's own denominator: past due for the fellow, and either graded or never
    handed in. What is left out is exactly the work waiting on an instructor, so a fellow is never
    marked down for a grading queue.
  */
  const assignment = (
    id: string,
    dueAt: string | null,
    distributedAt: string | null = PAST,
  ): RecentAssignment => ({ id, dueAt, distributedAt });

  const cell = (assignmentId: string, overrides: Partial<RecentCell> = {}): RecentCell => ({
    assignmentId,
    studentId: "s1",
    status: "GRADED",
    submittedAt: PAST,
    extendedDueAt: null,
    isComplete: true,
    ...overrides,
  });

  const completionOf = (work: RecentAssignment[], cells: RecentCell[]) =>
    gradedCompletionByStudent(["s1"], work, cells, AT).get("s1");

  it("counts graded work, complete or not, however late it was handed in", () => {
    expect(
      completionOf(
        [assignment("a1", PAST), assignment("a2", PAST)],
        [cell("a1"), cell("a2", { isComplete: false, submittedAt: LATER_PAST })],
      ),
    ).toEqual({ complete: 1, possible: 2 });
  });

  it("leaves out work handed in and not yet graded", () => {
    expect(
      completionOf(
        [assignment("a1", PAST), assignment("a2", PAST)],
        [cell("a1"), cell("a2", { status: "SUBMITTED", isComplete: null })],
      ),
    ).toEqual({ complete: 1, possible: 1 });
  });

  it("counts work never handed in as incomplete", () => {
    expect(completionOf([assignment("a1", PAST)], [])).toEqual({ complete: 0, possible: 1 });
    expect(
      completionOf(
        [assignment("a1", PAST)],
        [cell("a1", { status: "ACCEPTED", isComplete: null })],
      ),
    ).toEqual({ complete: 0, possible: 1 });
  });

  it("leaves out work not yet due, inside an extension, undated, or a draft", () => {
    expect(
      completionOf(
        [
          assignment("a1", FUTURE),
          assignment("a2", PAST),
          assignment("a3", null),
          assignment("a4", PAST, null),
        ],
        [cell("a2", { status: "ACCEPTED", isComplete: null, extendedDueAt: FUTURE })],
      ),
    ).toEqual({ complete: 0, possible: 0 });
  });

  it("gives every student asked about an entry", () => {
    const result = gradedCompletionByStudent(
      ["s1", "s2"],
      [assignment("a1", PAST)],
      [cell("a1")],
      AT,
    );
    expect(result.get("s2")).toEqual({ complete: 0, possible: 1 });
  });
});

describe("chosenMeasures", () => {
  it("reads every measure when the address names none", () => {
    expect(chosenMeasures(null)).toEqual(
      new Set(["attendance", "gcf", "deadlines", "submissions", "completion"]),
    );
  });

  it("reads the measures the address names", () => {
    expect(chosenMeasures("attendance,deadlines")).toEqual(new Set(["attendance", "deadlines"]));
  });

  it("ignores a name that is no measure", () => {
    expect(chosenMeasures("attendance,grades")).toEqual(new Set(["attendance"]));
  });

  it("reads every measure when the address names nothing valid, rather than none", () => {
    expect(chosenMeasures("")).toEqual(chosenMeasures(null));
    expect(chosenMeasures("grades")).toEqual(chosenMeasures(null));
  });
});

describe("defaultCourseIds", () => {
  const running = { id: "fundamentals", archived: false };
  const finished = { id: "prework", archived: true };

  it("reads the courses still running", () => {
    expect([...defaultCourseIds([finished, running], false)]).toEqual(["fundamentals"]);
  });

  it("reads every course once the program is archived", () => {
    expect([...defaultCourseIds([finished, running], true)].sort()).toEqual([
      "fundamentals",
      "prework",
    ]);
  });

  it("reads every course when every course is archived, rather than none", () => {
    expect([...defaultCourseIds([finished], false)]).toEqual(["prework"]);
  });
});

describe("shownCourseIds", () => {
  const courses = [
    { id: "c1", archived: false },
    { id: "c2", archived: false },
    { id: "c3", archived: true },
  ];

  it("reads the default when the address names none", () => {
    expect([...shownCourseIds(null, courses, false)]).toEqual(["c1", "c2"]);
  });

  it("shows the courses the address names, archived ones included", () => {
    expect([...shownCourseIds("c3,c1", courses, false)].sort()).toEqual(["c1", "c3"]);
  });

  it("ignores an id that names no course of this program", () => {
    expect([...shownCourseIds("c2,elsewhere", courses, false)]).toEqual(["c2"]);
  });

  it("shows none when the address names none of them", () => {
    expect(shownCourseIds("", courses, false).size).toBe(0);
  });
});

describe("the GCF requirement on the Performance tab", () => {
  const withGcf: Bars = { ...DEFAULT_BARS, gcf: { ...DEFAULT_BARS.gcf, required: true } };
  const reading = (passing: number, taken: number) => ({
    passing,
    taken,
    of: Math.min(taken, 2),
    met: passing >= 2,
  });

  it("is off, at 389 proctored, 600 mock and two sittings, until a program sets it", () => {
    expect(barsOf({}).gcf).toEqual({ required: false, proctored: 389, mock: 600, minimum: 2 });
    expect(barsOf({ gcf: { required: true, minimum: 3 } }).gcf).toEqual({
      required: true,
      proctored: 389,
      mock: 600,
      minimum: 3,
    });
  });

  it("accepts only targets a sitting can reach", () => {
    const saving = (gcf: Partial<Bars["gcf"]>) =>
      barsInput.safeParse({ ...DEFAULT_BARS, gcf: { ...DEFAULT_BARS.gcf, ...gcf } }).success;
    expect(saving({ proctored: 600, mock: 1800 })).toBe(true);
    expect(saving({ proctored: 3890 })).toBe(false);
    expect(saving({ proctored: 199 })).toBe(false);
    expect(saving({ mock: 1801 })).toBe(false);
    // A stored target out of range reads as the default rather than failing everybody.
    expect(barsOf({ gcf: { proctored: 3890 } }).gcf.proctored).toBe(389);
  });

  it("is green once the passing sittings reach the smaller of those taken and the minimum", () => {
    expect(gcfBand(reading(1, 1))).toBe("green");
    expect(gcfBand(reading(0, 1))).toBe("red");
    expect(gcfBand(reading(1, 2))).toBe("red");
    expect(gcfBand(reading(2, 3))).toBe("green");
    expect(gcfBand(reading(3, 5))).toBe("green");
  });

  it("has no color before the first sitting", () => {
    expect(gcfBand(reading(0, 0))).toBeNull();
    expect(gcfBand(null)).toBeNull();
  });

  it("puts a red GCF cell in Not meeting the bar, only where the program asks for the GCF", () => {
    const attendance = { dates: { missed: 0, missedOf: 10, late: 0, lateOf: 10, excused: 0 } };
    const red = reading(1, 2);
    expect(standingAcross(attendance, [], {}, withGcf, undefined, red).bucket).toBe("not-meeting");
    expect(standingAcross(attendance, [], {}, DEFAULT_BARS, undefined, red).bucket).toBe("meeting");
    expect(standingAcross(attendance, [], {}, withGcf, new Set(["attendance"]), red).bucket).toBe(
      "meeting",
    );
  });
});
