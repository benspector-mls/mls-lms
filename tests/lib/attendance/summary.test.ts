import {
  attendanceDriftReason,
  countsAsAttended,
  dailyRates,
  DEFAULT_TERM_SORT,
  recentAttendance,
  recentSessionsFrom,
  summarize,
  termAverages,
  TERM_SORT_OPTIONS,
  termRate,
  termSortValues,
  type FellowSummary,
  type SummaryFellow,
  type SummaryRecord,
  type SummarySession,
} from "@/lib/attendance/summary";
import { DEFAULT_BARS } from "@/lib/programs/bars";
import { sortRows, type SortLevel } from "@/lib/table-sort";
import type { RecentWindow } from "@/lib/recent-window";

/** A window wide enough to hold every session a test makes. */
const ANY_TIME: RecentWindow = { from: "2000-01-01", to: "2099-12-31" };

/**
 * A term reduced to a rate and a recent window.
 *
 * Three rules are the reason this is a tested function rather than arithmetic on a screen, and
 * each of them is a way to publish a wrong number: an excused session counts neither for nor
 * against a fellow, every fellow on the roster is measured against every session, and test
 * students are in no figure.
 */

function sessions(count: number, openTail = 0): SummarySession[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `s${index + 1}`,
    // Sequential September days. Only the ordering matters, so consecutive dates are enough.
    day: `2026-09-${String(index + 1).padStart(2, "0")}`,
    unsettled: index >= count - openTail,
  }));
}

function fellow(overrides: Partial<SummaryFellow> = {}): SummaryFellow {
  return {
    enrollmentId: "e1",
    studentId: "p1",
    displayName: "Ada",
    email: "ada@example.com",
    githubUsername: "ada",
    testStudentNumber: null,
    ...overrides,
  };
}

function marks(statuses: (SummaryRecord["status"] | null)[], enrollmentId = "e1"): SummaryRecord[] {
  return statuses.flatMap((status, index) =>
    status === null ? [] : [{ enrollmentId, sessionId: `s${index + 1}`, status }],
  );
}

describe("countsAsAttended", () => {
  it("counts present and late, and not excused", () => {
    expect(countsAsAttended("PRESENT")).toBe(true);
    expect(countsAsAttended("LATE")).toBe(true);
    // Every figure leaves an excused session out before asking this, so it is never attended.
    expect(countsAsAttended("EXCUSED")).toBe(false);
    expect(countsAsAttended("ABSENT")).toBe(false);
  });
});

