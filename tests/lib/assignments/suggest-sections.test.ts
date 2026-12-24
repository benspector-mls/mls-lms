import {
  adoptSuggestion,
  cleanGradedPaths,
  cleanSuggestion,
  fillTestGaps,
  MAX_DOCUMENT_CHARACTERS,
  readChoices,
  readPlacements,
  testsByName,
  unplacedTests,
  withinSizeLimit,
} from "@/lib/assignments/suggest-sections";

/**
 * What code does with the model's suggested sections: the parts with exact answers, which the
 * model is never asked for.
 */

const keys = () => {
  let next = 0;
  return () => `new-${(next += 1)}`;
};

describe("adoptSuggestion", () => {
  it("keeps the key and skill of an existing section with the same label, apart from case and spacing", () => {
    const { sections } = adoptSuggestion({
      suggested: [
        { label: "question 1:  is_even", heading: "From Scratch", pointValue: 3 },
        { label: "Question 2: add", heading: null, pointValue: 3 },
      ],
      existing: [
        {
          key: "kept",
          label: "Question 1: is_even",
          skillIds: ["11111111-1111-4111-8111-111111111111"],
        },
      ],
      tests: null,
      nextKey: keys(),
    });
    expect(sections).toEqual([
      {
        key: "kept",
        label: "question 1:  is_even",
        heading: "From Scratch",
        pointValue: 3,
        skillIds: ["11111111-1111-4111-8111-111111111111"],
      },
      { key: "new-1", label: "Question 2: add", pointValue: 3 },
    ]);
  });

  // Two sections sharing a key would leave a review unable to say which it scored.
  it("matches an existing section once, so two suggestions with one label do not share a key", () => {
    const { sections } = adoptSuggestion({
      suggested: [
        { label: "Total Score", heading: null, pointValue: 5 },
        { label: "Total Score", heading: null, pointValue: 5 },
      ],
      existing: [{ key: "kept", label: "Total Score" }],
      tests: null,
      nextKey: keys(),
    });
    expect(sections.map((section) => section.key)).toEqual(["kept", "new-1"]);
  });

  it("chooses no tests and writes no note when the assignment has none to choose", () => {
    const adopted = adoptSuggestion({
      suggested: [{ label: "Question 1: `is_even`", heading: null, pointValue: 3 }],
      existing: [],
      tests: null,
      nextKey: keys(),
    });
    expect(adopted.sections[0]).not.toHaveProperty("tests");
    expect(adopted.notes).toEqual([]);
  });

  it("gives a section the tests named after the function its label names", () => {
    const adopted = adoptSuggestion({
      suggested: [{ label: "Question 1: `is_even`", heading: null, pointValue: 3 }],
      existing: [],
      tests: [
        { path: "tests/test_a.py", suite: null, name: "test_is_even_returns_true" },
        { path: "tests/test_a.py", suite: null, name: "test_add" },
      ],
      nextKey: keys(),
    });
    expect(adopted.sections[0]!.tests).toEqual([
      { suite: null, name: "test_is_even_returns_true" },
    ]);
    expect(adopted.notes).toEqual([]);
  });

  it("notes a label naming no function, a function with no test, and a test two sections claim", () => {
    const adopted = adoptSuggestion({
      suggested: [
        { label: "Question 1: return vs print", heading: null, pointValue: 3 },
        { label: "Question 2: `subtract`", heading: null, pointValue: 3 },
        { label: "Question 3: `add`", heading: null, pointValue: 3 },
        { label: "Question 4: `add`", heading: null, pointValue: 3 },
      ],
      existing: [],
      tests: [{ path: "tests/test_a.py", suite: null, name: "test_add" }],
      nextKey: keys(),
    });
    expect(adopted.notes).toHaveLength(1);
    expect(adopted.notes[0]).toContain("named after both");
    // The two sections left with no tests carry their reason, for `fillTestGaps` to report.
    expect(adopted.untested.map((entry) => entry.key)).toEqual(["new-1", "new-2"]);
    expect(adopted.untested[0]!.note).toContain("names no function");
    expect(adopted.untested[1]!.note).toContain("no test is named after `subtract`");
  });
});

