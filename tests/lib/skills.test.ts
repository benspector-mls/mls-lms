import {
  DETAIL_FLAGS,
  missingByGroup,
  outstandingFigures,
  skillFigures,
  skillHistory,
  skillBreakdown,
  skillOutstanding,
  skillShare,
  type SkillAssignment,
  WRITING_SKILL,
  type OutstandingSection,
  type SkillEvidence,
} from "@/lib/skills";

/**
 * What a graded section is evidence of, and how the evidence adds up.
 *
 * The rule is small and every clause of it is a decision somebody could reasonably have made the
 * other way, so each is held here: a section counts toward every skill its declaration names,
 * toward the parent of a sub-skill it names and once toward each group, and toward nothing when
 * it names none or names one outside the taxonomy, the proofreading count is
 * per short response and sits on Technical Writing alone, and missing and waiting work reaches
 * skills by the same rule without entering any figure's points. How a figure is compared with the
 * class is `tests/lib/class-spread.test.ts`.
 */

/** Two groups. Python Programming holds two sub-skills; no other skill holds any. */
const groups = [
  {
    id: "g1",
    skills: [
      {
        id: "py",
        canonicalId: "python-programming",
        subSkills: [
          { id: "guard", canonicalId: "writing-a-guard-clause" },
          { id: "acc", canonicalId: "writing-an-accumulator" },
        ],
      },
      { id: "rt", canonicalId: "reading-a-traceback", subSkills: [] },
    ],
  },
  {
    id: "g2",
    skills: [
      { id: "tw", canonicalId: WRITING_SKILL, subSkills: [] },
      { id: "sr", canonicalId: "self-reflection", subSkills: [] },
    ],
  },
];
const everyId = ["py", "guard", "acc", "rt", "tw", "sr"];

const base = {
  studentId: "s",
  assignmentId: "a1",
  assignmentTitle: "Loops",
  courseId: "course",
  submissionId: "sub-1",
  dueAt: new Date("2026-09-10T00:00:00Z"),
  sectionType: "Reflection",
  sectionKey: "q1" as string | null,
  label: "Question 1" as string | null,
  flags: [] as string[],
  regradePending: false,
};

/** One section tagged with one skill, with several, or with none. */
const section = (
  tags: string | string[] | null,
  earned: number | null,
  possible = 3,
): SkillEvidence => ({
  ...base,
  skillIds: tags === null ? [] : typeof tags === "string" ? [tags] : tags,
  scoreEarned: earned,
  scorePossible: possible,
});

