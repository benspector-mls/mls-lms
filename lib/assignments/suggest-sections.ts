import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

import { SKILL_RULES, taxonomyLines, type SkillChoice } from "../skills/suggest";
import { MAX_SECTION_SKILLS, newSectionKey, normalizedLabel } from "./spec";
import {
  identifierOf,
  namedAfter,
  testDisplay,
  testKey,
  type DeclaredTest,
  type TemplateTest,
} from "./test-names";

/**
 * Suggesting an assignment's structure from what the assignment asks for: its sections, the
 * skills each section is evidence of, and the files a fellow's work is graded in.
 *
 * One answer for all three, because all three come from the same reading. The model reads the
 * template's documents, test files and starter code, or the rubric where the assignment has no
 * repository, and returns the scored units it finds, each with a label, an optional heading, a
 * point value and its skills, the template files a fellow is expected to change, and the file
 * that holds the instructions.
 * `adoptSuggestion` then does in code the things that have exact answers: it chooses each
 * section's tests by name, and it gives a suggestion the key and the skills of the existing
 * section with the same label, so that suggesting again on an assignment already graded leaves
 * every review attached to its section and every tag an instructor chose in place.
 *
 * **Tests that names cannot place are placed by reading.** A test called "returns true for 4"
 * names no function, so matching by name leaves it with no section, and may leave a section
 * with no tests. When either happens, `placeTestsByReading` asks the model a second question:
 * given the instructions and the text of the test files, which section does each unplaced test
 * check. `fillTestGaps` applies the answers. A match made by name is never changed, and the
 * second call is not made when names placed every test and every section has one.
 *
 * A suggestion, never a save: the procedure returns the sections and the instructor adopts and
 * edits them in the section editor.
 *
 * **"Suggest tests" keeps the sections and fills only the empty ones.** `testsByName` matches
 * each section with no tests by the function its label names, and `chooseTestsByReading` asks
 * the model about the sections names leave empty. Both may choose a test another section already
 * holds, since a test can count toward more than one section on purpose.
 */

const DEFAULT_MODEL = "claude-sonnet-5";

/** Room for the most sections kept, at a label, a heading and a number each. */
const MAX_TOKENS = 16_000;

/** The most sections one suggestion keeps; an assignment with more is not one the form can hold. */
export const MAX_SUGGESTED_SECTIONS = 80;

/** The most text sent to the model across every document, in characters. */
export const MAX_DOCUMENT_CHARACTERS = 200_000;

export type SourceDocument = { path: string; content: string };

export type SuggestedSection = {
  label: string;
  heading: string | null;
  pointValue: number;
  /** The skills the model named for the section, as ids; absent or empty when it named none. */
  skillIds?: string[];
};

const suggestionSchema = z.object({
  sections: z.array(
    z.object({
      label: z.string(),
      /** The heading the unit is listed under, or an empty string for none. */
      heading: z.string(),
      pointValue: z.number(),
      /** The canonical ids of the skills the unit is evidence of; empty for none. */
      skills: z.array(z.string()),
    }),
  ),
  /** The template files a fellow is expected to change; empty for an assignment with no repository. */
  gradedPaths: z.array(z.string()),
  /** The template file that tells a fellow what to do, or an empty string for none. */
  instructionsPath: z.string(),
});

/**
 * The documents that fit the size limit, in the order given, and the paths left out. The
 * instructions file is given first by the caller, so it is the last to be left out.
 */
export function withinSizeLimit(documents: SourceDocument[]): {
  sent: SourceDocument[];
  omitted: string[];
} {
  const sent: SourceDocument[] = [];
  const omitted: string[] = [];
  let used = 0;
  for (const document of documents) {
    if (used + document.content.length > MAX_DOCUMENT_CHARACTERS) {
      omitted.push(document.path);
      continue;
    }
    used += document.content.length;
    sent.push(document);
  }
  return { sent, omitted };
}

