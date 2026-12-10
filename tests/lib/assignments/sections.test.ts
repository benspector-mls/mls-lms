import {
  inDeclaredOrder,
  declaredUnits,
  hasUnconvertedSections,
  isManualOnly,
  retiredUnits,
  sectionGradingModes,
} from "@/lib/assignments/spec";

/**
 * Reading the `scored_sections` JSON column.
 *
 * These take `unknown` because the column is JSON and every caller holds it that way. They are
 * the one place it is narrowed, which is what stops three screens each narrowing it slightly
 * differently.
 *
 * What is being held here is mostly the behaviour on malformed input, because that is where a
 * silent wrong answer costs the most: `isManualOnly` deciding wrongly either hides the only way
 * to grade real work, or offers a button that cannot do anything.
 */

const ai = { grading: "ai", key: "q1", label: "Question 1", pointValue: 30 };
const manual = { grading: "manual", key: "r1", label: "Reflection", pointValue: 10 };

describe("sectionGradingModes", () => {
  it("reads each section's mode", () => {
    expect(sectionGradingModes([ai, manual])).toEqual(["ai", "manual"]);
  });

  it("counts an entry with no grading key as ai", () => {
    /*
      The safe direction, and deliberate: `ai` leaves the generate button on an assignment that
      has always had it, where the reverse would quietly hide the only way to grade real work.
    */
    expect(sectionGradingModes([{ key: "q1", label: "Question 1", pointValue: 30 }])).toEqual([
      "ai",
    ]);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an object", { grading: "manual" }],
    ["a string", "manual"],
    ["a number", 3],
  ])("is empty for %s, which is not an array of sections", (_label, value) => {
    expect(sectionGradingModes(value)).toEqual([]);
  });
});

describe("isManualOnly", () => {
  it("is true when every section is graded by hand", () => {
    expect(isManualOnly([manual, { ...manual, key: "r2", label: "Second" }])).toBe(true);
  });

  it("is false when any section is graded by the model", () => {
    expect(isManualOnly([ai])).toBe(false);
    expect(isManualOnly([ai, manual])).toBe(false);
  });

  it("is false for an assignment with no sections at all", () => {
    /*
      The length check inside is needed: `every` is true for an empty array, so without it a
      misconfigured assignment would read as hand-graded and land in `needs_manual_grade` — a
      pile an instructor cannot clear, because there are no sections to write into.
    */
    expect(isManualOnly([])).toBe(false);
  });

  it("is false for a column that is not an array", () => {
    expect(isManualOnly(null)).toBe(false);
    expect(isManualOnly({ grading: "manual" })).toBe(false);
  });

  it("is false for a section that names no grading mode, because that counts as ai", () => {
    expect(isManualOnly([{ key: "q1", label: "Question 1", pointValue: 3 }])).toBe(false);
  });
});

describe("hasUnconvertedSections", () => {
  it("is true for a column nothing has written yet", () => {
    expect(hasUnconvertedSections(null)).toBe(true);
    expect(hasUnconvertedSections(undefined)).toBe(true);
  });

  it("is false for a declaration, including a task's empty one", () => {
    expect(hasUnconvertedSections([ai])).toBe(false);
    expect(hasUnconvertedSections([])).toBe(false);
  });
});