describe("summarize", () => {
  it("counts a straightforward term", () => {
    const [summary] = summarize(
      sessions(4),
      [fellow()],
      marks(["PRESENT", "LATE", "EXCUSED", "ABSENT"]),
    );

    expect(summary.eligible).toBe(3);
    expect(summary.present).toBe(1);
    expect(summary.late).toBe(1);
    expect(summary.excused).toBe(1);
    expect(summary.absent).toBe(1);
    // Two of three: the excused session is in neither the numerator nor the denominator.
    expect(summary.rate).toBe(2 / 3);
  });

  it("counts a session with no record at all as missed, and reports it apart", () => {
    const [summary] = summarize(sessions(2), [fellow()], marks(["PRESENT", null]));

    expect(summary.unrecorded).toBe(1);
    expect(summary.eligible).toBe(2);
    expect(summary.rate).toBe(0.5);
  });

  /*
    A fellow who joined in week three is measured against every session, because attendance does
    not read when anybody enrolled. Their instructor excuses the sessions before they joined, which
    leaves their figures as though those sessions had not happened.
  */
  it("counts a late joiner's earlier sessions as missed until they are excused", () => {
    const [unexcused] = summarize(
      sessions(4),
      [fellow()],
      marks([null, null, "PRESENT", "PRESENT"]),
    );
    expect(unexcused.eligible).toBe(4);
    expect(unexcused.rate).toBe(0.5);

    const [excused] = summarize(
      sessions(4),
      [fellow()],
      marks(["EXCUSED", "EXCUSED", "PRESENT", "PRESENT"]),
    );
    expect(excused.eligible).toBe(2);
    expect(excused.excused).toBe(2);
    expect(excused.rate).toBe(1);
  });

  it("has no rate for a fellow whose every session was excused", () => {
    const [summary] = summarize(sessions(2), [fellow()], marks(["EXCUSED", "EXCUSED"]));
    expect(summary.eligible).toBe(0);
    expect(summary.excused).toBe(2);
    expect(summary.rate).toBeNull();
  });

  it("leaves an open session out of the rate for a fellow who has no record in it", () => {
    const [summary] = summarize(sessions(3, 1), [fellow()], marks(["PRESENT", "PRESENT"]));

    // Three sessions, one still running. Nobody is absent from a day still in progress.
    expect(summary.eligible).toBe(2);
    expect(summary.rate).toBe(1);
    expect(summary.cells).toHaveLength(3);
  });

  /*
    The other half of the same rule, and the reason a fellow is not made to wait until the evening
    to see the day they have already checked into. Only a record makes an open session count, so
    this can raise a rate and can never lower one.
  */
  it("counts an open session for a fellow already marked in it", () => {
    const [summary] = summarize(
      sessions(3, 1),
      [fellow()],
      marks(["PRESENT", "PRESENT", "PRESENT"]),
    );

    expect(summary.eligible).toBe(3);
    expect(summary.present).toBe(3);
    expect(summary.rate).toBe(1);
  });

  it("counts a late check-in in an open session too, and does not invent an absence beside it", () => {
    const [summary] = summarize(sessions(2, 1), [fellow()], marks(["PRESENT", "LATE"]));

    expect(summary.eligible).toBe(2);
    expect(summary.late).toBe(1);
    expect(summary.unrecorded).toBe(0);
  });

  it("has no rate at all before anything has closed", () => {
    const [summary] = summarize(sessions(2, 2), [fellow()], []);
    expect(summary.eligible).toBe(0);
    expect(summary.rate).toBeNull();
  });

  it("summarizes a test student rather than dropping them, so the grid can draw them", () => {
    const [summary] = summarize(
      sessions(2),
      [fellow({ testStudentNumber: 1 })],
      marks(["PRESENT", "PRESENT"]),
    );
    expect(summary.rate).toBe(1);
  });
});

describe("a day that has not happened yet", () => {
  /*
    The failure this guards against is the one the date-range schedule introduced: a program that
    declares nine months of meeting days has a session row for every one of them from the day the
    schedule is saved. Counting an unsettled session as missed would drop every fellow's rate to
    a few percent the moment their instructor filled in the settings screen.
  */
  const fellows = [fellow()];

  it("counts for nobody who has no record in it", () => {
    const [summary] = summarize(
      [
        { id: "past", day: "2026-09-07", unsettled: false },
        { id: "ahead", day: "2026-12-07", unsettled: true },
      ],
      fellows,
      [{ enrollmentId: "e1", sessionId: "past", status: "PRESENT" }],
    );

    expect(summary.eligible).toBe(1);
    expect(summary.rate).toBe(1);
    expect(summary.unrecorded).toBe(0);
  });

  // An instructor can excuse somebody ahead of time. The excusal is counted on its own, and like
  // every excusal it moves no figure.
  it("counts an excusal written ahead of time, and nothing else", () => {
    const [summary] = summarize([{ id: "ahead", day: "2026-12-07", unsettled: true }], fellows, [
      { enrollmentId: "e1", sessionId: "ahead", status: "EXCUSED" },
    ]);

    expect(summary.eligible).toBe(0);
    expect(summary.excused).toBe(1);
    expect(summary.rate).toBeNull();
  });

  // The drift rule reads the last few settled days. A term of days ahead must not push every real
  // morning out of that window.
  it("is outside the drift window", () => {
    const settled: SummarySession[] = Array.from({ length: 5 }, (_, index) => ({
      id: `d${index + 1}`,
      day: `2026-09-0${index + 1}`,
      unsettled: false,
    }));
    const ahead: SummarySession[] = Array.from({ length: 5 }, (_, index) => ({
      id: `ahead${index + 1}`,
      day: `2026-12-0${index + 1}`,
      unsettled: true,
    }));
    const all = [...settled, ...ahead];

    const summaries = summarize(all, fellows, [
      { enrollmentId: "e1", sessionId: "d1", status: "ABSENT" },
      { enrollmentId: "e1", sessionId: "d2", status: "ABSENT" },
      { enrollmentId: "e1", sessionId: "d3", status: "ABSENT" },
      { enrollmentId: "e1", sessionId: "d4", status: "PRESENT" },
      { enrollmentId: "e1", sessionId: "d5", status: "PRESENT" },
    ]);

    expect(attendanceDriftReason(recentAttendance(summaries[0], all, ANY_TIME), DEFAULT_BARS)).toBe(
      "missing",
    );
  });
});

