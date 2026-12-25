/**
 * Skills: what each graded section is evidence of, and the arithmetic over that evidence.
 *
 * **The taxonomies live in three tables**, one taxonomy per discipline, groups under it, skills
 * under the groups and sub-skills under some skills, which admins author on the Skills screen. A
 * section of an assignment names the skills and sub-skills it is evidence of by id in
 * `assignments.scored_sections`. This module holds the pure
 * functions the Skills tabs need over evidence they have been handed.
 *
 * **Evidence is read, never stored.** A fellow's figure for a skill is computed at request time
 * from the latest approved round of each of their submissions (`lib/skills/evidence.ts` reads
 * them), so a grade corrected in the review screen is read correctly the next time the tab opens,
 * a re-tagged section moves every fellow's figure at once, and a renamed skill renames every
 * column.
 *
 * **No bars, no bands, no minimum.** The tabs render each figure as earned over possible and
 * nothing judges it: a skill share is a grade, and a low grade already shows as incomplete work
 * on the Performance tab, so coloring it here would count the same shortfall twice.
 *
 * Browser-safe and importing nothing, in the manner of `lib/competencies.ts`.
 */

/**
 * The two writing flags that mark a slip of attention rather than of thought: spelling and
 * grammar, and markdown that does not render. Counted beside Technical Writing as a rough signal,
 * because the rubric scores attention to detail as half of one writing band rather than on its
 * own. A count of assignments flagged, not a score.
 */
export const DETAIL_FLAGS = ["MECHANICAL", "MARKDOWN"] as const;

/** The canonical id of the skill the proofreading count is shown beside. */
export const WRITING_SKILL = "technical-writing";

/** One approved section, as the loader hands it over: what was scored, for whom, and when. */
export type SkillEvidence = {
  studentId: string;
  assignmentId: string;
  assignmentTitle: string;
  /** The assignment's course, which addresses the fellow's work on it. */
  courseId: string;
  /** The fellow's own submission row, which the record's history links to. */
  submissionId: string;
  /** The class deadline, which orders the record's history. */
  dueAt: Date;
  sectionType: string;
  /** The declared section's key when the round was graded; null on a round written before keys. */
  sectionKey: string | null;
  /** The declared section's label when the round was graded, such as "Question 1: is_even". */
  label: string | null;
  /** The instructor's score where they edited, otherwise the model's. */
  scoreEarned: number | null;
  scorePossible: number | null;
  /** The round's flags, which are what the run raised about the whole piece of work. */
  flags: string[];
  /** The skills and sub-skills the section was graded as evidence of; empty when it names none. */
  skillIds: string[];
  /** Whether the submission has been handed in again, or is being regraded, since this round. */
  regradePending: boolean;
};

export type SkillFigure = {
  earned: number;
  possible: number;
  /** How many sections contributed. */
  sections: number;
  /**
   * Of the assignments with a section counted toward this skill, how many raised a detail flag.
   * Kept on the Technical Writing figure and on its group's, and zero on every other.
   */
  flagged: number;
  flaggable: number;
};

/**
 * The taxonomy as the arithmetic reads it: groups, each holding its skills, each holding its
 * sub-skills. A sub-skill is a skill one level down, such as "Writing a guard clause" under
 * Python Programming.
 */
export type SkillTree = readonly {
  id: string;
  skills: readonly {
    id: string;
    canonicalId: string;
    subSkills: readonly { id: string; canonicalId: string }[];
  }[];
}[];

/**
 * One tagged section with no released score for a fellow: **missing** (past their own deadline
 * with nothing handed in), **waiting** (handed in, past the class deadline, with no approved round
 * yet), **early** (the same, before the class deadline), or **extended** (past the class deadline,
 * but inside the fellow's extension, with nothing handed in yet). It counts toward skills by the
 * same rule a graded section does, but it is never added to a figure's points.
 */
