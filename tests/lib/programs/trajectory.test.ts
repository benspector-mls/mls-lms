import {
  crossingAfter,
  estimatedTotal,
  gcfSentence,
  gcfState,
  parseTotal,
  project,
  successesFor,
  trajectoryQuery,
  trajectorySentence,
  verdictAt,
  weekEnds,
  type FigureReading,
} from "@/lib/programs/trajectory";

/**
 * The Trends projections.
 *
 * What these protect is the promise each Trends tab makes to the instructor reading it: that a
 * fellow called on pace will finish at or over the bar if the last four weeks continue, that
 * "out of reach" is said only when a perfect record from today cannot reach the bar, and that a
 * bar is met by the same rounded rule the Performance tab colors cells by.
 */

describe("successesFor", () => {
  it("is the fewest successes whose rounded share is not under the bar", () => {
    // 142 of 190 is 74.7 percent, which prints as 75 and so meets a bar of 75.
    expect(successesFor(75, 190)).toBe(142);
    expect(successesFor(100, 4)).toBe(4);
    expect(successesFor(75, 0)).toBe(0);
  });
});

describe("project", () => {
  // The worked example: 77 of 110 sessions so far, 14 of 20 in the last four weeks, 80 to come.
  const term = { done: 77, of: 110 };
  const recent = { done: 14, of: 20 };

  it("projects the recent pace across the remaining sessions", () => {
    const projection = project(term, recent, 80, 75, false)!;
    expect(projection.pace).toBeCloseTo(0.7);
    expect(projection.finish).toBeCloseTo((77 + 56) / 190);
    expect(projection.needed).toBe(65);
    expect(projection.state).toBe("reachable");
  });

  it("calls a figure on pace when the recent pace finishes at or over the bar", () => {
    expect(project(term, { done: 18, of: 20 }, 80, 75, false)!.state).toBe("on-pace");
  });

  it("calls a figure out of reach only when a perfect record from today falls short", () => {
    const projection = project({ done: 40, of: 110 }, recent, 80, 75, false)!;
    expect(projection.best).toBeCloseTo(120 / 190);
    expect(projection.state).toBe("out-of-reach");
  });

  it("never calls a repairable figure out of reach, and counts the earlier work to repair", () => {
    const projection = project({ done: 2, of: 4 }, { done: 0, of: 1 }, 1, 100, true)!;
    expect(projection.state).toBe("reachable");
    expect(projection.needed).toBe(3);
    expect(projection.repairs).toBe(2);
  });

  it("reads the term's pace when nothing came due in the last four weeks", () => {
    expect(project({ done: 30, of: 40 }, { done: 0, of: 0 }, 10, 75, false)!.pace).toBe(0.75);
  });

  it("has nothing to project before anything is counted", () => {
    expect(project({ done: 0, of: 0 }, recent, 80, 75, false)).toBeNull();
  });
});

describe("crossingAfter", () => {
  it("counts the perfect sessions before the whole-term share first meets the bar", () => {
    // 97 of 130 is 74.6 percent, which prints as 75.
    expect(crossingAfter({ done: 77, of: 110 }, 80, 75)).toBe(20);
  });

  it("is zero at or over the bar and null when the remaining sessions are too few", () => {
    expect(crossingAfter({ done: 90, of: 100 }, 10, 75)).toBe(0);
    expect(crossingAfter({ done: 10, of: 100 }, 10, 75)).toBeNull();
  });
});

describe("estimatedTotal", () => {
  it("carries the rate the work has come due at across the weeks remaining", () => {
    expect(estimatedTotal(66, 0, 22, 16)).toBe(66 + 48);
  });

  it("counts work already set for later when there is more of it than the rate predicts", () => {
    expect(estimatedTotal(4, 3, 22, 16)).toBe(7);
  });
});