describe("dailyRates", () => {
  /*
    The figure at the head of each column of the term grid. Computed from the same summaries the
    grid draws its letters from, so the number above a column and the letters under it cannot
    disagree — which they would the moment a second implementation counted a null cell differently.
  */
  const day1 = { id: "s1", day: "2026-09-07", unsettled: false };
  const day2 = { id: "s2", day: "2026-09-08", unsettled: false };

  function summariesFor(records: SummaryRecord[], fellows: SummaryFellow[]) {
    return summarize([day1, day2], fellows, records);
  }

  const ada = fellow({ enrollmentId: "e1", studentId: "p1" });
  const bo = fellow({ enrollmentId: "e2", studentId: "p2", displayName: "Bo" });

  it("is attended over enrolled, per day", () => {
    const rates = dailyRates(
      [day1, day2],
      summariesFor(
        [
          { enrollmentId: "e1", sessionId: "s1", status: "PRESENT" },
          { enrollmentId: "e2", sessionId: "s1", status: "ABSENT" },
          { enrollmentId: "e1", sessionId: "s2", status: "PRESENT" },
          { enrollmentId: "e2", sessionId: "s2", status: "LATE" },
        ],
        [ada, bo],
      ),
    );

    expect(rates).toEqual([0.5, 1]);
  });

  // The same rule the rate beside each fellow uses: late is attendance, and a fellow excused for
  // the day is in neither half of it.
  it("counts late as attended and leaves an excused fellow out of the day", () => {
    const rates = dailyRates(
      [day1, day2],
      summariesFor(
        [
          { enrollmentId: "e1", sessionId: "s1", status: "LATE" },
          { enrollmentId: "e2", sessionId: "s1", status: "ABSENT" },
          { enrollmentId: "e1", sessionId: "s2", status: "EXCUSED" },
          { enrollmentId: "e2", sessionId: "s2", status: "PRESENT" },
        ],
        [ada, bo],
      ),
    );

    // The 7th is one of two; on the 8th Ada is excused, so it is one of one.
    expect(rates).toEqual([0.5, 1]);
  });

  // A fellow with no record on a settled day missed it. That is what ending a session writes.
  it("counts a fellow with no record as missing the day", () => {
    const rates = dailyRates([day1], summariesFor([], [ada, bo]));
    expect(rates).toEqual([0]);
  });

  // Every other figure on the screen leaves them out, and a column heading that did not would be
  // the one number on the page that disagreed with the rest.
  it("leaves test students out", () => {
    const tester = fellow({ enrollmentId: "e2", studentId: "p2", testStudentNumber: 1 });

    const rates = dailyRates(
      [day1],
      summariesFor(
        [
          { enrollmentId: "e1", sessionId: "s1", status: "PRESENT" },
          { enrollmentId: "e2", sessionId: "s1", status: "ABSENT" },
        ],
        [ada, tester],
      ),
    );

    expect(rates).toEqual([1]);
  });

  /*
    Nothing is settled on a day still running or still to come, so there is no rate to print. The
    grid prints a dash, the same as it does for a fellow whose own rate has no denominator yet.
  */
  it("has no figure for a day that is not settled", () => {
    const ahead = { id: "s3", day: "2026-12-07", unsettled: true };
    const rates = dailyRates(
      [ahead],
      summarize([ahead], [ada], [{ enrollmentId: "e1", sessionId: "s3", status: "PRESENT" }]),
    );

    expect(rates).toEqual([null]);
  });

  it("has no figure for a day on which everybody was excused", () => {
    const records: SummaryRecord[] = [{ enrollmentId: "e1", sessionId: "s1", status: "EXCUSED" }];
    expect(dailyRates([day1], summariesFor(records, [ada]))).toEqual([null]);
  });
});

