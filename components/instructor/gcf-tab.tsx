"use client";

import * as React from "react";
import { ListTree, Plus, Search, Upload, X } from "lucide-react";

import { CsvDownload, tableCsv } from "@/components/csv-download";
import { SortableHead, SortMenu, useHeaderSort } from "@/components/sort-menu";
import { TestStudentBadge } from "@/components/test-student-badge";
import { Button } from "@/components/ui/button";
import { ExpandableFrame } from "@/components/ui/expandable-frame";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  stickyColumn,
  stickyColumnContent,
} from "@/components/ui/table";
import {
  formatTakenOn,
  GCF_KIND_META,
  GCF_KINDS,
  gcfScoreLabel,
  RECENT_SHOWN,
  scaleLabel,
  standingFor,
  targetLabel,
  type GcfTargets,
} from "@/lib/gcf";
import { searchStudents, studentLabel } from "@/lib/gradebook/filters";
import { sortRows, type SortLevel, type SortOption, type SortValue } from "@/lib/table-sort";
import { cn } from "@/lib/utils";
import type { GcfKind } from "@/lib/gcf";
import type { RouterOutputs } from "@/trpc/types";

import { GcfAttemptDialog } from "./gcf-attempt-dialog";
import { GcfImportDialog } from "./gcf-import-dialog";

/**
 * The cohort against the General Coding Framework.
 *
 * **One row per student rather than a grid**, and that is a decision the data forces. Attempts are
 * ragged — a term's export has a median of eight practice attempts per fellow and a maximum of
 * twelve, each on its own date — so a column per attempt would put a different day under
 * "Attempt 2" for every row, and the column heading would be a lie about all but one of them.
 *
 * So each kind gets three figures: how many attempts, the best, and the most recent. **Best and
 * latest side by side is the point.** One number cannot say whether somebody is improving; two
 * that differ say the peak is behind them, which is the thing worth acting on before the real
 * attempt.
 *
 * The two kinds are never added, averaged, or compared. A proctored score is a calibrated index
 * from 200 to 600 and a mock is raw test-case correctness out of however many tasks it had — the
 * same fellow's 512 and 840 are not two measurements of one thing.
 */

type Gcf = RouterOutputs["gcf"]["forProgram"];
type Student = Gcf["activeStudents"][number];
type Attempt = Gcf["attempts"][number];

/** The table opens in name order, which is the roster's own order. */
const DEFAULT_SORT: SortLevel[] = [{ key: "name", direction: "asc" }];

/**
 * The columns the Sort panel offers: the student, and the best score of each kind. A score opens
 * highest first, because the question behind sorting by a score is who is furthest along.
 */
const SORT_OPTIONS: SortOption[] = [
  { key: "name", label: "Student", kind: "text", opens: "asc" },
  ...GCF_KINDS.map((kind): SortOption => ({
    key: kind,
    label: "Best",
    group: GCF_KIND_META[kind].label,
    kind: "number",
    opens: "desc",
  })),
];