/*
  What names cannot place, the model places by reading the test files. These hold what code does
  with its answers: only gaps are filled, and the notes say what was inferred and what is left.
*/
describe("placing tests by reading", () => {
  const tests = [
    { path: "tests/test_a.py", suite: null, name: "test_is_even_returns_true" },
    { path: "tests/test_a.py", suite: "TestParity", name: "test_four" },
    { path: "tests/test_a.py", suite: null, name: "test_style" },
  ];
  const adopt = () =>
    adoptSuggestion({
      suggested: [
        { label: "Question 1: `is_even`", heading: null, pointValue: 3 },
        { label: "Question 2: explain parity", heading: null, pointValue: 3 },
      ],
      existing: [],
      tests,
      nextKey: keys(),
    });

  it("lists the tests no section chose", () => {
    expect(unplacedTests(adopt().sections, tests).map((test) => test.name)).toEqual([
      "test_four",
      "test_style",
    ]);
  });

  it("reads the model's answers by test number, dropping an unknown test, section or repeat", () => {
    const adopted = adopt();
    const unplaced = unplacedTests(adopted.sections, tests);
    const placements = readPlacements(
      [
        { test: 1, sectionKey: " new-2 " },
        { test: 2, sectionKey: "" },
        { test: 2, sectionKey: "new-1" },
        { test: 3, sectionKey: "new-1" },
        { test: 1.5, sectionKey: "new-1" },
      ],
      adopted.sections,
      unplaced,
    );
    expect(placements).toEqual([
      { test: unplaced[0], sectionKey: "new-2" },
      { test: unplaced[1], sectionKey: null },
    ]);
    expect(
      readPlacements([{ test: 1, sectionKey: "nowhere" }], adopted.sections, unplaced),
    ).toEqual([]);
  });

  it("gives a section the tests placed with it, and says they were chosen by reading", () => {
    const adopted = adopt();
    const filled = fillTestGaps({
      adopted,
      tests,
      placements: [
        { test: tests[1]!, sectionKey: "new-2" },
        { test: tests[2]!, sectionKey: null },
      ],
    });
    expect(filled.sections[1]!.tests).toEqual([{ suite: "TestParity", name: "test_four" }]);
    // The section's earlier reason for having no tests is gone, since it now has one.
    expect(filled.notes).toEqual([
      "Question 2: explain parity: 1 test was chosen by reading the test files, so check it.",
      'The test "test_style" was not matched with any section.',
    ]);
  });

  it("never moves a test that a section chose by name", () => {
    const adopted = adopt();
    const filled = fillTestGaps({
      adopted,
      tests,
      placements: [{ test: tests[0]!, sectionKey: "new-2" }],
    });
    expect(filled.sections[0]!.tests).toEqual([{ suite: null, name: "test_is_even_returns_true" }]);
    expect(filled.sections[1]).not.toHaveProperty("tests");
  });

  it("without placements, keeps each untested section's reason and names every unplaced test", () => {
    const filled = fillTestGaps({ adopted: adopt(), tests, placements: null });
    expect(filled.notes).toHaveLength(3);
    expect(filled.notes[0]).toContain("names no function");
    expect(filled.notes[1]).toContain("test_four");
    expect(filled.notes[2]).toContain("test_style");
  });

  it("writes no test notes for an assignment with no tests to choose", () => {
    const adopted = adoptSuggestion({
      suggested: [{ label: "Total Score", heading: null, pointValue: 5 }],
      existing: [],
      tests: null,
      nextKey: keys(),
    });
    expect(fillTestGaps({ adopted, tests: null, placements: null }).notes).toEqual([]);
  });
});

describe("suggesting tests for the sections that have none", () => {
  const tests = [
    { path: "tests/test_a.py", suite: null, name: "test_is_even_returns_true" },
    { path: "tests/test_a.py", suite: "TestParity", name: "test_four" },
    { path: "tests/test_a.py", suite: null, name: "test_style" },
  ];

  it("gives a section the tests named after its function, and skips a label naming none", () => {
    const chosen = testsByName(
      [
        { key: "a", label: "Question 1: `is_even`", tests: [] },
        { key: "b", label: "Question 2: explain parity", tests: [] },
      ],
      tests,
    );
    expect([...chosen.keys()]).toEqual(["a"]);
    expect(chosen.get("a")!.map((test) => test.name)).toEqual(["test_is_even_returns_true"]);
  });

  // A test can count toward more than one section on purpose, so holding it elsewhere does not rule it out.
  it("chooses a test by name even when another section already holds it", () => {
    const chosen = testsByName(
      [
        { key: "a", label: "Question 1: `is_even`", tests: [] },
        { key: "b", label: "Question 3: is_even", tests: [] },
      ],
      tests,
    );
    expect(chosen.get("a")).toEqual([tests[0]]);
    expect(chosen.get("b")).toEqual([tests[0]]);
  });

  it("reads the model's choices by number, dropping an unknown section, a repeat and an unknown test", () => {
    const chosen = readChoices(
      [
        { key: " open-1 ", tests: [2, 2, 9, 1.5] },
        { key: "open-1", tests: [3] },
        { key: "closed", tests: [1] },
        { key: "open-2", tests: [2, 3] },
        { key: "open-3", tests: [] },
      ],
      ["open-1", "open-2", "open-3"],
      tests,
    );
    expect(chosen).toEqual(
      new Map([
        ["open-1", [tests[1]]],
        ["open-2", [tests[1], tests[2]]],
      ]),
    );
  });
});

