"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, ChevronUp, Heading, Search, Sparkles, Trash2, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  testDisplay,
  testKey,
  type DeclaredTest,
  type TemplateTest,
} from "@/lib/assignments/test-names";
import { MAX_SECTION_SKILLS } from "@/lib/assignments/spec";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * The sections of an assignment being authored: one line per scored unit.
 *
 * **A section is one scored unit** — a question, an exercise, a rubric criterion — and every
 * section has a label, points and the skills it is evidence of, whether the model or an
 * instructor scores it. A section the model grades may also choose, for an assignment with a
 * suite, the tests that count toward it alone. The rubric is chosen once for the assignment,
 * above this list.
 *
 * **Skills can be suggested.** "Suggest skills" asks the model for the skills of each section, which
 * the instructor confirms: a suggestion is shown beside the picker until it is taken or replaced.
 * The button appears only once the form names a template or a rubric to read. From section names
 * alone, a label such as "Part 1" gives the model nothing to go on, yet it still returns a skill
 * and a reason, which an instructor could take for a reading of the assignment.
 *
 * **Tests can be suggested too.** "Suggest tests" asks for tests only for the sections graded by
 * the model that have none, and leaves every other section as it is. Each suggestion is shown
 * beside the section's test picker until it is used. Skill and test suggestions each have their
 * own "Use every" button, so taking one kind never applies the other.
 *
 * **A heading is written once, above the sections under it.** Each section still stores its
 * heading as text, which is what the comment groups by; the list draws a run of sections sharing
 * a heading as one heading row with the sections nested beneath, so the heading is typed once and
 * a section's heading is whichever heading row stands above it. Arrows move a section up or
 * down, and a section moved past a heading row joins that heading's group.
 *
 * **A section does not name its reference solutions.** Those are every file under the folder
 * the assignment names, which is stated once above this editor rather than per section.
 */

export type SectionDraft =
  | {
      grading: "ai";
      key: string;
      label: string;
      heading?: string;
      pointValue: number;
      skillIds?: string[];
      /** The template's tests that count toward this section alone; absent means it chose none. */
      tests?: DeclaredTest[];
    }
  | {
      grading: "manual";
      key: string;
      label: string;
      heading?: string;
      pointValue: number;
      skillIds?: string[];
    };

/** The taxonomy as the pickers read it: groups, their skills, and each skill's sub-skills. */
export type SkillGroups = {
  id: string;
  name: string;
  skills: { id: string; name: string; subSkills: { id: string; name: string }[] }[];
}[];

/** A section's heading as the list reads it: null for none or for whitespace. */
function headingOf(section: SectionDraft): string | null {
  return section.heading?.trim() ? section.heading : null;
}

/** The section with its heading set, or with none. */
function setHeading(section: SectionDraft, heading: string | null): SectionDraft {
  const next = { ...section };
  delete next.heading;
  return heading ? { ...next, heading } : next;
}

/** One run of consecutive sections sharing a heading: `[start, end)` into the list. */
type Run = { heading: string | null; start: number; end: number };

/** The list divided into runs, in order. A section under no heading is a run of its own kind. */
function runsOf(sections: SectionDraft[]): Run[] {
  const runs: Run[] = [];
  sections.forEach((section, index) => {
    const heading = headingOf(section);
    const last = runs[runs.length - 1];
    if (last && last.heading === heading) last.end = index + 1;
    else runs.push({ heading, start: index, end: index + 1 });
  });
  return runs;
}

/** `skillIds` is empty when the model judged the section to be evidence of no skill. */
type Suggestion = { skillIds: string[]; reason: string };

/** What "Suggest structure" reads: the template, or the chosen rubric's text. */
export type SuggestSource =
  | {
      kind: "template";
      templateRepo: string;
      templateRef: string | null;
      instructionsPath: string | null;
      /** True when the model grades the sections and a test runner is chosen. */
      choosesTests: boolean;
    }
  | { kind: "rubric"; rubricId: string };

/**
 * A suggested structure waiting for the instructor to use or dismiss it. `gradedPaths` is null
 * for an assignment with no repository, which has no files to suggest.
 */
type Proposal = {
  sections: SectionDraft[];
  gradedPaths: string[] | null;
  /** The file the model read the instructions from, or null when it named none. */
  instructionsPath: string | null;
  notes: string[];
};

