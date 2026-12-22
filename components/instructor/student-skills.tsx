"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { SkillFigureCell, SkillRuleNote } from "@/components/instructor/skill-figure";
import { studentHref } from "@/lib/links";
import { formatSchoolDay, schoolDayOf } from "@/lib/school-time";
import { WRITING_SKILL, type SkillFigure } from "@/lib/skills";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

type Skills = RouterOutputs["programs"]["studentSkills"];

/**
 * The Skills tab of one fellow's record: one card per group of the taxonomy, closed to the
 * group's figure and opening to a row per skill, with under each skill every contributing
 * section, oldest first.
 *
 * **The history is the point.** A figure says where the fellow stands; the list beneath says how
 * they got there — a run of 2/3s on a skill that became 3/3s in October is development, and a
 * single share cannot show it. Each line is one section of one approved round: the assignment,
 * what it scored toward this skill, and when it was due, linking to the fellow's work with the
 * feedback showing. A skill with nothing behind it reads as a dash, so the taxonomy is read whole
 * and what has not been assessed yet is as visible as what has. A section counted toward
 * Technical Writing whose round raised a proofreading or rendering flag says so on its line.
 *
 * **A skill that holds sub-skills opens to them.** Python Programming adds together every topic
 * inside it, so its figure alone cannot say which topic is the weak one. Beneath the skill's own
 * list, a closed row opens to one line per sub-skill with its figure and the sections tagged
 * with that sub-skill.
 *
 * **The group's heading and the current skill's heading stay on screen.** Python Programming
 * alone can run to several screens of sections and sub-skills, and without the two headings a
 * reader in the middle of it cannot tell which skill the lines belong to.
 *
 * A client component, because which groups are open is held here. A native `<details>` element
 * would need no state, but a heading inside one does not stick to the page in the browser.
 */
