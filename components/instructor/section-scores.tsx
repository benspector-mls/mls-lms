"use client";

import Link from "next/link";
import { useRef } from "react";

import { CsvDownload, tableCsv } from "@/components/csv-download";
import { SummaryRows, type SummaryColumn } from "@/components/instructor/summary-rows";
import { slugifyCourse } from "@/lib/courses/course-slug";
import {
  stickyColumn,
  stickyColumnLines,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  hasAnyScore,
  highestAndLowest,
  scoredTotal,
  sectionAverages,
  type ScoredColumn,
} from "@/lib/grade/section-scores";
import { gradingQueueHref } from "@/lib/links";
import { displayNameOf } from "@/lib/people";
import { formatPercent } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

type Data = RouterOutputs["submissions"]["sectionScores"];

/**
 * One assignment's scores by section.
 *
 * **What the table is read for.** The gradebook gives each fellow one total, and a total cannot
 * say which question the class did worst on. Here each section is a column, the first row is the
 * average of each column, and the summary above names the section with the highest average and
 * the one with the lowest, so the section to teach again is the first thing read.
 *
 * **An average covers the fellows who have a score.** A fellow with no review yet is a row of
 * dashes and is left out of every average, since work nobody has graded says nothing about how
 * the class did. A fellow whose review is not released yet is included and marked "draft",
 * because an instructor reads the class before releasing.
 *
 * **Sections are compared by share.** Sections are worth different amounts, so the highest and
 * lowest are chosen by the share of its points each section's average earns, and each average
 * prints that share beneath it.
 *
 * **A total needs every section.** A review with a section still unscored shows its scores and a
 * dash for the total, because a partial sum over the whole assignment's points would read as a
 * low grade.
 *
 * **A Distribution row beneath the averages** draws every fellow with a score in a column as a
 * dot. An average of 1.8 out of 3 can be a class that half-understood the question or a third of
 * the class scoring 0, and those call for different teaching; the dots say which. The dots are one
 * color: a single section is too few points to call any fellow behind the class, since a 2 out of
 * 3 among a class of 3s would sit several spreads below it. Both rows are `SummaryRows`.
 *
 * A client component only because the table's shared class names come from one.
 */