export async function suggestSections(params: {
  assignmentTitle: string;
  /**
   * What the structure is read from: the template's documents, test files and starter code with
   * the list of every path it holds, or the rubric's text.
   */
  source:
    | {
        kind: "documents";
        documents: SourceDocument[];
        tests?: SourceDocument[];
        sources?: SourceDocument[];
        paths?: string[];
      }
    | { kind: "rubric"; text: string };
  /** The taxonomy the sections are tagged from; empty when the program has none. */
  skills: SkillChoice[];
}): Promise<{
  sections: SuggestedSection[];
  gradedPaths: string[];
  /** The file the model read the assignment's instructions from, or null when it named none the template holds. */
  instructionsPath: string | null;
}> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set, so nothing can be suggested.");

  const client = new Anthropic({ apiKey });
  const response = await client.messages.parse({
    model: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL,
    max_tokens: MAX_TOKENS,
    output_config: { format: zodOutputFormat(suggestionSchema) },
    system: systemPrompt(params.skills),
    messages: [{ role: "user", content: userPrompt(params.assignmentTitle, params.source) }],
  });

  if (!response.parsed_output) {
    throw new Error("The model's suggestion did not match the expected shape.");
  }
  const byCanonicalId = new Map(params.skills.map((skill) => [skill.canonicalId, skill.id]));
  const templatePaths = params.source.kind === "documents" ? (params.source.paths ?? []) : [];
  const instructions = response.parsed_output.instructionsPath.trim().replace(/^\.?\//, "");
  return {
    sections: cleanSuggestion(response.parsed_output.sections, byCanonicalId),
    gradedPaths: cleanGradedPaths(response.parsed_output.gradedPaths, templatePaths),
    // Only a path the template holds: the grader would be given nothing for any other.
    instructionsPath: templatePaths.includes(instructions) ? instructions : null,
  };
}

/** A given test folder: `tests/` or `__tests__/` at any depth. A fellow's `my_tests/` is not one. */
const GIVEN_TESTS = /(^|\/)(tests?|__tests__)\//;

/**
 * The model's graded files as the form can hold them: only paths the template holds, each once,
 * in the template's order, and never a file in a given test folder. The given tests check the
 * fellow's work and are not the fellow's work, so grading one would score the template.
 */