describe("verdictAt", () => {
  const events = [
    { at: 10, isComplete: false },
    { at: 20, isComplete: true },
  ];

  it("is the verdict of the latest grade released by then", () => {
    expect(verdictAt(events, 5)).toBeNull();
    expect(verdictAt(events, 15)).toBe(false);
    expect(verdictAt(events, 20)).toBe(true);
  });

  it("is null again once a released grade is removed", () => {
    expect(verdictAt([...events, { at: 30, isComplete: null }], 35)).toBeNull();
  });
});

describe("weekEnds", () => {
  it("is the last day of each week so far, ending on the day given", () => {
    expect(weekEnds("2026-09-01", "2026-09-17")).toEqual([
      "2026-09-07",
      "2026-09-14",
      "2026-09-17",
    ]);
    expect(weekEnds("2026-09-01", "2026-09-03")).toEqual(["2026-09-03"]);
  });
});

describe("trajectoryQuery", () => {
  it("keeps whole totals from 1 to 9999 and drops the rest", () => {
    expect(parseTotal("120")).toBe(120);
    expect(parseTotal("0")).toBeUndefined();
    expect(parseTotal("1.5")).toBeUndefined();
    expect(parseTotal("9999")).toBe(9999);
    expect(parseTotal("12000")).toBeUndefined();
    expect(trajectoryQuery({ courses: "a,b", assignments: "120", projects: "x" })).toEqual({
      courses: "a,b",
      totals: { MODULE: 120, PROJECT: undefined, ASSESSMENT: undefined },
    });
  });
});

describe("trajectorySentence", () => {
  const attendance = (projection: FigureReading["projection"]): FigureReading => ({
    key: "attendance",
    unit: "session",
    bar: 75,
    repairable: false,
    estimated: false,
    projection,
  });

  it("states the count needed from the sessions still to come", () => {
    const projection = project({ done: 77, of: 110 }, { done: 14, of: 20 }, 80, 75, false);
    expect(trajectorySentence(attendance(projection), 16)).toBe(
      "Needs 65 of the 80 remaining sessions (81%) to reach 75%. The recent pace of 70% finishes at 70%.",
    );
  });

  it("states how much room a fellow on pace has", () => {
    const projection = project({ done: 100, of: 110 }, { done: 19, of: 20 }, 80, 75, false);
    expect(trajectorySentence(attendance(projection), 16)).toBe(
      "On pace to finish at 93%, against a bar of 75%. 38 more absences would still meet the bar.",
    );
  });

  it("compares a repairable figure's weekly rate with the rate the bar takes", () => {
    const submitted: FigureReading = {
      key: "submitted",
      unit: "assignment",
      bar: 75,
      repairable: true,
      estimated: true,
      projection: project({ done: 34, of: 66 }, { done: 8, of: 12 }, 54, 75, true),
    };
    expect(trajectorySentence(submitted, 16, 2)).toBe(
      "Needs 56 more of an expected 120 assignments to reach 75%. Only 54 are still to come, so at least 2 earlier assignments must be handed in late. Over the last 4 weeks they handed in 2 a week. The bar takes about 3.5 a week for the 16 weeks left, while about 3.4 new ones come due each week.",
    );
  });
});

describe("the GCF requirement by the end of the program", () => {
  const requirement = { proctored: 389, mock: 600, minimum: 2 };

  it("is on pace once met, reachable while weeks remain, and out of reach after", () => {
    expect(gcfState({ passing: 2, taken: 3, of: 2, met: true }, 10)).toBe("on-pace");
    expect(gcfState({ passing: 1, taken: 1, of: 1, met: false }, 10)).toBe("reachable");
    expect(gcfState({ passing: 1, taken: 1, of: 1, met: false }, 0)).toBe("out-of-reach");
  });

  it("says how many more passing sittings the requirement takes", () => {
    expect(gcfSentence({ passing: 1, taken: 3, of: 2, met: false }, requirement)).toBe(
      "Needs 1 more sitting at or above 389 proctored or 600 mock. 1 of 2 so far, from 3 sittings.",
    );
  });
});
