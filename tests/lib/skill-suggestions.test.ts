import { skillMaterialPaths } from "@/lib/assignments/template-paths";
import { userPrompt } from "@/lib/skills/suggest";

/**
 * What "Suggest skills" hands the model beyond the sections' names. A label says which section
 * is meant and nothing about what it asks for, so these hold which of a template's files are
 * read and how they are laid out in the prompt.
 */

describe("skillMaterialPaths", () => {
  // The files of a weekly coding assignment's template.
  const paths = [
    ".github/report.py",
    "README.md",
    "docs/DESIGN.md",
    "my_tests/test_collect_guard.py",
    "pytest.ini",
    "src/debug.py",
    "src/modify.py",
    "src/data.json",
    "tests/helpers.py",
    "tests/test_modify.py",
    "tests/NOTES.md",
  ];

  it("reads the instructions file first, then the other documents outside the test folders", () => {
    expect(skillMaterialPaths(paths, "docs/DESIGN.md").documents).toEqual([
      "docs/DESIGN.md",
      "README.md",
    ]);
  });

  it("reads the code files in the test folder as tests and those under src as starter code", () => {
    const { tests, sources } = skillMaterialPaths(paths, "README.md");
    expect(tests).toEqual(["tests/helpers.py", "tests/test_modify.py"]);
    // Not a data file, not the workflow's script, and not the fellow's own tests folder.
    expect(sources).toEqual(["src/debug.py", "src/modify.py"]);
  });
});

describe("userPrompt", () => {
  const sections = [
    { key: "a1", label: "Question 5: `Membership`", heading: "Modify" },
    { key: "b2", label: "Writing Quality" },
  ];

  it("lists every section by key, then the material under what each file is", () => {
    const prompt = userPrompt("Decorators", sections, {
      kind: "template",
      documents: [{ path: "README.md", content: "Use `requires_status` on both methods." }],
      tests: [{ path: "tests/test_modify.py", content: "def test_cancel_refuses(): ..." }],
      sources: [{ path: "src/modify.py", content: "class Membership: ..." }],
    });
    expect(prompt).toContain('- key `a1`: Question 5: `Membership` (under the heading "Modify")');
    expect(prompt).toContain("- key `b2`: Writing Quality");
    const order = [
      "## Document: README.md",
      "## Test file: tests/test_modify.py",
      "## Starter code: src/modify.py",
    ];
    const positions = order.map((heading) => prompt.indexOf(heading));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("sends a rubric's text for an assignment with no repository, and says so when nothing was read", () => {
    expect(userPrompt("Essay", sections, { kind: "rubric", text: "Clarity: 4 points." })).toContain(
      "# The rubric\n\nClarity: 4 points.",
    );
    expect(userPrompt("Essay", sections, null)).toContain("Judge from the labels.");
  });
});