export type OutstandingSection = {
  studentId: string;
  state: "missing" | "waiting" | "early" | "extended";
  pointValue: number;
  skillIds: string[];
  /** The assignment the section belongs to, which the record's skill page lists by name. */
  assignmentId: string;
  assignmentTitle: string;
  courseId: string;
  /** The class deadline, which orders the record's list. */
  dueAt: Date;
  /** The fellow's own submission row, or null when they never took the work up. */
  submissionId: string | null;
};

/** How much missing, waiting and extended work stands behind one skill or group for one fellow. */
export type Outstanding = {
  /** Sections past the fellow's deadline with nothing handed in, and their points. */
  missing: number;
  missingPossible: number;
  /** Sections handed in with no released score yet, and their points. */
  waiting: number;
  waitingPossible: number;
  /** Sections past the class deadline but inside the fellow's extension, and their points. */
  extended: number;
  extendedPossible: number;
};

/** The figure a fellow with no evidence has: nothing earned over nothing, so the tab says so. */
export const EMPTY_FIGURE: SkillFigure = {
  earned: 0,
  possible: 0,
  sections: 0,
  flagged: 0,
  flaggable: 0,
};

/** Where each skill and sub-skill of a taxonomy sits: its parent skill, if any, and its group. */
function placesIn(groups: SkillTree): Map<string, { parentId: string | null; groupId: string }> {
  const places = new Map<string, { parentId: string | null; groupId: string }>();
  for (const group of groups) {
    for (const skill of group.skills) {
      places.set(skill.id, { parentId: null, groupId: group.id });
      for (const sub of skill.subSkills) {
        places.set(sub.id, { parentId: skill.id, groupId: group.id });
      }
    }
  }
  return places;
}

/**
 * What one piece of evidence counts toward: skills and sub-skills in one set, groups in another.
 *
 * A section counts its effective score toward every skill and sub-skill its tags name, toward the
 * parent of every sub-skill they name, and toward the group of each. Each of those receives the
 * section's whole score once, however many of the section's tags lead to it: a section tagged
 * with two sub-skills of Python Programming adds its score to Python Programming once, and to the
 * Implementation group once. A tag that is not in the taxonomy being read counts toward nothing,
 * and so does a section with no score.
 */
function countsToward(
  evidence: SkillEvidence,
  places: ReadonlyMap<string, { parentId: string | null; groupId: string }>,
): { skills: Set<string>; groups: Set<string> } {
  if (evidence.scoreEarned === null || evidence.scorePossible === null) {
    return { skills: new Set(), groups: new Set() };
  }
  return tagsToward(evidence.skillIds, places);
}

/** The skills, parent skills and groups a set of tags reaches, each once. See `countsToward`. */
function tagsToward(
  skillIds: readonly string[],
  places: ReadonlyMap<string, { parentId: string | null; groupId: string }>,
): { skills: Set<string>; groups: Set<string> } {
  const skills = new Set<string>();
  const groups = new Set<string>();
  for (const id of skillIds) {
    const place = places.get(id);
    if (!place) continue;
    skills.add(id);
    if (place.parentId !== null) skills.add(place.parentId);
    groups.add(place.groupId);
  }
  return { skills, groups };
}

function hasDetailFlag(evidence: SkillEvidence): boolean {
  return evidence.flags.some((flag) => (DETAIL_FLAGS as readonly string[]).includes(flag));
}

/** The Technical Writing skill of a taxonomy, with the group it sits in, or null without one. */
function writingSkillOf(groups: SkillTree): { id: string; groupId: string } | null {
  for (const group of groups) {
    for (const skill of group.skills) {
      for (const candidate of [skill, ...skill.subSkills]) {
        if (candidate.canonicalId === WRITING_SKILL) return { id: candidate.id, groupId: group.id };
      }
    }
  }
  return null;
}

function add(figure: SkillFigure, evidence: SkillEvidence): void {
  figure.earned = roundPoints(figure.earned + evidence.scoreEarned!);
  figure.possible = roundPoints(figure.possible + evidence.scorePossible!);
  figure.sections += 1;
}

