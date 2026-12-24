/**
 * A skills taxonomy as a CSV: the file the Skills screen downloads, and the file it imports.
 *
 * **One shape for both directions**, so that an admin can download a tab, edit it in a
 * spreadsheet, and import it back. Each row is one skill. A row with a parent canonical id is a
 * sub-skill of that parent, and a row without one sits directly in its group.
 *
 * **`planSkillImport` runs twice, once in the browser and once on the server.** The dialog calls
 * it on the taxonomy already on screen to show what an import will do before anything is
 * written. The `skills.importCsv` procedure calls it again on the taxonomy it reads inside its
 * transaction and writes only what it returns. Because both sides call the same function, the
 * preview and the write cannot apply different rules.
 *
 * The rules are the ones `skills.addSkill` and `skills.saveSkill` enforce one skill at a time: a
 * canonical id is unique in its taxonomy, a sub-skill's parent sits directly in the same group,
 * and a skill holding sub-skills cannot become a sub-skill. An import never deletes anything, so
 * a skill missing from the file is left as it is.
 *
 * Browser-safe, in the manner of `lib/csv.ts`, which it builds on.
 */

import { csvLine, parseCsv } from "@/lib/csv";

/** The column headings, in the order the download writes them. */
export const SKILL_CSV_COLUMNS = [
  "Group",
  "Name",
  "Canonical id",
  "Parent canonical id",
  "Definition",
] as const;

/** What a canonical id may contain, shared with the procedures' input checks. */
export const CANONICAL_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const SKILL_NAME_MAX = 200;
export const CANONICAL_ID_MAX = 80;
export const DEFINITION_MAX = 2000;
/** The most rows one import accepts. The larger taxonomy holds about a hundred skills. */
export const IMPORT_ROWS_MAX = 2000;

type SkillFields = { id: string; canonicalId: string; name: string; definition: string };

/** A taxonomy as both the Skills screen and the import procedure hold it. */
export type TaxonomyForCsv = {
  groups: readonly {
    id: string;
    name: string;
    skills: readonly (SkillFields & { subSkills: readonly SkillFields[] })[];
  }[];
};

/** One row of an imported file, trimmed. `row` is its row number in a spreadsheet, the heading row being 1. */
export type SkillImportRow = {
  row: number;
  group: string;
  name: string;
  canonicalId: string;
  parentCanonicalId: string;
  definition: string;
};

export type SkillImportProblem = { row: number; reason: string };

/** A skill already in the taxonomy that a row changes, and which of its fields change. */
export type SkillImportChange = {
  skillId: string;
  row: SkillImportRow;
  /** In the order the dialog lists them: "name", "definition", "group", "parent skill". */
  fields: string[];
};

export type SkillImportPlan = {
  /** Group names the taxonomy does not have yet, in the order the file first names them. */
  newGroups: string[];
  added: SkillImportRow[];
  changed: SkillImportChange[];
  /** Rows that match their skill exactly, which the import leaves alone. */
  unchanged: number;
  /** One sentence for each skill whose past scores will count toward a different parent or group. */
  moveNotices: string[];
};

