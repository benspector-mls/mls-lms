import {
  adoptSuggestion,
  cleanSuggestion,
  MAX_DOCUMENT_CHARACTERS,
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
    expect(adopted.notes).toHaveLength(3);
    expect(adopted.notes[0]).toContain("names no function");
    expect(adopted.notes[1]).toContain("no test is named after `subtract`");
    expect(adopted.notes[2]).toContain("named after both");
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