/**
 * One fellow's figure for every skill and sub-skill, keyed by its id, and for every group, keyed
 * by the group's id. Every one gets an entry, so a column with nothing behind it reads as empty
 * rather than missing.
 *
 * A group's figure is counted from the sections themselves. Adding its skills' figures together
 * would count a section tagged with two of the group's skills twice.
 */
export function skillFigures(
  evidence: readonly SkillEvidence[],
  groups: SkillTree,
): { skills: Map<string, SkillFigure>; groups: Map<string, SkillFigure> } {
  const places = placesIn(groups);
  const bySkill = new Map<string, SkillFigure>(
    [...places.keys()].map((id) => [id, { ...EMPTY_FIGURE }]),
  );
  const byGroup = new Map<string, SkillFigure>(
    groups.map((group) => [group.id, { ...EMPTY_FIGURE }]),
  );

  /*
    Assignments flagged for proofreading, counted per assignment rather than per section: the
    flags belong to the round, so every section of a round carries them, and one piece of work is
    one thing to be flagged. Only assignments with a section counted toward Technical Writing are
    counted, since that is the figure the count sits beside.
  */
  const writing = writingSkillOf(groups);
  const flaggedBy = new Map<string, boolean>();

  for (const item of evidence) {
    const toward = countsToward(item, places);
    for (const id of toward.skills) add(bySkill.get(id)!, item);
    for (const id of toward.groups) add(byGroup.get(id)!, item);
    if (writing !== null && toward.skills.has(writing.id)) {
      flaggedBy.set(
        item.assignmentId,
        (flaggedBy.get(item.assignmentId) ?? false) || hasDetailFlag(item),
      );
    }
  }

  if (writing !== null) {
    const flaggable = flaggedBy.size;
    const flagged = [...flaggedBy.values()].filter(Boolean).length;
    for (const figure of [bySkill.get(writing.id)!, byGroup.get(writing.groupId)!]) {
      figure.flaggable = flaggable;
      figure.flagged = flagged;
    }
  }

  return { skills: bySkill, groups: byGroup };
}

/**
 * One fellow's missing and waiting work for every skill and group it reaches, by the roll-up a
 * graded section follows: a sub-skill's section reaches its parent skill and its group, once each.
 * Only skills and groups with something outstanding get an entry, since most have none.
 */
export function outstandingFigures(
  sections: readonly OutstandingSection[],
  groups: SkillTree,
): { skills: Map<string, Outstanding>; groups: Map<string, Outstanding> } {
  const places = placesIn(groups);
  const bySkill = new Map<string, Outstanding>();
  const byGroup = new Map<string, Outstanding>();

  const addTo = (map: Map<string, Outstanding>, id: string, section: OutstandingSection) => {
    const entry = map.get(id) ?? {
      missing: 0,
      missingPossible: 0,
      waiting: 0,
      waitingPossible: 0,
      extended: 0,
      extendedPossible: 0,
    };
    if (section.state === "missing") {
      entry.missing += 1;
      entry.missingPossible = roundPoints(entry.missingPossible + section.pointValue);
    } else if (section.state === "waiting") {
      entry.waiting += 1;
      entry.waitingPossible = roundPoints(entry.waitingPossible + section.pointValue);
    } else {
      entry.extended += 1;
      entry.extendedPossible = roundPoints(entry.extendedPossible + section.pointValue);
    }
    map.set(id, entry);
  };

  for (const section of sections) {
    // Not yet due from anybody else, so it would stretch the grid's scale; the record lists it.
    if (section.state === "early") continue;
    const toward = tagsToward(section.skillIds, places);
    for (const id of toward.skills) addTo(bySkill, id, section);
    for (const id of toward.groups) addTo(byGroup, id, section);
  }
  return { skills: bySkill, groups: byGroup };
}

/**
 * One graded submission on the record's history, under a skill or sub-skill it counted toward: the
 * submission's sections that count toward that skill, added together.
 */
export type SkillHistoryLine = {
  skillId: string;
  assignmentId: string;
  assignmentTitle: string;
  courseId: string;
  submissionId: string;
  dueAt: Date;
  earned: number;
  possible: number;
  /** How many of the submission's sections the line adds together. */
  sections: number;
  /** A section counted toward Technical Writing whose round raised a detail flag. */
  flagged: boolean;
  /** The submission was handed in again, or is being regraded, since the score shown. */
  regradePending: boolean;
};