/**
 * The window behind the drift rule, for one fellow whether or not they trip it. What these protect
 * is that an excused morning is in neither denominator, so a fellow excused for the days before
 * they joined is measured over the mornings since rather than charged with the days before.
 */
describe("recentAttendance", () => {
  const term = sessions(12, 2);

  it("reads the settled mornings inside the window, leaving open ones and others out", () => {
    const longer = sessions(13, 2);
    const [summary] = summarize(
      longer,
      [fellow()],
      marks([
        "ABSENT", // the 1st, before the window
        "ABSENT",
        "PRESENT",
        "PRESENT",
        "PRESENT",
        "LATE",
        "PRESENT",
        "PRESENT",
        "LATE",
        "ABSENT",
        "PRESENT",
        null, // open
        null, // open
      ]),
    );

    expect(recentAttendance(summary, longer, { from: "2026-09-02", to: "2026-09-13" })).toEqual({
      missed: 2,
      missedOf: 10,
      late: 2,
      lateOf: 10,
      excused: 0,
    });
  });

  // An excused morning is in neither denominator, and is counted on its own beside them.
  it("leaves excused mornings out of both shares and counts them apart", () => {
    const [summary] = summarize(
      term,
      [fellow()],
      marks([
        "PRESENT",
        "PRESENT",
        "EXCUSED",
        "PRESENT",
        "ABSENT",
        "PRESENT",
        "EXCUSED",
        "PRESENT",
        "PRESENT",
        "PRESENT",
        null,
        null,
      ]),
    );

    expect(recentAttendance(summary, term, ANY_TIME)).toEqual({
      missed: 1,
      missedOf: 8,
      late: 0,
      lateOf: 8,
      excused: 2,
    });
  });

  it("measures a late joiner excused for their first week over the mornings since", () => {
    const [summary] = summarize(
      term,
      [fellow()],
      marks([
        "EXCUSED",
        "EXCUSED",
        "EXCUSED",
        "EXCUSED",
        "EXCUSED",
        "EXCUSED",
        "EXCUSED",
        "PRESENT",
        "ABSENT",
        "PRESENT",
      ]),
    );

    expect(recentAttendance(summary, term, ANY_TIME)).toEqual({
      missed: 1,
      missedOf: 3,
      late: 0,
      lateOf: 3,
      excused: 7,
    });
  });

  it("is empty over a window with no settled mornings, such as a break", () => {
    const [summary] = summarize(term, [fellow()], marks(["PRESENT"]));
    expect(recentAttendance(summary, term, { from: "2026-10-01", to: "2026-10-14" })).toEqual({
      missed: 0,
      missedOf: 0,
      late: 0,
      lateOf: 0,
      excused: 0,
    });
  });

  it("names the clause the rule trips, and nothing when neither applies", () => {
    const recent = (missed: number, late: number) => ({
      missed,
      missedOf: 10,
      late,
      lateOf: 10,
      excused: 0,
    });
    // Under 75 percent attended is missing; under 75 percent on time is late; missing outranks.
    expect(attendanceDriftReason(recent(3, 0), DEFAULT_BARS)).toBe("missing");
    expect(attendanceDriftReason(recent(2, 3), DEFAULT_BARS)).toBe("late");
    expect(attendanceDriftReason(recent(3, 3), DEFAULT_BARS)).toBe("missing");
    expect(attendanceDriftReason(recent(2, 2), DEFAULT_BARS)).toBeNull();
    // An empty window trips nothing, and neither does one under the minimum.
    expect(
      attendanceDriftReason({ ...recent(0, 0), missedOf: 0, lateOf: 0 }, DEFAULT_BARS),
    ).toBeNull();
    expect(
      attendanceDriftReason({ ...recent(3, 3), missedOf: 3, lateOf: 3 }, DEFAULT_BARS),
    ).toBeNull();
    expect(attendanceDriftReason({ ...recent(4, 4), missedOf: 4, lateOf: 4 }, DEFAULT_BARS)).toBe(
      "missing",
    );
  });

  it("reads the program's bars", () => {
    const recent = { missed: 2, missedOf: 10, late: 0, lateOf: 10, excused: 0 };
    expect(attendanceDriftReason(recent, DEFAULT_BARS)).toBeNull();
    expect(attendanceDriftReason(recent, { ...DEFAULT_BARS, attendance: 85 })).toBe("missing");
  });
});

