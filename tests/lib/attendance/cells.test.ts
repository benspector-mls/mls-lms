import { CELL, isMarked, kindOf } from "@/lib/attendance/cells";

/**
 * Which square a fellow's own attendance draws for one day.
 *
 * **The precedence is the whole of this file.** `kindOf` answers with the first of its rules that
 * applies, and every one of those rules is a decision somebody could argue with — most of all the
 * one that puts a stored status ahead of check-in still being open, which is what stops a fellow
 * who checked in at nine looking at a neutral square until the evening.
 */

describe("kindOf", () => {
  it("says no session at all before it says anything else", () => {
    expect(kindOf(undefined)).toBe("no-session");
  });

  it("draws a stored status even while check-in is still open", () => {
    expect(kindOf({ status: "PRESENT", open: true, upcoming: false })).toBe("PRESENT");
    expect(kindOf({ status: "LATE", open: true, upcoming: false })).toBe("LATE");
    expect(kindOf({ status: "EXCUSED", open: true, upcoming: false })).toBe("EXCUSED");
  });

  it("is open only when nothing has been recorded yet", () => {
    expect(kindOf({ status: null, open: true, upcoming: false })).toBe("open");
  });

  it("is unrecorded once a closed day has nothing written down", () => {
    // Not silently present. The distinction is the one an instructor acts on.
    expect(kindOf({ status: null, open: false, upcoming: false })).toBe("unrecorded");
  });

  it("draws a stored status on a closed day", () => {
    expect(kindOf({ status: "ABSENT", open: false, upcoming: false })).toBe("ABSENT");
  });
});

describe("isMarked", () => {
  // A colour for a day the program never met would be the calendar inventing an absence.
  it("is false for a day with no session", () => {
    expect(isMarked("no-session")).toBe(false);
  });

  it("is true for every kind that reports something, open included", () => {
    for (const kind of ["PRESENT", "LATE", "ABSENT", "EXCUSED", "unrecorded", "open"] as const) {
      expect(isMarked(kind)).toBe(true);
    }
  });
});

describe("CELL", () => {
  /*
    Late is green because it counts as attended, and the wedge rather than the colour is what says
    it was not on time. Amber here would put it beside excused, which does not count. The two
    screens drawing this differently is the bug this shared map exists to prevent.
  */
  it("gives late the same colour as present", () => {
    expect(CELL.LATE.className).toBe(CELL.PRESENT.className);
  });

  it("gives every kind that reports something a label a reader can use", () => {
    for (const kind of ["PRESENT", "LATE", "ABSENT", "EXCUSED", "unrecorded", "open"] as const) {
      expect(CELL[kind].label).not.toBe("");
    }
  });
});

describe("a day the program will meet", () => {
  it("is its own square, not an absence and not an open check-in", () => {
    expect(kindOf({ status: null, open: false, upcoming: true })).toBe("upcoming");
  });

  // A status decided ahead of time outranks it: a fellow excused for a day in December should see
  // the excusal, not a blank square telling them nothing has happened.
  it("yields to a status already recorded", () => {
    expect(kindOf({ status: "EXCUSED", open: false, upcoming: true })).toBe("EXCUSED");
  });

  it("is still a square that stands for something", () => {
    expect(isMarked("upcoming")).toBe(true);
  });

  // Every kind needs an entry, or a square renders with no class and no label at all.
  it("has a class and a label like every other kind", () => {
    expect(CELL.upcoming.className).not.toBe("");
    expect(CELL.upcoming.label).not.toBe("");
  });
});