/**
 * Every contributing submission, oldest due date first, for the reading of development over a term.
 *
 * **One line per submission under each skill**, with the points of its sections that count toward
 * that skill added together. A project whose ten checklist rows are each tagged with a sub-skill of
 * Python Programming is one line of 10/10 under Python Programming, rather than ten lines that each
 * read "CLI Project Repo 1/1" and look like the same assignment listed ten times.
 */
export function skillHistory(
  evidence: readonly SkillEvidence[],
  groups: SkillTree,
): SkillHistoryLine[] {
  const places = placesIn(groups);
  const writingId = writingSkillOf(groups)?.id ?? null;
  const bySubmission = new Map<string, SkillHistoryLine>();
  for (const item of evidence) {
    for (const skillId of countsToward(item, places).skills) {
      const key = `${skillId}|${item.submissionId}`;
      const line = bySubmission.get(key);
      const flagged = skillId === writingId && hasDetailFlag(item);
      if (line) {
        line.earned = roundPoints(line.earned + item.scoreEarned!);
        line.possible = roundPoints(line.possible + item.scorePossible!);
        line.sections += 1;
        line.flagged ||= flagged;
        line.regradePending ||= item.regradePending;
        continue;
      }
      bySubmission.set(key, {
        skillId,
        assignmentId: item.assignmentId,
        assignmentTitle: item.assignmentTitle,
        courseId: item.courseId,
        submissionId: item.submissionId,
        dueAt: item.dueAt,
        earned: roundPoints(item.scoreEarned!),
        possible: roundPoints(item.scorePossible!),
        sections: 1,
        flagged,
        regradePending: item.regradePending,
      });
    }
  }
  return [...bySubmission.values()].sort(
    (a, b) =>
      a.dueAt.getTime() - b.dueAt.getTime() || a.assignmentTitle.localeCompare(b.assignmentTitle),
  );
}

/**
 * One assignment under a skill or sub-skill it would count toward, with no released score yet:
 * missing, or handed in and waiting for a grade, before or after the class deadline. The points are those of its tagged sections that
 * count toward that skill, added together.
 */
export type SkillOutstandingLine = {
  skillId: string;
  state: "missing" | "waiting";
  assignmentId: string;
  assignmentTitle: string;
  courseId: string;
  submissionId: string | null;
  dueAt: Date;
  possible: number;
  /** How many of the assignment's sections the line adds together. */
  sections: number;
};

/**
 * Every missing and waiting assignment under each skill it would count toward, oldest due date
 * first, for the record's skill page to list beside the graded ones.
 *
 * **One line per assignment under each skill**, by the roll-up `outstandingFigures` follows, for
 * the reason `skillHistory` gives. **Extended work is left out**: it is inside the fellow's own
 * deadline, so it is neither late nor waiting on anybody.
 */
export function skillOutstanding(
  sections: readonly OutstandingSection[],
  groups: SkillTree,
): SkillOutstandingLine[] {
  const places = placesIn(groups);
  const byAssignment = new Map<string, SkillOutstandingLine>();
  for (const section of sections) {
    if (section.state === "extended") continue;
    const state = section.state === "missing" ? "missing" : "waiting";
    for (const skillId of tagsToward(section.skillIds, places).skills) {
      const key = `${skillId}|${section.assignmentId}`;
      const line = byAssignment.get(key);
      if (line) {
        line.possible = roundPoints(line.possible + section.pointValue);
        line.sections += 1;
        continue;
      }
      byAssignment.set(key, {
        skillId,
        state,
        assignmentId: section.assignmentId,
        assignmentTitle: section.assignmentTitle,
        courseId: section.courseId,
        submissionId: section.submissionId,
        dueAt: section.dueAt,
        possible: roundPoints(section.pointValue),
        sections: 1,
      });
    }
  }
  return [...byAssignment.values()].sort(
    (a, b) =>
      a.dueAt.getTime() - b.dueAt.getTime() || a.assignmentTitle.localeCompare(b.assignmentTitle),
  );
}