/** The taxonomy as a CSV: each group's skills in order, each skill followed by its sub-skills. */
export function skillsCsv(taxonomy: TaxonomyForCsv): string {
  const lines = [csvLine(SKILL_CSV_COLUMNS)];
  for (const group of taxonomy.groups) {
    for (const skill of group.skills) {
      lines.push(csvLine([group.name, skill.name, skill.canonicalId, "", skill.definition]));
      for (const sub of skill.subSkills) {
        lines.push(
          csvLine([group.name, sub.name, sub.canonicalId, skill.canonicalId, sub.definition]),
        );
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * A file's rows, matched to the columns by heading rather than by position, so the columns may
 * come in any order. Headings are compared without case or surrounding spaces. A row whose every
 * cell is blank is skipped, because spreadsheets often save a few of them at the end of a file.
 */
export function readSkillsCsv(text: string): {
  rows: SkillImportRow[];
  problems: SkillImportProblem[];
} {
  // The byte order mark Excel writes, which would otherwise become part of the first heading.
  const records = parseCsv(text.replace(/^\uFEFF/, ""));
  const header = records[0];
  if (!header) return { rows: [], problems: [{ row: 1, reason: "The file is empty." }] };

  const headings = header.map((heading) => heading.trim().toLowerCase());
  const indexOf = (column: string) => headings.indexOf(column.toLowerCase());
  /*
    Every column is required, Definition included even though its cells may be blank. A file
    without the column would otherwise read as blank definitions, and importing it would erase the
    definition of every existing skill it names.
  */
  const missing = SKILL_CSV_COLUMNS.filter((column) => indexOf(column) === -1);
  if (missing.length > 0) {
    return {
      rows: [],
      problems: [
        {
          row: 1,
          reason: `The first row has no ${missing.map((column) => `"${column}"`).join(", ")} column.`,
        },
      ],
    };
  }

  /*
    The apostrophe `csvText` puts before text a spreadsheet would run as a formula is removed
    here, or a downloaded file imported back unedited would gain one at the start of a definition
    such as "- Reads a traceback", and another on each round trip.
  */
  const cell = (fields: string[], column: string) =>
    (fields[indexOf(column)] ?? "").trim().replace(/^'(?=[=+\-@])/, "");

  const rows: SkillImportRow[] = [];
  records.slice(1).forEach((fields, index) => {
    if (fields.every((field) => field.trim() === "")) return;
    rows.push({
      row: index + 2,
      group: cell(fields, "Group"),
      name: cell(fields, "Name"),
      canonicalId: cell(fields, "Canonical id"),
      parentCanonicalId: cell(fields, "Parent canonical id"),
      definition: cell(fields, "Definition"),
    });
  });
  return { rows, problems: [] };
}

/** "Python Programming", "Python Programming and Implementation", "A, B and C". */
function listed(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Where a skill sits: the name of its group, and its parent's canonical id or null. */
type Place = { group: string; parent: string | null };

/**
 * What importing `rows` into `taxonomy` would do, or every problem that stops it.
 *
 * Either list of problems is complete rather than the first one found, so an admin fixes the
 * file once rather than once per problem. When there are problems the plan is null, because the
 * import writes all of the file or none of it.
 */
export function planSkillImport(
  taxonomy: TaxonomyForCsv,
  rows: readonly SkillImportRow[],
): { problems: SkillImportProblem[]; plan: SkillImportPlan | null } {
  const problems: SkillImportProblem[] = [];
  const problem = (row: number, reason: string) => problems.push({ row, reason });

  if (rows.length === 0) {
    return { problems: [{ row: 2, reason: "The file has no skills in it." }], plan: null };
  }
  if (rows.length > IMPORT_ROWS_MAX) {
    return {
      problems: [{ row: 2, reason: `One file can hold at most ${IMPORT_ROWS_MAX} skills.` }],
      plan: null,
    };
  }

  // The taxonomy as it stands, by canonical id.
  const existing = new Map<
    string,
    SkillFields & { place: Place; groupName: string; subSkillIds: string[] }
  >();
  for (const group of taxonomy.groups) {
    for (const skill of group.skills) {
      existing.set(skill.canonicalId, {
        ...skill,
        groupName: group.name,
        place: { group: group.name, parent: null },
        subSkillIds: skill.subSkills.map((sub) => sub.canonicalId),
      });
      for (const sub of skill.subSkills) {
        existing.set(sub.canonicalId, {
          ...sub,
          groupName: group.name,
          place: { group: group.name, parent: skill.canonicalId },
          subSkillIds: [],
        });
      }
    }
  }

  // Each row's own fields.
  const byId = new Map<string, SkillImportRow>();
  for (const row of rows) {
    if (row.group === "") problem(row.row, "Group is empty.");
    else if (row.group.length > SKILL_NAME_MAX) {
      problem(row.row, `Group is longer than ${SKILL_NAME_MAX} characters.`);
    }
    if (row.name === "") problem(row.row, "Name is empty.");
    else if (row.name.length > SKILL_NAME_MAX) {
      problem(row.row, `Name is longer than ${SKILL_NAME_MAX} characters.`);
    }
    if (row.definition.length > DEFINITION_MAX) {
      problem(row.row, `Definition is longer than ${DEFINITION_MAX} characters.`);
    }
    if (row.parentCanonicalId !== "" && !CANONICAL_ID_PATTERN.test(row.parentCanonicalId)) {
      problem(
        row.row,
        `Parent canonical id "${row.parentCanonicalId}" may hold only lowercase letters, digits and hyphens.`,
      );
    }

    if (row.canonicalId === "") {
      problem(row.row, "Canonical id is empty.");
      continue;
    }
    if (row.canonicalId.length > CANONICAL_ID_MAX || !CANONICAL_ID_PATTERN.test(row.canonicalId)) {
      problem(
        row.row,
        `Canonical id "${row.canonicalId}" may hold only lowercase letters, digits and hyphens, up to ${CANONICAL_ID_MAX} characters, like reading-a-traceback.`,
      );
      continue;
    }
    const earlier = byId.get(row.canonicalId);
    if (earlier) {
      problem(row.row, `Canonical id "${row.canonicalId}" is also on row ${earlier.row}.`);
      continue;
    }
    if (row.parentCanonicalId === row.canonicalId) {
      problem(row.row, "A skill cannot be its own parent.");
    }
    byId.set(row.canonicalId, row);
  }

  /*
    Where every skill will sit once the file is imported. A row says where its own skill goes. A
    skill the file leaves out stays where it is, except that a sub-skill follows its parent to
    another group, as it does when the parent is moved on the screen.
  */
  const after = new Map<string, Place>();
  for (const [id, row] of byId) {
    after.set(id, { group: row.group, parent: row.parentCanonicalId || null });
  }
  for (const [id, skill] of existing) {
    if (after.has(id) || skill.place.parent !== null) continue;
    after.set(id, skill.place);
  }
  for (const [id, skill] of existing) {
    if (after.has(id) || skill.place.parent === null) continue;
    const parentPlace = after.get(skill.place.parent);
    after.set(id, { group: parentPlace?.group ?? skill.place.group, parent: skill.place.parent });
  }

  const childrenOf = new Map<string, string[]>();
  for (const [id, place] of after) {
    if (place.parent === null) continue;
    childrenOf.set(place.parent, [...(childrenOf.get(place.parent) ?? []), id]);
  }

  for (const [id, row] of byId) {
    const parentId = row.parentCanonicalId;
    if (parentId === "" || parentId === id || !CANONICAL_ID_PATTERN.test(parentId)) continue;

    const parentPlace = after.get(parentId);
    if (!parentPlace) {
      problem(
        row.row,
        `Parent canonical id "${parentId}" is not a skill in this file or in this taxonomy.`,
      );
      continue;
    }
    if (parentPlace.parent !== null) {
      problem(
        row.row,
        `"${parentId}" is itself a sub-skill, and a sub-skill cannot hold sub-skills of its own.`,
      );
    } else if (parentPlace.group !== row.group) {
      problem(
        row.row,
        `The parent "${parentId}" is in ${parentPlace.group}, so this sub-skill's Group must be ${parentPlace.group} too.`,
      );
    }
    const children = childrenOf.get(id) ?? [];
    if (children.length > 0) {
      problem(
        row.row,
        `${row.name} holds ${children.length === 1 ? "1 sub-skill" : `${children.length} sub-skills`}, so it cannot become a sub-skill.`,
      );
    }
  }

  if (problems.length > 0) {
    problems.sort((a, b) => a.row - b.row);
    return { problems, plan: null };
  }

  const groupNames = new Set(taxonomy.groups.map((group) => group.name));
  const newGroups: string[] = [];
  const added: SkillImportRow[] = [];
  const changed: SkillImportChange[] = [];
  const moveNotices: string[] = [];
  let unchanged = 0;

  /*
    What a score counts toward besides its own skill: the parent, if there is one, and the group.
    The Skills tabs work this out from the taxonomy when they are read, so a moved skill's past
    scores stop counting toward what it leaves and start counting toward what it joins.
  */
  const towards = (place: Place) => {
    const parentName =
      place.parent === null
        ? null
        : (byId.get(place.parent)?.name ?? existing.get(place.parent)?.name);
    return parentName ? [parentName, place.group] : [place.group];
  };

  for (const row of rows) {
    if (!groupNames.has(row.group) && !newGroups.includes(row.group)) newGroups.push(row.group);

    const skill = existing.get(row.canonicalId);
    if (!skill) {
      added.push(row);
      continue;
    }

    const place = after.get(row.canonicalId)!;
    const fields: string[] = [];
    if (row.name !== skill.name) fields.push("name");
    if (row.definition !== skill.definition) fields.push("definition");
    if (place.group !== skill.place.group) fields.push("group");
    if (place.parent !== skill.place.parent) fields.push("parent skill");
    if (fields.length === 0) {
      unchanged += 1;
      continue;
    }
    changed.push({ skillId: skill.id, row, fields });

    if (place.group === skill.place.group && place.parent === skill.place.parent) continue;
    const before = towards(skill.place);
    const now = towards(place);
    const leaves = before.filter((name) => !now.includes(name));
    const joins = now.filter((name) => !before.includes(name));
    if (leaves.length === 0 && joins.length === 0) continue;
    const whose = skill.subSkillIds.length > 0 ? `${row.name} and its sub-skills` : row.name;
    moveNotices.push(
      leaves.length === 0
        ? `Scores already given for ${whose} will also count toward ${listed(joins)}.`
        : joins.length === 0
          ? `Scores already given for ${whose} will stop counting toward ${listed(leaves)}.`
          : `Scores already given for ${whose} will count toward ${listed(joins)} instead of ${listed(leaves)}.`,
    );
  }

  return { problems: [], plan: { newGroups, added, changed, unchanged, moveNotices } };
}
