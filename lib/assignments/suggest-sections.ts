import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

import { newSectionKey, normalizedLabel } from "./spec";
import {
  identifierOf,
  namedAfter,
  testDisplay,
  testKey,
  type DeclaredTest,
  type TemplateTest,
} from "./test-names";

/**
 * Suggesting an assignment's sections from what the assignment asks for.
 *
 * The model reads the assignment's documents, or its rubric where it has no repository, and
 * returns the scored units it finds: a label, an optional heading and a point value each. It is
 * asked for nothing else. `adoptSuggestion` then does the two things that have exact answers,
 * in code: it chooses each section's tests by name, and it gives a suggestion the key and the
 * skill of the existing section with the same label, so that suggesting again on an assignment
 * already graded leaves every review attached to its section.
 *
 * A suggestion, never a save: the procedure returns the sections and the instructor adopts and
 * edits them in the section editor.
 */

const DEFAULT_MODEL = "claude-sonnet-5";

/** Room for the most sections kept, at a label, a heading and a number each. */
const MAX_TOKENS = 16_000;

/** The most sections one suggestion keeps; an assignment with more is not one the form can hold. */
export const MAX_SUGGESTED_SECTIONS = 80;

/** The most text sent to the model across every document, in characters. */
export const MAX_DOCUMENT_CHARACTERS = 200_000;

export type SourceDocument = { path: string; content: string };

export type SuggestedSection = { label: string; heading: string | null; pointValue: number };

const suggestionSchema = z.object({
  sections: z.array(
    z.object({
      label: z.string(),
      /** The heading the unit is listed under, or an empty string for none. */
      heading: z.string(),
      pointValue: z.number(),
    }),
  ),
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
  /** What the sections are read from: the template's documents, or the rubric's text. */
  source: { kind: "documents"; documents: SourceDocument[] } | { kind: "rubric"; text: string };
}): Promise<SuggestedSection[]> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set, so nothing can be suggested.");

  const client = new Anthropic({ apiKey });
  const response = await client.messages.parse({
    model: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL,
    max_tokens: MAX_TOKENS,
    output_config: { format: zodOutputFormat(suggestionSchema) },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: userPrompt(params.assignmentTitle, params.source) }],
  });

  if (!response.parsed_output) {
    throw new Error("The model's suggestion did not match the expected shape.");
  }
  return cleanSuggestion(response.parsed_output.sections);
}

/**
 * The model's sections as the form can hold them: a label trimmed to the length a section
 * allows, a whole point value of at least one, and no section without a label.
 */
export function cleanSuggestion(
  sections: { label: string; heading: string; pointValue: number }[],
): SuggestedSection[] {
  return sections
    .flatMap((section) => {
      const label = section.label.trim().slice(0, 160);
      if (label === "") return [];
      const heading = section.heading.trim().slice(0, 160);
      const points = Number.isFinite(section.pointValue) ? Math.round(section.pointValue) : 1;
      return [{ label, heading: heading === "" ? null : heading, pointValue: Math.max(1, points) }];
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
 * spacing set aside, takes that section's key and skills. Each existing section is matched once,
 * so two suggestions with one label do not share a key. Every other suggestion gets a new key.
 *
 * **Tests.** Chosen only when `tests` is given, which the caller does for an assignment the
 * model grades with a test runner. A section whose label names a function is given the tests
 * named after that function. A note is written for a label that names no function, for a
 * function no test is named after, and for a test named after the functions of two sections.
 */
export function adoptSuggestion(params: {
  suggested: SuggestedSection[];
  existing: { key: string; label: string; skillIds?: string[] }[];
  tests: TemplateTest[] | null;
  nextKey?: () => string;
}): { sections: AdoptedSection[]; notes: string[] } {
  const nextKey = params.nextKey ?? newSectionKey;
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

    if (params.tests !== null) {
      const identifier = identifierOf(suggestion.label);
      if (identifier === null) {
        notes.push(`${suggestion.label}: the label names no function, so no test was chosen.`);
      } else {
        const matched = params.tests.filter((test) => namedAfter(identifier, test));
        if (matched.length === 0) {
          notes.push(
            `${suggestion.label}: no test is named after \`${identifier}\`, so none was chosen.`,
          );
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

  return { sections, notes };
}

const SYSTEM_PROMPT = [
  "# Listing an assignment's scored sections",
  "",
  "An instructor at The Marcy Lab School is setting up an assignment for grading. You are given",
  "what the assignment asks for: either the documents from its template repository, or the",
  "rubric it is graded against. List the assignment's scored sections for the instructor to",
  "review and edit.",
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
  "",
  "List sections in the order a student meets them. List only work the student hands in and",
  "is graded on: leave out setup steps, reading, submission instructions and optional or bonus",
  "work unless the documents give it points. If the documents describe nothing that is scored,",
  "return an empty list.",
].join("\n");

function userPrompt(
  title: string,
  source: { kind: "documents"; documents: SourceDocument[] } | { kind: "rubric"; text: string },
): string {
  const parts = [`# Assignment: ${title}`, ""];
  if (source.kind === "rubric") {
    parts.push("## The rubric", "", source.text);
    return parts.join("\n");
  }
  for (const document of source.documents) {
    parts.push(`## Document: ${document.path}`, "", document.content, "");
  }
  return parts.join("\n");
}
