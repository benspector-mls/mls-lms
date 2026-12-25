"use client";

import { ChevronRight, Info } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import {
  ClassStandingBar,
  StandingKey,
  type FigureStanding,
} from "@/components/instructor/program-skills";
import { SkillFigureCell, SkillRuleNote } from "@/components/instructor/skill-figure";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { programStudentSkillHref } from "@/lib/links";
import { missingBySkill, WRITING_SKILL, type MissingWork, type SkillFigure } from "@/lib/skills";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

type Skills = RouterOutputs["programs"]["studentSkills"];

/**
 * The Skills tab of one fellow's record: one card per group of the taxonomy, closed to the
 * group's figure and opening to a row per skill, with each skill's sub-skills listed beneath it.
 *
 * **Figures here, assignments on the skill's own page.** The tab is read to find where a fellow
 * stands across the whole taxonomy, and a list of assignments under every skill pushed the next
 * skill a screen away. Each skill and sub-skill name opens its page on the record, which lists the
 * graded, missing and pending assignments behind the figure. A skill with nothing behind it reads
 * as a dash, so the taxonomy is read whole and what has not been assessed yet is as visible as
 * what has.
 *
 * **Each figure has a bar against the class**, as the Fellows Skills grid draws it in its Percent
 * view, against the program's whole roster: the class median, one spread either side, and the
 * fellow's figure colored by where it sits. The bar sits at the end of the row, so every row's bar
 * starts at the same place whatever the width of the figure before it. Beneath a skill's figure,
 * the assignments past the fellow's deadline with nothing handed in, and their points: a
 * percentage counts only graded work, so a fellow who skipped half of a skill's work and scored
 * well on the rest reads as strong without that line. A group counts each missing assignment
 * once, however many of its skills the assignment is tagged with.
 *
 * **Sub-skills are listed, not folded away.** Python Programming adds together every topic inside
 * it, so its figure alone cannot say which topic is the weak one; listing the sub-skills under it
 * shows that without a press. A skill's definition is behind an information icon beside its name,
 * and every definition is in full on its skill's own page, so each row stays one line tall.
 *
 * **The group's heading and the current skill's heading stay on screen.** Python Programming's
 * sub-skills alone run past one screen, and without the two headings a reader in the middle of
 * them cannot tell which skill the lines belong to.
 *
 * A client component, because which groups are open is held here. A native `<details>` element
 * would need no state, but a heading inside one does not stick to the page in the browser.
 */
