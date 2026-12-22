/**
 * Suggests skills for every assignment section that has none, writes the suggestions to a file
 * for an instructor to read, and then writes the ones left in the file.
 *
 *   npm run suggest:skills -- --out <file>        # suggests, writes the file, changes nothing
 *   npm run suggest:skills -- --apply <file>      # tags the sections and reviews the file names
 *   npm run suggest:skills:deployment -- --out <file>
 *   npm run suggest:skills:deployment -- --apply <file>
 *
 * **The editor's Suggest skills, for every assignment at once.** Each assignment's suggestion is
 * made from the same material the editor's button reads: the template's instructions, tests and
 * starter code for a repository assignment, and the rubric's text for one without. The model is
 * the one the button calls, and its suggestions are judged the same way.
 *
 * **The file is the review.** Each assignment is listed with its sections, the canonical ids of
 * the suggested skills, the skills' names and the model's reason. Delete an assignment or a
 * section from the file to leave it untagged, or change a section's `skills` to the canonical ids
 * it should carry; `--apply` writes what the file says and nothing else.
 *
 * **What `--apply` writes.** A section that already carries skills is never changed, here or in
 * the suggestion, so a tag an instructor chose survives. An untagged section gains the skills the
 * file names, and so does every review section graded under it, as the editor's "Apply to graded
 * rounds" does, because the Skills tabs read a review's own copy of its skills and the term's
 * graded work would otherwise count toward nothing. Superseded and failed reviews are left alone,
 * as they are by the editor. Each assignment is written in one transaction.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { config as loadEnv } from "dotenv";

import { MAX_SECTION_SKILLS, readSections, declaredUnits } from "../lib/assignments/spec";

loadEnv({ path: ".env.local", quiet: true });

/** One section's suggestion, as the file holds it. */
type FileSection = {
  key: string;
  label: string;
  /** Canonical ids, which is what `--apply` reads. */
  skills: string[];
  /** The skills' names, for reading; `--apply` ignores them. */
  names: string[];
  reason: string;
};

type FileAssignment = {
  assignmentId: string;
  course: string;
  title: string;
  /** Where the suggestion's material came from, and anything that could not be read. */
  notes: string[];
  sections: FileSection[];
};

/** How many assignments are suggested for at once: enough to finish in minutes, few enough to stay under rate limits. */
const CONCURRENCY = 4;

function argAfter(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  return index === -1 ? null : (process.argv[index + 1] ?? null);
}

