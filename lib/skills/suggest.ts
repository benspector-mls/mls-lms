import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

import { MAX_SECTION_SKILLS } from "@/lib/assignments/spec";

/**
 * Suggesting skills for each section of an assignment being authored.
 *
 * A suggestion, never a tag: the procedure returns a list of skills per section with a reason, the
 * section editor shows it beside the picker, and the instructor confirms or changes it.
 *
 * **The model reads what the assignment asks for.** A label such as "Question 5: `Membership`"
 * says which section is meant and nothing about what the section asks a fellow to do, so from
 * labels alone the model can choose a broad skill and no sub-skill. It is given the taxonomy's
 * definitions, the sections' labels and headings, and the assignment's material: for a
 * repository assignment the instructions and other documents, the test files and the starter
 * code from the template, and for any other assignment the rubric's text. The answer key is not
 * sent.
 *
 * Its own small call rather than the grading provider, because that provider's whole contract is
 * the grading report schema; what is shared with it is the key, the model and the SDK.
 */

const DEFAULT_MODEL = "claude-sonnet-5";

/**
 * Room for the sixty sections the procedure accepts, at a key, an id and a sentence each; no
 * thinking is paid for, so this is the ceiling on the answer alone.
 */
const MAX_TOKENS = 16_000;

export type SectionToTag = {
  key: string;
  label: string;
  heading?: string;
  /** The prompt or instructions the section scores, when the form has them. */
  text?: string;
};

/** One file of an assignment's material, with its path in the template. */
export type MaterialFile = { path: string; content: string };

/**
 * What the assignment asks for, as the model reads it: a template's documents, test files and
 * starter code, or a rubric's text for an assignment with no repository.
 */
export type SkillMaterial =
  | { kind: "template"; documents: MaterialFile[]; tests: MaterialFile[]; sources: MaterialFile[] }
  | { kind: "rubric"; text: string };

export type SkillChoice = {
  id: string;
  canonicalId: string;
  name: string;
  definition: string;
  /** The id of the skill this is a sub-skill of, or null for a skill. */
  parentSkillId: string | null;
};

const suggestionSchema = z.object({
  suggestions: z.array(
    z.object({
      key: z.string(),
      /** The canonical ids of the chosen skills; empty for a section that is evidence of none. */
      canonicalIds: z.array(z.string()),
      /** One sentence for the instructor, saying what in the section calls for that skill. */
      reason: z.string(),
    }),
  ),
});

/** `skillIds` is empty when the model judged the section to be evidence of no skill. */
export type SkillSuggestion = { key: string; skillIds: string[]; reason: string };