describe("recentSessionsFrom", () => {
  const at = (days: string[]): SummarySession[] =>
    days.map((day, index) => ({ id: `s${index + 1}`, day, unsettled: false }));

  it("starts at the Monday of the week before the latest session's week", () => {
    // 2026-10-08 is a Thursday; its week starts Monday the 5th, the week before on the 28th.
    const sessions = at(["2026-09-21", "2026-09-25", "2026-09-28", "2026-10-01", "2026-10-08"]);
    expect(recentSessionsFrom(sessions)).toBe(2);
  });

  it("is zero when every session is within the last two weeks", () => {
    expect(recentSessionsFrom(at(["2026-10-05", "2026-10-08"]))).toBe(0);
  });

  it("is zero with no sessions", () => {
    expect(recentSessionsFrom([])).toBe(0);
  });

  it("counts from the latest session rather than from today, so a break still shows a fortnight", () => {
    const sessions = at(["2026-06-01", "2026-06-08", "2026-06-15", "2026-06-22"]);
    // The 22nd is a Monday; the week before starts on the 15th.
    expect(recentSessionsFrom(sessions)).toBe(2);
  });
});

describe("termRate", () => {
  /*
    The one figure at the head of the Rate column. Summed over the roster rather than averaged over
    the fellows' rates, so a fellow with four eligible mornings does not weigh as much as one with
    sixty.
  */
  const day1 = { id: "s1", day: "2026-09-07", unsettled: false };
  const day2 = { id: "s2", day: "2026-09-08", unsettled: false };
  const day3 = { id: "s3", day: "2026-09-09", unsettled: false };

  it("is attended over eligible, summed across the roster", () => {
    const ada = fellow({ enrollmentId: "e1", studentId: "p1" });
    // Excused for the first two days: one eligible morning against Ada's two.
    const bo = fellow({ enrollmentId: "e2", studentId: "p2", displayName: "Bo" });
    const summaries = summarize(
      [day1, day2, day3],
      [ada, bo],
      [
        { enrollmentId: "e1", sessionId: "s1", status: "PRESENT" },
        { enrollmentId: "e1", sessionId: "s2", status: "LATE" },
        { enrollmentId: "e1", sessionId: "s3", status: "EXCUSED" },
        { enrollmentId: "e2", sessionId: "s1", status: "EXCUSED" },
        { enrollmentId: "e2", sessionId: "s2", status: "EXCUSED" },
        { enrollmentId: "e2", sessionId: "s3", status: "ABSENT" },
      ],
    );

    // Ada 2 of 2, Bo 0 of 1: 2 of 3 pooled, where a mean of the two rates would say 1 of 2.
    expect(termRate(summaries)).toEqual({ eligible: 3, attended: 2, rate: 2 / 3 });
  });

  it("leaves test students out, and is null before anything is settled", () => {
    const ada = fellow({ enrollmentId: "e1", studentId: "p1" });
    const tester = fellow({
      enrollmentId: "e2",
      studentId: "p2",
      displayName: "Test",
      testStudentNumber: 1,
    });
    const summaries = summarize(
      [day1],
      [ada, tester],
      [
        { enrollmentId: "e1", sessionId: "s1", status: "ABSENT" },
        { enrollmentId: "e2", sessionId: "s1", status: "PRESENT" },
      ],
    );
    expect(termRate(summaries)).toEqual({ eligible: 1, attended: 0, rate: 0 });

    expect(termRate(summarize([{ ...day1, unsettled: true }], [ada], []))).toEqual({
      eligible: 0,
      attended: 0,
      rate: null,
    });
  });
});