async function suggestAll(outPath: string) {
  const { db } = await import("../lib/prisma");
  const { suggestSkills } = await import("../lib/skills/suggest");
  const { readTemplateForSkills } = await import("../lib/assignments/template-files");
  const { withinSizeLimit } = await import("../lib/assignments/suggest-sections");
  const { normalizeRepoRef } = await import("../lib/assignments/repo-ref");
  const { isGithubAppConfigured } = await import("../lib/github/app-client");

  const assignments = await db.assignment.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      title: true,
      scoredSections: true,
      templateRepo: true,
      instructionsPath: true,
      rubric: { select: { currentVersion: { select: { rubricMarkdown: true } } } },
      course: { select: { name: true, program: { select: { discipline: true } } } },
    },
  });

  type Discipline = (typeof assignments)[number]["course"]["program"]["discipline"];
  // The skills each discipline's assignments are tagged from: the list the editor's picker offers.
  const skillsByDiscipline = new Map<Discipline, Awaited<ReturnType<typeof loadSkills>>>();
  async function loadSkills(discipline: Discipline) {
    return db.skill.findMany({
      where: { taxonomy: { discipline } },
      orderBy: [{ group: { position: "asc" } }, { position: "asc" }],
      select: { id: true, canonicalId: true, name: true, definition: true, parentSkillId: true },
    });
  }

  const pending = assignments.filter((assignment) =>
    declaredUnits(assignment.scoredSections).some((unit) => unit.skillIds.length === 0),
  );
  console.log(
    `${assignments.length} assignment(s); ${pending.length} have sections with no skills. ` +
      `Suggesting for those.\n`,
  );

  const results: FileAssignment[] = [];
  const failures: string[] = [];

  async function suggestFor(assignment: (typeof pending)[number]) {
    const discipline = assignment.course.program.discipline;
    if (!skillsByDiscipline.has(discipline)) {
      skillsByDiscipline.set(discipline, await loadSkills(discipline));
    }
    const skills = skillsByDiscipline.get(discipline)!;
    const byId = new Map(skills.map((skill) => [skill.id, skill]));
    const units = declaredUnits(assignment.scoredSections);
    const notes: string[] = [];

    // The same material, in the same order and under the same size limit, as the editor's button.
    let material: Parameters<typeof suggestSkills>[0]["material"] = null;
    try {
      const repo = assignment.templateRepo ? normalizeRepoRef(assignment.templateRepo) : null;
      if (repo) {
        if (!isGithubAppConfigured()) throw new Error("the GitHub App is not configured here");
        const read = await readTemplateForSkills(repo, assignment.instructionsPath);
        const { sent, omitted } = withinSizeLimit([...read.documents, ...read.tests, ...read.sources]);
        const kept = (files: { path: string; content: string }[]) =>
          files.filter((file) => sent.includes(file));
        material = {
          kind: "template",
          documents: kept(read.documents),
          tests: kept(read.tests),
          sources: kept(read.sources),
        };
        notes.push(`Read from the template ${repo}.`);
        for (const path of [...read.unread, ...omitted]) {
          notes.push(`${path} was not read, because it is too large or the limit was reached.`);
        }
      } else if (assignment.rubric?.currentVersion) {
        material = { kind: "rubric", text: assignment.rubric.currentVersion.rubricMarkdown };
        notes.push("Read from the assignment's rubric.");
      } else {
        notes.push("No template or rubric, so the suggestion was made from the section names alone.");
      }
    } catch (err) {
      notes.push(
        "The assignment's files could not be read, so the suggestion was made from the section " +
          `names alone: ${err instanceof Error ? err.message : String(err)}.`,
      );
    }

    // Every section is sent, so the model reads each in the context of the others; only the
    // untagged ones are written to the file.
    const suggestions = await suggestSkills({
      assignmentTitle: assignment.title,
      sections: units.map((unit) => ({
        key: unit.key,
        label: unit.label,
        ...(unit.heading ? { heading: unit.heading } : {}),
      })),
      skills,
      material,
    });
    const byKey = new Map(suggestions.map((suggestion) => [suggestion.key, suggestion]));

    results.push({
      assignmentId: assignment.id,
      course: assignment.course.name,
      title: assignment.title,
      notes,
      sections: units
        .filter((unit) => unit.skillIds.length === 0)
        .map((unit) => {
          const suggestion = byKey.get(unit.key);
          const chosen = (suggestion?.skillIds ?? []).flatMap((id) => byId.get(id) ?? []);
          return {
            key: unit.key,
            label: unit.label,
            skills: chosen.map((skill) => skill.canonicalId),
            names: chosen.map((skill) => skill.name),
            reason: suggestion?.reason ?? "The model returned nothing for this section.",
          };
        }),
    });
    console.log(`  ${assignment.course.name} › ${assignment.title}`);
  }

  // A few at a time; one assignment's failure is recorded and the rest carry on.
  const queue = [...pending];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          await suggestFor(next);
        } catch (err) {
          failures.push(
            `${next.course.name} › ${next.title}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }),
  );

  // In the order the assignments were created, whatever order the runs finished in.
  const order = new Map(pending.map((assignment, index) => [assignment.id, index]));
  results.sort((a, b) => order.get(a.assignmentId)! - order.get(b.assignmentId)!);
  writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`);

  const sectionCount = results.reduce((sum, entry) => sum + entry.sections.length, 0);
  const none = results.reduce(
    (sum, entry) => sum + entry.sections.filter((section) => section.skills.length === 0).length,
    0,
  );
  console.log(
    `\nWrote suggestions for ${sectionCount} section(s) of ${results.length} assignment(s) to ` +
      `${outPath}; the model judged ${none} of them evidence of no skill.`,
  );
  for (const line of failures) console.log(`  ! ${line}`);
  console.log(`\nRead the file, edit or delete what is wrong, then run again with --apply ${outPath}.`);

  await db.$disconnect();
}