export async function suggestSkills(params: {
  assignmentTitle: string;
  sections: SectionToTag[];
  skills: SkillChoice[];
  /** Null when nothing could be read, which leaves the model the labels alone. */
  material: SkillMaterial | null;
}): Promise<SkillSuggestion[]> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set, so nothing can be suggested.");
  if (params.sections.length === 0 || params.skills.length === 0) return [];

  const client = new Anthropic({ apiKey });
  const response = await client.messages.parse({
    model: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL,
    max_tokens: MAX_TOKENS,
    output_config: { format: zodOutputFormat(suggestionSchema) },
    system: [
      {
        type: "text",
        text: systemPrompt(params.skills),
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [
      {
        role: "user",
        content: userPrompt(params.assignmentTitle, params.sections, params.material),
      },
    ],
  });

  if (!response.parsed_output) {
    throw new Error("The model's suggestions did not match the expected shape.");
  }

  const byCanonicalId = new Map(params.skills.map((skill) => [skill.canonicalId, skill.id]));
  const keys = new Set(params.sections.map((section) => section.key));
  return response.parsed_output.suggestions.flatMap((suggestion) => {
    if (!keys.has(suggestion.key)) return [];
    const ids = [...new Set(suggestion.canonicalIds.map((id) => id.trim()))].filter(
      (id) => id !== "",
    );
    // An empty list is the model saying the section is evidence of no skill, which is a
    // suggestion. An id the taxonomy does not hold is an invention, and treating the entry as
    // "nothing" would untag a section on "Use every suggestion"; the entry is dropped instead.
    if (ids.some((id) => !byCanonicalId.has(id))) return [];
    return [
      {
        key: suggestion.key,
        skillIds: ids.slice(0, MAX_SECTION_SKILLS).map((id) => byCanonicalId.get(id)!),
        reason: suggestion.reason,
      },
    ];
  });
}

/**
 * How a section is matched with skills, shared by this prompt and by "Suggest structure", which
 * asks for a section's skills in the same answer as the section itself.
 */
export const SKILL_RULES = [
  "Choose the skill whose definition names what the section actually scores. A question that",
  "asks a fellow to predict what code prints is Reading and Predicting Code even if the code is",
  "about loops; a question that asks them to write a loop is Python Programming. Most sections",
  "are evidence of one skill. Name a second skill only when the section scores it as well.",
  "",
  "Some skills hold sub-skills, listed beneath them. A sub-skill names one thing a fellow does",
  "inside the skill. Where a section is evidence of a skill that has sub-skills, name the",
  "sub-skills the section scores, at most four, and leave out the skill itself: a sub-skill's",
  "score also counts toward its skill. Name the skill itself only when none of its sub-skills",
  "fits. A section that is evidence of no skill in the list, such as a participation mark, gets",
  "an empty list.",
  "",
];

function systemPrompt(skills: SkillChoice[]): string {
  return [
    "# Tagging an assignment's sections with skills",
    "",
    "An instructor at The Marcy Lab School is writing an assignment. Each section of it is one",
    "scored unit: a question, an exercise, or a rubric criterion. A section is tagged with the",
    "skills from the taxonomy below that it is evidence of, so that a fellow's scores can be read",
    "per skill over a term. You suggest the tags; the instructor decides.",
    "",
    "You are given the sections, and below them the assignment's material: its instructions and",
    "other documents, its test files and its starter code, or its rubric. A section's label says",
    "which part of the assignment it is. Find the passage of the instructions that the label",
    "names, and tag what that passage asks the fellow to do. The tests show what is checked, such",
    "as a call that must raise an error or data that must stay unchanged. The starter code shows",
    "what the fellow is given: for a question that asks them to change or repair code, it is the",
    "code they change. Tag what the fellow has to do, and leave out what the starter code already",
    "does for them. Where the documents themselves name the skills a section assesses, use those,",
    "matched to the taxonomy's names.",
    "",
    ...SKILL_RULES,
    "Return one entry per section, carrying the section's key exactly as given, the canonical ids",
    "of the chosen skills and sub-skills exactly as given, and one sentence saying what the",
    "section asks for that calls for them, in words the instructor can find in the instructions.",
    "",
    "# The taxonomy",
    "",
    ...taxonomyLines(skills),
  ].join("\n");
}

/** One line per skill, with each skill's sub-skills indented beneath it. */
export function taxonomyLines(skills: SkillChoice[]): string[] {
  const line = (skill: SkillChoice) =>
    `- \`${skill.canonicalId}\` — ${skill.name}: ${skill.definition}`;
  return skills
    .filter((skill) => skill.parentSkillId === null)
    .flatMap((skill) => [
      line(skill),
      ...skills.filter((sub) => sub.parentSkillId === skill.id).map((sub) => `  ${line(sub)}`),
    ]);
}

export function userPrompt(
  title: string,
  sections: SectionToTag[],
  material: SkillMaterial | null,
): string {
  const parts = [`# Assignment: ${title}`, "", "# Sections to tag", ""];
  for (const section of sections) {
    const under = section.heading ? ` (under the heading "${section.heading}")` : "";
    parts.push(`- key \`${section.key}\`: ${section.label}${under}`);
    if (section.text) parts.push(`  ${section.text}`);
  }
  parts.push("");

  if (material === null) {
    parts.push("No material could be read for this assignment. Judge from the labels.");
  } else if (material.kind === "rubric") {
    parts.push("# The rubric", "", material.text);
  } else {
    const files = (heading: string, list: MaterialFile[]) => {
      for (const file of list) parts.push(`## ${heading}: ${file.path}`, "", file.content, "");
    };
    parts.push("# The assignment's material", "");
    files("Document", material.documents);
    files("Test file", material.tests);
    files("Starter code", material.sources);
  }
  return parts.join("\n");
}