export function GcfTab({ programId, data }: { programId: string; data: Gcf }) {
  /** The program's own targets, which every "reached" in this table is measured against. */
  const { proctored, mock } = data.requirement;
  const targets: GcfTargets = React.useMemo(
    () => ({ PROCTORED: proctored, MOCK: mock }),
    [proctored, mock],
  );
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<SortLevel[]>(DEFAULT_SORT);
  const tableRef = React.useRef<HTMLTableElement>(null);
  const { press: sortBy, confirmation: sortConfirmation } = useHeaderSort({
    options: SORT_OPTIONS,
    levels: sort,
    onChange: setSort,
  });
  const [importing, setImporting] = React.useState(false);
  const [open, setOpen] = React.useState<Student | null>(null);
  const [recording, setRecording] = React.useState(false);

  /** Attempts keyed by student, so a row is a lookup rather than a scan of the whole cohort. */
  const byStudent = React.useMemo(() => {
    const map = new Map<string, Attempt[]>();
    for (const attempt of data.attempts) {
      const own = map.get(attempt.studentId);
      if (own) own.push(attempt);
      else map.set(attempt.studentId, [attempt]);
    }
    return map;
  }, [data.attempts]);

  /*
    A fellow who has not sat a kind has an empty cell in its Best column, which goes last whichever
    way the column points. Never having taken the assessment is not a low score, the same
    distinction the gradebook's cells draw between an empty ring and a zero.
  */
  const order = React.useCallback(
    (students: Student[]) => {
      const valueOf: Record<string, (student: Student) => SortValue> = {
        name: (student) => studentLabel(student),
      };
      for (const kind of GCF_KINDS) {
        valueOf[kind] = (student) =>
          standingFor(byStudent.get(student.id) ?? [], kind, targets).best?.score ?? null;
      }
      return sortRows(students, sort, valueOf, (a, b) =>
        studentLabel(a).localeCompare(studentLabel(b)),
      );
    },
    [sort, byStudent, targets],
  );

  const rows = React.useMemo(
    () => order(searchStudents(data.activeStudents, query)),
    [order, data.activeStudents, query],
  );

  /*
    The scale each kind is measured on across this whole cohort. Over `data.attempts` rather than
    the searched rows, so narrowing the roster cannot change what the heading claims.
  */
  const scales = React.useMemo(
    () =>
      Object.fromEntries(
        GCF_KINDS.map((kind) => [kind, scaleLabel(data.attempts, kind)]),
      ) as Record<GcfKind, string | null>,
    [data.attempts],
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search students"
            aria-label="Search students by name"
            className="pl-8"
          />
          {query !== "" && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear the search"
              className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <Button type="button" size="sm" onClick={() => setImporting(true)}>
          <Upload data-icon="inline-start" />
          Import from CodeSignal
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setRecording(true)}>
          <Plus data-icon="inline-start" />
          Record an attempt
        </Button>
      </div>

      {/*
        What the two numbers mean, said once above the table rather than in a tooltip on each
        column. The scales are genuinely different quantities, and a reader who assumes 840 beats
        512 has misread the whole tab.
      */}
      <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
        {GCF_KINDS.map((kind) => (
          <li key={kind}>
            <span className="font-medium text-foreground">{GCF_KIND_META[kind].label}</span> —{" "}
            {GCF_KIND_META[kind].blurb} Target {targetLabel(kind, targets)}.
          </li>
        ))}
      </ul>

      {/*
        Said in words, because the difference from every other tab is not something an icon alone
        can carry: there, a student's name is a link to their record; here it opens what they have
        attempted, which is the only place this data can be read or corrected.
      */}
      <p className="text-xs text-muted-foreground">
        Select a student to see every attempt they have made, add one, or explain a flag.
      </p>

      {data.activeStudents.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nobody on the roster yet.</p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
          No student matches that search.
        </p>
      ) : (
        <ExpandableFrame
          title="Gradebook · GCF"
          actions={
            <>
              <SortMenu
                options={SORT_OPTIONS}
                levels={sort}
                defaults={DEFAULT_SORT}
                onChange={setSort}
                emptyText="No columns chosen, so the rows are in name order."
              />
              <CsvDownload csv={() => tableCsv(tableRef.current!)} filename="gcf" />
            </>
          }
        >
          <StandingsTable
            tableRef={tableRef}
            targets={targets}
            rows={rows}
            byStudent={byStudent}
            scales={scales}
            sort={sort}
            onSort={sortBy}
            onOpen={setOpen}
          />
        </ExpandableFrame>
      )}

      {data.removedStudents.length > 0 && (
        <section className="flex flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <h3 className="text-sm font-medium">Removed students</h3>
            <p className="text-xs text-muted-foreground">
              No longer on the roster. Their results are kept and still readable.
            </p>
          </div>
          <StandingsTable
            targets={targets}
            rows={order(searchStudents(data.removedStudents, query))}
            byStudent={byStudent}
            scales={scales}
            sort={sort}
            onSort={sortBy}
            onOpen={setOpen}
          />
        </section>
      )}

      {sortConfirmation}
      <GcfImportDialog programId={programId} open={importing} onOpenChange={setImporting} />

      <GcfAttemptDialog
        programId={programId}
        students={data.activeStudents}
        student={open}
        attempts={open ? (byStudent.get(open.id) ?? []) : []}
        open={open !== null || recording}
        onOpenChange={(next) => {
          if (!next) {
            setOpen(null);
            setRecording(false);
          }
        }}
      />
    </div>
  );
}