export function SectionList({
  sections,
  skillGroups,
  findings,
  hasRunner,
  courseId,
  title,
  template,
  suggestSource,
  reviewedBySection,
  onChange,
}: {
  sections: SectionDraft[];
  /** This program's taxonomy, for "Skill Assessed": the groups in order, each with its skills. */
  skillGroups: SkillGroups;
  findings: { path: string; message: string; severity: "error" | "warning" }[];
  /** False when the assignment runs no tests, which makes a test pattern meaningless. */
  hasRunner: boolean;
  courseId: string;
  title: string;
  /** The template whose tests a section may choose from, or null for a kind with no repository. */
  template: { templateRepo: string; templateRef: string | null } | null;
  /** What skills are suggested from, or null when the assignment names nothing to read, which hides "Suggest skills". */
  suggestSource: SuggestSource | null;
  /** For each section key, how many submissions have a review, released or waiting, that scored it. */
  reviewedBySection: Readonly<Record<string, number>>;
  onChange: (next: SectionDraft[]) => void;
}) {
  const trpc = useTRPC();

  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const [bulkSkills, setBulkSkills] = React.useState<string[]>([]);
  const [suggestions, setSuggestions] = React.useState<ReadonlyMap<string, Suggestion>>(new Map());
  /** The tests suggested for each section, and the template and branch they were read from. */
  const [testSuggestions, setTestSuggestions] = React.useState<{
    from: string | null;
    byKey: ReadonlyMap<string, DeclaredTest[]>;
  }>({ from: null, byKey: new Map() });
  /** The list as it stands, readable when a request answers rather than as it was when sent. */
  const current = React.useRef(sections);
  current.current = sections;

  const skillName = React.useMemo(() => {
    const names = new Map<string, string>();
    for (const group of skillGroups) {
      for (const skill of group.skills) {
        names.set(skill.id, skill.name);
        for (const sub of skill.subSkills) names.set(sub.id, sub.name);
      }
    }
    return names;
  }, [skillGroups]);

  const suggest = useMutation(
    trpc.assignments.suggestSkills.mutationOptions({
      onSuccess: (result) => {
        /*
          Kept only for sections still in the list. The request named the sections as they were
          when it was sent, and a section removed in the meantime leaves a
          suggestion with no row to sit beside; stored anyway, it would count toward "Use every
          suggestion" and apply to nothing.
        */
        const keys = new Set(current.current.map((section) => section.key));
        const kept = result.suggestions.filter((entry) => keys.has(entry.key));
        // What the model could not read, so the instructor knows what the suggestions rest on.
        for (const note of result.notes) toast.message(note);
        setSuggestions(
          new Map(
            kept.map((entry) => [entry.key, { skillIds: entry.skillIds, reason: entry.reason }]),
          ),
        );
        if (kept.length === 0) {
          toast.error("The sections changed while the suggestions were being made. Ask again.");
          return;
        }
        toast.success(`${kept.length} suggestions.`);
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const suggestTests = useMutation(
    trpc.assignments.suggestTests.mutationOptions({
      onSuccess: (result, sent) => {
        for (const note of result.notes) toast.message(note);
        setTestSuggestions({
          from: templateIdentity(sent.source),
          byKey: new Map(result.suggestions.map((entry) => [entry.key, entry.tests])),
        });
        if (result.suggestions.length === 0) {
          toast.error("No tests were suggested.");
          return;
        }
        toast.success(
          result.suggestions.length === 1
            ? "Tests suggested for 1 section."
            : `Tests suggested for ${result.suggestions.length} sections.`,
        );
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  /** Sections graded by the model with no tests: the only ones "Suggest tests" fills. */
  const untested = hasRunner
    ? sections.filter((section) => section.grading === "ai" && (section.tests ?? []).length === 0)
    : [];
  /*
    Suggestions read from a template or branch other than the one the form names now are set
    aside: using them would save test names the runner never reports.
  */
  const suggestedTests =
    suggestSource?.kind === "template" && testSuggestions.from === templateIdentity(suggestSource)
      ? testSuggestions.byKey
      : new Map<string, DeclaredTest[]>();
  /*
    A test suggestion is shown, and used, only while its section still has no tests. A section
    removed, or given tests by hand, since the request was sent would otherwise have its tests
    replaced by "Use every test suggestion".
  */
  const pendingTests = untested.filter((section) => suggestedTests.has(section.key));

  const update = (index: number, next: SectionDraft) =>
    onChange(sections.map((old, i) => (i === index ? next : old)));
  const remove = (index: number) => {
    const key = sections[index]?.key;
    if (key !== undefined) {
      setSelected((current) => {
        const copy = new Set(current);
        copy.delete(key);
        return copy;
      });
    }
    onChange(sections.filter((_, i) => i !== index));
  };
  const runs = runsOf(sections);

  /*
    The template's suite, read once for the whole list and kept while the form is open. Asked
    for only where a section could choose from it: a repository assignment with a runner and a
    template named.
  */
  const templateTests = useQuery(
    trpc.assignments.templateTests.queryOptions(
      {
        courseId,
        templateRepo: template?.templateRepo ?? "",
        templateRef: template?.templateRef ?? null,
      },
      {
        enabled: template !== null && hasRunner && template.templateRepo.trim() !== "",
        staleTime: Infinity,
      },
    ),
  );
  /**
   * The keys of the sections that chose each test, by the test's key, for the "used by … other
   * sections" note in the picker. Keys rather than labels, because two sections can share a label
   * and a row would then fail to count the other as a separate section.
   */
  const claimedBy = React.useMemo(() => {
    const map = new Map<string, string[]>();
    for (const section of sections) {
      if (section.grading !== "ai") continue;
      for (const test of section.tests ?? []) {
        const key = testKey(test);
        map.set(key, [...(map.get(key) ?? []), section.key]);
      }
    }
    return map;
  }, [sections]);

  /**
   * Swaps a section with its neighbour. The moved section takes the heading of the section it
   * jumped over: within a group that is its own heading, and across a heading row it is the
   * group it has just entered, which is what the eye reads it as having done.
   */
  const moveSection = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    const moved = sections[index];
    const over = sections[target];
    if (!moved || !over) return;
    const next = [...sections];
    next[target] = setHeading(moved, headingOf(over));
    next[index] = over;
    onChange(next);
  };
  /** Swaps a whole run with the run beside it. */
  const moveRun = (runIndex: number, direction: -1 | 1) => {
    const run = runs[runIndex];
    const other = runs[runIndex + direction];
    if (!run || !other) return;
    const [first, second] = direction === -1 ? [other, run] : [run, other];
    const next = [
      ...sections.slice(0, first.start),
      ...sections.slice(second.start, second.end),
      ...sections.slice(first.start, first.end),
      ...sections.slice(second.end),
    ];
    onChange(next);
  };
  /** Every section of a run takes the heading, or none, which merges the run into the one above. */
  const setRunHeading = (runIndex: number, heading: string | null) => {
    const run = runs[runIndex];
    if (!run) return;
    const next = heading ?? runs[runIndex - 1]?.heading ?? null;
    onChange(
      sections.map((section, index) =>
        index >= run.start && index < run.end ? setHeading(section, next) : section,
      ),
    );
  };
  /** A new heading over this section and the rest of its run, which the instructor then names. */
  const addHeadingAbove = (index: number) => {
    const run = runs.find((candidate) => index >= candidate.start && index < candidate.end);
    if (!run) return;
    // Two neighbouring groups whose headings hold the same text are drawn as one group, so a
    // second heading added before the first is renamed would vanish into it. The new heading
    // therefore takes a text no heading in the list holds yet.
    const taken = new Set(sections.map(headingOf));
    let text = "New heading";
    for (let count = 2; taken.has(text); count += 1) text = `New heading ${count}`;
    onChange(
      sections.map((section, at) =>
        at >= index && at < run.end ? setHeading(section, text) : section,
      ),
    );
  };

  // Absent rather than empty when nothing is chosen, which is what the schema holds.
  const setSkills = (section: SectionDraft, skillIds: string[]): SectionDraft => {
    const next = { ...section };
    delete next.skillIds;
    return skillIds.length > 0 ? { ...next, skillIds } : next;
  };

  const sectionFindings = findings.filter((finding) => finding.path === "sections");
  const applyToSelected = () => {
    onChange(
      sections.map((section) =>
        selected.has(section.key) ? setSkills(section, bulkSkills) : section,
      ),
    );
    setSelected(new Set());
  };
  const takeAll = () => {
    onChange(
      sections.map((section) => {
        const suggestion = suggestions.get(section.key);
        return suggestion ? setSkills(section, suggestion.skillIds) : section;
      }),
    );
    setSuggestions(new Map());
  };
  const takeAllTests = () => {
    const keys = new Set(pendingTests.map((section) => section.key));
    onChange(
      sections.map((section) => {
        const tests = suggestedTests.get(section.key);
        return keys.has(section.key) && tests && section.grading === "ai"
          ? { ...section, tests }
          : section;
      }),
    );
    setTestSuggestions({ from: null, byKey: new Map() });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {skillGroups.length > 0 && sections.length > 0 && suggestSource !== null && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={suggest.isPending}
            onClick={() =>
              suggest.mutate({
                courseId,
                title: title.trim() === "" ? "Untitled assignment" : title,
                sections: sections.map((section) => ({
                  key: section.key,
                  label: section.label.trim() === "" ? "(unnamed)" : section.label,
                  ...(section.heading ? { heading: section.heading } : {}),
                })),
                // The same template or rubric "Suggest structure" reads, so the model tags what
                // each section asks for and not only its name.
                source:
                  suggestSource.kind === "rubric"
                    ? suggestSource
                    : {
                        kind: "template",
                        templateRepo: suggestSource.templateRepo,
                        instructionsPath: suggestSource.instructionsPath,
                      },
              })
            }
          >
            <Sparkles data-icon="inline-start" />
            {suggest.isPending ? "Asking…" : "Suggest skills"}
          </Button>
        )}
        {suggestions.size > 0 && (
          <Button type="button" variant="secondary" size="sm" onClick={takeAll}>
            Use every skill suggestion
          </Button>
        )}
        {suggestSource?.kind === "template" && untested.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={suggestTests.isPending}
            onClick={() =>
              suggestTests.mutate({
                courseId,
                title,
                source: {
                  templateRepo: suggestSource.templateRepo,
                  templateRef: suggestSource.templateRef,
                  instructionsPath: suggestSource.instructionsPath,
                },
                sections: sections.flatMap((section) =>
                  section.grading === "ai"
                    ? [
                        {
                          key: section.key,
                          label: section.label,
                          ...(section.heading ? { heading: section.heading } : {}),
                          tests: section.tests ?? [],
                        },
                      ]
                    : [],
                ),
              })
            }
          >
            <Sparkles data-icon="inline-start" />
            {suggestTests.isPending ? "Reading the tests…" : "Suggest tests"}
          </Button>
        )}
        {pendingTests.length > 0 && (
          <Button type="button" variant="secondary" size="sm" onClick={takeAllTests}>
            Use every test suggestion
          </Button>
        )}
      </div>

      {sections.length > 0 && (
        <ol className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {runs.map((run, runIndex) => (
            <React.Fragment key={sections[run.start]!.key}>
              {run.heading !== null && (
                <HeadingRow
                  heading={run.heading}
                  canMoveUp={runIndex > 0}
                  canMoveDown={runIndex < runs.length - 1}
                  onRename={(text) => setRunHeading(runIndex, text)}
                  onRemove={() => setRunHeading(runIndex, null)}
                  onMove={(direction) => moveRun(runIndex, direction)}
                />
              )}
              {sections.slice(run.start, run.end).map((section, offset) => {
                const index = run.start + offset;
                return (
                  <SectionRow
                    key={section.key}
                    section={section}
                    index={index}
                    skillGroups={skillGroups}
                    skillName={skillName}
                    findings={findings}
                    hasRunner={hasRunner}
                    selected={selected.has(section.key)}
                    suggestion={suggestions.get(section.key) ?? null}
                    indented={run.heading !== null}
                    canMoveUp={index > 0}
                    canMoveDown={index < sections.length - 1}
                    // A section already first under a heading has its heading row; the rest
                    // can open a new group starting at themselves.
                    canAddHeading={!(run.heading !== null && offset === 0)}
                    templateTests={templateTests}
                    claimedBy={claimedBy}
                    onMove={(direction) => moveSection(index, direction)}
                    onAddHeading={() => addHeadingAbove(index)}
                    onSelect={(checked) =>
                      setSelected((current) => {
                        const copy = new Set(current);
                        if (checked) copy.add(section.key);
                        else copy.delete(section.key);
                        return copy;
                      })
                    }
                    onChange={(next) => update(index, next)}
                    onSkills={(skillIds) => update(index, setSkills(section, skillIds))}
                    onTakeSuggestion={() => {
                      const suggestion = suggestions.get(section.key);
                      if (!suggestion) return;
                      update(index, setSkills(section, suggestion.skillIds));
                      setSuggestions((current) => {
                        const copy = new Map(current);
                        copy.delete(section.key);
                        return copy;
                      });
                    }}
                    testSuggestion={
                      pendingTests.includes(section)
                        ? (suggestedTests.get(section.key) ?? null)
                        : null
                    }
                    onTakeTestSuggestion={() => {
                      const tests = suggestedTests.get(section.key);
                      if (!tests || section.grading !== "ai") return;
                      update(index, { ...section, tests });
                      setTestSuggestions((current) => {
                        const byKey = new Map(current.byKey);
                        byKey.delete(section.key);
                        return { ...current, byKey };
                      });
                    }}
                    reviewedSubmissions={reviewedBySection[section.key] ?? 0}
                    onRemove={() => remove(index)}
                  />
                );
              })}
            </React.Fragment>
          ))}
        </ol>
      )}

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
          <span className="text-xs text-muted-foreground">
            Skills for the {selected.size === 1 ? "selected section" : `${selected.size} selected`}
          </span>
          <SkillPicker
            chosen={bulkSkills}
            skillGroups={skillGroups}
            ariaLabel="Skills for the selected sections"
            onChange={setBulkSkills}
            className="w-64"
          />
          <Button type="button" size="sm" onClick={applyToSelected}>
            Apply
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      {sectionFindings.map((finding, index) => (
        <p key={index} className="text-xs text-destructive">
          {finding.message}
        </p>
      ))}
    </div>
  );
}

function SectionRow({
  section,
  index,
  skillGroups,
  skillName,
  findings,
  hasRunner,
  selected,
  suggestion,
  indented,
  canMoveUp,
  canMoveDown,
  canAddHeading,
  templateTests,
  claimedBy,
  onMove,
  onAddHeading,
  onSelect,
  onChange,
  onSkills,
  onTakeSuggestion,
  testSuggestion,
  onTakeTestSuggestion,
  reviewedSubmissions,
  onRemove,
}: {
  section: SectionDraft;
  index: number;
  skillGroups: SkillGroups;
  skillName: ReadonlyMap<string, string>;
  findings: { path: string; message: string; severity: "error" | "warning" }[];
  hasRunner: boolean;
  selected: boolean;
  suggestion: Suggestion | null;
  /** True under a heading row, which the section sits in from. */
  indented: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canAddHeading: boolean;
  /** The template's suite as the list read it: loading, failed, or the tests. */
  templateTests: { isPending: boolean; error: { message: string } | null; data?: TemplateTest[] };
  /** The keys of the sections that chose each test, by test key. */
  claimedBy: ReadonlyMap<string, string[]>;
  onMove: (direction: -1 | 1) => void;
  onAddHeading: () => void;
  onSelect: (checked: boolean) => void;
  onChange: (next: SectionDraft) => void;
  onSkills: (skillIds: string[]) => void;
  onTakeSuggestion: () => void;
  /** The tests "Suggest tests" chose for this section, or null when none is waiting. */
  testSuggestion: DeclaredTest[] | null;
  onTakeTestSuggestion: () => void;
  /** How many submissions have a review, released or waiting, that scored this section. */
  reviewedSubmissions: number;
  onRemove: () => void;
}) {
  const own = findings.filter((finding) => finding.path.startsWith(`sections.${index}.`));
  const testsApply = section.grading === "ai" && hasRunner;

  return (
    <li className={cn("flex flex-col gap-2 py-2 pr-3", indented ? "pl-8" : "pl-3")}>
      {/*
        The first line is what names the section: its label, with every column it does not
        need to share given to it, and its points. A label such as "Question 2: loop_until_done"
        has to be readable whole, because it is the heading the student reads in the comment.
        The skill and the tests sit on the captioned line beneath.
      */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_5rem_auto] items-center gap-2">
        <Checkbox
          checked={selected}
          onCheckedChange={(checked) => onSelect(checked === true)}
          aria-label={`Select section ${index + 1}`}
        />
        <Input
          value={section.label}
          placeholder={section.grading === "manual" ? "Reflection" : "Question 1: is_even"}
          aria-label={`Section ${index + 1} label`}
          onChange={(event) => onChange({ ...section, label: event.target.value })}
        />
        <Input
          type="number"
          min={1}
          value={Number.isFinite(section.pointValue) ? section.pointValue : ""}
          aria-label={`Section ${index + 1} points`}
          onChange={(event) =>
            onChange({ ...section, pointValue: Number.parseInt(event.target.value, 10) })
          }
        />
        <span className="flex items-center">
          {canAddHeading && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onAddHeading}
              title="Add a heading above"
              aria-label={`Add a heading above section ${index + 1}`}
            >
              <Heading />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={!canMoveUp}
            onClick={() => onMove(-1)}
            title="Move up"
            aria-label={`Move section ${index + 1} up`}
          >
            <ChevronUp />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={!canMoveDown}
            onClick={() => onMove(1)}
            title="Move down"
            aria-label={`Move section ${index + 1} down`}
          >
            <ChevronDown />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onRemove}
            title={
              reviewedSubmissions > 0
                ? `Retire: ${submissionsText(reviewedSubmissions)} already graded on this section`
                : "Remove"
            }
            aria-label={`${reviewedSubmissions > 0 ? "Retire" : "Remove"} section ${index + 1}`}
          >
            <Trash2 />
          </Button>
        </span>
      </div>

      <div className="grid gap-2 pl-7 sm:grid-cols-2 xl:grid-cols-3">
        <Captioned caption="Skills">
          <SkillPicker
            chosen={section.skillIds ?? []}
            skillGroups={skillGroups}
            ariaLabel={`Section ${index + 1} skills`}
            onChange={onSkills}
          />
        </Captioned>
        {testsApply && section.grading === "ai" && (
          <Captioned caption="Tests">
            <TestPicker
              chosen={section.tests ?? []}
              suite={templateTests}
              alsoChosenBy={(test) =>
                (claimedBy.get(testKey(test)) ?? []).filter((key) => key !== section.key)
              }
              ariaLabel={`Section ${index + 1} tests`}
              onChange={(tests) => {
                // Absent rather than empty when nothing is chosen, which is what the schema holds.
                const next = { ...section };
                delete next.tests;
                onChange(tests.length > 0 ? { ...next, tests } : next);
              }}
            />
          </Captioned>
        )}
      </div>

      {suggestion !== null && (
        <div className="flex flex-wrap items-center gap-2 pl-7 text-xs">
          <span className="text-amber-800 dark:text-amber-200">
            <span className="font-medium text-amber-700 dark:text-amber-300">Suggested: </span>
            <span className="font-medium">
              {suggestion.skillIds.length === 0
                ? "nothing"
                : suggestion.skillIds
                    .map((id) => skillName.get(id) ?? "a skill no longer in the taxonomy")
                    .join(", ")}
            </span>
            {suggestion.reason !== "" && <> — {suggestion.reason}</>}
          </span>
          <Button type="button" size="xs" variant="outline" onClick={onTakeSuggestion}>
            Use
          </Button>
        </div>
      )}

      {testSuggestion !== null && (
        <div className="flex flex-wrap items-center gap-2 pl-7 text-xs">
          <span className="text-amber-800 dark:text-amber-200">
            <span className="font-medium text-amber-700 dark:text-amber-300">
              Suggested tests:{" "}
            </span>
            <span className="font-medium">{testSuggestion.map(testDisplay).join(", ")}</span>
          </span>
          <Button type="button" size="xs" variant="outline" onClick={onTakeTestSuggestion}>
            Use
          </Button>
        </div>
      )}

      {own.map((finding, i) => (
        <p
          key={i}
          className={
            finding.severity === "error"
              ? "pl-7 text-xs text-destructive"
              : "pl-7 text-xs text-amber-700 dark:text-amber-300"
          }
        >
          {finding.message}
        </p>
      ))}
    </li>
  );
}

/** Which template and branch a test suggestion was read from, as one comparable string. */
function templateIdentity(source: { templateRepo: string; templateRef: string | null }): string {
  return `${source.templateRepo}\u0000${source.templateRef ?? ""}`;
}

/** One choice in a searchable picker: its id and the name it is found by. */
/** "1 submission" or "4 submissions". */
function submissionsText(count: number): string {
  return count === 1 ? "1 submission" : `${count} submissions`;
}

/**
 * "Suggest structure": one button that asks the model for everything the grading card holds
 * that can be read from the assignment, and the proposal it comes back with.
 *
 * An instructor setting up an assignment otherwise fills in three things by hand that all come
 * from one reading of the instructions: the sections, the skills each is evidence of, and the
 * files graded. The model reads the template once and suggests all three, with each section's
 * tests chosen as well and the instructions file named. An assignment with no repository has its sections and skills suggested
 * from its rubric.
 *
 * **Nothing changes until the proposal is used.** The proposal lists each suggested section with
 * its points, skills and tests, the files that would be added to and removed from Files graded,
 * and the notes about what could not be read or matched. Using it replaces the sections and,
 * for a repository assignment, the files graded.
 *
 * **What an instructor already chose is kept.** A suggested section with the same name as a
 * section in the list keeps that section's earlier reviews, and keeps its skills where it has
 * any; the model's skills fill sections that have none.
 */
export function StructureSuggestion({
  courseId,
  title,
  source,
  sections,
  retired,
  reviewedBySection,
  skillGroups,
  gradedPaths,
  instructionsPath,
  onUse,
}: {
  courseId: string;
  title: string;
  /** What the structure is read from, or null when the form names nothing to read yet. */
  source: SuggestSource | null;
  sections: SectionDraft[];
  /** The retired sections, which a suggestion with the same label brings back under its key. */
  retired: SectionDraft[];
  reviewedBySection: Readonly<Record<string, number>>;
  skillGroups: SkillGroups;
  /** The files graded now, or null for an assignment that grades no files. */
  gradedPaths: string[] | null;
  /** The instructions file chosen now; an empty string for none. */
  instructionsPath: string;
  /** A null field is one the suggestion has nothing to offer for, which leaves it as it is. */
  onUse: (structure: {
    sections: SectionDraft[];
    gradedPaths: string[] | null;
    instructionsPath: string | null;
  }) => void;
}) {
  const trpc = useTRPC();
  const [proposal, setProposal] = React.useState<Proposal | null>(null);

  /** The list as it stands, readable when the request answers rather than as it was when sent. */
  const current = React.useRef(sections);
  current.current = sections;

  const suggest = useMutation(
    trpc.assignments.suggestSections.mutationOptions({
      onSuccess: (result) => {
        if (result.sections.length === 0) {
          toast.error("Nothing in what was read is a scored section, so nothing was suggested.");
          return;
        }
        // Every section of an assignment is graded one way, so a suggestion takes the way the
        // sections in the list are graded. A hand-graded section holds no tests.
        const byHand = current.current.some((section) => section.grading === "manual");
        setProposal({
          sections: result.sections.map((section): SectionDraft => {
            const { tests, ...rest } = section;
            if (byHand) return { grading: "manual", ...rest };
            return tests ? { grading: "ai", ...rest, tests } : { grading: "ai", ...rest };
          }),
          gradedPaths: result.gradedPaths,
          instructionsPath: result.instructionsPath,
          notes: result.notes,
        });
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const skillName = new Map<string, string>();
  for (const group of skillGroups) {
    for (const skill of group.skills) {
      skillName.set(skill.id, skill.name);
      for (const sub of skill.subSkills) skillName.set(sub.id, sub.name);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={source === null || suggest.isPending}
          onClick={() => {
            if (source === null) return;
            suggest.mutate({
              courseId,
              title,
              source,
              // The sections in the list first, so a label held by both a listed and a retired
              // section matches the listed one.
              existing: [...sections, ...retired].map((section) => ({
                key: section.key,
                label: section.label,
                ...(section.skillIds ? { skillIds: section.skillIds } : {}),
              })),
            });
          }}
        >
          <Sparkles data-icon="inline-start" />
          {suggest.isPending ? "Reading the assignment…" : "Suggest structure"}
        </Button>
        <span className="text-xs text-muted-foreground">
          {source === null
            ? "Name the template repository, or choose a rubric, to have the sections suggested."
            : source.kind === "template"
              ? "Reads the template and suggests the sections, their skills and tests, and the files graded."
              : "Reads the rubric and suggests the sections and their skills."}
        </span>
      </div>

      {proposal !== null && (
        <SuggestedStructure
          proposal={proposal}
          sections={sections}
          gradedPaths={gradedPaths}
          instructionsPath={gradedPaths === null ? null : instructionsPath}
          reviewedBySection={reviewedBySection}
          skillName={skillName}
          onUse={() => {
            onUse({
              sections: proposal.sections,
              // An assignment that grades no files is offered none, and no instructions file,
              // whatever was suggested.
              gradedPaths: gradedPaths === null ? null : proposal.gradedPaths,
              instructionsPath: gradedPaths === null ? null : proposal.instructionsPath,
            });
            setProposal(null);
          }}
          onDismiss={() => setProposal(null)}
        />
      )}
    </div>
  );
}

/**
 * The suggested structure, shown before it replaces anything, with what the instructor should
 * look at: each section's skills and tests, the files graded that would change, the notes, and
 * how many of the sections in the list would be removed or retired.
 */
function SuggestedStructure({
  proposal,
  sections,
  gradedPaths,
  instructionsPath,
  reviewedBySection,
  skillName,
  onUse,
  onDismiss,
}: {
  proposal: Proposal;
  sections: SectionDraft[];
  gradedPaths: string[] | null;
  /** The instructions file chosen now, or null for an assignment that reads no template. */
  instructionsPath: string | null;
  reviewedBySection: Readonly<Record<string, number>>;
  skillName: ReadonlyMap<string, string>;
  onUse: () => void;
  onDismiss: () => void;
}) {
  const kept = new Set(proposal.sections.map((section) => section.key));
  const replaced = sections.filter((section) => !kept.has(section.key));
  const retiring = replaced.filter((section) => (reviewedBySection[section.key] ?? 0) > 0).length;
  const points = proposal.sections.reduce((total, section) => total + section.pointValue, 0);

  // Files are suggested only for an assignment that grades files, and only when the model named any.
  const files = gradedPaths !== null && proposal.gradedPaths !== null ? proposal.gradedPaths : null;
  const removedFiles =
    files === null ? [] : (gradedPaths ?? []).filter((path) => !files.includes(path));

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 px-3 py-3">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">
          {proposal.sections.length} suggested{" "}
          {proposal.sections.length === 1 ? "section" : "sections"}, {points}{" "}
          {points === 1 ? "point" : "points"}
        </p>
        <ol className="flex max-h-72 flex-col gap-1 overflow-y-auto text-xs">
          {proposal.sections.map((section) => {
            const tests = section.grading === "ai" ? (section.tests ?? []).length : 0;
            return (
              <li key={section.key} className="flex flex-col">
                <span className="flex gap-2">
                  <span className="min-w-0 flex-1">
                    {section.heading ? (
                      <span className="text-muted-foreground">{section.heading} › </span>
                    ) : null}
                    {section.label}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {section.pointValue} {section.pointValue === 1 ? "pt" : "pts"}
                  </span>
                </span>
                <span className="text-muted-foreground">
                  {(section.skillIds ?? []).length === 0
                    ? "No skill"
                    : (section.skillIds ?? [])
                        .map((id) => skillName.get(id) ?? "a skill no longer in the taxonomy")
                        .join(", ")}
                  {tests > 0 && ` · ${tests === 1 ? "1 test" : `${tests} tests`}`}
                </span>
              </li>
            );
          })}
        </ol>
      </div>

      {instructionsPath !== null && proposal.instructionsPath !== null && (
        <p className="text-sm">
          <span className="font-medium">Instructions file: </span>
          <span className="font-mono text-xs">{proposal.instructionsPath}</span>
          {proposal.instructionsPath !== instructionsPath && (
            <span className="ml-2 text-xs text-muted-foreground">
              {instructionsPath === "" ? "none chosen now" : `now ${instructionsPath}`}
            </span>
          )}
        </p>
      )}

      {files !== null && (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">
            {files.length === 0
              ? "No files graded were suggested"
              : `${files.length} ${files.length === 1 ? "file" : "files"} graded`}
          </p>
          {files.length > 0 && (
            <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto font-mono text-xs">
              {files.map((path) => (
                <li key={path}>
                  {path}
                  {!(gradedPaths ?? []).includes(path) && (
                    <span className="ml-2 font-sans text-muted-foreground">added</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {files.length > 0 && removedFiles.length > 0 && (
            <p className="text-xs text-muted-foreground">
              No longer graded: <span className="font-mono">{removedFiles.join(", ")}</span>
            </p>
          )}
        </div>
      )}

      {proposal.notes.map((note, index) => (
        <p key={index} className="text-xs text-amber-700 dark:text-amber-300">
          {note}
        </p>
      ))}
      <p className="text-xs text-muted-foreground">
        Using this replaces the sections below
        {files !== null && files.length > 0 && " and the files graded"}
        {instructionsPath !== null &&
          proposal.instructionsPath !== null &&
          proposal.instructionsPath !== instructionsPath &&
          ", and changes the instructions file"}
        . A suggestion with the same name as a section below keeps that section&apos;s earlier
        reviews, and its skills where it has any.
        {replaced.length > 0 &&
          ` ${replaced.length} of the sections below ${replaced.length === 1 ? "has" : "have"} no match and will be removed.`}
        {retiring > 0 &&
          ` ${retiring} of those ${retiring === 1 ? "was" : "were"} scored in a review and will be retired instead.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={onUse}>
          Use this structure
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

/**
 * The sections removed from the assignment after a review had scored them, behind a
 * line that opens. Each can be restored to the list above.
 */
export function RetiredSections({
  retired,
  reviewedBySection,
  onRestore,
}: {
  retired: SectionDraft[];
  reviewedBySection: Readonly<Record<string, number>>;
  onRestore: (section: SectionDraft) => void;
}) {
  if (retired.length === 0) return null;
  return (
    <details className="rounded-lg border border-border bg-card px-3 py-2">
      <summary className="cursor-pointer text-sm text-muted-foreground">
        Retired sections ({retired.length})
      </summary>
      <p className="mt-2 text-xs text-muted-foreground">
        A retired section stays on the reviews that scored it. It is no longer graded and it does
        not count toward the assignment&apos;s points.
      </p>
      <ul className="mt-2 flex flex-col divide-y divide-border">
        {retired.map((section) => (
          <li key={section.key} className="flex items-center gap-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1">
              {section.heading ? (
                <span className="text-muted-foreground">{section.heading} › </span>
              ) : null}
              {section.label}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {section.pointValue} {section.pointValue === 1 ? "pt" : "pts"} ·{" "}
              {submissionsText(reviewedBySection[section.key] ?? 0)} graded
            </span>
            <Button type="button" variant="outline" size="xs" onClick={() => onRestore(section)}>
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

type SkillChoice = { id: string; name: string };

/**
 * The "Skill Assessed" picker: every skill of the taxonomy under its group, with each skill's
 * sub-skills beneath it, each with a box to tick.
 *
 * A list to tick rather than one choice, because a section can be evidence of several skills: an
 * exercise that asks for a guard clause and an accumulator is tagged with both sub-skills. A
 * search box narrows the list by name. A skill is shown when its own name matches or one of its
 * sub-skills' does, and a matching skill keeps all of its sub-skills beneath it.
 *
 * Every chosen skill is listed once more at the top, together, so the whole choice can be read
 * without scrolling through a hundred entries to find the ticked ones. A box unticked in either
 * place unticks the skill in both, since both read the same list. A chosen skill the taxonomy no
 * longer holds appears only at the top, where it can be unticked.
 */
function SkillPicker({
  chosen,
  skillGroups,
  ariaLabel,
  className,
  onChange,
}: {
  chosen: string[];
  skillGroups: SkillGroups;
  ariaLabel: string;
  className?: string;
  onChange: (skillIds: string[]) => void;
}) {
  const [search, setSearch] = React.useState("");
  const chosenIds = new Set(chosen);

  const names = new Map<string, string>();
  for (const group of skillGroups) {
    for (const skill of group.skills) {
      names.set(skill.id, skill.name);
      for (const sub of skill.subSkills) names.set(sub.id, sub.name);
    }
  }

  const needle = search.trim().toLowerCase();
  const matches = (name: string) => needle === "" || name.toLowerCase().includes(needle);
  const shown = skillGroups
    .map((group) => ({
      ...group,
      skills: group.skills.flatMap((skill) => {
        if (matches(skill.name)) return [skill];
        const subSkills = skill.subSkills.filter((sub) => matches(sub.name));
        return subSkills.length > 0 ? [{ ...skill, subSkills }] : [];
      }),
    }))
    .filter((group) => group.skills.length > 0);

  const full = chosen.length >= MAX_SECTION_SKILLS;
  const toggle = (id: string, on: boolean) =>
    onChange(
      on ? [...chosen.filter((other) => other !== id), id] : chosen.filter((other) => other !== id),
    );

  // Every chosen skill by name. The trigger cuts the line short with an ellipsis where it is
  // wider than the box, and its tooltip holds the whole list.
  const summary =
    chosen.length === 0
      ? "Nothing"
      : chosen.map((id) => names.get(id) ?? "A deleted skill").join(", ");

  const row = (skill: { id: string; name: string }, indented: boolean) => (
    <label
      key={skill.id}
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted/50",
        indented && "pl-6",
      )}
    >
      <Checkbox
        checked={chosenIds.has(skill.id)}
        disabled={full && !chosenIds.has(skill.id)}
        onCheckedChange={(checked) => toggle(skill.id, checked === true)}
      />
      <span className={cn("min-w-0 flex-1", !indented && "font-medium")}>{skill.name}</span>
    </label>
  );

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className={cn("h-8 w-full min-w-0 justify-between px-2.5 font-normal", className)}
            aria-label={ariaLabel}
            title={chosen
              .map((id) => names.get(id) ?? "A skill no longer in the taxonomy")
              .join(", ")}
          />
        }
      >
        <span className={cn("min-w-0 truncate", chosen.length === 0 && "text-muted-foreground")}>
          {summary}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex w-96 max-w-(--available-width) flex-col gap-2 p-2"
      >
        <div className="flex items-center gap-2 border-b border-border px-1 pb-2">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search skills"
            aria-label="Search skills"
            className="h-7 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {chosen.length > 0 && (
            <Button type="button" size="xs" variant="ghost" onClick={() => onChange([])}>
              Clear
            </Button>
          )}
        </div>

        <SelectedChoices
          choices={chosen.map((id) => ({
            key: id,
            label: names.get(id) ?? "A deleted skill",
            note: names.has(id) ? null : "not in the taxonomy now",
          }))}
          onRemove={(id) => toggle(id, false)}
        />

        {shown.length === 0 ? (
          <p className="px-1 py-2 text-sm text-muted-foreground">No skill matches.</p>
        ) : (
          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
            {shown.map((group) => (
              <div key={group.id} className="flex flex-col">
                <span className="px-1 py-1 text-xs text-muted-foreground">{group.name}</span>
                {group.skills.map((skill) => (
                  <React.Fragment key={skill.id}>
                    {row(skill, false)}
                    {skill.subSkills.map((sub) => row(sub, true))}
                  </React.Fragment>
                ))}
              </div>
            ))}
          </div>
        )}

        {full && (
          <p className="px-1 text-xs text-muted-foreground">
            A section holds at most {MAX_SECTION_SKILLS} skills. Untick one to choose another.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A picker with a search box: the trigger shows the chosen name, and the box that opens holds a
 * search field over a list of choices, optionally under group labels.
 *
 * A combobox rather than a select, because a taxonomy has fifty skills and a program may hold
 * dozens of rubrics, and finding one by scrolling is slower than typing three letters of its
 * name. The box opens on the search field; the list beneath it keeps the groups, filtered to the
 * choices whose name matches what was typed. The trigger fills its column and cuts a long name
 * short rather than running into the field beside it.
 */
export function SearchablePicker({
  value,
  groups,
  ariaLabel,
  searchLabel,
  emptyText,
  placeholder,
  className,
  onChange,
}: {
  /** The chosen choice's id, or one that matches no choice when nothing is chosen. */
  value: string;
  /** The choices under their group labels. A group whose `value` is empty shows no label. */
  groups: { value: string; items: SkillChoice[] }[];
  ariaLabel: string;
  searchLabel: string;
  emptyText: string;
  /** What the trigger reads when nothing is chosen. */
  placeholder: string;
  className?: string;
  onChange: (id: string | null) => void;
}) {
  const selected =
    groups.flatMap((group) => group.items).find((choice) => choice.id === value) ?? null;

  return (
    <Combobox.Root
      items={groups}
      value={selected}
      onValueChange={(next) => onChange(next?.id ?? null)}
      itemToStringLabel={(choice: SkillChoice) => choice.name}
      isItemEqualToValue={(a: SkillChoice, b: SkillChoice) => a.id === b.id}
    >
      <Combobox.Trigger
        aria-label={ariaLabel}
        className={cn(
          "flex h-8 w-full min-w-0 items-center justify-between gap-1.5 rounded-lg border border-input bg-transparent py-2 pr-2 pl-2.5 text-sm whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:hover:bg-input/50",
          className,
        )}
      >
        <span className={cn("min-w-0 truncate", selected === null && "text-muted-foreground")}>
          {selected?.name ?? placeholder}
        </span>
        <Combobox.Icon
          render={
            <ChevronDown className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
          }
        />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={4} className="isolate z-50">
          {/*
            As wide as its longest name rather than as wide as the trigger, never narrower than
            the trigger, and never wider or taller than the window has room for.
          */}
          <Combobox.Popup className="isolate z-50 flex max-h-(--available-height) w-auto max-w-(--available-width) min-w-(--anchor-width) origin-(--transform-origin) flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <div className="flex items-center gap-2 border-b border-border px-2.5">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <Combobox.Input
                placeholder={searchLabel}
                aria-label={searchLabel}
                className="h-9 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
            <Combobox.Empty className="px-2.5 py-3 text-sm text-muted-foreground empty:hidden">
              {emptyText}
            </Combobox.Empty>
            <Combobox.List className="overflow-y-auto p-1">
              {(group: { value: string; items: SkillChoice[] }) => (
                <Combobox.Group key={group.value} items={group.items}>
                  {group.value !== "" && (
                    <Combobox.GroupLabel className="px-1.5 py-1 text-xs text-muted-foreground">
                      {group.value}
                    </Combobox.GroupLabel>
                  )}
                  <Combobox.Collection>
                    {(choice: SkillChoice) => (
                      <Combobox.Item
                        key={choice.id}
                        value={choice}
                        className="relative flex w-full cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                      >
                        <span className="whitespace-nowrap">{choice.name}</span>
                        <Combobox.ItemIndicator
                          render={
                            <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center" />
                          }
                        >
                          <Check className="size-4" />
                        </Combobox.ItemIndicator>
                      </Combobox.Item>
                    )}
                  </Combobox.Collection>
                </Combobox.Group>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

/**
 * Everything ticked in a picker, in one short list at its top, each with a box that unticks it.
 * Nothing is drawn while nothing is chosen. The list scrolls on its own past a few lines, so a
 * long selection never pushes the options beneath it out of the box.
 */
function SelectedChoices({
  choices,
  onRemove,
}: {
  choices: { key: string; label: string; note: string | null }[];
  onRemove: (key: string) => void;
}) {
  if (choices.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 border-b border-border pb-2">
      <span className="px-1 text-xs text-muted-foreground">Selected · {choices.length}</span>
      <div className="flex max-h-32 flex-col overflow-y-auto">
        {choices.map((choice) => (
          <label
            key={choice.key}
            className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 text-xs hover:bg-muted/50"
          >
            <Checkbox checked onCheckedChange={() => onRemove(choice.key)} />
            <span className="min-w-0 flex-1 truncate">{choice.label}</span>
            {choice.note !== null && (
              <span className="shrink-0 text-muted-foreground">{choice.note}</span>
            )}
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * The tests that count toward one section, picked from the template's suite.
 *
 * A list to tick rather than a pattern to type, because the suite is already written: every
 * test the template declares is offered under its file and its describe block, a search box
 * narrows them by name, and a block's own box ticks every test under it. A test another section
 * has chosen says so beside its name and stays tickable, since two sections may share a test
 * on purpose. Every chosen test is listed once more at the top, together, and a box unticked in
 * either place unticks the test in both. A chosen test the template no longer declares appears
 * only at the top, where it can be unticked.
 */
function TestPicker({
  chosen,
  suite,
  alsoChosenBy,
  ariaLabel,
  onChange,
}: {
  chosen: DeclaredTest[];
  suite: { isPending: boolean; error: { message: string } | null; data?: TemplateTest[] };
  alsoChosenBy: (test: DeclaredTest) => string[];
  ariaLabel: string;
  onChange: (tests: DeclaredTest[]) => void;
}) {
  const [search, setSearch] = React.useState("");
  const chosenKeys = React.useMemo(() => new Set(chosen.map(testKey)), [chosen]);
  const available = React.useMemo(() => suite.data ?? [], [suite.data]);
  const availableKeys = React.useMemo(() => new Set(available.map(testKey)), [available]);

  const needle = search.trim().toLowerCase();
  const shown = available.filter(
    (test) => needle === "" || `${test.path} ${testDisplay(test)}`.toLowerCase().includes(needle),
  );

  /** The shown tests by file, and within a file by describe block, in the order read. */
  const files: { path: string; blocks: { suite: string | null; tests: TemplateTest[] }[] }[] = [];
  for (const test of shown) {
    let file = files[files.length - 1];
    if (!file || file.path !== test.path) {
      file = { path: test.path, blocks: [] };
      files.push(file);
    }
    let block = file.blocks[file.blocks.length - 1];
    if (!block || block.suite !== test.suite) {
      block = { suite: test.suite, tests: [] };
      file.blocks.push(block);
    }
    block.tests.push(test);
  }

  const setChosen = (tests: DeclaredTest[], on: boolean) => {
    const keys = new Set(tests.map(testKey));
    const kept = chosen.filter((test) => !keys.has(testKey(test)));
    onChange(on ? [...kept, ...tests.map(({ suite: s, name }) => ({ suite: s, name }))] : kept);
  };

  const summary =
    chosen.length === 0
      ? "No tests"
      : chosen.length === 1
        ? `1 test: ${testDisplay(chosen[0]!)}`
        : `${chosen.length} tests`;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="h-8 w-full min-w-0 justify-between px-2.5 font-normal"
            aria-label={ariaLabel}
          />
        }
      >
        <span className="min-w-0 truncate">{summary}</span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex w-96 max-w-(--available-width) flex-col gap-2 p-2"
      >
        <div className="flex items-center gap-2 border-b border-border px-1 pb-2">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search tests"
            aria-label="Search tests"
            className="h-7 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>

        <SelectedChoices
          choices={chosen.map((test) => ({
            key: testKey(test),
            label: testDisplay(test),
            // Said only once the suite has been read, so a loading list does not call every test missing.
            note:
              suite.data !== undefined && !availableKeys.has(testKey(test))
                ? "not in the template now"
                : null,
          }))}
          onRemove={(key) => onChange(chosen.filter((test) => testKey(test) !== key))}
        />

        {suite.isPending ? (
          <p className="px-1 py-2 text-sm text-muted-foreground">Reading the template…</p>
        ) : suite.error ? (
          <p className="px-1 py-2 text-sm text-destructive">{suite.error.message}</p>
        ) : available.length === 0 ? (
          <p className="px-1 py-2 text-sm text-muted-foreground">The template declares no tests.</p>
        ) : shown.length === 0 ? (
          <p className="px-1 py-2 text-sm text-muted-foreground">No test matches.</p>
        ) : (
          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
            {files.map((file) => (
              <div key={file.path} className="flex flex-col gap-1">
                <span className="px-1 font-mono text-xs text-muted-foreground">{file.path}</span>
                {file.blocks.map((block, at) => {
                  const allOn = block.tests.every((test) => chosenKeys.has(testKey(test)));
                  const someOn = block.tests.some((test) => chosenKeys.has(testKey(test)));
                  return (
                    <div key={`${block.suite ?? ""}-${at}`} className="flex flex-col">
                      {block.suite !== null && (
                        <label className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm font-medium hover:bg-muted/50">
                          <Checkbox
                            checked={allOn}
                            indeterminate={!allOn && someOn}
                            onCheckedChange={(checked) => setChosen(block.tests, checked === true)}
                            aria-label={`Every test in ${block.suite}`}
                          />
                          <span className="min-w-0 truncate">{block.suite}</span>
                        </label>
                      )}
                      {block.tests.map((test) => {
                        const others = alsoChosenBy(test);
                        return (
                          <label
                            key={testKey(test)}
                            className={cn(
                              "flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted/50",
                              block.suite !== null && "pl-6",
                            )}
                          >
                            <Checkbox
                              checked={chosenKeys.has(testKey(test))}
                              onCheckedChange={(checked) => setChosen([test], checked === true)}
                            />
                            <span className="no-scrollbar min-w-0 flex-1 overflow-x-auto whitespace-nowrap">
                              {test.name}
                            </span>
                            {others.length > 0 && (
                              <span className="shrink-0 text-xs text-muted-foreground">
                                used by {others.length} other{" "}
                                {others.length === 1 ? "section" : "sections"}
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A heading row: the heading's text, typed once for every section beneath it, with arrows that
 * move the whole group and a button that removes the heading and leaves its sections in place,
 * under the heading above them.
 *
 * The text is committed when the box is left or Enter is pressed rather than on every
 * keystroke, because the row exists only while some section carries its text: committing an
 * emptied box on each keystroke would remove the row under the cursor the moment the last
 * character went.
 */
function HeadingRow({
  heading,
  canMoveUp,
  canMoveDown,
  onRename,
  onRemove,
  onMove,
}: {
  heading: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onRename: (text: string) => void;
  onRemove: () => void;
  onMove: (direction: -1 | 1) => void;
}) {
  const [text, setText] = React.useState(heading);
  React.useEffect(() => setText(heading), [heading]);
  const commit = () => {
    const trimmed = text.trim();
    if (trimmed === "") onRemove();
    else if (trimmed !== heading) onRename(trimmed);
  };

  return (
    <li className="flex items-center gap-2 bg-muted/40 py-1.5 pr-3 pl-3">
      <Input
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        aria-label="Heading"
        className="h-8 flex-1 font-semibold"
      />
      <span className="flex items-center">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={!canMoveUp}
          onClick={() => onMove(-1)}
          title="Move this group up"
          aria-label={`Move ${heading} up`}
        >
          <ChevronUp />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={!canMoveDown}
          onClick={() => onMove(1)}
          title="Move this group down"
          aria-label={`Move ${heading} down`}
        >
          <ChevronDown />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onRemove}
          title="Remove the heading; its sections stay"
          aria-label={`Remove the heading ${heading}`}
        >
          <X />
        </Button>
      </span>
    </li>
  );
}

/**
 * One control on a section's second line, under a caption naming what it holds. A `span`
 * rather than a `label`, because two of the four hold a select or a badge, which a label would
 * either double-toggle or point at nothing; each control names itself with `aria-label`.
 */
function Captioned({ caption, children }: { caption: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>{caption}</span>
      {children}
    </div>
  );
}

export function Field({
  label,
  hint,
  findings = [],
  children,
}: {
  label: string;
  hint?: string;
  findings?: { message: string; severity: "error" | "warning" }[];
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      {children}
      {hint && findings.length === 0 && <p className="text-xs text-muted-foreground">{hint}</p>}
      {findings.map((finding, index) => (
        <p
          key={index}
          className={
            finding.severity === "error"
              ? "text-xs text-destructive"
              : "text-xs text-amber-700 dark:text-amber-300"
          }
        >
          {finding.message}
        </p>
      ))}
    </div>
  );
}
