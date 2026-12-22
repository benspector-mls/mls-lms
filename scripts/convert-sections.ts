/**
 * Writes every assignment's `scored_sections` and `rubric_id` columns from the declaration its
 * earlier `sections` column holds, and reports every assignment it leaves alone and why.
 *
 *   npm run convert:sections                       # says what it would change, and changes nothing
 *   npm run convert:sections -- --apply            # changes
 *   npm run convert:sections:deployment            # the same, against the deployment's project
 *   npm run convert:sections:deployment -- --apply
 *
 * **One run, once, before `convert:rounds`.** The rounds script matches a round's rows to the
 * declaration this writes, so the declaration goes first. It writes only the two new columns and
 * leaves the `sections` column as it was, so a release that reads `sections` is unaffected. An
 * assignment whose `scored_sections` is already written is left alone.
 *
 * **Two steps.** `convertDeclaration` turns the earlier declaration into one section per scored
 * unit, each with a key and a label. `toScoredColumns` then keeps each section's key, label,
 * heading, points, skill and chosen tests, and takes the assignment's one rubric from the rubric
 * its model-graded sections name.
 *
 * **What the first step does.** A section that already carries a key is left as it is, except
 * that a test pattern it still holds is resolved to the template's tests it matches, which become
 * the section's chosen tests, and the pattern is dropped. A hand-graded section takes its label as
 * its key, and the one section of an assignment with no repository takes `document`, because
 * those are the values their rounds stored. A `short_response` section worth the questions and
 * the writing together becomes one section per question and, where none is declared, one Writing
 * Quality section worth what the round's writing row or the template's proposal says. A coding
 * section worth the whole exercise set becomes one per exercise, each taking its label and points
 * from the rows of the most recent approved round of any submission of the assignment, or from
 * the template repository when no round exists. Every new section is untagged: no script writes
 * a skill, because the tag is a judgment an instructor makes.
 *
 * **Then the files.** A second pass gives every repository assignment the model grades its
 * instructions file and its "Files graded" checklist, where it holds neither: `README.md` at the
 * template's latest commit when the template has one, and the template files the earlier rules
 * would have sent to the model for the assignment's section types. "Files created by the
 * student" is turned on where `filesFromTemplate` says, and the run prints why.
 *
 * **What is refused rather than guessed.** A section whose rows sum to a different total than it
 * is worth; a section with no round and a template that proposes nothing for its type; a template
 * that cannot be read, including for a section whose pattern needs resolving; an assignment whose
 * model-graded sections name different rubrics; two sections that would share a key. Such an
 * assignment is printed with the reason and left with no `scored_sections`, so it cannot be
 * graded until an instructor is given a corrected declaration.
 */
import { config as loadEnv } from "dotenv";

import { newSectionKey, normalizedLabel, readSections } from "../lib/assignments/spec";
import { proposeSections, type ProposedSection } from "../lib/assignments/propose-sections";
import { readReportRows, type ReportRow } from "../lib/grade/report-text";
import {
  testDisplay,
  testsInFile,
  type DeclaredTest,
  type TemplateTest,
} from "../lib/assignments/test-names";
import { belongsToSection } from "../lib/grade/classify";
import { isSectionType, SECTION_TYPE_REGISTRY } from "../lib/section-types";

loadEnv({ path: ".env.local", quiet: true });
loadEnv({ quiet: true });

type Entry = Record<string, unknown>;