/** A fellow's missing assignments toward one skill, and the points they carry. */
export type MissingWork = { count: number; points: number };

/**
 * The missing assignments under each skill and sub-skill, counted from the outstanding lines, for
 * the record to print beside each figure. Only skills with some missing work get an entry.
 */
export function missingBySkill(lines: readonly SkillOutstandingLine[]): Map<string, MissingWork> {
  const bySkill = new Map<string, MissingWork>();
  for (const line of lines) {
    if (line.state !== "missing") continue;
    const entry = bySkill.get(line.skillId) ?? { count: 0, points: 0 };
    entry.count += 1;
    entry.points = roundPoints(entry.points + line.possible);
    bySkill.set(line.skillId, entry);
  }
  return bySkill;
}

/**
 * The missing assignments under each group, and their points, counted from the sections: a group
 * cannot add up its skills' lines, because an assignment, or one section, tagged with two of the
 * group's skills would be counted twice. Each assignment counts once and each section's points
 * once, by the roll-up every group figure follows. Only groups with missing work get an entry.
 */
export function missingByGroup(
  sections: readonly OutstandingSection[],
  groups: SkillTree,
): Map<string, MissingWork> {
  const places = placesIn(groups);
  const assignments = new Map<string, Set<string>>();
  const byGroup = new Map<string, MissingWork>();
  for (const section of sections) {
    if (section.state !== "missing") continue;
    for (const groupId of tagsToward(section.skillIds, places).groups) {
      const seen = assignments.get(groupId) ?? new Set<string>();
      seen.add(section.assignmentId);
      assignments.set(groupId, seen);
      const entry = byGroup.get(groupId) ?? { count: 0, points: 0 };
      entry.count = seen.size;
      entry.points = roundPoints(entry.points + section.pointValue);
      byGroup.set(groupId, entry);
    }
  }
  return byGroup;
}

/** An assignment as the loader read it, with the sections it declares now. */
export type SkillAssignment = {
  id: string;
  title: string;
  courseId: string;
  dueAt: Date;
  sections: { key: string; label: string; pointValue: number; skillIds: string[] }[];
};

/** One section column of a skill's breakdown. */
export type BreakdownSection = {
  key: string;
  label: string;
  possible: number;
  /** The sub-skills of the skill the section is tagged with, for the heading's tag line. */
  subSkillIds: string[];
};

/**
 * One fellow's work on one assignment of a breakdown. `graded` carries a score per section key,
 * null where the round left a section unscored; the other states are the assignment's, from the
 * same reads as the record's skill page.
 */
export type BreakdownCell = {
  state: "graded" | "missing" | "waiting" | "extended";
  submissionId: string | null;
  scores: Record<string, number | null>;
};

/**
 * Every assignment with a section that counts toward one skill, and each fellow's work on each.
 *
 * **The columns.** A section counts when the assignment tags it with the skill now, or when a
 * graded round tagged it so: the declaration gives a column to work nobody has been graded in
 * yet, and the round keeps a re-tagged section's old scores visible, which is also what the
 * skill's figure counts. A skill's own page counts its sub-skills' sections too, by the roll-up
 * every figure follows. An assignment with nothing graded, missing, pending or extended for anyone
 * on the roster is left out, since its column would be dashes. Oldest due date first.
 *
 * **The cells.** A graded submission's scores by section key; otherwise the assignment's state
 * for that fellow. Work handed in before the deadline reads as waiting, as it does on the record.
 */