describe("skillFigures", () => {
  it("counts each section toward the skill its declaration names", () => {
    const evidence = [section("py", 3), section("py", 2), section("tw", 2)];
    const figures = skillFigures(evidence, groups).skills;
    expect(figures.get("py")).toEqual({
      earned: 5,
      possible: 6,
      sections: 2,
      flagged: 0,
      flaggable: 0,
    });
    expect(figures.get("tw")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
  });

  it("counts a section that names no skill, or a skill outside the taxonomy, toward nothing", () => {
    const evidence = [section(null, 9, 10), section("other-discipline", 9, 10)];
    const figures = skillFigures(evidence, groups).skills;
    for (const figure of figures.values()) expect(figure.sections).toBe(0);
  });

  it("skips a section with no score and keeps the rest", () => {
    const evidence = [section("rt", null), section("rt", 1)];
    expect(skillFigures(evidence, groups).skills.get("rt")).toMatchObject({
      earned: 1,
      possible: 3,
      sections: 1,
    });
  });

  it("counts flagged assignments among those with a Technical Writing section, on that figure only", () => {
    const second = { ...base, assignmentId: "a2", assignmentTitle: "Scope" };
    const evidence: SkillEvidence[] = [
      // The round's flags sit on every section of the round; one assignment is one thing flagged.
      { ...section("rt", 3), flags: ["UNDERSTANDING", "MECHANICAL"] },
      { ...section("tw", 1), flags: ["UNDERSTANDING", "MECHANICAL"] },
      { ...second, skillIds: ["rt"], scoreEarned: 3, scorePossible: 3 },
      { ...second, skillIds: ["tw"], scoreEarned: 3, scorePossible: 3 },
      // Flagged, but with no section toward Technical Writing: not counted either way.
      { ...section("py", 3), assignmentId: "a3", flags: ["MARKDOWN"] },
    ];
    const figures = skillFigures(evidence, groups).skills;
    expect(figures.get("tw")).toMatchObject({ flagged: 1, flaggable: 2 });
    expect(figures.get("rt")).toMatchObject({ flagged: 0, flaggable: 0 });
    expect(figures.get("py")).toMatchObject({ flagged: 0, flaggable: 0 });
  });

  it("counts a group's sections into one figure, carrying the flag counts", () => {
    const figures = skillFigures(
      [section("py", 2), section("rt", 1), { ...section("tw", 3), flags: ["MARKDOWN"] }],
      groups,
    ).groups;
    expect(figures.get("g1")).toEqual({
      earned: 3,
      possible: 6,
      sections: 2,
      flagged: 0,
      flaggable: 0,
    });
    expect(figures.get("g2")).toEqual({
      earned: 3,
      possible: 3,
      sections: 1,
      flagged: 1,
      flaggable: 1,
    });
  });

  it("counts a section's whole score toward every skill it names", () => {
    const figures = skillFigures([section(["rt", "sr"], 2)], groups);
    expect(figures.skills.get("rt")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
    expect(figures.skills.get("sr")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
    expect(figures.groups.get("g1")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
    expect(figures.groups.get("g2")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
  });

  it("counts a sub-skill's section toward its parent skill as well", () => {
    const figures = skillFigures([section("guard", 2), section("py", 3)], groups).skills;
    expect(figures.get("guard")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
    expect(figures.get("acc")).toMatchObject({ sections: 0 });
    expect(figures.get("py")).toMatchObject({ earned: 5, possible: 6, sections: 2 });
  });

  it("counts a section once toward a skill and a group, however many of its tags lead there", () => {
    // Two sub-skills of one skill, the skill itself, and a second skill of the same group.
    const figures = skillFigures([section(["guard", "acc", "py", "rt"], 2)], groups);
    expect(figures.skills.get("guard")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
    expect(figures.skills.get("acc")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
    expect(figures.skills.get("py")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
    expect(figures.groups.get("g1")).toMatchObject({ earned: 2, possible: 3, sections: 1 });
  });

  it("gives every skill an entry, with nothing behind it when nothing counts", () => {
    const figures = skillFigures([], groups);
    expect([...figures.skills.keys()].sort()).toEqual([...everyId].sort());
    expect([...figures.groups.keys()]).toEqual(["g1", "g2"]);
  });

  it("rounds half points added in floating point", () => {
    const evidence = [section("py", 0.1, 1), section("py", 0.2, 1)];
    expect(skillFigures(evidence, groups).skills.get("py")).toMatchObject({
      earned: 0.3,
      possible: 2,
    });
  });
});

describe("outstandingFigures", () => {
  const outstanding = (
    tags: string[],
    state: OutstandingSection["state"],
    pointValue = 3,
  ): OutstandingSection => ({
    studentId: "s",
    state,
    pointValue,
    skillIds: tags,
    assignmentId: "a1",
    assignmentTitle: "Loops",
    courseId: "course",
    dueAt: new Date("2026-09-10T00:00:00Z"),
    submissionId: null,
  });

  it("counts missing, waiting and extended sections apart, with their points", () => {
    const figures = outstandingFigures(
      [
        outstanding(["rt"], "missing", 3),
        outstanding(["rt"], "missing", 2),
        outstanding(["rt"], "waiting", 4),
        outstanding(["rt"], "extended", 1),
      ],
      groups,
    );
    expect(figures.skills.get("rt")).toEqual({
      missing: 2,
      missingPossible: 5,
      waiting: 1,
      waitingPossible: 4,
      extended: 1,
      extendedPossible: 1,
    });
  });

  it("reaches a sub-skill's parent and group once, however many tags lead there", () => {
    const figures = outstandingFigures([outstanding(["guard", "acc"], "missing")], groups);
    for (const id of ["guard", "acc", "py"]) {
      expect(figures.skills.get(id)).toMatchObject({ missing: 1, missingPossible: 3 });
    }
    expect(figures.groups.get("g1")).toMatchObject({ missing: 1, missingPossible: 3 });
  });

  it("leaves out work handed in before the class deadline", () => {
    const figures = outstandingFigures([outstanding(["rt"], "early")], groups);
    expect(figures.skills.size).toBe(0);
    expect(figures.groups.size).toBe(0);
  });

  it("gives an entry only where something is outstanding, and ignores tags outside the taxonomy", () => {
    const figures = outstandingFigures([outstanding(["elsewhere"], "missing")], groups);
    expect(figures.skills.size).toBe(0);
    expect(figures.groups.size).toBe(0);
  });
});

describe("missingByGroup", () => {
  const missing = (
    assignmentId: string,
    tags: string[],
    pointValue: number,
    state: OutstandingSection["state"] = "missing",
  ): OutstandingSection => ({
    studentId: "s",
    state,
    pointValue,
    skillIds: tags,
    assignmentId,
    assignmentTitle: assignmentId,
    courseId: "course",
    dueAt: new Date("2026-09-10T00:00:00Z"),
    submissionId: null,
  });

  it("counts an assignment once and a section's points once, however many of the group's skills it names", () => {
    const byGroup = missingByGroup(
      [
        missing("a1", ["rt", "guard"], 3),
        missing("a1", ["py"], 2),
        missing("a2", ["acc", "tw"], 4),
      ],
      groups,
    );
    expect(byGroup.get("g1")).toEqual({ count: 2, points: 9 });
    expect(byGroup.get("g2")).toEqual({ count: 1, points: 4 });
  });

  it("leaves out work that is not missing, and groups with none", () => {
    const byGroup = missingByGroup(
      [missing("a1", ["rt"], 3, "waiting"), missing("a2", ["sr"], 3, "extended")],
      groups,
    );
    expect(byGroup.size).toBe(0);
  });
});

describe("skillHistory", () => {
  it("lists one line per contributing section, oldest due date first", () => {
    const evidence: SkillEvidence[] = [
      {
        ...section("py", 3),
        assignmentId: "a2",
        assignmentTitle: "Scope",
        submissionId: "sub-2",
        dueAt: new Date("2026-09-17T00:00:00Z"),
      },
      { ...section("tw", 2), flags: ["MARKDOWN"] },
      section("rt", 1),
      section(null, 5, 5),
    ];
    const lines = skillHistory(evidence, groups);
    expect(
      lines.map((line) => [line.assignmentTitle, line.skillId, line.earned, line.flagged]),
    ).toEqual([
      ["Loops", "tw", 2, true],
      ["Loops", "rt", 1, false],
      ["Scope", "py", 3, false],
    ]);
    expect(lines[0]).toMatchObject({ courseId: "course", submissionId: "sub-1", possible: 3 });
    expect(lines[2]).toMatchObject({ submissionId: "sub-2" });
  });

  it("says when a graded submission is waiting for a new grade", () => {
    const lines = skillHistory(
      [section("rt", 1), { ...section("rt", 2), regradePending: true }],
      groups,
    );
    expect(lines).toEqual([expect.objectContaining({ earned: 3, regradePending: true })]);
  });

  it("lists a sub-skill's section under the sub-skill and under its parent", () => {
    const lines = skillHistory([section(["guard", "acc"], 2)], groups);
    expect(lines.map((line) => line.skillId).sort()).toEqual(["acc", "guard", "py"]);
  });

  it("adds a submission's sections under one skill into one line", () => {
    // Three checklist rows of one project, two of them under sub-skills of Python Programming.
    const lines = skillHistory(
      [section("guard", 1, 1), section("acc", 0, 1), section("rt", 1, 1)],
      groups,
    );
    const under = (skillId: string) => lines.filter((line) => line.skillId === skillId);
    expect(under("py")).toEqual([
      expect.objectContaining({ earned: 1, possible: 2, sections: 2, submissionId: "sub-1" }),
    ]);
    expect(under("guard")).toEqual([expect.objectContaining({ earned: 1, sections: 1 })]);
    expect(under("rt")).toEqual([expect.objectContaining({ earned: 1, possible: 1, sections: 1 })]);
  });
});

describe("skillOutstanding", () => {
  const pending = (
    assignmentId: string,
    tags: string[],
    state: OutstandingSection["state"],
    pointValue = 3,
  ): OutstandingSection => ({
    studentId: "s",
    state,
    pointValue,
    skillIds: tags,
    assignmentId,
    assignmentTitle: assignmentId === "a1" ? "Scope" : "Loops",
    courseId: "course",
    dueAt: new Date(assignmentId === "a1" ? "2026-09-17T00:00:00Z" : "2026-09-10T00:00:00Z"),
    submissionId: state === "waiting" ? `sub-${assignmentId}` : null,
  });

  it("lists one line per assignment under each skill, oldest due date first", () => {
    const lines = skillOutstanding(
      [pending("a1", ["rt"], "missing", 3), pending("a2", ["rt"], "waiting", 4)],
      groups,
    );
    expect(lines.map((line) => [line.assignmentTitle, line.state, line.possible])).toEqual([
      ["Loops", "waiting", 4],
      ["Scope", "missing", 3],
    ]);
    expect(lines[0]).toMatchObject({ submissionId: "sub-a2" });
    expect(lines[1]).toMatchObject({ submissionId: null });
  });

  it("adds an assignment's sections under one skill, and reaches a sub-skill's parent", () => {
    const lines = skillOutstanding(
      [pending("a1", ["guard"], "missing", 2), pending("a1", ["acc"], "missing", 1)],
      groups,
    );
    const under = (skillId: string) => lines.filter((line) => line.skillId === skillId);
    expect(under("py")).toEqual([expect.objectContaining({ possible: 3, sections: 2 })]);
    expect(under("guard")).toEqual([expect.objectContaining({ possible: 2, sections: 1 })]);
  });

  it("lists work handed in before the class deadline as waiting", () => {
    const lines = skillOutstanding([pending("a1", ["rt"], "early")], groups);
    expect(lines.map((line) => line.state)).toEqual(["waiting"]);
  });

  it("leaves out extended work and tags outside the taxonomy", () => {
    const lines = skillOutstanding(
      [pending("a1", ["rt"], "extended"), pending("a2", ["elsewhere"], "missing")],
      groups,
    );
    expect(lines).toEqual([]);
  });
});

describe("skillBreakdown", () => {
  const assignment = (
    id: string,
    due: string,
    sections: SkillAssignment["sections"],
  ): SkillAssignment => ({
    id,
    title: id === "a1" ? "Loops" : "Scope",
    courseId: "course",
    dueAt: new Date(due),
    sections,
  });
  const loops = assignment("a1", "2026-09-10T00:00:00Z", [
    { key: "q1", label: "Question 1", pointValue: 3, skillIds: ["guard"] },
    { key: "q2", label: "Question 2", pointValue: 2, skillIds: ["rt"] },
  ]);
  const scope = assignment("a2", "2026-09-03T00:00:00Z", [
    { key: "s1", label: "Scope", pointValue: 4, skillIds: ["py"] },
  ]);
  const missing = (studentId: string, assignmentId: string): OutstandingSection => ({
    studentId,
    state: "missing",
    pointValue: 4,
    skillIds: ["py"],
    assignmentId,
    assignmentTitle: "Scope",
    courseId: "course",
    dueAt: new Date("2026-09-03T00:00:00Z"),
    submissionId: null,
  });

  it("lists the sections that reach the skill, oldest assignment first, with their sub-skill tags", () => {
    const result = skillBreakdown(
      "py",
      groups,
      [loops, scope],
      [section("guard", 2)],
      [missing("s2", "a2")],
    );
    expect(result.assignments.map((a) => [a.title, a.sections.map((s) => s.key)])).toEqual([
      ["Scope", ["s1"]],
      ["Loops", ["q1"]],
    ]);
    expect(result.assignments[1]!.sections[0]).toMatchObject({
      possible: 3,
      subSkillIds: ["guard"],
    });
  });

  it("gives each fellow's scores by section key, and the assignment's state where nothing is graded", () => {
    const result = skillBreakdown(
      "py",
      groups,
      [loops, scope],
      [section("guard", 2)],
      [missing("s2", "a2")],
    );
    expect(result.cells.s?.a1).toEqual({
      state: "graded",
      submissionId: "sub-1",
      scores: { q1: 2 },
    });
    expect(result.cells.s2?.a2).toMatchObject({ state: "missing", submissionId: null });
  });

  it("keeps a column for a section a round was graded under that the assignment no longer tags", () => {
    const retagged = { ...section("py", 1, 2), sectionKey: "old", label: "Old question" };
    const result = skillBreakdown("py", groups, [loops], [retagged], []);
    expect(result.assignments[0]!.sections.map((s) => [s.key, s.label, s.possible])).toEqual([
      ["q1", "Question 1", 3],
      ["old", "Old question", 2],
    ]);
  });

  it("places a round written before keys under the declared section it matches", () => {
    const unkeyed = {
      ...section("guard", 2),
      sectionKey: null,
      label: null,
      sectionType: "Question 1",
    };
    const result = skillBreakdown("py", groups, [loops], [unkeyed], []);
    expect(result.assignments[0]!.sections.map((s) => s.key)).toEqual(["q1"]);
    expect(result.cells.s?.a1?.scores).toEqual({ q1: 2 });
  });

  it("keeps two sections of one type from one round apart", () => {
    const unkeyed = (earned: number) => ({
      ...section("py", earned),
      assignmentId: "a2",
      sectionKey: null,
      label: null,
      sectionType: "short_response",
    });
    const result = skillBreakdown("py", groups, [scope], [unkeyed(3), unkeyed(1)], [], (type) =>
      type === "short_response" ? "Short response" : type,
    );
    expect(result.assignments[0]!.sections.map((s) => [s.key, s.label])).toEqual([
      ["s1", "Scope"],
      ["type:short_response", "Short response"],
      ["type:short_response:2", "Short response"],
    ]);
    expect(result.cells.s?.a2?.scores).toEqual({
      "type:short_response": 3,
      "type:short_response:2": 1,
    });
  });

  it("leaves out an assignment with nothing to show for anybody", () => {
    expect(skillBreakdown("py", groups, [loops, scope], [], []).assignments).toEqual([]);
  });
});

describe("skillShare", () => {
  it("is earned over possible, and null with nothing behind it", () => {
    expect(skillShare({ earned: 3, possible: 4, sections: 1, flagged: 0, flaggable: 0 })).toBe(
      0.75,
    );
    expect(skillShare({ earned: 0, possible: 0, sections: 0, flagged: 0, flaggable: 0 })).toBe(
      null,
    );
  });
});

describe("DETAIL_FLAGS", () => {
  it("names the two writing flags that are slips of attention", () => {
    expect([...DETAIL_FLAGS]).toEqual(["MECHANICAL", "MARKDOWN"]);
  });
});
