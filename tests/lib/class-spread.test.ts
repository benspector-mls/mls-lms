import { CLASS_SPREAD_RULE, classSpread, standingOf } from "@/lib/class-spread";

describe("classSpread", () => {
  it("has nothing to read from an empty class", () => {
    expect(classSpread([])).toBeNull();
  });

  it("centers on the median, the middle share of an odd class", () => {
    const spread = classSpread([0.6, 0.9, 0.7, 0.8, 1]);
    expect(spread?.center).toBeCloseTo(0.8);
  });

  it("centers an even class on the mean of its two middle shares", () => {
    expect(classSpread([0.6, 0.7, 0.8, 0.9, 1, 1])?.center).toBeCloseTo(0.85);
  });

  it("measures the spread as the scaled median distance from the median", () => {
    // Distances from 0.5: 0.4, 0.2, 0, 0.2, 0.4, whose median is 0.2.
    const spread = classSpread([0.1, 0.3, 0.5, 0.7, 0.9]);
    expect(spread?.spread).toBeCloseTo(0.2 * CLASS_SPREAD_RULE.deviationScale);
  });

  it("is barely moved by one fellow far below the rest", () => {
    const without = classSpread([0.8, 0.82, 0.85, 0.88, 0.9, 0.92]);
    const withLow = classSpread([0.8, 0.82, 0.85, 0.88, 0.9, 0.92, 0.1]);
    expect(withLow!.center).toBeCloseTo(0.85);
    expect(Math.abs(withLow!.center - without!.center)).toBeLessThan(0.02);
  });

  it("treats a tightly bunched class as spread at least 5 points", () => {
    const spread = classSpread([0.97, 0.98, 0.98, 0.99, 0.99, 0.98]);
    expect(spread?.spread).toBe(CLASS_SPREAD_RULE.minimumSpread);
  });

  it("takes a floor in the figures' own units, for figures counted in points", () => {
    expect(classSpread([40, 40, 41, 41, 42], 2.5)?.spread).toBe(2.5);
  });

  it("compares nobody in a class of fewer than 5 fellows", () => {
    expect(classSpread([0.5, 0.7, 0.9, 1])?.compared).toBe(false);
    expect(classSpread([0.5, 0.7, 0.9, 1, 1])?.compared).toBe(true);
  });
});

describe("standingOf", () => {
  // Median 0.8, spread floored at 0.05, so each standing is 5 points wide.
  const spread = classSpread([0.8, 0.8, 0.8, 0.8, 0.8])!;

  it.each([
    [0.7, "outlier", -2],
    [0.69, "outlier", -2.2],
    [0.71, "behind", -1.8],
    [0.75, "behind", -1],
    [0.76, "expected", -0.8],
    [0.84, "expected", 0.8],
    [0.85, "ahead", 1],
  ])("puts %s in %s, %s spreads from the median", (share, standing, spreads) => {
    expect(standingOf(share, spread)).toEqual({ standing, spreads });
  });

  it("chooses the standing from the distance as printed, to one decimal place", () => {
    // -0.96 spreads is printed as -1.0, so it is behind rather than expected.
    expect(standingOf(0.752, spread)?.standing).toBe("behind");
  });

  it("gives no standing where the class is too small to compare against", () => {
    expect(standingOf(0.2, classSpread([0.8, 0.9, 1])!)).toBeNull();
  });
});