export function StudentSkills({
  skills,
  programId,
  studentId,
}: {
  skills: Skills;
  programId: string;
  studentId: string;
}) {
  const figures = new Map(Object.entries(skills.figures) as [string, SkillFigure][]);
  const byGroup = new Map(Object.entries(skills.groupFigures) as [string, SkillFigure][]);
  const standings = new Map(Object.entries(skills.standings));
  const groupStandings = new Map(Object.entries(skills.groupStandings));
  const missing = missingBySkill(skills.outstanding);
  const groupMissing = new Map(Object.entries(skills.groupMissing));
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
        <StandingKey view="share" />
      </div>

      {total === 0 ? (
        <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
          This program&apos;s discipline has no skills taxonomy yet.
        </p>
      ) : (
        skills.groups.map((group) => {
          const groupFigure = byGroup.get(group.id);
          const holdsWriting = group.skills.some((skill) => skill.canonicalId === WRITING_SKILL);
          const missingInGroup = groupMissing.get(group.id);
          // The figure, its sections, and the proofreading and missing lines when they show.
          const figureLines =
            2 +
            (holdsWriting && groupFigure !== undefined && groupFigure.flaggable > 0 ? 1 : 0) +
            (missingInGroup !== undefined ? 1 : 0);
          return (
            /*
            A group starts closed, with its figure on the heading, and opens to its skills on a
            press. A taxonomy has fifty skills, and a record that listed every definition and
            every sub-skill at once put the one group a reader came for below a screen of
            others. `overflow-clip` keeps the rounded corners and, unlike `overflow-hidden`,
            makes no scrolling box, so the headings inside can stick to the page.
          */
            <div
              key={group.id}
              className="flex flex-col divide-y divide-border overflow-clip rounded-lg border border-border"
              style={
                { "--group-head": figureLines > 3 ? "4.5rem" : "3.5rem" } as React.CSSProperties
              }
            >
              {/*
              Stuck under the page's header while the group is being read, with the current
              skill's heading stuck beneath it, so a reader far down Python Programming's
              sub-skills still sees "Implementation" and "Python Programming". The summary has a
              fixed height because the skill heading's offset is that height: a summary that
              wrapped to a second line would cover the heading beneath it. `--group-head` is that
              height, set on the card from how many lines the group's figure prints: three fit in
              3.5rem, and the group holding Technical Writing, with its proofreading line and a
              missing line, needs four. `--outline-sticky-top` is the bottom of the shell's header
              — see `OutlinedPage`.
            */}
              <div className="sticky top-(--outline-sticky-top) z-2 flex h-(--group-head) items-center justify-between gap-3 bg-muted px-3">
                <h3 className="flex h-full min-w-0 flex-1 text-[15px] font-semibold">
                  <button
                    type="button"
                    onClick={() => toggle(group.id)}
                    aria-expanded={open.has(group.id)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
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
                      · {group.skills.length === 1 ? "1 skill" : `${group.skills.length} skills`}
                    </span>
                  </button>
                </h3>
                {/*
                `RowFigure` does not shrink, which keeps the proofreading and missing lines from
                wrapping onto a further line on a narrow card: that would make the heading taller
                than `--group-head`, the offset the skill heading below is stuck at, and cover it.
              */}
                <RowFigure
                  figure={groupFigure}
                  detailFlags={holdsWriting}
                  standing={groupStandings.get(group.id)}
                  missing={missingInGroup}
                />
              </div>
              {open.has(group.id) &&
                group.skills.map((skill) => (
                  <div key={skill.id} className="flex flex-col gap-1 px-3 pb-3">
                    {/*
                    The skill's name and figure stick beneath the group's heading until the next
                    skill's heading pushes them away. The definition is behind the information
                    icon, and in full on the skill's own page, so each skill takes one row. The
                    negative margin lets the opaque background reach the card's
                    edges, so rows passing behind are covered.
                  */}
                    <div className="sticky top-[calc(var(--outline-sticky-top)+var(--group-head))] z-1 -mx-3 flex items-center justify-between gap-3 bg-background px-3 pt-2.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Link
                          href={programStudentSkillHref(programId, studentId, skill.id)}
                          className="min-w-0 truncate text-sm font-medium hover:underline"
                        >
                          {skill.name}
                        </Link>
                        {skill.definition !== "" && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  aria-label={`Definition of ${skill.name}`}
                                  className="inline-flex shrink-0 items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                                />
                              }
                            >
                              <Info className="size-3.5" />
                            </TooltipTrigger>
                            <TooltipContent className="max-w-sm text-left">
                              {skill.definition}
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                      <RowFigure
                        figure={figures.get(skill.id)}
                        detailFlags={skill.canonicalId === WRITING_SKILL}
                        standing={standings.get(skill.id)}
                        missing={missing.get(skill.id)}
                      />
                    </div>
                    {skill.subSkills.length > 0 && (
                      <div className="mt-2 flex flex-col gap-1.5">
                        <span className="text-xs text-muted-foreground">
                          Sub-skills · {skill.subSkills.length}
                        </span>
                        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                          {skill.subSkills.map((sub) => (
                            <li
                              key={sub.id}
                              className="flex items-center justify-between gap-3 px-3 py-1.5"
                            >
                              <Link
                                href={programStudentSkillHref(programId, studentId, sub.id)}
                                className="min-w-0 text-sm hover:underline"
                              >
                                {sub.name}
                              </Link>
                              <RowFigure
                                figure={figures.get(sub.id)}
                                detailFlags={sub.canonicalId === WRITING_SKILL}
                                standing={standings.get(sub.id)}
                                missing={missing.get(sub.id)}
                              />
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ))}
            </div>
          );
        })
      )}
    </section>
  );
}

/**
 * The end of one row: the figure, the fellow's missing work toward it when they have any, and the
 * bar against the class. Exported for the skill's own page, which lists its sub-skills the same
 * way.
 */
export function RowFigure({
  figure,
  detailFlags,
  standing,
  missing,
}: {
  figure: SkillFigure | undefined;
  detailFlags: boolean;
  standing: FigureStanding | undefined;
  missing?: MissingWork;
}) {
  return (
    <div className="flex shrink-0 items-center gap-3">
      <div className="flex flex-col items-end text-right">
        <SkillFigureCell
          figure={figure}
          detailFlags={detailFlags}
          className="items-end text-right"
        />
        {missing !== undefined && (
          <span className="text-xs font-medium">
            {missing.count} missing · {missing.points} points
          </span>
        )}
      </div>
      <ClassStandingBar standing={standing} className="w-20 sm:w-32" />
    </div>
  );
}