export function skillBreakdown(
  skillId: string,
  groups: SkillTree,
  assignments: readonly SkillAssignment[],
  evidence: readonly SkillEvidence[],
  outstanding: readonly OutstandingSection[],
  /** Words for a section type, for a section graded before rounds stored a label. */
  labelOf: (sectionType: string) => string = (sectionType) => sectionType,
): {
  assignments: (Omit<SkillAssignment, "sections"> & { sections: BreakdownSection[] })[];
  /** By student id, then assignment id. An absent entry is work with nothing to show yet. */
  cells: Record<string, Record<string, BreakdownCell>>;
} {
  const places = placesIn(groups);
  const reaches = (skillIds: readonly string[]) => tagsToward(skillIds, places).skills.has(skillId);
  const subSkillIds = new Set(
    groups
      .flatMap((group) =>
        group.skills.filter((skill) => skill.id === skillId).flatMap((skill) => skill.subSkills),
      )
      .map((sub) => sub.id),
  );
  const subSkillsOf = (skillIds: readonly string[]) => skillIds.filter((id) => subSkillIds.has(id));
  const declaredOf = new Map(assignments.map((assignment) => [assignment.id, assignment.sections]));
  const counted = evidence.filter((item) => reaches(item.skillIds));

  /*
    Each graded section's column key. A round written before sections had keys is matched to a
    declared section by what it held instead — the declared label for a hand-graded section, the
    type for a generated one — taking each declared section once per round, so two sections of
    one type do not land on one key. What matches nothing gets a key of its own, numbered where a
    round holds the same type twice, so one question is never drawn twice and none is lost.
  */
  const keyByItem = new Map<SkillEvidence, string>();
  const usedByRound = new Map<string, Set<string>>();
  for (const item of counted) {
    const round = `${item.studentId}|${item.assignmentId}`;
    const used = usedByRound.get(round) ?? new Set<string>();
    usedByRound.set(round, used);
    let key =
      item.sectionKey ??
      declaredOf
        .get(item.assignmentId)
        ?.find(
          (section) =>
            !used.has(section.key) &&
            (section.label === item.label ||
              section.label === item.sectionType ||
              section.key === item.sectionType),
        )?.key ??
      null;
    if (key === null) {
      key = `type:${item.sectionType}`;
      for (let n = 2; used.has(key); n += 1) key = `type:${item.sectionType}:${n}`;
    }
    used.add(key);
    keyByItem.set(item, key);
  }

  const cells: Record<string, Record<string, BreakdownCell>> = {};
  const cellFor = (studentId: string, assignmentId: string, cell: BreakdownCell) => {
    cells[studentId] ??= {};
    cells[studentId][assignmentId] ??= cell;
    return cells[studentId][assignmentId];
  };

  for (const item of counted) {
    const cell = cellFor(item.studentId, item.assignmentId, {
      state: "graded",
      submissionId: item.submissionId,
      scores: {},
    });
    cell.scores[keyByItem.get(item)!] = item.scoreEarned;
  }
  for (const section of outstanding) {
    if (!reaches(section.skillIds)) continue;
    cellFor(section.studentId, section.assignmentId, {
      state:
        section.state === "missing"
          ? "missing"
          : section.state === "extended"
            ? "extended"
            : "waiting",
      submissionId: section.submissionId,
      scores: {},
    });
  }

  const shown = [...assignments]
    .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.title.localeCompare(b.title))
    .flatMap((assignment) => {
      const sections: BreakdownSection[] = assignment.sections
        .filter((section) => reaches(section.skillIds))
        .map((section) => ({
          key: section.key,
          label: section.label,
          possible: section.pointValue,
          subSkillIds: subSkillsOf(section.skillIds),
        }));
      // A section a round was graded under that the assignment no longer tags or declares.
      for (const item of counted) {
        if (item.assignmentId !== assignment.id) continue;
        const key = keyByItem.get(item)!;
        if (sections.some((section) => section.key === key)) continue;
        sections.push({
          key,
          label: item.label ?? labelOf(item.sectionType),
          possible: item.scorePossible ?? 0,
          subSkillIds: subSkillsOf(item.skillIds),
        });
      }
      const anyCell = Object.values(cells).some((byAssignment) => assignment.id in byAssignment);
      if (sections.length === 0 || !anyCell) return [];
      return [{ ...assignment, sections }];
    });

  return { assignments: shown, cells };
}