export function cleanGradedPaths(suggested: string[], templatePaths: string[]): string[] {
  const wanted = new Set(suggested.map((path) => path.trim().replace(/^\.?\//, "")));
  return templatePaths.filter((path) => wanted.has(path) && !GIVEN_TESTS.test(path));
}

/**
 * The model's sections as the form can hold them: a label trimmed to the length a section
 * allows, a whole point value of at least one, and no section without a label.
 */
export function cleanSuggestion(
  sections: { label: string; heading: string; pointValue: number; skills?: string[] }[],
  /** The taxonomy's skill ids by canonical id. A skill the taxonomy does not hold is dropped. */
  byCanonicalId: ReadonlyMap<string, string> = new Map(),
): SuggestedSection[] {
  return sections
    .flatMap((section) => {
      const label = section.label.trim().slice(0, 160);
      if (label === "") return [];
      const heading = section.heading.trim().slice(0, 160);
      const points = Number.isFinite(section.pointValue) ? Math.round(section.pointValue) : 1;
      const skillIds = [
        ...new Set((section.skills ?? []).flatMap((id) => byCanonicalId.get(id.trim()) ?? [])),
      ].slice(0, MAX_SECTION_SKILLS);
      return [
        {
          label,
          heading: heading === "" ? null : heading,
          pointValue: Math.max(1, points),
          ...(skillIds.length > 0 ? { skillIds } : {}),
        },
      ];
    })
    .slice(0, MAX_SUGGESTED_SECTIONS);
}

export type AdoptedSection = {
  key: string;
  label: string;
  heading?: string;
  pointValue: number;
  skillIds?: string[];
  tests?: DeclaredTest[];
};

/**
 * The suggested sections as the section editor holds them, with what the instructor should look
 * at.
 *
 * **Keys and skills.** A suggestion whose label matches an existing section's, with case and
 * spacing set aside, takes that section's key. It takes that section's skills too where the
 * section has any, because a tag an instructor chose is not replaced by a suggestion; the
 * model's skills are used for a matched section with no tags and for every new section. Each
 * existing section is matched once, so two suggestions with one label do not share a key. Every
 * other suggestion gets a new key.
 *
 * **Tests.** Chosen only when `tests` is given, which the caller does for an assignment the
 * model grades with a test runner. A section whose label names a function is given the tests
 * named after that function. A note is written for a test named after the functions of two
 * sections. A section left with no tests is returned in `untested` with the reason, which
 * `fillTestGaps` turns into a note unless reading the test files finds the section a test.
 */
export function adoptSuggestion(params: {
  suggested: SuggestedSection[];
  existing: { key: string; label: string; skillIds?: string[] }[];
  tests: TemplateTest[] | null;
  nextKey?: () => string;
}): { sections: AdoptedSection[]; notes: string[]; untested: { key: string; note: string }[] } {
  const nextKey = params.nextKey ?? newSectionKey;
  const untested: { key: string; note: string }[] = [];
  const unmatched = [...params.existing];
  const claimed = new Map<string, string>();
  const notes: string[] = [];

  const sections = params.suggested.map((suggestion) => {
    const at = unmatched.findIndex(
      (section) => normalizedLabel(section.label) === normalizedLabel(suggestion.label),
    );
    const match = at === -1 ? undefined : unmatched.splice(at, 1)[0];

    const section: AdoptedSection = {
      key: match?.key ?? nextKey(),
      label: suggestion.label,
      pointValue: suggestion.pointValue,
    };
    if (suggestion.heading !== null) section.heading = suggestion.heading;
    if (match?.skillIds && match.skillIds.length > 0) section.skillIds = match.skillIds;
    else if (suggestion.skillIds && suggestion.skillIds.length > 0) {
      section.skillIds = suggestion.skillIds;
    }

    if (params.tests !== null) {
      const identifier = identifierOf(suggestion.label);
      if (identifier === null) {
        untested.push({
          key: section.key,
          note: `${suggestion.label}: the label names no function, so no test was chosen.`,
        });
      } else {
        const matched = params.tests.filter((test) => namedAfter(identifier, test));
        if (matched.length === 0) {
          untested.push({
            key: section.key,
            note: `${suggestion.label}: no test is named after \`${identifier}\`, so none was chosen.`,
          });
        } else {
          section.tests = matched.map(({ suite, name }) => ({ suite, name }));
          for (const test of matched) {
            const other = claimed.get(testKey(test));
            if (other !== undefined) {
              notes.push(
                `The test "${testDisplay(test)}" is named after both ${other} and ` +
                  `${suggestion.label}; choose it for one of them.`,
              );
            }
            claimed.set(testKey(test), suggestion.label);
          }
        }
      }
    }
    return section;
  });

  return { sections, notes, untested };
}

/** The tests no section chose, in the suite's order. */
export function unplacedTests(sections: AdoptedSection[], tests: TemplateTest[]): TemplateTest[] {
  const chosen = new Set(sections.flatMap((section) => (section.tests ?? []).map(testKey)));
  return tests.filter((test) => !chosen.has(testKey(test)));
}

/** Where the model placed one unplaced test: a section's key, or null for no section. */
export type TestPlacement = { test: TemplateTest; sectionKey: string | null };

/**
 * The adopted sections with the tests the model placed by reading, and every note the
 * instructor should see.
 *
 * **Only gaps are filled.** A placement is used when its test is still unplaced and its section
 * exists; a test a section already chose by name stays where it is. `placements` is null when
 * the second call was not made.
 *
 * **What the notes say.** A section given tests by reading is named with how many, because the
 * model inferred the match and the instructor should check it. A section still without tests
 * keeps the reason matching by name gave. A test still without a section is named, since it
 * counts toward no section's score until someone ticks it.
 */
export function fillTestGaps(params: {
  adopted: ReturnType<typeof adoptSuggestion>;
  tests: TemplateTest[] | null;
  placements: TestPlacement[] | null;
}): { sections: AdoptedSection[]; notes: string[] } {
  const { adopted, tests } = params;
  const notes = [...adopted.notes];
  if (tests === null) return { sections: adopted.sections, notes };

  const open = new Set(unplacedTests(adopted.sections, tests).map(testKey));
  const added = new Map<string, DeclaredTest[]>();
  for (const placement of params.placements ?? []) {
    const key = testKey(placement.test);
    if (placement.sectionKey === null || !open.has(key)) continue;
    if (!adopted.sections.some((section) => section.key === placement.sectionKey)) continue;
    open.delete(key);
    const { suite, name } = placement.test;
    added.set(placement.sectionKey, [...(added.get(placement.sectionKey) ?? []), { suite, name }]);
  }

  const sections = adopted.sections.map((section) => {
    const extra = added.get(section.key);
    if (!extra) return section;
    notes.push(
      `${section.label}: ${extra.length === 1 ? "1 test was" : `${extra.length} tests were`} ` +
        `chosen by reading the test files, so check ${extra.length === 1 ? "it" : "them"}.`,
    );
    return { ...section, tests: [...(section.tests ?? []), ...extra] };
  });

  for (const entry of adopted.untested) {
    if (!added.has(entry.key)) notes.push(entry.note);
  }
  for (const test of tests) {
    if (open.has(testKey(test))) {
      notes.push(`The test "${testDisplay(test)}" was not matched with any section.`);
    }
  }
  return { sections, notes };
}

const placementSchema = z.object({
  placements: z.array(
    z.object({
      /** The test's number as the prompt lists it. */
      test: z.number(),
      /** The key of the section the test checks, or an empty string for no section. */
      sectionKey: z.string(),
    }),
  ),
});

/**
 * Asks the model which section each unplaced test checks, from the instructions and the text of
 * the test files. Returns one placement per test the model answered for with a section the list
 * holds or with none; an answer naming an unknown test or section is dropped, which leaves that
 * test unplaced.
 */
export async function placeTestsByReading(params: {
  assignmentTitle: string;
  documents: SourceDocument[];
  testFiles: SourceDocument[];
  sections: AdoptedSection[];
  unplaced: TemplateTest[];
}): Promise<TestPlacement[]> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set, so nothing can be suggested.");
  if (params.unplaced.length === 0 || params.sections.length === 0) return [];

  const client = new Anthropic({ apiKey });
  const response = await client.messages.parse({
    model: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL,
    max_tokens: MAX_TOKENS,
    output_config: { format: zodOutputFormat(placementSchema) },
    system: PLACEMENT_PROMPT,
    messages: [{ role: "user", content: placementUserPrompt(params) }],
  });
  if (!response.parsed_output) {
    throw new Error("The model's test matches did not match the expected shape.");
  }
  return readPlacements(response.parsed_output.placements, params.sections, params.unplaced);
}

/** The model's answers as placements, leaving out any that names an unknown test or section. */
export function readPlacements(
  answers: { test: number; sectionKey: string }[],
  sections: AdoptedSection[],
  unplaced: TemplateTest[],
): TestPlacement[] {
  const keys = new Set(sections.map((section) => section.key));
  const seen = new Set<number>();
  return answers.flatMap((answer) => {
    const test = unplaced[answer.test - 1];
    if (!Number.isInteger(answer.test) || !test || seen.has(answer.test)) return [];
    const sectionKey = answer.sectionKey.trim();
    if (sectionKey !== "" && !keys.has(sectionKey)) return [];
    seen.add(answer.test);
    return [{ test, sectionKey: sectionKey === "" ? null : sectionKey }];
  });
}

const PLACEMENT_PROMPT = [
  "# Matching an assignment's tests with its sections",
  "",
  "An instructor at The Marcy Lab School is setting up an assignment for grading. The assignment",
  "is divided into sections, each one scored unit such as a question or an exercise, and its",
  "template repository has a test suite. Each test counts toward the score of the section it",
  "checks. Most tests were matched with a section by the function name in the test's title.",
  "You are given the tests that could not be matched that way.",
  "",
  "For each numbered test, decide which section it checks. Read the test's body in the test",
  "files: the function or class it calls, the file it imports from, the describe block or class",
  "it sits in, and the behavior it asserts. Read the instructions to see which section asks for",
  "that function or behavior. Where a section already has tests, the tests beside them in the",
  "same describe block or class usually check the same section.",
  "",
  "Return one entry per numbered test: the test's number, and the key of the section it checks",
  "exactly as given. Give an empty string as the key when the test checks no single section,",
  "such as a style check over the whole project, or when the files do not show which section it",
  "checks. An empty key is better than a guess: the instructor is told which tests were left",
  "unmatched.",
].join("\n");

function placementUserPrompt(params: {
  assignmentTitle: string;
  documents: SourceDocument[];
  testFiles: SourceDocument[];
  sections: AdoptedSection[];
  unplaced: TemplateTest[];
}): string {
  const parts = [`# Assignment: ${params.assignmentTitle}`, "", "## Sections", ""];
  for (const section of params.sections) {
    const under = section.heading ? ` (under the heading "${section.heading}")` : "";
    const tests = (section.tests ?? []).map((test) => `"${testDisplay(test)}"`);
    parts.push(
      `- key \`${section.key}\`: ${section.label}${under}. ` +
        (tests.length > 0
          ? `Tests already matched: ${tests.join(", ")}.`
          : "No tests matched yet."),
    );
  }
  parts.push("", "## Tests to match", "");
  params.unplaced.forEach((test, index) => {
    parts.push(`${index + 1}. "${testDisplay(test)}" in ${test.path}`);
  });
  parts.push("");
  for (const document of params.documents) {
    parts.push(`## Document: ${document.path}`, "", document.content, "");
  }
  for (const file of params.testFiles) {
    parts.push(`## Test file: ${file.path}`, "", file.content, "");
  }
  return parts.join("\n");
}

/** A section as "Suggest tests" sends it: its key, label, heading and the tests it holds now. */
export type SectionWithTests = {
  key: string;
  label: string;
  heading?: string;
  tests: DeclaredTest[];
};

/**
 * "Suggest tests" by name: for each section given, the tests named after the function its label
 * names, by section key. A section whose label names no function, or names one no test is named
 * after, is left out.
 *
 * Every test in the suite is a candidate, including a test another section already holds,
 * because a test can count toward more than one section on purpose.
 */
export function testsByName(
  sections: SectionWithTests[],
  tests: TemplateTest[],
): Map<string, TemplateTest[]> {
  const chosen = new Map<string, TemplateTest[]>();
  for (const section of sections) {
    const identifier = identifierOf(section.label);
    if (identifier === null) continue;
    const matched = tests.filter((test) => namedAfter(identifier, test));
    if (matched.length > 0) chosen.set(section.key, matched);
  }
  return chosen;
}

const choiceSchema = z.object({
  sections: z.array(
    z.object({
      /** The section's key exactly as given. */
      key: z.string(),
      /** The numbers of the tests that check the section, as the prompt lists them. */
      tests: z.array(z.number()),
    }),
  ),
});

/**
 * "Suggest tests" by reading: asks the model which tests check each section in `open`, from the
 * instructions and the text of the test files. Every other section is sent with its tests so the
 * model can see how the suite is already divided. Returns the tests chosen for each open section
 * the model gave any to, by section key.
 *
 * Unlike `placeTestsByReading`, which gives each unplaced test to one section, this asks per
 * section, so one test can be chosen for several sections and a test another section holds can
 * be chosen again.
 */
export async function chooseTestsByReading(params: {
  assignmentTitle: string;
  documents: SourceDocument[];
  testFiles: SourceDocument[];
  sections: SectionWithTests[];
  open: string[];
  tests: TemplateTest[];
}): Promise<Map<string, TemplateTest[]>> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set, so nothing can be suggested.");
  if (params.open.length === 0 || params.tests.length === 0) return new Map();

  const client = new Anthropic({ apiKey });
  const response = await client.messages.parse({
    model: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL,
    max_tokens: MAX_TOKENS,
    output_config: { format: zodOutputFormat(choiceSchema) },
    system: CHOICE_PROMPT,
    messages: [{ role: "user", content: choiceUserPrompt(params) }],
  });
  if (!response.parsed_output) {
    throw new Error("The model's test choices did not match the expected shape.");
  }
  return readChoices(response.parsed_output.sections, params.open, params.tests);
}

/**
 * The model's choices by section key. An answer for a section not in `open`, a repeat answer for
 * one section, and a test number not in the list are dropped; a section left with no tests is
 * left out.
 */
export function readChoices(
  answers: { key: string; tests: number[] }[],
  open: string[],
  tests: TemplateTest[],
): Map<string, TemplateTest[]> {
  const openKeys = new Set(open);
  const chosen = new Map<string, TemplateTest[]>();
  for (const answer of answers) {
    const key = answer.key.trim();
    if (!openKeys.has(key) || chosen.has(key)) continue;
    const numbers = [...new Set(answer.tests)].filter((number) => Number.isInteger(number));
    const picked = numbers.flatMap((number) => {
      const test = tests[number - 1];
      return test ? [test] : [];
    });
    if (picked.length > 0) chosen.set(key, picked);
  }
  return chosen;
}

const CHOICE_PROMPT = [
  "# Choosing the tests for an assignment's sections",
  "",
  "An instructor at The Marcy Lab School is setting up an assignment for grading. The assignment",
  "is divided into sections, each one scored unit such as a question or an exercise, and its",
  "template repository has a test suite. Each test counts toward the score of every section",
  "that chooses it. Some sections have no tests yet, and you are asked to choose theirs.",
  "",
  "For each section listed under \"Sections to choose tests for\", choose every numbered test",
  "that checks it. Read the test's body in the test files: the function or class it calls, the",
  "file it imports from, the describe block or class it sits in, and the behavior it asserts.",
  "Read the instructions to see what the section asks the fellow to do. A test may already count",
  "toward another section: choose it again when it also checks this section, because some tests",
  "are meant to count toward more than one section. The other sections are listed with their",
  "tests so you can see how the suite is divided.",
  "",
  "Return one entry per section to choose for: its key exactly as given, and the numbers of its",
  "tests. Return an empty list of tests when no test checks the section, such as a section graded",
  "by reading the fellow's writing, or when the files do not show which tests check it. An empty",
  "list is better than a guess: the instructor is told which sections were left without tests.",
].join("\n");

function choiceUserPrompt(params: {
  assignmentTitle: string;
  documents: SourceDocument[];
  testFiles: SourceDocument[];
  sections: SectionWithTests[];
  open: string[];
  tests: TemplateTest[];
}): string {
  const open = new Set(params.open);
  const describe = (section: SectionWithTests) => {
    const under = section.heading ? ` (under the heading "${section.heading}")` : "";
    return `${section.label}${under}`;
  };
  const parts = [`# Assignment: ${params.assignmentTitle}`, "", "## Sections to choose tests for", ""];
  for (const section of params.sections) {
    if (open.has(section.key)) parts.push(`- key \`${section.key}\`: ${describe(section)}`);
  }
  const others = params.sections.filter(
    (section) => !open.has(section.key) && section.tests.length > 0,
  );
  if (others.length > 0) {
    parts.push("", "## Other sections and their tests", "");
    for (const section of others) {
      const tests = section.tests.map((test) => `"${testDisplay(test)}"`).join(", ");
      parts.push(`- ${describe(section)}: ${tests}`);
    }
  }
  parts.push("", "## Tests", "");
  params.tests.forEach((test, index) => {
    parts.push(`${index + 1}. "${testDisplay(test)}" in ${test.path}`);
  });
  parts.push("");
  for (const document of params.documents) {
    parts.push(`## Document: ${document.path}`, "", document.content, "");
  }
  for (const file of params.testFiles) {
    parts.push(`## Test file: ${file.path}`, "", file.content, "");
  }
  return parts.join("\n");
}

function systemPrompt(skills: SkillChoice[]): string {
  return [
    "# Suggesting an assignment's structure for grading",
    "",
    "An instructor at The Marcy Lab School is setting up an assignment for grading. You are given",
    "what the assignment asks for: either its template repository's documents, test files and",
    "starter code, with a list of every file the template holds, or the rubric it is graded",
    "against. Suggest three things for the instructor to review and edit: the assignment's scored",
    "sections, the skills each section is evidence of, and the files a fellow's work is graded in.",
    "",
    "## Sections",
    "",
    "A section is one scored unit: one question of a short response, one coding exercise, one",
    "item of a requirements checklist, or one criterion of a rubric. Each section gets its own",
    "score and its own feedback, so choose the units a grader would score separately.",
    "",
    "For each section return:",
    "",
    "- `label`: the unit's name as the documents write it, such as `Question 2: is_even` or",
    "  `Uses semantic HTML elements`. Keep a function name in backticks if the document has it",
    "  that way. Keep the label under 160 characters.",
    "- `heading`: the heading the documents list the unit under, such as `From Scratch` or",
    "  `Section 3: Fetch Helpers`, when several units share one. Use an empty string when the",
    "  unit sits under no shared heading.",
    "- `pointValue`: a whole number. Use the point value the documents state for the unit. When",
    "  they state none, give 3 to a question or an exercise and 1 to a checklist item. For a",
    "  rubric criterion, use the criterion's highest score.",
    "- `skills`: the canonical ids of the skills the unit is evidence of, from the taxonomy at the",
    "  end, exactly as given. See Skills below.",
    "",
    "**Choose the smallest unit the documents give points to.** When the documents break a",
    "unit's points into rows, such as a rubric table or a checklist where each row has its own",
    "points, each row is its own section and the unit's name is their shared heading. For",
    "example, a rubric heading `Ticket 1: three kinds of item (10 points)` over ten one-point",
    "rows is ten sections, each labeled with what its row says, each worth its row's points, and",
    "each under the heading `Ticket 1: Three kinds of item`. Write a heading without its point",
    "total, and where the documents name the unit in two places, such as a ticket's own heading",
    "and its rubric heading, use the ticket's own wording. A row that names its own skills gives",
    "its section those skills. Leave out rows that take points away, such as deductions or",
    "penalties, because a section adds points to the total.",
    "",
    "List sections in the order a student meets them. List only work the student hands in and",
    "is graded on: leave out setup steps, reading, submission instructions and optional or bonus",
    "work unless the documents give it points. If the documents describe nothing that is scored,",
    "return an empty list.",
    "",
    "## Skills",
    "",
    "Tag what the passage for each section asks the fellow to do. The tests show what is checked,",
    "such as a call that must raise an error or data that must stay unchanged. The starter code",
    "shows what the fellow is given: for a question that asks them to change or repair code, it",
    "is the code they change. Leave out what the starter code already does for them. Where the",
    "documents themselves name the skills a section assesses, use those, matched to the",
    "taxonomy's names.",
    "",
    ...SKILL_RULES,
    "## Files graded",
    "",
    "In `gradedPaths`, list the template files a fellow is expected to change to do the scored",
    "work, each exactly as the list of the template's files writes it. These are the files a",
    "grader reads. Choose them from what the documents say: the files a question tells the",
    "fellow to write in, a design document or reflection they fill in, and a test file of their",
    "own that a question asks them to write. Leave out every file the documents say not to edit,",
    "the given tests, configuration, and any file the scored work never touches. List only paths",
    "from the list of the template's files. Return an empty list for a rubric.",
    "",
    "## Instructions file",
    "",
    "In `instructionsPath`, give the path of the one document that tells a fellow what to do for",
    "the scored work, exactly as the list of the template's files writes it. The grader is given",
    "this file with every submission, so choose the document that states the questions or the",
    "requirements. It is usually `README.md`. Return an empty string for a rubric, or when no",
    "document you were given states what the fellow is to do.",
    "",
    "# The taxonomy",
    "",
    ...(skills.length > 0
      ? taxonomyLines(skills)
      : ["This program has no skills taxonomy. Return an empty `skills` list for every section."]),
  ].join("\n");
}

function userPrompt(
  title: string,
  source: Parameters<typeof suggestSections>[0]["source"],
): string {
  const parts = [`# Assignment: ${title}`, ""];
  if (source.kind === "rubric") {
    parts.push("## The rubric", "", source.text);
    return parts.join("\n");
  }
  if (source.paths && source.paths.length > 0) {
    parts.push(
      "## Every file the template holds",
      "",
      ...source.paths.map((path) => `- ${path}`),
      "",
    );
  }
  const files = (heading: string, list: SourceDocument[]) => {
    for (const file of list) parts.push(`## ${heading}: ${file.path}`, "", file.content, "");
  };
  files("Document", source.documents);
  files("Test file", source.tests ?? []);
  files("Starter code", source.sources ?? []);
  return parts.join("\n");
}
