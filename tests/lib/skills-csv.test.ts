import {
  planSkillImport,
  readSkillsCsv,
  skillsCsv,
  type SkillImportRow,
  type TaxonomyForCsv,
} from "@/lib/skills/csv";

const skill = (canonicalId: string, name: string, definition = "") => ({
  id: `id-${canonicalId}`,
  canonicalId,
  name,
  definition,
});

const taxonomy: TaxonomyForCsv = {
  groups: [
    {
      id: "g-impl",
      name: "Implementation",
      skills: [
        {
          ...skill("python-programming", "Python Programming", "Writes Python, with commas."),
          subSkills: [skill("writing-a-guard-clause", "Writing a Guard Clause")],
        },
        { ...skill("testing", "Testing"), subSkills: [] },
      ],
    },
    {
      id: "g-reason",
      name: "Technical Reasoning",
      skills: [{ ...skill("reading-a-traceback", "Reading a Traceback"), subSkills: [] }],
    },
  ],
};

const row = (
  fields: Partial<SkillImportRow> & { canonicalId: string },
  at = 2,
): SkillImportRow => ({
  row: at,
  group: "Implementation",
  name: fields.canonicalId,
  parentCanonicalId: "",
  definition: "",
  ...fields,
});

describe("skillsCsv and readSkillsCsv", () => {
  it("writes each skill followed by its sub-skills, and reads its own file back unchanged", () => {
    const file = skillsCsv(taxonomy);
    expect(file.split("\n").slice(0, 3)).toEqual([
      "Group,Name,Canonical id,Parent canonical id,Definition",
      'Implementation,Python Programming,python-programming,,"Writes Python, with commas."',
      "Implementation,Writing a Guard Clause,writing-a-guard-clause,python-programming,",
    ]);

    const reading = readSkillsCsv(file);
    expect(reading.problems).toEqual([]);
    expect(reading.rows).toHaveLength(4);

    const { problems, plan } = planSkillImport(taxonomy, reading.rows);
    expect(problems).toEqual([]);
    expect(plan).toMatchObject({ newGroups: [], added: [], changed: [], unchanged: 4 });
  });

  it("matches columns by heading in any order and case, and skips blank rows and the BOM", () => {
    const reading = readSkillsCsv(
      "\uFEFFcanonical id,NAME, Group ,parent canonical id,definition\ntesting,Testing,Implementation,,\n,,,,\n",
    );
    expect(reading.problems).toEqual([]);
    expect(reading.rows).toEqual([
      {
        row: 2,
        group: "Implementation",
        name: "Testing",
        canonicalId: "testing",
        parentCanonicalId: "",
        definition: "",
      },
    ]);
  });

  it("reads back a value the download guarded against being run as a formula", () => {
    const guarded: TaxonomyForCsv = {
      groups: [
        {
          id: "g",
          name: "Implementation",
          skills: [{ ...skill("testing", "Testing", "- Reads a traceback"), subSkills: [] }],
        },
      ],
    };
    const file = skillsCsv(guarded);
    expect(file).toContain("'- Reads a traceback");
    expect(readSkillsCsv(file).rows[0]!.definition).toBe("- Reads a traceback");
  });

  it("names the columns a file is missing", () => {
    expect(readSkillsCsv("Group,Name\nA,B\n").problems).toEqual([
      {
        row: 1,
        reason: 'The first row has no "Canonical id", "Parent canonical id", "Definition" column.',
      },
    ]);
  });
});

describe("planSkillImport", () => {
  it("adds new skills and groups, and changes a skill whose canonical id is already there", () => {
    const { plan } = planSkillImport(taxonomy, [
      row({ canonicalId: "testing", name: "Writing Tests" }, 2),
      row({ canonicalId: "debugging", name: "Debugging", group: "Professional" }, 3),
      row({ canonicalId: "using-pdb", group: "Professional", parentCanonicalId: "debugging" }, 4),
    ]);
    expect(plan!.newGroups).toEqual(["Professional"]);
    expect(plan!.added.map((entry) => entry.canonicalId)).toEqual(["debugging", "using-pdb"]);
    expect(plan!.changed).toEqual([
      expect.objectContaining({ skillId: "id-testing", fields: ["name"] }),
    ]);
    expect(plan!.moveNotices).toEqual([]);
  });

  it("says where a moved skill's past scores will count, including its sub-skills", () => {
    const { plan } = planSkillImport(taxonomy, [
      row({
        canonicalId: "python-programming",
        name: "Python Programming",
        group: "Technical Reasoning",
        definition: "Writes Python, with commas.",
      }),
    ]);
    expect(plan!.changed[0]!.fields).toEqual(["group"]);
    expect(plan!.moveNotices).toEqual([
      "Scores already given for Python Programming and its sub-skills will count toward Technical Reasoning instead of Implementation.",
    ]);
  });

  it("lets a sub-skill follow its parent to another group", () => {
    const { problems } = planSkillImport(taxonomy, [
      row({ canonicalId: "python-programming", group: "Technical Reasoning" }, 2),
      row(
        {
          canonicalId: "writing-a-guard-clause",
          group: "Technical Reasoning",
          parentCanonicalId: "python-programming",
        },
        3,
      ),
    ]);
    expect(problems).toEqual([]);
  });

  it("refuses the whole file and lists every problem by row", () => {
    const { problems, plan } = planSkillImport(taxonomy, [
      row({ canonicalId: "Bad Id" }, 2),
      row({ canonicalId: "testing", name: "" }, 3),
      row({ canonicalId: "testing" }, 4),
      row({ canonicalId: "orphan", parentCanonicalId: "nowhere" }, 5),
      row({ canonicalId: "deep", parentCanonicalId: "writing-a-guard-clause" }, 6),
      row({ canonicalId: "elsewhere", parentCanonicalId: "reading-a-traceback" }, 7),
      row({ canonicalId: "python-programming", parentCanonicalId: "testing" }, 8),
    ]);
    expect(plan).toBeNull();
    expect(problems.map((entry) => entry.row)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(problems[2]!.reason).toBe('Canonical id "testing" is also on row 3.');
    expect(problems[4]!.reason).toMatch(/is itself a sub-skill/);
    expect(problems[5]!.reason).toMatch(/Group must be Technical Reasoning/);
    expect(problems[6]!.reason).toMatch(/holds 1 sub-skill, so it cannot become a sub-skill/);
  });

  it("allows a skill to become a sub-skill once the file moves its sub-skills away", () => {
    const { problems } = planSkillImport(taxonomy, [
      row({ canonicalId: "writing-a-guard-clause" }, 2),
      row({ canonicalId: "python-programming", parentCanonicalId: "testing" }, 3),
    ]);
    expect(problems).toEqual([]);
  });
});