/**
 * Fewer sections than this behind a fellow's figure and the figure is not compared with the
 * class, nor counted in the class's median and spread. One 3-point question scored 2 reads as 67%,
 * so a figure resting on one or two sections swings with a single answer, and a fellow who joined
 * late would be colored for it.
 */
export const COMPARED_SECTIONS = 3;

/**
 * The share of the points due behind a cell that must be readable before the cell is compared
 * with the class: graded rather than missing in the share view, released rather than waiting for
 * grading in the points view. Three quarters, the default completion threshold, so a cell is gray
 * once a quarter of its work cannot be read.
 */
const READABLE_SHARE = 0.75;

/**
 * `share` reads how well a fellow did on the work that was graded, and is labelled **Percent**;
 * `points` reads how much of the skill they have shown, so missing work counts as nothing earned.
 */
export type SkillView = "share" | "points";

/** One cell as the chosen view reads it. */
export type Reading = {
  /** The figure drawn and compared: a share, or points earned. Null draws a dash. */
  value: number | null;
  /** Why the figure is left out of the comparison and drawn gray, or null when it is compared. */
  excluded: string | null;
};

/** The points a fellow has due behind a cell: graded, missing, waiting and extended together. */
export function duePoints(
  figure: SkillFigure | undefined,
  outstanding: Outstanding | undefined,
): number {
  return (
    (figure?.possible ?? 0) +
    (outstanding?.missingPossible ?? 0) +
    (outstanding?.waitingPossible ?? 0) +
    (outstanding?.extendedPossible ?? 0)
  );
}

/** Whether a part of a whole reaches a quarter of it, the share that cannot be read. */
function quarterOrMore(part: number, whole: number): boolean {
  return part >= (1 - READABLE_SHARE) * whole - 1e-9;
}

/** What a cell draws in each view, and whether it is compared with the class. */
export function readingOf(
  view: SkillView,
  figure: SkillFigure | undefined,
  outstanding: Outstanding | undefined,
): Reading {
  if (view === "share") {
    const share = figure === undefined || figure.sections === 0 ? null : skillShare(figure);
    if (figure === undefined || share === null) return { value: null, excluded: "" };
    const missing = outstanding?.missingPossible ?? 0;
    if (figure.sections < COMPARED_SECTIONS) {
      return {
        value: share,
        excluded: `Fewer than ${COMPARED_SECTIONS} sections graded, too few to compare with the class.`,
      };
    }
    if (missing > 0 && quarterOrMore(missing, figure.possible + missing)) {
      return {
        value: share,
        excluded:
          "A quarter or more of the points due here are missing, so the percentage rests on too little of the work to compare with the class.",
      };
    }
    return { value: share, excluded: null };
  }

  const due = duePoints(figure, outstanding);
  if (due === 0) return { value: null, excluded: "" };
  const earned = figure?.earned ?? 0;
  const sectionsDue =
    (figure?.sections ?? 0) +
    (outstanding?.missing ?? 0) +
    (outstanding?.waiting ?? 0) +
    (outstanding?.extended ?? 0);
  // The share view's reason, so the two views never disagree about a thin column.
  if (sectionsDue < COMPARED_SECTIONS) {
    return {
      value: earned,
      excluded: `Fewer than ${COMPARED_SECTIONS} sections due, too few to compare with the class.`,
    };
  }
  const unread = (outstanding?.waitingPossible ?? 0) + (outstanding?.extendedPossible ?? 0);
  if (unread > 0 && quarterOrMore(unread, due)) {
    return {
      value: earned,
      excluded:
        "A quarter or more of the points due here are waiting for grading or under an extension, so this is not compared with the class until they have a score.",
    };
  }
  return { value: earned, excluded: null };
}

/** Earned over possible, or null with nothing behind it. */
export function skillShare(figure: SkillFigure): number | null {
  return figure.possible > 0 ? figure.earned / figure.possible : null;
}

/** Rounded to two decimal places, so half points added in floating point do not print as 17.4999. */
function roundPoints(points: number): number {
  return Math.round(points * 100) / 100;
}