export function SectionScoresTable({ data }: { data: Data }) {
  const { sections, fellows, assignment } = data;
  const tableRef = useRef<HTMLTableElement>(null);

  if (sections.length === 0) {
    return (
      <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
        This assignment has no sections.
      </p>
    );
  }
  if (fellows.length === 0) {
    return (
      <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
        Nobody to read yet.
      </p>
    );
  }

  const averages = sectionAverages(
    sections,
    fellows.map((fellow) => fellow.scores),
  );
  const extremes = highestAndLowest(sections, averages);

  const possible = sections.reduce((sum, section) => sum + section.pointValue, 0);
  const totals = fellows.map((fellow) => scoredTotal(sections, fellow.scores));
  const scoredTotals = totals.filter((total): total is number => total !== null);
  const scored = fellows.filter((fellow) => hasAnyScore(sections, fellow.scores));
  const drafts = scored.filter((fellow) => fellow.state === "draft");

  /** The runs of consecutive sections sharing a heading, for the row of headings. */
  const runs: { heading: string | null; span: number }[] = [];
  for (const section of sections) {
    const last = runs[runs.length - 1];
    if (last && last.heading === section.heading) last.span += 1;
    else runs.push({ heading: section.heading, span: 1 });
  }
  const hasHeadings = runs.some((run) => run.heading !== null);

  const averageLine = (section: ScoredColumn) => {
    const average = averages.get(section.key)?.average ?? null;
    if (average === null) return null;
    return `${points(average)} of ${points(section.pointValue)} (${formatPercent(
      section.pointValue > 0 ? average / section.pointValue : null,
    )})`;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2 text-sm">
        {extremes === null ? (
          <p className="text-muted-foreground">
            Not enough scores yet to say which section has the highest or the lowest average.
          </p>
        ) : (
          <>
            <p>
              <span className="text-muted-foreground">Highest average: </span>
              <span className="font-medium">{extremes.highest.label}</span>,{" "}
              {averageLine(extremes.highest)}
            </p>
            <p>
              <span className="text-muted-foreground">Lowest average: </span>
              <span className="font-medium">{extremes.lowest.label}</span>,{" "}
              {averageLine(extremes.lowest)}
            </p>
          </>
        )}
        <p className="text-xs text-muted-foreground">
          {scored.length} of {fellows.length} {fellows.length === 1 ? "fellow has" : "fellows have"}{" "}
          scores.{" "}
          {drafts.length > 0 &&
            `${drafts.length} of those ${drafts.length === 1 ? "is a draft" : "are drafts"} not released yet. `}
          Each average covers the fellows who have a score in that section, and sections are
          compared by the share of their points the average earns.
        </p>
      </div>

      <div>
        <CsvDownload
          csv={() => tableCsv(tableRef.current!)}
          filename={`section-scores-${slugifyCourse(assignment.title)}`}
        />
      </div>

      <div className="w-fit max-w-full overflow-hidden rounded-lg border border-border">
        <Table ref={tableRef}>
          <TableHeader>
            {hasHeadings && (
              <TableRow>
                <TableHead className={stickyColumn} />
                <TableHead />
                {runs.map((run, index) => (
                  <TableHead
                    key={index}
                    colSpan={run.span}
                    className="border-l border-border text-center text-xs"
                  >
                    {run.heading}
                  </TableHead>
                ))}
              </TableRow>
            )}
            <TableRow>
              <TableHead className={stickyColumn}>Fellow</TableHead>
              <TableHead className="text-right">Total</TableHead>
              {sections.map((section) => (
                <TableHead
                  key={section.key}
                  className="h-auto max-w-40 min-w-24 py-1.5 text-right align-bottom text-xs font-normal whitespace-normal"
                >
                  <span className="block font-medium text-foreground">{section.label}</span>
                  <span className="block text-muted-foreground">
                    out of {points(section.pointValue)}
                  </span>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            <SummaryRows
              rows={["average", "distribution"]}
              emptyText="Nobody has a score here yet."
              columns={[
                scoreColumn("total", scoredTotals, possible),
                ...sections.map((section) =>
                  scoreColumn(
                    section.key,
                    fellows.flatMap((fellow) => {
                      const score = fellow.scores[section.key];
                      return typeof score === "number" ? [score] : [];
                    }),
                    section.pointValue,
                  ),
                ),
              ]}
            />
            {fellows.map((fellow, index) => {
              const name = displayNameOf(fellow.student, "Unnamed");
              return (
                <TableRow key={fellow.student.id}>
                  <TableCell
                    className={stickyColumn}
                    data-csv={fellow.state === "draft" ? `${name} (draft, not released)` : name}
                  >
                    {/* Capped as every frozen name is; see `stickyColumnLines`. */}
                    <div className={cn(stickyColumnLines, "max-w-32 compact:max-w-28")}>
                      {fellow.submissionId ? (
                        <Link
                          href={gradingQueueHref(
                            assignment.courseId,
                            assignment.id,
                            fellow.submissionId,
                          )}
                          className="hover:underline"
                        >
                          {name}
                        </Link>
                      ) : (
                        <span>{name}</span>
                      )}
                      {fellow.state === "draft" && (
                        <span className="text-xs text-muted-foreground">draft, not released</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell
                    className="text-right tabular-nums"
                    data-csv={totals[index] === null ? "—" : points(totals[index]!)}
                  >
                    {totals[index] === null ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      `${points(totals[index]!)} / ${points(possible)}`
                    )}
                  </TableCell>
                  {sections.map((section) => {
                    const score = fellow.scores[section.key];
                    return (
                      <TableCell key={section.key} className="text-right tabular-nums">
                        {typeof score === "number" ? (
                          points(score)
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** An average and, beneath it, the share of the points it earns; a dash with nothing behind it. */
function Figure({ value, share }: { value: number | null; share: number | null }) {
  if (value === null) return <span className="font-normal text-muted-foreground">—</span>;
  return (
    <span className="flex flex-col items-end">
      <span>{points(value)}</span>
      <span className="text-xs font-normal text-muted-foreground">{formatPercent(share)}</span>
    </span>
  );
}

/**
 * One column of scores as the Average and Distribution rows read it: every fellow with a score
 * there, as a dot of one color, placed between 0 and the points the column is out of.
 */
export function scoreColumn(key: string, scores: readonly number[], outOf: number): SummaryColumn {
  const countByScore = new Map<number, number>();
  for (const score of scores) countByScore.set(score, (countByScore.get(score) ?? 0) + 1);
  const summary = [...countByScore.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(
      ([score, count]) =>
        `${points(score)} ${score === 1 ? "point" : "points"}: ${count} ${count === 1 ? "fellow" : "fellows"}`,
    )
    .join(" · ");
  return {
    key,
    className: "text-right",
    dots: scores.map((value) => ({ value, fill: "bg-muted-foreground/60" })),
    range: [0, outOf],
    format: (value) => <Figure value={value} share={outOf > 0 ? value / outOf : null} />,
    csv: points,
    describe: () => summary,
  };
}

/** A score or an average to one decimal place, with no trailing zero: 2.5, 3, 0.3. */
export function points(value: number): string {
  return String(Math.round(value * 10) / 10);
}