/*
  "Suggest structure" asks for a section's skills in the same answer as the section, and for the
  files graded. These hold what code does with both: an instructor's tags are never replaced, and
  only files the template holds can be suggested.
*/
describe("skills and files in a suggested structure", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";

  it("gives the model's skills to a new section and to a matched section with no tags", () => {
    const { sections } = adoptSuggestion({
      suggested: [
        { label: "Question 1", heading: null, pointValue: 3, skillIds: [B] },
        { label: "Question 2", heading: null, pointValue: 3, skillIds: [B] },
        { label: "Question 3", heading: null, pointValue: 3, skillIds: [B] },
        { label: "Question 4", heading: null, pointValue: 3 },
      ],
      existing: [
        { key: "tagged", label: "Question 1", skillIds: [A] },
        { key: "untagged", label: "Question 2" },
      ],
      tests: null,
      nextKey: keys(),
    });
    // The tag an instructor chose stays.
    expect(sections[0]).toMatchObject({ key: "tagged", skillIds: [A] });
    expect(sections[1]).toMatchObject({ key: "untagged", skillIds: [B] });
    expect(sections[2]).toMatchObject({ key: "new-1", skillIds: [B] });
    expect(sections[3]).not.toHaveProperty("skillIds");
  });

  it("reads the model's canonical ids as skill ids, dropping one the taxonomy does not hold", () => {
    const byCanonicalId = new Map([
      ["writing-a-guard-clause", A],
      ["writing-an-accumulator", B],
    ]);
    const cleaned = cleanSuggestion(
      [
        {
          label: "Question 1",
          heading: "",
          pointValue: 3,
          skills: [" writing-a-guard-clause ", "invented", "writing-a-guard-clause"],
        },
        { label: "Question 2", heading: "", pointValue: 3, skills: ["invented"] },
      ],
      byCanonicalId,
    );
    expect(cleaned[0]!.skillIds).toEqual([A]);
    expect(cleaned[1]).not.toHaveProperty("skillIds");
  });

  it("keeps only graded files the template holds, in its order, and never a given test", () => {
    const template = [
      "README.md",
      "docs/DESIGN.md",
      "my_tests/test_refusals.py",
      "src/item.py",
      "src/loan.py",
      "tests/test_item.py",
    ];
    expect(
      cleanGradedPaths(
        [
          "src/loan.py",
          "./src/item.py",
          "tests/test_item.py",
          "src/invented.py",
          "my_tests/test_refusals.py",
          "docs/DESIGN.md",
        ],
        template,
      ),
    ).toEqual(["docs/DESIGN.md", "my_tests/test_refusals.py", "src/item.py", "src/loan.py"]);
    expect(cleanGradedPaths(["src/item.py"], [])).toEqual([]);
  });
});

describe("cleanSuggestion", () => {
  it("drops an unnamed section, rounds points to a whole number of at least one, and reads an empty heading as none", () => {
    expect(
      cleanSuggestion([
        { label: "  ", heading: "", pointValue: 3 },
        { label: " Uses semantic HTML ", heading: " ", pointValue: 0.4 },
        { label: "Question 1", heading: "From Scratch", pointValue: 2.6 },
      ]),
    ).toEqual([
      { label: "Uses semantic HTML", heading: null, pointValue: 1 },
      { label: "Question 1", heading: "From Scratch", pointValue: 3 },
    ]);
  });
});

describe("withinSizeLimit", () => {
  it("sends documents in order until the limit and names the ones left out", () => {
    const large = "x".repeat(MAX_DOCUMENT_CHARACTERS - 10);
    expect(
      withinSizeLimit([
        { path: "README.md", content: large },
        { path: "docs/big.md", content: "y".repeat(50) },
        { path: "docs/small.md", content: "z".repeat(5) },
      ]),
    ).toEqual({
      sent: [
        { path: "README.md", content: large },
        { path: "docs/small.md", content: "zzzzz" },
      ],
      omitted: ["docs/big.md"],
    });
  });
});
