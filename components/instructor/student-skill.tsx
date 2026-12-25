import Link from "next/link";

import { ClassStandingBar } from "@/components/instructor/program-skills";
import { RowFigure } from "@/components/instructor/student-skills";
import { programStudentHref, programStudentSkillHref, studentHref } from "@/lib/links";
import { formatSchoolDay, schoolDayOf } from "@/lib/school-time";
import { missingBySkill, skillShare, WRITING_SKILL, type SkillFigure } from "@/lib/skills";
import { formatPercent } from "@/lib/status";
import type { RouterOutputs } from "@/trpc/types";

type Skills = RouterOutputs["programs"]["studentSkills"];
type Group = Skills["groups"][number];
type TopSkill = Group["skills"][number];
type AnySkill = TopSkill | TopSkill["subSkills"][number];

/** Where one skill or sub-skill sits in the taxonomy: its group, and its parent for a sub-skill. */
export type SkillPlace = { group: Group; parent: TopSkill | null; skill: AnySkill };

/** The skill or sub-skill with this id, with where it sits, or null when the taxonomy has none. */
export function findSkill(groups: Skills["groups"], skillId: string): SkillPlace | null {
  for (const group of groups) {
    for (const skill of group.skills) {
      if (skill.id === skillId) return { group, parent: null, skill };
      const sub = skill.subSkills.find((candidate) => candidate.id === skillId);
      if (sub) return { group, parent: skill, skill: sub };
    }
  }
  return null;
}

/** One row of the Assignments list: a graded submission, or work missing or waiting for a grade. */
type Row =
  | { kind: "graded"; line: Skills["history"][number] }
  | { kind: "outstanding"; line: Skills["outstanding"][number] };

/**
 * One skill or sub-skill on a fellow's record: its figures, every assignment behind them, and,
 * for a skill that holds any, its sub-skills.
 *
 * **Four figures, each answering its own question.** Points is the grade; Percentage is the same
 * grade as a share, which is what lets two skills with different maximums be compared; Graded
 * sections is how much the figure rests on; Missing assignments is the work past the fellow's own
 * deadline with nothing handed in, and the points it carries. Without that last one, a fellow who
 * skipped half the work and scored well on the rest reads as strong, because missing work never
 * enters the points.
 *
 * **Beneath the figures, where the fellow sits in the class**: the Percentage on a bar against the
 * program's whole roster, as the Fellows Skills grid draws it, with the class's median, its typical
 * range and the fellow's distance from it written out, because a page about one skill has room to
 * say what the grid leaves to hover text.
 *
 * **The Assignments list puts graded, missing and pending work in one date order**, oldest due
 * date first, so a reader sees development and the gaps in it on one line of time. A pending
 * assignment is handed in and waiting for an approved grade, so it is not something the fellow
 * owes. A graded line whose work was handed in again since keeps its last released score and says
 * a grade is pending, because that score is still what the figure counts. Work inside a fellow's
 * extension with nothing handed in is left out: it is neither late nor waiting on anybody.
 *
 * A server component: nothing here is chosen on the page.
 */