describe("declaredUnits", () => {
  it("reads a manual section's key, label and point value", () => {
    expect(declaredUnits([manual])).toEqual([
      {
        key: "r1",
        label: "Reflection",
        heading: null,
        grading: "manual",
        pointValue: 10,
        skillIds: [],
        tests: [],
      },
    ]);
  });

  it("reads a model-graded section's heading, skill and chosen tests beside the core", () => {
    expect(
      declaredUnits([
        {
          ...ai,
          label: "Question 1: is_even",
          heading: "From Scratch",
          skillIds: ["skill-1", "skill-2", "skill-1", ""],
          tests: [{ suite: null, name: "is_even" }],
        },
      ]),
    ).toEqual([
      {
        key: "q1",
        label: "Question 1: is_even",
        heading: "From Scratch",
        grading: "ai",
        pointValue: 30,
        // Each skill once, and no empty id.
        skillIds: ["skill-1", "skill-2"],
        tests: [{ suite: null, name: "is_even" }],
      },
    ]);
  });

  it("reads an entry with no grading mode as graded by the model", () => {
    expect(declaredUnits([{ key: "q1", label: "Question 1", pointValue: 3 }])[0]?.grading).toBe(
      "ai",
    );
  });

  it("keeps the declared order", () => {
    expect(declaredUnits([manual, ai]).map((section) => section.key)).toEqual(["r1", "q1"]);
  });

  it("skips a section with no point value rather than defaulting one", () => {
    /*
      A section scored out of an invented total is the failure the "pointValue is required and
      never defaulted" rule exists to prevent. Skipping is visible where a zero would not be:
      `startManual` refuses to open a draft with no sections.
    */
    expect(declaredUnits([{ grading: "manual", key: "r1", label: "Reflection" }])).toEqual([]);
  });

  it("skips a section with no key or no label", () => {
    expect(declaredUnits([{ grading: "manual", label: "Reflection", pointValue: 10 }])).toEqual([]);
    expect(declaredUnits([{ grading: "manual", key: "", label: "R", pointValue: 10 }])).toEqual([]);
    expect(declaredUnits([{ grading: "ai", key: "q1", pointValue: 30 }])).toEqual([]);
    expect(declaredUnits([{ grading: "ai", key: "q1", label: "", pointValue: 30 }])).toEqual([]);
  });

  it("skips a point value that is not a finite number", () => {
    for (const pointValue of ["10", NaN, Infinity, null]) {
      expect(declaredUnits([{ ...manual, pointValue }])).toEqual([]);
    }
  });

  it("is empty for a column that is not an array", () => {
    expect(declaredUnits(null)).toEqual([]);
    expect(declaredUnits("Reflection")).toEqual([]);
  });
});

describe("inDeclaredOrder", () => {
  /*
    A round's section rows carry no order of their own, and saving an edit rewrites the row, which
    moves it — so the grading queue showed four sections an instructor had typed in order as 3, 4,
    1, 2 after they edited the first two. The assignment's own array is the only place the order
    lives, and this is what reads it.
  */
  const tasks = [1, 2, 3, 4].map((n) => ({
    grading: "manual",
    key: `t${n}`,
    label: `Task ${n}`,
    pointValue: 1,
  }));
  const rows = (...keys: string[]) => keys.map((key) => ({ sectionKey: key, sectionType: "x" }));

  it("puts a round's sections back into the order the assignment declares them", () => {
    expect(inDeclaredOrder(tasks, rows("t3", "t4", "t1", "t2"))).toEqual(
      rows("t1", "t2", "t3", "t4"),
    );
  });

  it("matches a section stored before reviews carried keys by the identity it stored", () => {
    // Such a section stored its label or its type as `sectionType`, and a declaration converted
    // from the earlier shape keeps that value as the key.
    const declared = [
      { grading: "manual", key: "Reflection", label: "Reflection", pointValue: 5 },
      { grading: "manual", key: "Essay", label: "Essay", pointValue: 5 },
    ];
    const stored = [
      { sectionKey: null, sectionType: "Essay" },
      { sectionKey: null, sectionType: "Reflection" },
    ];
    expect(inDeclaredOrder(declared, stored).map((row) => row.sectionType)).toEqual([
      "Reflection",
      "Essay",
    ]);
  });

  it("keeps a section the assignment no longer declares, after the ones it does", () => {
    /*
      A row matching nothing sorts to the end rather than being dropped, because dropping it
      would hide feedback a student was already sent. The sort is stable, which is why the
      callers fetch in a deterministic order.
    */
    expect(inDeclaredOrder(tasks, rows("gone", "t2", "also-gone"))).toEqual(
      rows("t2", "gone", "also-gone"),
    );
  });

  it("returns the rows untouched when the column is not an array of sections", () => {
    const unsorted = rows("t3", "t1");
    expect(inDeclaredOrder(null, unsorted)).toEqual(unsorted);
    expect(inDeclaredOrder("t1", unsorted)).toEqual(unsorted);
  });

  it("does not modify the array it is given", () => {
    const given = rows("t2", "t1");
    inDeclaredOrder(tasks, given);
    expect(given).toEqual(rows("t2", "t1"));
  });
});

describe("retired sections", () => {
  const stored = [
    { grading: "manual", key: "a", label: "Kept", pointValue: 5 },
    { grading: "ai", key: "b", label: "Retired", pointValue: 3, retired: true },
  ];

  it("are left out of the graded sections and read on their own", () => {
    expect(declaredUnits(stored).map((unit) => unit.key)).toEqual(["a"]);
    expect(retiredUnits(stored).map((unit) => unit.key)).toEqual(["b"]);
  });

  // The retired section was graded by the model; the assignment is graded by hand now.
  it("do not decide how the assignment is graded", () => {
    expect(isManualOnly(stored)).toBe(true);
  });
});