describe("termAverages", () => {
  /*
    The figure at the head of each of the other five columns. The counts are a mean per fellow who
    has a settled session, counted or excused; the arrival is the plain mean of the times the
    column prints.
  */
  const day1 = { id: "s1", day: "2026-09-07", unsettled: false };
  const day2 = { id: "s2", day: "2026-09-08", unsettled: false };

  const ada = fellow({ enrollmentId: "e1", studentId: "p1" });
  const bo = fellow({ enrollmentId: "e2", studentId: "p2", displayName: "Bo" });
  const tester = fellow({
    enrollmentId: "e4",
    studentId: "p4",
    displayName: "Test",
    testStudentNumber: 1,
  });

  const summaries = summarize(
    [day1, day2],
    [ada, bo, tester],
    [
      { enrollmentId: "e1", sessionId: "s1", status: "PRESENT" },
      { enrollmentId: "e1", sessionId: "s2", status: "LATE" },
      { enrollmentId: "e2", sessionId: "s1", status: "EXCUSED" },
      // Bo's second morning is unrecorded, which the Absent column prints as an absence.
      { enrollmentId: "e4", sessionId: "s1", status: "PRESENT" },
      { enrollmentId: "e4", sessionId: "s2", status: "PRESENT" },
    ],
  );

  it("means the counts per fellow with a settled session", () => {
    const averages = termAverages(summaries, () => null);
    expect(averages.fellows).toBe(2);
    expect(averages.present).toBe(0.5);
    expect(averages.late).toBe(0.5);
    expect(averages.excused).toBe(0.5);
    expect(averages.absent).toBe(0.5);
    expect(averages.arrival).toEqual({ minutes: null, fellows: 0 });
  });

  it("means the arrival times the column prints, leaving out the dashes and the test student", () => {
    const arrivalsByEnrollment: Record<string, number | null> = {
      e1: 540,
      e2: 600,
      e3: null,
      e4: 700,
    };
    const averages = termAverages(
      summaries,
      (summary) => arrivalsByEnrollment[summary.fellow.enrollmentId] ?? null,
    );
    expect(averages.arrival).toEqual({ minutes: 570, fellows: 2 });
  });

  // Excused for every morning, so no rate, and still in the Excused column's mean.
  it("includes a fellow whose every session was excused", () => {
    const excusedThroughout = summarize(
      [day1, day2],
      [ada, bo],
      [
        { enrollmentId: "e1", sessionId: "s1", status: "PRESENT" },
        { enrollmentId: "e1", sessionId: "s2", status: "PRESENT" },
        { enrollmentId: "e2", sessionId: "s1", status: "EXCUSED" },
        { enrollmentId: "e2", sessionId: "s2", status: "EXCUSED" },
      ],
    );
    const averages = termAverages(excusedThroughout, () => null);
    expect(averages.fellows).toBe(2);
    expect(averages.excused).toBe(1);
  });

  it("is dashes when nobody is counted", () => {
    expect(termAverages([], () => null)).toEqual({
      fellows: 0,
      present: null,
      late: null,
      excused: null,
      absent: null,
      arrival: { minutes: null, fellows: 0 },
    });
  });
});