async function applyFile(inPath: string) {
  const { db } = await import("../lib/prisma");
  const { inTransaction } = await import("../lib/prisma");

  const entries = JSON.parse(readFileSync(inPath, "utf8")) as FileAssignment[];
  let sectionsTagged = 0;
  let roundSectionsTagged = 0;
  const skipped: string[] = [];

  for (const entry of entries) {
    const assignment = await db.assignment.findUnique({
      where: { id: entry.assignmentId },
      select: {
        id: true,
        title: true,
        scoredSections: true,
        course: { select: { program: { select: { discipline: true } } } },
      },
    });
    if (!assignment) {
      skipped.push(`${entry.title}: the assignment no longer exists`);
      continue;
    }

    const skills = await db.skill.findMany({
      where: { taxonomy: { discipline: assignment.course.program.discipline } },
      select: { id: true, canonicalId: true },
    });
    const idOf = new Map(skills.map((skill) => [skill.canonicalId, skill.id]));

    // The file's sections by key, kept only where every canonical id names a skill of this
    // assignment's taxonomy, so a typo in an edit is reported rather than half-written.
    const wanted = new Map<string, string[]>();
    for (const section of entry.sections) {
      const ids = section.skills.map((canonicalId) => idOf.get(canonicalId));
      if (ids.some((id) => id === undefined)) {
        skipped.push(
          `${entry.title} › ${section.label}: names a skill this taxonomy does not have ` +
            `(${section.skills.filter((id) => !idOf.has(id)).join(", ")})`,
        );
        continue;
      }
      if (ids.length === 0) continue;
      wanted.set(section.key, [...new Set(ids as string[])].slice(0, MAX_SECTION_SKILLS));
    }

    // Only a section that is still untagged and still declared: one tagged in the editor since
    // the file was written keeps its tags, and a retired section is left as it is.
    const stored = readSections(assignment.scoredSections);
    const tagged: { key: string; label: string; skillIds: string[] }[] = [];
    const next = stored.map((section) => {
      const key = typeof section.key === "string" ? section.key : null;
      const ids = key ? wanted.get(key) : undefined;
      const current = Array.isArray(section.skillIds) ? section.skillIds : [];
      if (!key || !ids || section.retired === true || current.length > 0) return section;
      tagged.push({ key, label: String(section.label ?? ""), skillIds: ids });
      return { ...section, skillIds: ids };
    });
    if (tagged.length === 0) continue;

    const rounds = await inTransaction(db, async (tx) => {
      await tx.assignment.update({
        where: { id: assignment.id },
        data: { scoredSections: next as never },
      });
      let count = 0;
      for (const section of tagged) {
        const result = await tx.gradingDraftSection.updateMany({
          where: {
            gradingDraft: {
              submission: { assignmentId: assignment.id },
              status: { notIn: ["SUPERSEDED", "FAILED"] },
            },
            // A review section written before keys stores its label where the key would be, as
            // the editor's re-tagging also matches.
            OR: [{ sectionKey: section.key }, { sectionKey: null, sectionType: section.label }],
          },
          data: { skillIds: section.skillIds },
        });
        count += result.count;
      }
      return count;
    });

    sectionsTagged += tagged.length;
    roundSectionsTagged += rounds;
    console.log(
      `  ${entry.course} › ${entry.title}: ${tagged.length} section(s) tagged, ` +
        `${rounds} review section(s) with them`,
    );
  }

  console.log(
    `\nTagged ${sectionsTagged} section(s) and ${roundSectionsTagged} graded review section(s).`,
  );
  for (const line of skipped) console.log(`  ! ${line}`);

  await db.$disconnect();
}

async function main() {
  const out = argAfter("--out");
  const apply = argAfter("--apply");
  if (apply) return applyFile(apply);
  if (out) return suggestAll(out);
  console.error(
    "Usage: npm run suggest:skills -- --out <file>    (suggest, write the file, change nothing)\n" +
      "       npm run suggest:skills -- --apply <file>  (tag what the file names)",
  );
  process.exit(1);
}

if (process.argv[1] && /suggest-skills\.ts$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