/** An old pattern compiled as the pipeline compiled it, or null for one that is not valid. */
function compiled(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

type Outcome = { ok: true; sections: Entry[]; changes: string[] } | { ok: false; reason: string };

/** One unit a legacy section becomes: its label, heading and points, from a row or a proposal. */
type Unit = { label: string; heading: string | null; pointValue: number; tests?: DeclaredTest[] };

/**
 * A legacy section's units from the rows of a round that graded it: one per row, labelled and
 * worth what the row was. A short response's writing row is left out, since the writing section
 * is declared on its own.
 */
function unitsFromRows(rows: ReportRow[]): Unit[] {
  return rows
    .filter((row) => !row.criterion.toLowerCase().includes("writing"))
    .map((row) => ({ label: row.label, heading: row.group, pointValue: row.scorePossible }));
}

function unitsFromProposal(type: string, proposed: ProposedSection[]): Unit[] {
  return proposed
    .filter((section) => section.type === type)
    .map((section) => ({
      label: section.label,
      heading: section.heading ?? null,
      pointValue: section.pointValue,
      ...(section.tests && section.tests.length > 0 ? { tests: section.tests } : {}),
    }));
}

/**
 * The new declaration for one assignment, or the reason it is left alone.
 *
 * Pure, so it can be checked without a database: the rows, the proposal and the template's
 * tests are handed in.
 */
export function convertDeclaration(
  sections: unknown,
  rowsByType: ReadonlyMap<string, ReportRow[]>,
  proposal: ProposedSection[] | null,
  templateTests: TemplateTest[] | null,
): Outcome {
  const entries = readSections(sections);
  const next: Entry[] = [];
  const changes: string[] = [];

  for (const entry of entries) {
    if (typeof entry.key === "string" && entry.key !== "") {
      if (typeof entry.testNamePattern !== "string" || entry.testNamePattern === "") {
        next.push(entry);
        continue;
      }
      if (templateTests === null) {
        return {
          ok: false,
          reason: `"${entry.label}" has a test pattern and the template could not be read`,
        };
      }
      const pattern = compiled(entry.testNamePattern);
      if (pattern === null) {
        return {
          ok: false,
          reason: `"${entry.label}" has a test pattern that is not a valid regular expression (${entry.testNamePattern})`,
        };
      }
      const matched = templateTests.filter((test) =>
        pattern.test(`${test.suite ?? ""} ${test.name}`),
      );
      const resolved: Entry = { ...entry };
      delete resolved.testNamePattern;
      if (matched.length > 0) {
        resolved.tests = matched.map(({ suite, name }) => ({ suite, name }));
        changes.push(
          `"${entry.label}": its test pattern becomes ${matched.length} chosen test(s) ` +
            `(${matched.map(testDisplay).join(", ")})`,
        );
      } else {
        changes.push(
          `"${entry.label}": its test pattern matched none of the template's tests and was dropped`,
        );
      }
      next.push(resolved);
      continue;
    }

    if (entry.grading === "manual") {
      const label = typeof entry.label === "string" ? entry.label : "";
      if (label === "") return { ok: false, reason: "a hand-graded section has no label" };
      // Its label, which is what a round graded before keys stores as the section's identity,
      // so every such round still matches its declaration.
      next.push({ ...entry, key: label });
      changes.push(`"${label}" takes its label as its key`);
      continue;
    }

    const type = typeof entry.type === "string" ? entry.type : "";
    const pointValue = typeof entry.pointValue === "number" ? entry.pointValue : null;
    /*
      The one section of an assignment with no repository. Its rounds store `document` as the
      section's identity, so that is its key, and it is called what the review screen called it.
    */
    if (type === "document" && pointValue !== null) {
      next.push({ ...entry, key: "document", label: "Total Score" });
      changes.push(`the document section takes "document" as its key`);
      continue;
    }
    if (!isSectionType(type) || pointValue === null) {
      return { ok: false, reason: `a section has no known type or no point value (${type})` };
    }

    if (type === "short_response_writing") {
      next.push({ ...entry, key: newSectionKey(), label: SECTION_TYPE_REGISTRY[type].label });
      changes.push(`the writing section gains a key`);
      continue;
    }

    const fromRows = rowsByType.get(type);
    const units =
      fromRows && fromRows.length > 0
        ? unitsFromRows(fromRows)
        : proposal
          ? unitsFromProposal(type, proposal)
          : [];
    const source = fromRows && fromRows.length > 0 ? "the latest approved round" : "the template";
    /*
      Units read from a round's rows carry no tests of their own. Where the template was read,
      each takes the tests the proposal chose for the exercise of the same label, which is what
      the section's old pattern was standing in for across all of them.
    */
    if (proposal && fromRows && fromRows.length > 0) {
      for (const unit of units) {
        const proposed = proposal.find(
          (section) =>
            section.type === type && normalizedLabel(section.label) === normalizedLabel(unit.label),
        );
        if (proposed?.tests && proposed.tests.length > 0) unit.tests = proposed.tests;
      }
    }
    const hadPattern = typeof entry.testNamePattern === "string" && entry.testNamePattern !== "";
    /*
      An exercise the template could not name tests for keeps what the pattern gave the whole
      section: the tests the pattern matches, as it matched them. Wider than its own tests would
      be, and exactly as wide as before, where "no tests" would now mean the whole suite.
    */
    if (hadPattern && templateTests !== null) {
      const pattern = compiled(String(entry.testNamePattern));
      if (pattern === null) {
        return {
          ok: false,
          reason: `the ${type} section has a test pattern that is not a valid regular expression (${String(entry.testNamePattern)})`,
        };
      }
      const narrowed = templateTests
        .filter((test) => pattern.test(`${test.suite ?? ""} ${test.name}`))
        .map(({ suite, name }) => ({ suite, name }));
      if (narrowed.length > 0) {
        for (const unit of units) {
          if (!unit.tests || unit.tests.length === 0) unit.tests = narrowed;
        }
      }
    }
    if (units.length === 0) {
      return {
        ok: false,
        reason: `the ${type} section has no approved round with rows and the template proposes nothing for it`,
      };
    }

    /*
      A short response declared before the split was worth its questions and its writing score
      together, and the writing score has no section of its own yet. The writing row of the
      round, or the writing section of the proposal, says what it is worth; the Writing Quality
      section is added after the questions, and the total has to come out to the old worth.

      Any other section whose round has a writing row is worth its writing score too, as a
      Project Documents section scored across the whole file is, so its writing row becomes a
      Writing Quality section in the same way. `unitsFromRows` leaves the writing row out of the
      units for every type, so without this its points would be missing from the total.
    */
    let writing: number | null = null;
    if (!entries.some((e) => e.type === "short_response_writing")) {
      if (fromRows && fromRows.length > 0) {
        writing =
          fromRows.find((row) => row.criterion.toLowerCase().includes("writing"))?.scorePossible ??
          null;
      } else if (type === "short_response") {
        writing =
          proposal?.find((section) => section.type === "short_response_writing")?.pointValue ??
          null;
      }
    }
    const total = units.reduce((sum, unit) => sum + unit.pointValue, 0) + (writing ?? 0);
    if (Math.abs(total - pointValue) > 0.001) {
      return {
        ok: false,
        reason:
          `the ${type} section is worth ${pointValue} but its ${units.length} units from ` +
          `${source}${writing !== null ? ` and a writing score of ${writing}` : ""} sum to ${total}`,
      };
    }
    for (const unit of units) {
      const section: Entry = {
        ...entry,
        key: newSectionKey(),
        label: unit.label,
        pointValue: unit.pointValue,
      };
      delete section.heading;
      delete section.testNamePattern;
      delete section.tests;
      if (unit.heading) section.heading = unit.heading;
      if (unit.tests && unit.tests.length > 0) section.tests = unit.tests;
      next.push(section);
    }
    if (writing !== null) {
      const section: Entry = {
        ...entry,
        key: newSectionKey(),
        type: "short_response_writing",
        label: SECTION_TYPE_REGISTRY.short_response_writing.label,
        pointValue: writing,
      };
      delete section.heading;
      delete section.testNamePattern;
      delete section.tests;
      next.push(section);
    }
    changes.push(
      `the ${type} section becomes ${units.length} sections from ${source}` +
        (writing !== null ? ` and a Writing Quality section worth ${writing}` : "") +
        (hadPattern
          ? units.some((unit) => unit.tests && unit.tests.length > 0)
            ? "; its test pattern is replaced by chosen tests on each exercise"
            : "; its test pattern is dropped, since it matched none of the template's tests"
          : ""),
    );
  }

  return { ok: true, sections: next, changes };
}

type ScoredColumns =
  { ok: true; rubricId: string | null; scoredSections: Entry[] } | { ok: false; reason: string };

/**
 * The `rubric_id` and `scored_sections` columns for a declaration whose sections all have keys.
 *
 * A section keeps its key, label, heading, points, skill and chosen tests, and nothing else: its
 * type, its own rubric and its evidence setting belong to the earlier shape. The assignment's one
 * rubric is the rubric its model-graded sections name, so a declaration naming two is refused.
 */
export function toScoredColumns(entries: Entry[]): ScoredColumns {
  const rubricIds = new Set<string>();
  const scoredSections: Entry[] = [];
  const keys = new Set<string>();

  for (const entry of entries) {
    const manual = entry.grading === "manual";
    const label = typeof entry.label === "string" ? entry.label : "";
    if (typeof entry.key !== "string" || entry.key === "" || label === "") {
      return { ok: false, reason: "a section has no key or no label" };
    }
    if (typeof entry.pointValue !== "number") {
      return { ok: false, reason: `"${label}" has no point value` };
    }
    if (keys.has(entry.key)) {
      return { ok: false, reason: `two sections share the key "${entry.key}"` };
    }
    keys.add(entry.key);

    if (!manual) {
      if (typeof entry.rubricId !== "string" || entry.rubricId === "") {
        return { ok: false, reason: `"${label}" names no rubric` };
      }
      rubricIds.add(entry.rubricId);
    }

    const section: Entry = {
      grading: manual ? "manual" : "ai",
      key: entry.key,
      label,
      pointValue: entry.pointValue,
    };
    if (typeof entry.heading === "string" && entry.heading !== "") section.heading = entry.heading;
    if (typeof entry.skillId === "string" && entry.skillId !== "")
      section.skillIds = [entry.skillId];
    if (!manual && Array.isArray(entry.tests) && entry.tests.length > 0) {
      section.tests = entry.tests;
    }
    scoredSections.push(section);
  }

  if (rubricIds.size > 1) {
    return { ok: false, reason: "its model-graded sections name different rubrics" };
  }
  return { ok: true, rubricId: [...rubricIds][0] ?? null, scoredSections };
}

/**
 * Template files no section is graded on: tests, the package manifest, the README, tool
 * configuration, and anything in a folder or file whose name starts with a dot.
 */
function isNeverGraded(path: string): boolean {
  return (
    /(^|\/)(tests?|__tests__|hooks|scores)\//.test(path) ||
    /(^|\/)package\.json$/.test(path) ||
    /(^|\/)README\.md$/i.test(path) ||
    /(^|\/)(jest|vitest|eslint)\.config\./.test(path) ||
    /(^|\/)\./.test(path)
  );
}

/**
 * The "Files graded" checklist an assignment should start with, from the types its sections had
 * and the template's files.
 *
 * A template file is checked when the earlier rules would have sent it to the model for any of
 * the assignment's section types. "Files created by the student" is left off for every
 * assignment, because no repository assignment asks fellows to add a file of their own.
 *
 * An assignment with no Project Documents section also has its `docs/` files checked, because the
 * earlier rules sent them to each coding section beside the code: they hold the fellow's account
 * of the decisions behind it, and no other section would read them.
 */
export function filesFromTemplate(types: readonly string[], paths: readonly string[]): string[] {
  const candidates = paths.filter((path) => !isNeverGraded(path));
  const withDocuments = !types.includes("project_documents");
  const graded = new Set<string>();
  for (const type of new Set(types)) {
    if (!isSectionType(type)) continue;
    for (const path of candidates) {
      if (belongsToSection(path, type, withDocuments)) graded.add(path);
    }
  }
  return [...graded].sort((x, y) => x.localeCompare(y));
}

async function main() {
  const apply = process.argv.includes("--apply");
  const { db } = await import("../lib/prisma");
  const { readTemplateForProposal } = await import("../lib/assignments/template-contents");
  const { isGithubAppConfigured } = await import("../lib/github/app-client");

  const assignments = await db.assignment.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      title: true,
      legacySections: true,
      scoredSections: true,
      kind: true,
      instructionsPath: true,
      gradedPaths: true,
      gradesCreatedFiles: true,
      templateRepo: true,
      templateRef: true,
      runnerPreset: true,
      course: { select: { name: true } },
    },
  });

  let changed = 0;
  let untouched = 0;
  const refused: string[] = [];
  let filesChanged = 0;

  for (const assignment of assignments) {
    if (Array.isArray(assignment.scoredSections)) {
      untouched += 1;
      continue;
    }

    const entries = readSections(assignment.legacySections);
    const hasPattern = (entry: Entry) =>
      typeof entry.testNamePattern === "string" && entry.testNamePattern !== "";
    const alreadyKeyed = entries.every(
      (entry) => typeof entry.key === "string" && entry.key !== "" && !hasPattern(entry),
    );

    let keyed: Entry[] = entries;
    let changes: string[] = [];
    if (!alreadyKeyed) {
      /*
        The rows of the most recent approved round of any submission of this assignment, by section
        type: what the model found the work's structure to be, which is the best reading of the
        assignment's units there is.
      */
      const latest = await db.gradingDraft.findFirst({
        where: { submission: { assignmentId: assignment.id }, status: "APPROVED" },
        orderBy: { approvedAt: "desc" },
        select: { sections: { select: { sectionType: true, rubricItems: true } } },
      });
      const rowsByType = new Map<string, ReportRow[]>();
      for (const section of latest?.sections ?? []) {
        rowsByType.set(section.sectionType, readReportRows(section.rubricItems));
      }

      // The template, read only when a legacy model-graded section has no rows to read from, or
      // when a section still holds a test pattern to resolve against the suite.
      const needsTemplate = entries.some(
        (entry) =>
          hasPattern(entry) ||
          (entry.grading !== "manual" &&
            !(typeof entry.key === "string" && entry.key !== "") &&
            entry.type !== "short_response_writing" &&
            (rowsByType.get(String(entry.type)) ?? []).length === 0),
      );
      let proposal: ProposedSection[] | null = null;
      let templateTests: TemplateTest[] | null = null;
      if (needsTemplate && assignment.templateRepo && isGithubAppConfigured()) {
        try {
          const template = await readTemplateForProposal({
            templateRepo: assignment.templateRepo,
            templateRef: assignment.templateRef,
            hasRunner: assignment.runnerPreset !== "none",
          });
          proposal = proposeSections(template, newSectionKey).sections;
          templateTests = template.tests.flatMap((file) => testsInFile(file.path, file.content));
        } catch (err) {
          refused.push(
            `${assignment.course.name} › ${assignment.title}: the template could not be read ` +
              `(${err instanceof Error ? err.message : String(err)})`,
          );
          continue;
        }
      }

      const outcome = convertDeclaration(
        assignment.legacySections,
        rowsByType,
        proposal,
        templateTests,
      );
      if (!outcome.ok) {
        refused.push(`${assignment.course.name} › ${assignment.title}: ${outcome.reason}`);
        continue;
      }
      keyed = outcome.sections;
      changes = outcome.changes;
    }

    const columns = toScoredColumns(keyed);
    if (!columns.ok) {
      refused.push(`${assignment.course.name} › ${assignment.title}: ${columns.reason}`);
      continue;
    }

    console.log(`${assignment.course.name} › ${assignment.title}`);
    for (const change of changes) console.log(`  - ${change}`);
    console.log(`  - ${columns.scoredSections.length} section(s) written to scored_sections`);
    if (apply) {
      // A write the database refuses, such as a rubric that has since been deleted, is listed
      // and the run carries on, so one assignment cannot stop every later one from converting.
      try {
        await db.assignment.update({
          where: { id: assignment.id },
          data: { scoredSections: columns.scoredSections as never, rubricId: columns.rubricId },
        });
      } catch (err) {
        refused.push(
          `${assignment.course.name} › ${assignment.title}: the database refused the write ` +
            `(${err instanceof Error ? err.message.split("\n").at(-1) : String(err)})`,
        );
        continue;
      }
    }
    changed += 1;
  }

  /*
    The second pass: the instructions file and the "Files graded" checklist of every repository
    assignment the model grades and that holds neither yet. Read from the section types the
    earlier declaration holds and from the template's files as they are now.
  */
  const { readTemplateFiles } = await import("../lib/assignments/template-files");
  for (const assignment of assignments) {
    if (assignment.kind !== "REPO" || !assignment.templateRepo) continue;
    if (
      assignment.instructionsPath !== null ||
      assignment.gradedPaths.length > 0 ||
      assignment.gradesCreatedFiles
    ) {
      continue;
    }
    const types = readSections(assignment.legacySections).flatMap((entry) =>
      entry.grading !== "manual" && typeof entry.type === "string" ? [entry.type] : [],
    );
    if (types.length === 0) continue;

    const where = `${assignment.course.name} › ${assignment.title}`;
    if (!isGithubAppConfigured()) {
      refused.push(`${where}: the GitHub App is not configured, so its template was not read`);
      continue;
    }
    let template;
    try {
      template = await readTemplateFiles(assignment.templateRepo);
    } catch (err) {
      refused.push(
        `${where}: the template's files could not be listed ` +
          `(${err instanceof Error ? err.message : String(err)})`,
      );
      continue;
    }

    const gradedPaths = filesFromTemplate(types, template.paths);
    const instructionsPath = template.paths.includes("README.md") ? "README.md" : null;
    console.log(`${where}: files`);
    console.log(
      instructionsPath
        ? `  - instructions: README.md at ${template.commitSha.slice(0, 7)}`
        : `  - no instructions file, because the template has no README.md`,
    );
    console.log(
      gradedPaths.length > 0
        ? `  - ${gradedPaths.length} file(s) checked: ${gradedPaths.join(", ")}`
        : `  - no file checked, because no template file matches the earlier rules; ` +
            `check its files on the form`,
    );
    if (apply) {
      await db.assignment.update({
        where: { id: assignment.id },
        data: {
          instructionsPath,
          instructionsCommitSha: instructionsPath ? template.commitSha : null,
          gradedPaths,
        },
      });
    }
    filesChanged += 1;
  }

  console.log("");
  console.log(
    `${apply ? "Converted" : "Would convert"} ${changed} assignment(s); ${untouched} already ` +
      `hold scored sections; ${apply ? "set" : "would set"} the graded files of ` +
      `${filesChanged}; ${refused.length} left alone.`,
  );
  for (const line of refused) console.log(`  ! ${line}`);
  if (!apply && changed + filesChanged > 0) console.log("\nRun again with --apply to write these.");

  await db.$disconnect();
}

if (process.argv[1] && /convert-sections\.ts$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