export function StudentSkill({
  skills,
  place,
  programId,
  studentId,
}: {
  skills: Skills;
  place: SkillPlace;
  programId: string;
  studentId: string;
}) {
  const { group, parent, skill } = place;
  const figure = (skills.figures as Record<string, SkillFigure | undefined>)[skill.id];
  const graded = skills.history.filter((line) => line.skillId === skill.id);
  const outstanding = skills.outstanding.filter((line) => line.skillId === skill.id);
  const missing = outstanding.filter((line) => line.state === "missing");
  const missingPoints =
    Math.round(missing.reduce((sum, line) => sum + line.possible, 0) * 100) / 100;
  const isWriting = skill.canonicalId === WRITING_SKILL;
  const subSkills = parent === null && "subSkills" in skill ? skill.subSkills : [];
  const missingBySub = missingBySkill(skills.outstanding);

  const rows: Row[] = [
    ...graded.map((line) => ({ kind: "graded" as const, line })),
    ...outstanding.map((line) => ({ kind: "outstanding" as const, line })),
  ].sort(
    (a, b) =>
      a.line.dueAt.getTime() - b.line.dueAt.getTime() ||
      a.line.assignmentTitle.localeCompare(b.line.assignmentTitle),
  );

  const assessed = figure !== undefined && figure.sections > 0;

  return (
    <>
      <section id="skill" className="flex scroll-mt-(--outline-offset) flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <nav aria-label="Where this skill sits" className="text-xs text-muted-foreground">
            <Link
              href={programStudentHref(programId, studentId, "skills")}
              className="hover:underline"
            >
              Skills
            </Link>
            <span aria-hidden="true"> › </span>
            {group.name}
            {parent !== null && (
              <>
                <span aria-hidden="true"> › </span>
                <Link
                  href={programStudentSkillHref(programId, studentId, parent.id)}
                  className="hover:underline"
                >
                  {parent.name}
                </Link>
              </>
            )}
          </nav>
          <h2 className="text-xl font-semibold">{skill.name}</h2>
          {skill.definition !== "" && (
            <p className="text-sm text-muted-foreground">{skill.definition}</p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure label="Points" value={assessed ? `${figure.earned}/${figure.possible}` : "—"} />
          <Figure label="Percentage" value={assessed ? formatPercent(skillShare(figure)) : "—"} />
          <Figure
            label="Graded sections"
            value={assessed ? String(figure.sections) : "0"}
            details={[
              graded.length === 1 ? "in 1 assignment" : `in ${graded.length} assignments`,
              isWriting && assessed && figure.flaggable > 0
                ? `proofreading flagged ${figure.flagged} of ${figure.flaggable}`
                : null,
            ]}
          />
          <Figure
            label="Missing assignments"
            value={String(missing.length)}
            details={[missing.length > 0 ? `${missingPoints} points` : null]}
          />
        </div>

        <div className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3">
          <span className="text-xs text-muted-foreground">Class standing</span>
          <ClassStandingBar standing={skills.standings[skill.id]} written className="max-w-xl" />
        </div>
      </section>

      <section id="assignments" className="flex scroll-mt-(--outline-offset) flex-col gap-3">
        <h2 className="text-lg font-semibold">Assignments · {rows.length}</h2>
        {rows.length === 0 ? (
          <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
            No assignment tagged with this skill has been graded, handed in or missed yet.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-md border border-border">
            {rows.map((row) => (
              <AssignmentRow
                key={`${row.kind}-${row.line.assignmentId}`}
                row={row}
                studentId={studentId}
              />
            ))}
          </ul>
        )}
      </section>

      {subSkills.length > 0 && (
        <section id="sub-skills" className="flex scroll-mt-(--outline-offset) flex-col gap-3">
          <h2 className="text-lg font-semibold">Sub-skills · {subSkills.length}</h2>
          <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
            {subSkills.map((sub) => (
              <li key={sub.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
                <Link
                  href={programStudentSkillHref(programId, studentId, sub.id)}
                  className="min-w-0 text-sm hover:underline"
                >
                  {sub.name}
                </Link>
                <RowFigure
                  figure={(skills.figures as Record<string, SkillFigure | undefined>)[sub.id]}
                  detailFlags={sub.canonicalId === WRITING_SKILL}
                  standing={skills.standings[sub.id]}
                  missing={missingBySub.get(sub.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** One of the four figures above the list: what it measures, the figure, and what qualifies it. */
function Figure({
  label,
  value,
  details = [],
}: {
  label: string;
  value: string;
  details?: (string | null)[];
}) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border px-4 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      {details.map(
        (detail) =>
          detail !== null && (
            <span key={detail} className="text-xs text-muted-foreground">
              {detail}
            </span>
          ),
      )}
    </div>
  );
}

/**
 * One assignment in the list. A graded line opens the fellow's work with the feedback showing,
 * which is the report its score was read from; a pending line opens the work that was handed in;
 * a missing line opens the fellow's work in that course, since there is no submission to select.
 */
function AssignmentRow({ row, studentId }: { row: Row; studentId: string }) {
  const { line } = row;
  const href =
    row.kind === "graded"
      ? studentHref(line.courseId, studentId, row.line.submissionId, "report")
      : studentHref(line.courseId, studentId, row.line.submissionId ?? undefined);

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm">
      <Link href={href} className="min-w-0 flex-1 truncate hover:underline">
        {line.assignmentTitle}
      </Link>
      {row.kind === "graded" ? (
        <>
          {row.line.flagged && (
            <span className="shrink-0 text-xs text-muted-foreground">proofreading flagged</span>
          )}
          <span className="shrink-0 tabular-nums">
            {row.line.earned}/{row.line.possible}
          </span>
          {row.line.regradePending && <span className="shrink-0 font-medium">Grade pending</span>}
        </>
      ) : (
        <span className="shrink-0">
          <span className="font-medium">
            {row.line.state === "missing" ? "Missing" : "Grade pending"}
          </span>
          <span className="text-muted-foreground"> · {row.line.possible} points</span>
        </span>
      )}
      {line.sections > 1 && (
        <span className="shrink-0 text-xs text-muted-foreground">{line.sections} sections</span>
      )}
      <span className="shrink-0 text-xs text-muted-foreground">
        due {formatSchoolDay(schoolDayOf(line.dueAt))}
      </span>
    </li>
  );
}
