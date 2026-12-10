import {
  hasAnyScore,
  highestAndLowest,
  scoredTotal,
  sectionAverages,
} from "@/lib/grade/section-scores";

const columns = [
  { key: "q1", label: "Question 1", pointValue: 3 },
  { key: "q2", label: "Question 2", pointValue: 10 },
  { key: "w", label: "Writing Quality", pointValue: 3 },
];

describe("sectionAverages", () => {
  it("averages each section over the fellows who have a score in it", () => {
    const averages = sectionAverages(columns, [{ q1: 3, q2: 4, w: null }, { q1: 2, q2: 6 }, {}]);
    expect(averages.get("q1")).toEqual({ average: 2.5, scored: 2 });
    expect(averages.get("q2")).toEqual({ average: 5, scored: 2 });
    // Nobody has a score, which is not an average of zero.
    expect(averages.get("w")).toEqual({ average: null, scored: 0 });
  });

  it("counts a score of zero as a score", () => {
    expect(sectionAverages(columns, [{ q1: 0 }, { q1: 3 }]).get("q1")).toEqual({
      average: 1.5,
      scored: 2,
    });
  });
});

describe("scoredTotal", () => {
  it("adds every section, and is null while any section has no score", () => {
    expect(scoredTotal(columns, { q1: 3, q2: 4, w: 0 })).toBe(7);
    // A partial sum over the whole assignment's points would read as a low grade.
    expect(scoredTotal(columns, { q1: 3, q2: 4, w: null })).toBe(null);
    expect(scoredTotal(columns, {})).toBe(null);
  });

  it("says whether a fellow has any score", () => {
    expect(hasAnyScore(columns, { w: 0 })).toBe(true);
    expect(hasAnyScore(columns, { w: null })).toBe(false);
  });
});

describe("highestAndLowest", () => {
  it("compares sections by the share of their points the average earns", () => {
    // 2.5 of 3 is a higher share than 5 of 10, though 5 is the larger number.
    const averages = sectionAverages(columns, [
      { q1: 3, q2: 4, w: 2 },
      { q1: 2, q2: 6, w: 2 },
    ]);
    const result = highestAndLowest(columns, averages)!;
    expect(result.highest.key).toBe("q1");
    expect(result.lowest.key).toBe("q2");
  });

  it("leaves out a section nobody has a score in, and one worth no points", () => {
    const withBonus = [...columns, { key: "bonus", label: "Bonus", pointValue: 0 }];
    const averages = sectionAverages(withBonus, [{ q1: 1, q2: 9, bonus: 0 }]);
    const result = highestAndLowest(withBonus, averages)!;
    expect(result.highest.key).toBe("q2");
    expect(result.lowest.key).toBe("q1");
  });

  it("is null with fewer than two sections to compare, or when every section is level", () => {
    expect(highestAndLowest(columns, sectionAverages(columns, [{ q1: 2 }]))).toBe(null);
    expect(highestAndLowest(columns, sectionAverages(columns, []))).toBe(null);
    expect(highestAndLowest(columns, sectionAverages(columns, [{ q1: 3, w: 3 }]))).toBe(null);
  });

  it("names the section listed first when two tie for highest", () => {
    const averages = sectionAverages(columns, [{ q1: 3, q2: 5, w: 3 }]);
    expect(highestAndLowest(columns, averages)!.highest.key).toBe("q1");
  });
});