function StandingsTable({
  tableRef,
  rows,
  targets,
  byStudent,
  scales,
  sort,
  onSort,
  onOpen,
}: {
  /** The `<table>` a Download CSV button reads: given for the active students' table only. */
  tableRef?: React.Ref<HTMLTableElement>;
  rows: Student[];
  targets: GcfTargets;
  byStudent: Map<string, Attempt[]>;
  /**
   * The scale each band's heading names, or null where this cohort's attempts do not share one.
   *
   * Computed once over the whole cohort and passed in, rather than per table, so the active and
   * removed students' tables cannot end up naming different scales for one kind.
   */
  scales: Record<GcfKind, string | null>;
  sort: SortLevel[];
  /** A press on a column's header, by the column's key. */
  onSort: (key: string) => void;
  onOpen: (student: Student) => void;
}) {
  /**
   * A score, written for a column whose heading may or may not have named the scale.
   *
   * Bare where it did — which is every ordinary course — and with its own denominator where it
   * could not, so a cohort holding mocks of two different lengths still reads correctly rather
   * than being measured against a maximum that is only true of some of them.
   */
  const score = (attempt: Attempt, kind: GcfKind): string =>
    scales[kind] === null ? gcfScoreLabel(attempt) : String(attempt.score);

  if (rows.length === 0) return null;

  /*
    The border's `overflow-hidden` is not a scroller: the container inside `Table` scrolls both
    axes now, and this div's overflow only clips the opaque sticky cells to the rounded corner.
  */
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Table ref={tableRef}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={stickyColumn} />
            {GCF_KINDS.map((kind) => (
              <TableHead
                key={kind}
                colSpan={3}
                className="border-l-2 border-border text-center text-xs font-medium"
              >
                {GCF_KIND_META[kind].label}
                {/*
                  The scale, said once over the whole band so no cell beneath has to repeat it.
                  Absent where this cohort's attempts of this kind do not share one — a mock is
                  300 points a task, so a course holding both a four-task and a three-task mock
                  has no single maximum to name, and those cells carry their own denominators
                  instead.
                */}
                {scales[kind] && <span className="font-normal opacity-70"> ({scales[kind]})</span>}
              </TableHead>
            ))}
          </TableRow>

          <TableRow>
            <SortableHead
              onSort={onSort}
              className={stickyColumn}
              label="Student"
              sort={sort}
              columnKey="name"
            />
            {GCF_KINDS.map((kind) => (
              <React.Fragment key={kind}>
                <TableHead className="border-l-2 border-border text-center text-xs">
                  Attempts
                </TableHead>
                <SortableHead
                  onSort={onSort}
                  center
                  label={
                    <span className="text-xs leading-tight">
                      Best
                      <br />
                      <span className="font-normal opacity-70">
                        target {targetLabel(kind, targets)}
                      </span>
                    </span>
                  }
                  sort={sort}
                  columnKey={kind}
                />
                <TableHead className="text-center text-xs">
                  <span className="block leading-tight">
                    Last {RECENT_SHOWN}
                    <br />
                    <span className="font-normal opacity-70">newest first</span>
                  </span>
                </TableHead>
              </React.Fragment>
            ))}
          </TableRow>
        </TableHeader>

        <TableBody>
          {rows.map((student) => {
            const attempts = byStudent.get(student.id) ?? [];

            return (
              <TableRow key={student.id}>
                <TableCell
                  className={cn(stickyColumn, "font-medium")}
                  data-csv={
                    student.testStudentNumber === null
                      ? studentLabel(student)
                      : `${studentLabel(student)} (test student)`
                  }
                >
                  {/*
                    **The name opens this fellow's attempts, and has to say so.**

                    Everywhere else in the gradebook the first column is a link to the student's
                    record; here it is a button that opens a dialog. Same place, same styling,
                    different behaviour — which is exactly the kind of thing a reader learns once
                    by being surprised. So it is marked: an icon that is not a link's, a title and
                    an accessible name that state what will happen, and a hint above the table for
                    the reader who has not hovered anything yet.

                    The record itself is not lost, only moved: the dialog links to it, so the
                    destination the other tabs go to is one further click rather than gone.
                  */}
                  <div className={stickyColumnContent}>
                    {student.testStudentNumber !== null && <TestStudentBadge />}
                    <button
                      type="button"
                      onClick={() => onOpen(student)}
                      title={`See ${studentLabel(student)}'s GCF attempts`}
                      aria-label={`See ${studentLabel(student)}'s GCF attempts`}
                      className="group flex items-center gap-1.5 text-left"
                    >
                      <ListTree
                        className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                        aria-hidden
                      />
                      <span className="group-hover:underline">{studentLabel(student)}</span>
                    </button>
                  </div>
                </TableCell>

                {GCF_KINDS.map((kind) => {
                  const standing = standingFor(attempts, kind, targets);

                  return (
                    <React.Fragment key={kind}>
                      <TableCell className="border-l-2 border-border text-center text-sm tabular-nums text-muted-foreground">
                        {standing.attempts === 0 ? "—" : standing.attempts}
                      </TableCell>

                      {/*
                        Green at or above the target and muted below, with the target named in the
                        heading so the colour needs no legend. One thing the colour says.
                      */}
                      <TableCell
                        className={cn(
                          "text-center text-sm font-medium tabular-nums",
                          standing.reached
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-muted-foreground",
                        )}
                      >
                        {standing.best ? score(standing.best, kind) : "—"}
                      </TableCell>

                      {/*
                        The last few results rather than only the most recent one.

                        One score says where somebody stands; three say which way they are going,
                        which is the thing worth acting on before a proctored attempt. Newest
                        first, so the column reads in the same direction as the rest of the
                        application's lists.

                        **Fewer than three is shown as fewer, and never attempted says so in
                        words.** A dash would put "has not attempted this" in the same visual
                        place as a low score, and those are the two states an instructor most
                        needs to tell apart.
                      */}
                      <TableCell
                        className="text-center text-sm"
                        // The scores alone, with commas: on screen they are parted by a hidden dot.
                        data-csv={
                          standing.recent.length === 0
                            ? "Not attempted"
                            : standing.recent.map((attempt) => score(attempt, kind)).join(", ")
                        }
                      >
                        {standing.recent.length === 0 ? (
                          <span className="text-xs text-muted-foreground">Not attempted</span>
                        ) : (
                          <span className="flex flex-col items-center leading-tight">
                            <span className="flex flex-wrap items-baseline justify-center gap-x-1.5 tabular-nums">
                              {standing.recent.map((attempt, index) => (
                                <span
                                  key={attempt.id}
                                  className={cn(
                                    index === 0
                                      ? "font-medium text-foreground"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  {score(attempt, kind)}
                                  {index < standing.recent.length - 1 && (
                                    <span className="ml-1.5 opacity-40" aria-hidden>
                                      ·
                                    </span>
                                  )}
                                </span>
                              ))}
                            </span>
                            <span className="text-[11px] text-muted-foreground opacity-70">
                              {formatTakenOn(standing.recent[0]!.takenOn)}
                            </span>
                          </span>
                        )}
                      </TableCell>
                    </React.Fragment>
                  );
                })}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
