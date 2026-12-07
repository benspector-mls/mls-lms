/**
 * The section types, and everything the application knows about each one.
 *
 * A gradable section has a type, and different parts of the application have to know something
 * about that type: what to call it on screen and what the report's title is. **Those were maps in
 * separate files**, plus the list of names in two more and the union type written out by hand —
 * places that had to agree, related only by convention, with nothing to say so when one of them
 * fell behind.
 *
 * The rubric a section is graded against is the instructor's choice, stored on the section as
 * `rubricId`; `loadGradingAssets` reads the rubric's current version through that id.
 *
 * **Browser-safe and importing nothing**, because the interface reads it as much as grading
 * does — the section editor draws the picker from it, and `lib/status.ts` names a section from
 * it. Anything that needed the network or the database would take it out of reach of both.
 *
 * **What is deliberately not here: how a section is *detected*.** `lib/grade/classify.ts` maps a
 * changed file path to a section type through an ordered list where the first match wins, and
 * the order is load-bearing — a flat `src/*.js` file is an algorithm exercise when the template
 * has Jest and frontend work otherwise. Folding those rules into a record keyed by type would
 * make that order an accident of how the object literal was typed. The classifier imports the
 * names from here and keeps its own ordering.
 */

/**
 * The types, in the order the interface offers them.
 *
 * A tuple rather than the registry's keys, because `z.enum` needs one and because the order is a
 * decision — this is what the section editor's dropdown lists, and short response first is the
 * one most assignments start with.
 */
export const SECTION_TYPES = [
  "short_response",
  "short_response_writing",
  "coding_algorithm",
  "coding_sql",
  "coding_frontend",
  "project_documents",
] as const;

export type SectionType = (typeof SECTION_TYPES)[number];

export type SectionTypeEntry = {
  /**
   * What a person is shown: the files the section grades, which is also the heading above the
   * section in a fellow's feedback and on the review screen.
   */
  label: string;
  /**
   * The first line of the report, before the score the application appends to it.
   *
   * Here rather than in the sample report, because the application writes every heading in the
   * posted comment: the model returns the summary and one row per scored item, and
   * `composeReport` builds the document from them. A title copied from the sample by the model
   * would be a second place the score could disagree with the rows.
   */
  reportTitle: string;
  /**
   * The type whose model call this section is filled from.
   *
   * A companion is declared beside its primary, carries its own point value and its own draft
   * section, and is never sent to the model on its own: the primary's call returns rows for both,
   * and `partitionRows` in lib/grade/companions.ts divides them. A short response is the case —
   * one file, one report, two scores. The writing score used to live as one row inside the
   * technical section, so an instructor grading by hand had nowhere to record it, and nothing
   * reading grades could tell the two scores apart. Absent on a type with a call of its own.
   */
  companionOf?: SectionType;
  /** What a new companion is worth when the authoring form adds it beside its primary. */
  defaultPointValue?: number;
};

/**
 * `satisfies` rather than an annotation, so a type added to the tuple above and forgotten here
 * is a compile error — which is the whole point of the two being in one file.
 */
export const SECTION_TYPE_REGISTRY = {
  short_response: {
    label: "Short Response",
    reportTitle: "Short Response Score Report",
  },
  short_response_writing: {
    label: "Writing Quality",
    reportTitle: "Writing Quality Report",
    companionOf: "short_response",
    // One score out of 3 for the whole submission, which is what the rubric's band says.
    defaultPointValue: 3,
  },
  coding_algorithm: {
    label: "Coding Exercises",
    reportTitle: "Coding Exercises Score Report",
  },
  coding_sql: {
    label: "SQL Queries",
    reportTitle: "SQL Queries Score Report",
  },
  coding_frontend: {
    label: "Web Pages and App Code",
    reportTitle: "Web Pages and App Code Score Report",
  },
  project_documents: {
    label: "Project Documents",
    reportTitle: "Project Documents Score Report",
  },
} satisfies Record<SectionType, SectionTypeEntry>;

/**
 * Whether a string stored in the `sections` JSON column is a type this application knows.
 *
 * `sections` is JSON, so a stored `type` is a string until something narrows it, and the answer
 * has to be "not one of ours" rather than a throw: an assignment authored against a later
 * version of this list must still be readable by an older one.
 */
export function isSectionType(value: string): value is SectionType {
  return (SECTION_TYPES as readonly string[]).includes(value);
}

/**
 * The registry entry as the common shape, so the optional fields can be read. `satisfies` keeps
 * each entry's literal type, and a union of literals has no `companionOf` on the entries that
 * leave it out.
 */
export function sectionTypeEntry(type: SectionType): SectionTypeEntry {
  return SECTION_TYPE_REGISTRY[type];
}

/** True for a type filled from another type's model call; see `SectionTypeEntry.companionOf`. */
export function isCompanion(type: SectionType): boolean {
  return sectionTypeEntry(type).companionOf !== undefined;
}

/** The type a companion is filled from, or null for a type with a call of its own. */
export function companionOf(type: SectionType): SectionType | null {
  return sectionTypeEntry(type).companionOf ?? null;
}

/** The companions a primary fills, in the order the types are listed. Empty for most types. */
export function companionsOf(primary: SectionType): SectionType[] {
  return SECTION_TYPES.filter((type) => sectionTypeEntry(type).companionOf === primary);
}

/**
 * The types an instructor chooses between. A companion is never chosen: the form adds it beside
 * its primary and removes it with it, so offering it in the select would only create a way to
 * declare a writing section with nothing to fill it.
 */
export const PRIMARY_SECTION_TYPES: readonly SectionType[] = SECTION_TYPES.filter(
  (type) => !isCompanion(type),
);