export function StudentSkills({ skills, studentId }: { skills: Skills; studentId: string }) {
  const lines = new Map<string, Skills["history"]>();
  for (const line of skills.history) {
    lines.set(line.skillId, [...(lines.get(line.skillId) ?? []), line]);
  }
  const figures = new Map(Object.entries(skills.figures) as [string, SkillFigure][]);
  const byGroup = new Map(Object.entries(skills.groupFigures) as [string, SkillFigure][]);
  const total = skills.groups.reduce((sum, group) => sum + group.skills.length, 0);
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set());
  const toggle = (groupId: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });

  return (
    <section id="skills" className="flex scroll-mt-(--outline-offset) flex-col gap-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-lg font-semibold">Skills · {total}</h2>
        <SkillRuleNote />
      </div>

      {total === 0 ? (
        <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
          This program&apos;s discipline has no skills taxonomy yet.
        </p>
      ) : (
        skills.groups.map((group) => (
          /*
            A group starts closed, with its figure on the heading, and opens to its skills on a
            press. A taxonomy has fifty skills, and a record that listed every definition and
            every history line at once put the one group a reader came for below a screen of
            others. `overflow-clip` keeps the rounded corners and, unlike `overflow-hidden`,
            makes no scrolling box, so the headings inside can stick to the page.
          */
          <div
            key={group.id}
            className="flex flex-col divide-y divide-border overflow-clip rounded-lg border border-border"
          >
            {/*
              Stuck under the page's header while the group is being read, with the current
              skill's heading stuck beneath it, so a reader far down Python Programming's
              history still sees "Implementation" and "Python Programming". The summary has a
              fixed height because the skill heading's offset is that height: a summary that
              wrapped to a second line would cover the heading beneath it. `--outline-sticky-top`
              is the bottom of the shell's header — see `OutlinedPage`.
            */}
            <div className="sticky top-(--outline-sticky-top) z-2 flex h-[4.5rem] items-center justify-between gap-3 bg-muted px-3">
              <h3 className="flex h-full min-w-0 flex-1 text-sm font-semibold">
                <button
                  type="button"
                  onClick={() => toggle(group.id)}
                  aria-expanded={open.has(group.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                >
                  <ChevronRight
                    className={cn(
                      "size-4 shrink-0 text-muted-foreground transition-transform",
                      open.has(group.id) && "rotate-90",
                    )}
                    aria-hidden
                  />
                  <span className="truncate">{group.name}</span>
                  <span className="shrink-0 font-normal text-muted-foreground">
                    · {group.skills.length}
                  </span>
                </button>
              </h3>
              <SkillFigureCell
                figure={byGroup.get(group.id)}
                detailFlags={group.skills.some((skill) => skill.canonicalId === WRITING_SKILL)}
                className="items-end text-right"
              />
            </div>
            {open.has(group.id) &&
              group.skills.map((skill) => {
                const own = lines.get(skill.id) ?? [];
                return (
                  <div key={skill.id} className="flex flex-col gap-2 px-3 py-2">
                    {/*
                    The skill's name and figure stick beneath the group's heading until the next
                    skill's heading pushes them away. The definition stays in the page: a
                    definition of three lines stuck to the screen would cover the history it
                    describes. The negative margin lets the opaque background reach the card's
                    edges, so rows passing behind are covered.
                  */}
                    <div className="sticky top-[calc(var(--outline-sticky-top)+4.5rem)] z-1 -mx-3 -mt-2 flex items-center justify-between gap-3 border-b border-border bg-background px-3 py-2">
                      <span className="min-w-0 truncate text-sm font-medium">{skill.name}</span>
                      <div className="shrink-0">
                        <SkillFigureCell
                          figure={figures.get(skill.id)}
                          detailFlags={skill.canonicalId === WRITING_SKILL}
                          className="items-end text-right"
                        />
                      </div>
                    </div>
                    {skill.definition !== "" && (
                      <span className="text-xs text-muted-foreground">{skill.definition}</span>
                    )}
                    <HistoryList lines={own} studentId={studentId} />
                    {skill.subSkills.length > 0 && (
                      <details className="group/sub flex flex-col gap-2">
                        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
                          <ChevronRight
                            className="size-3.5 shrink-0 transition-transform group-open/sub:rotate-90"
                            aria-hidden
                          />
                          Sub-skills · {skill.subSkills.length}
                        </summary>
                        <div className="mt-2 flex flex-col divide-y divide-border rounded-md border border-border">
                          {skill.subSkills.map((sub) => (
                            <div key={sub.id} className="flex flex-col gap-2 px-3 py-2">
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex min-w-0 flex-1 flex-col">
                                  <span className="text-sm">{sub.name}</span>
                                  {sub.definition !== "" && (
                                    <span className="text-xs text-muted-foreground">
                                      {sub.definition}
                                    </span>
                                  )}
                                </div>
                                <div className="shrink-0">
                                  <SkillFigureCell
                                    figure={figures.get(sub.id)}
                                    detailFlags={sub.canonicalId === WRITING_SKILL}
                                    className="items-end text-right"
                                  />
                                </div>
                              </div>
                              <HistoryList lines={lines.get(sub.id) ?? []} studentId={studentId} />
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                );
              })}
          </div>
        ))
      )}
    </section>
  );
}

/** The submissions behind one figure, oldest due date first. Nothing is drawn for an empty list. */
function HistoryList({ lines, studentId }: { lines: Skills["history"]; studentId: string }) {
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-md border border-border">
      {lines.map((line, index) => (
        <li
          key={`${line.assignmentId}-${index}`}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm"
        >
          {/*
            Opens the fellow's work in that course with this submission selected and the
            feedback showing, which is the report the line's score was read from.
          */}
          <Link
            href={studentHref(line.courseId, studentId, line.submissionId, "report")}
            className="min-w-0 flex-1 truncate hover:underline"
          >
            {line.assignmentTitle}
          </Link>
          {line.flagged && (
            <span className="shrink-0 text-xs text-muted-foreground">proofreading flagged</span>
          )}
          <span className="shrink-0 tabular-nums">
            {line.earned}/{line.possible}
          </span>
          {line.sections > 1 && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {line.sections} sections
            </span>
          )}
          <span className="shrink-0 text-xs text-muted-foreground">
            due {formatSchoolDay(schoolDayOf(line.dueAt))}
          </span>
        </li>
      ))}
    </ul>
  );
}
