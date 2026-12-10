import { datesMemory, rememberedDates } from "@/lib/programs/performance-memory";

/**
 * The remembered dates of the Performance tab. What these protect is that a preset comes back as a
 * preset, so it counts back from the latest day, and a typed range comes back as typed.
 */
describe("the remembered dates", () => {
  it("brings a preset back by its name", () => {
    expect(rememberedDates(datesMemory("term"))).toEqual({ preset: "term" });
  });

  it("brings a typed range back as its two days", () => {
    const range = { from: "2026-10-01", to: "2026-10-15" };
    expect(rememberedDates(datesMemory(range))).toEqual(range);
  });

  it("reads nothing remembered as no dates, which the query reads as the default", () => {
    expect(rememberedDates(undefined)).toEqual({});
    expect(rememberedDates("")).toEqual({});
  });
});