describe("sorting the term grid", () => {
  function row(
    name: string,
    counts: Partial<Pick<FellowSummary, "present" | "late" | "excused" | "absent" | "unrecorded">>,
    overrides: Partial<SummaryFellow> = {},
  ): FellowSummary {
    const summary: FellowSummary = {
      fellow: fellow({ enrollmentId: name, studentId: name, displayName: name, ...overrides }),
      eligible: 0,
      present: 0,
      late: 0,
      excused: 0,
      absent: 0,
      unrecorded: 0,
      rate: null,
      cells: [],
      ...counts,
    };
    summary.eligible = summary.present + summary.late + summary.absent + summary.unrecorded;
    if (summary.eligible > 0) summary.rate = (summary.present + summary.late) / summary.eligible;
    return summary;
  }

  const rows = [
    row("Dev", { present: 2, absent: 2 }), // 50%
    row("Bea", { present: 4 }), // 100%
    row("Cara", { present: 1, late: 2, unrecorded: 1 }), // 75%, absent column reads 1
    row("Ada", {}), // nothing eligible yet: no rate
    row("Test", { present: 4 }, { testStudentNumber: 1 }), // a dash on screen, whatever the rate
  ];
  const arrivals: Record<string, number | null> = { Dev: 600, Bea: 540, Cara: null, Ada: 630 };

  const nameOf = (summary: FellowSummary) => summary.fellow.displayName ?? "";
  const values = termSortValues({
    nameOf,
    arrivalOf: (summary) => arrivals[summary.fellow.enrollmentId] ?? null,
  });
  const order = (levels: SortLevel[]) =>
    sortRows(rows, levels, values, (a, b) => nameOf(a).localeCompare(nameOf(b))).map(
      (summary) => summary.fellow.displayName,
    );

  it("opens in name order", () => {
    expect(order(DEFAULT_TERM_SORT)).toEqual(["Ada", "Bea", "Cara", "Dev", "Test"]);
  });

  it("sorts rate lowest first, with the dashes last in both directions", () => {
    expect(order([{ key: "rate", direction: "asc" }])).toEqual([
      "Dev",
      "Cara",
      "Bea",
      "Ada",
      "Test",
    ]);
    expect(order([{ key: "rate", direction: "desc" }])).toEqual([
      "Bea",
      "Cara",
      "Dev",
      "Ada",
      "Test",
    ]);
  });

  it("sorts arrival with no-average rows last, and absent by what the column prints", () => {
    expect(order([{ key: "arrives", direction: "desc" }])).toEqual([
      "Ada",
      "Dev",
      "Bea",
      "Cara",
      "Test",
    ]);
    // Cara's one unrecorded morning prints as an absence, so she sorts between Dev and the rest.
    expect(order([{ key: "absent", direction: "desc" }])).toEqual([
      "Dev",
      "Cara",
      "Ada",
      "Bea",
      "Test",
    ]);
  });

  it("breaks ties by name", () => {
    expect(order([{ key: "present", direction: "desc" }])).toEqual([
      "Bea",
      "Test",
      "Dev",
      "Cara",
      "Ada",
    ]);
  });
});

describe("the term grid's columns", () => {
  it("opens names A to Z, rate and arrival on the fellows to talk to, and counts highest first", () => {
    const opens = Object.fromEntries(TERM_SORT_OPTIONS.map((option) => [option.key, option.opens]));
    expect(opens).toEqual({
      name: "asc",
      rate: "asc",
      arrives: "desc",
      present: "desc",
      late: "desc",
      excused: "desc",
      absent: "desc",
    });
  });
});
