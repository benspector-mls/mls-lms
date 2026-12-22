"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as React from "react";
import {
  AlarmClock,
  Archive,
  ArrowRight,
  CalendarClock,
  ChevronRight,
  Clock,
  ClockAlert,
  FileText,
  Hourglass,
  Inbox,
  MessageCircleQuestion,
  RotateCcw,
} from "lucide-react";

import { ResolveQuestionButton } from "@/components/comments/resolve-button";
import { EmptyState } from "@/components/list-states";
import { PageHeader } from "@/components/page-header";
import { TestStudentBadge } from "@/components/test-student-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CohortPicker } from "@/components/instructor/cohort-picker";
import { TRIAGE_SORT_PARAM, TriageSortMenu } from "@/components/instructor/triage-sort-menu";
import { WorkFilter } from "@/components/instructor/work-filter";
import {
  cohortSelectionLabel,
  parseCohortSelection,
  type CohortChoice,
} from "@/lib/programs/cohorts";
import { filterIsActive, matchesColumnFilter, parseColumnFilter } from "@/lib/gradebook/filters";
import {
  daysWaiting,
  groupByAssignment,
  lateCount,
  nameSubtext,
  oldestWaitingSince,
  parseTriageSort,
  sortGroups,
  type AssignmentGroup,
  type TriageSort,
} from "@/lib/grade/triage-groups";
import { gradingQueueHref, studentHref, ungradedQueueHref } from "@/lib/links";
import { formatDueDateShort, formatRelative, TONE_CLASSES } from "@/lib/status";
import type { AssignmentKind } from "@/lib/generated/prisma/enums";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/trpc/types";

/**
 * What is waiting on the instructor in one course.
 *
 * One list of assignments with work waiting, ordered by due date, because the question this
 * screen answers is which work is most urgent. First submissions are split in two at the present
 * moment: assignments whose due date has passed, and assignments whose due date has not arrived
 * yet. Resubmissions come after both, in a section of their own, because a fellow handing in a
 * first submission has had no feedback at all, while a fellow who resubmitted already has a grade
 * to work from. What
 * has to be done to each submission (generating a report, reviewing a draft, grading by hand) is
 * decided in the grading queue the row opens, so the screen does not divide the pile by it. Every
 * submission a student has declared finished and nobody has approved is in the list, so an empty
 * list means being caught up.
 *
 * One course at a time, which is what makes "caught up" mean anything. Two courses' work
 * interleaved has no state in which the screen is empty and no order in which to work it.
 * Two controls narrow it further: the cohort picker, to the fellows one instructor grades, and
 * the work filter, to one unit, one way of handing in, or one stretch of the calendar.
 *
 * **A client component, because of those two.** The pile arrives whole and is narrowed here, from
 * the rows this render already holds — so the heading, the list and the questions cannot come
 * to describe different sets of work, and a change of filter costs no request. The cohort is the
 * exception and has to be: it decides which fellows the server reads at all.
 */

type Triage = RouterOutputs["submissions"]["triage"];
type Row = Triage["submissions"][number];
type Waiting = Triage["awaitingReply"][number];

/**
 * The phrase that ends a section's description, so the description states the order the section
 * is in.
 */
const SORT_ORDER_PHRASE: Record<TriageSort, string> = {
  due_oldest: "the earliest due date first",
  due_newest: "the latest due date first",
  most_submissions: "the most submissions first",
  most_late: "the most late submissions first",
  longest_waiting: "the longest-waiting first",
};

export function TriageOverview({
  courseId,
  triage,
  courseName,
  term,
  archived,
  cohorts,
  units,
  now,
}: {
  courseId: string;
  triage: Triage;
  courseName: string;
  /** The program's term, "Fall 2026". The heading names it beside the course. */
  term: string;
  archived: boolean;
  /** The picker's options and the selection this pile was built for, from `resolveCohort`. */
  cohorts: CohortChoice;
  /**
   * Every unit of the course, in course order, for the filter to offer.
   *
   * All three categories together rather than one at a time. The gradebook splits them across
   * tabs because it draws a grid per category; a pile of work to grade has no such division —
   * an afternoon's grading is as likely to be a project as a module.
   */
  units: { id: string; name: string }[];
  /**
   * Passed in rather than read here, so every relative time on the screen is measured
   * from one instant and a component cannot disagree with its neighbour.
   */
  now: Date;
}) {
  const selection = parseCohortSelection(cohorts.cohort);

  /*
    Read from the address, so a narrowed pile is a link somebody can send and survives a reload.
    A unit id this course does not have is discarded on the way in, which is what keeps a stale
    link on a wider screen rather than an empty one.
  */
  const searchParams = useSearchParams();
  const filter = React.useMemo(
    () => parseColumnFilter(searchParams, { unitIds: new Set(units.map((unit) => unit.id)) }),
    [searchParams, units],
  );

  /*
    Narrowed once, here, and everything below counted from the result — the list, the questions,
    and both figures in the heading. That is what makes "3 submissions left to grade" and the list
    beneath it the same claim stated twice rather than two claims that could disagree.
  */
  const rows = React.useMemo(
    () => triage.submissions.filter((row) => matchesColumnFilter(row.assignment, filter, now)),
    [triage.submissions, filter, now],
  );
  const questions = React.useMemo(
    () => triage.awaitingReply.filter((row) => matchesColumnFilter(row.assignment, filter, now)),
    [triage.awaitingReply, filter, now],
  );

  /*
    The kinds in the whole pile, not the narrowed one, so ticking "Google Drive" cannot remove its
    own option. `WorkFilter` drops the group entirely below two, which is most courses.
  */
  const kinds = React.useMemo(() => {
    const present = new Set<AssignmentKind>();
    for (const row of triage.submissions) present.add(row.assignment.kind);
    return [...present];
  }, [triage.submissions]);

  /*
    Every row the procedure placed in a bucket is work an instructor still has to finish, including
    a report being generated right now: once the report exists, somebody still has to read and
    approve it. A row with no bucket, such as one team member's copy of the team's grade, is
    nobody's work.
  */
  const pending = rows.filter((row) => row.bucket !== null);
  const remaining = pending.length;

  /*
    Split by submission rather than by assignment, so an assignment whose first submissions are all
    graded leaves the due-date sections and appears only under resubmissions. An assignment with
    both kinds of work waiting appears in both places, each row counting only its own submissions.
    `RESUBMITTED` is the status handing in over a released grade writes (see `handInStatus`), and
    it stays until the new grade is approved.
  */
  const sort = parseTriageSort(searchParams.get(TRIAGE_SORT_PARAM));
  const order = SORT_ORDER_PHRASE[sort];
  const firstSubmissions = pending.filter((row) => row.status !== "RESUBMITTED");
  const resubmissions = sortGroups(
    groupByAssignment(pending.filter((row) => row.status === "RESUBMITTED")),
    sort,
  );

  /*
    Split at the present moment by the same rule the filter's "Past due" uses: due strictly before
    now. An assignment with no due date has no deadline to have passed, so it is not yet due, and
    both orders by due date put it at the end of that list. The sort is applied before the split,
    and `filter` keeps the order, so each section is in the chosen order.
  */
  const groups = sortGroups(groupByAssignment(firstSubmissions), sort);
  const pastDue = groups.filter(
    (group) => group.dueAt !== null && new Date(group.dueAt).getTime() < now.getTime(),
  );
  const notYetDue = groups.filter(
    (group) => group.dueAt === null || new Date(group.dueAt).getTime() >= now.getTime(),
  );

  // Not folded into `remaining`, which is spent in "N submissions left to grade".
  const waiting = questions.length;

  /*
    The cohort and the order in the address travel with the button, so the list opens on the same
    fellows with its assignments in the same order. The work filter does not: the ungraded view has
    no filter, so it always holds the whole course's waiting work.
  */
  const ungradedParams = new URLSearchParams();
  const cohortParam = searchParams.get("cohort");
  if (cohortParam) ungradedParams.set("cohort", cohortParam);
  if (searchParams.has(TRIAGE_SORT_PARAM)) ungradedParams.set(TRIAGE_SORT_PARAM, sort);
  const ungradedQuery = ungradedParams.toString();
  const ungradedHref = ungradedQuery
    ? `${ungradedQueueHref(courseId)}?${ungradedQuery}`
    : ungradedQueueHref(courseId);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-6">
      {/*
        The course and its term in the title, not the instructor's own name. Two courses' triage
        screens are otherwise indistinguishable, and telling a reader who they are is the one fact
        on the screen they already had.
      */}
      <PageHeader
        title="Grading triage"
        description={[
          `${courseName} · ${term}`,
          /*
            The cohort, whenever the pile is not the whole roster. Every figure beside it counts
            the selected fellows only, so a screen that said "Caught up" without naming what it
            was caught up on would be making a claim about the roster that it has not checked.
          */
          ...(selection.kind === "all" ? [] : [cohortSelectionLabel(selection, cohorts.cohorts)]),
          /*
            The filter is *not* named here, though it narrows the same figures: it is shown as
            chips beside the filter button, where each restriction can also be lifted. The count
            that follows is still computed from the narrowed rows, and the chips are what say so.
          */
          remaining === 0
            ? "Caught up"
            : `${remaining} ${remaining === 1 ? "submission" : "submissions"} left to grade`,
          // Its own clause rather than added to the figure above, because it is a different job.
          ...(waiting === 0
            ? []
            : [`${waiting} ${waiting === 1 ? "question" : "questions"} to answer`]),
        ].join(" · ")}
        /*
          The cohort is the only control in the heading. It is one select of a fixed width, and it
          is chosen once a term and then left alone. There was a button back to the course page,
          which existed because the course's other views were tabs on it and this screen was the
          one place outside; every one of them is a sidebar item now, so it led to the one address
          that is not a view at all.
        */
        actions={<CohortPicker choice={cohorts} />}
      />

      {/*
        The filter, on a row of its own beneath the heading. It is the control that answers "what
        shall I do this afternoon", so it is opened often, and it grows when it is: choosing a
        custom range puts two date fields beside the button. Alongside the cohort that width is
        taken out of the title, which then breaks across four lines.
      */}
      <div className="flex flex-wrap items-center gap-2">
        <TriageSortMenu courseId={courseId} sort={sort} />
        <WorkFilter
          filter={filter}
          units={units}
          kinds={kinds}
          trigger="Filter"
          unitsLabel="Show work from"
        />
      </div>

      {/*
        Otherwise an archived course reads as caught up, which is a different claim and a
        false one. Empty here because the work is finished being waited on, not because it
        was done.
      */}
      {archived && (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
          <Archive className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p className="text-muted-foreground">
            This course is archived, so nothing is waiting on you. Submissions and feedback stay
            readable in the gradebook and each assignment&apos;s queue.
          </p>
        </div>
      )}

      {/*
        First, because it is the most blocking thing here: a fellow is stopped until somebody
        answers, where work awaiting a grade is finished work sitting still.
      */}
      {waiting > 0 && <TriageQuestions rows={questions} now={now} />}

      {/* Guarded on both, or the screen denies there is anything above a card full of questions. */}
      {remaining === 0 && waiting === 0 ? (
        <EmptyState
          icon={<Inbox />}
          /*
            Which of the two empty screens this is. "Nothing is waiting on you" is a claim about
            the whole course, and making it over a filtered pile would tell an instructor they were
            finished when they had narrowed to one module — so a narrowed screen says what it
            looked at, and how to see the rest.
          */
          title={
            filterIsActive(filter) ? "Nothing is waiting in that" : "Nothing is waiting on you"
          }
          description={
            filterIsActive(filter)
              ? "Every submission matching this filter has been graded and delivered. Clear the filter to see the rest of the course."
              : "Every submission that has been declared finished has been graded and delivered."
          }
        />
      ) : remaining === 0 ? null : (
        /*
          Only the sections with work in them. An empty card is one the instructor has to scroll
          past to reach the next thing to do.
        */
        <div className="flex flex-col gap-4">
          <Button variant="outline" className="self-start" render={<Link href={ungradedHref} />}>
            Grade all ungraded submissions
            <ArrowRight data-icon="inline-end" />
          </Button>
          {pastDue.length > 0 && (
            <TriageDueSection
              label="Past due"
              description={`Assignments whose due date has passed, ${order}.`}
              icon={AlarmClock}
              tone="text-amber-600 dark:text-amber-400"
              accent="bg-amber-500/10"
              groups={pastDue}
              now={now}
            />
          )}
          {notYetDue.length > 0 && (
            <TriageDueSection
              label="Not yet due"
              description={
                sort === "due_oldest" || sort === "due_newest"
                  ? `Assignments due later, ${order}. Assignments with no due date come last.`
                  : sort === "most_late"
                    ? // Work handed in before its deadline cannot be late, so every assignment
                      // here ties at zero and the section keeps the order ties fall back to.
                      `Assignments due later, ${SORT_ORDER_PHRASE.due_oldest}.`
                    : `Assignments due later, ${order}.`
              }
              icon={CalendarClock}
              tone="text-sky-600 dark:text-sky-400"
              accent="bg-sky-500/10"
              groups={notYetDue}
              now={now}
            />
          )}
          {resubmissions.length > 0 && (
            <TriageDueSection
              label="Resubmissions"
              description={`Work handed in again after a grade was released, ${order}. These fellows already have feedback, so grade the first submissions above before these.`}
              icon={RotateCcw}
              tone="text-violet-600 dark:text-violet-400"
              accent="bg-violet-500/10"
              groups={resubmissions}
              now={now}
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The box every pile on this screen is drawn in. It knows nothing about due dates, which is how the
 * questions list uses it without being one. Every caller draws it only when it has rows, so it
 * has no empty state of its own.
 *
 * **Collapsible, and open on every visit.** An instructor working through one section can fold away
 * the piles above it, and folding is not remembered, because a pile left closed from last week is work
 * the screen would be hiding.
 *
 * The heading is built from spans rather than `CardTitle` and `CardDescription`, which render
 * `div`s: the trigger is a `button`, and a `div` inside a `button` is invalid markup.
 */
function TriageSection({
  label,
  description,
  icon: Icon,
  tone,
  accent,
  count,
  children,
}: {
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: string;
  accent: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <Collapsible defaultOpen render={<Card />}>
      <CardHeader>
        <CollapsibleTrigger className="group flex w-full cursor-pointer items-start gap-3 text-left">
          <span
            className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", accent)}
          >
            <Icon className={cn("size-5", tone)} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-base leading-snug font-medium">
              {label}
              {/*
                Submissions, not assignments. This is the figure the whole screen is counted in,
                and it stays the count of rows even though the rows beneath are grouped —
                otherwise a section holding twelve submissions across four assignments would read
                as four pieces of work outstanding.
              */}
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                {count}
              </span>
            </span>
            <span className="mt-1 block text-sm text-muted-foreground">{description}</span>
          </span>
          <ChevronRight
            aria-hidden="true"
            className="mt-2.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90"
          />
        </CollapsibleTrigger>
      </CardHeader>
      <CollapsibleContent>
        <CardContent>{children}</CardContent>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Threads where a fellow asked something and nobody has answered.
 *
 * A list of its own rather than part of the work list: answering a question is a different job from
 * grading, and a question can be asked before anything was handed in.
 *
 * Teal, because the work sections have taken amber, sky and violet and emerald means a pass.
 */
function TriageQuestions({ rows, now }: { rows: Waiting[]; now: Date }) {
  return (
    <TriageSection
      label="Unread comments"
      description="A fellow asked something and nobody has answered."
      icon={MessageCircleQuestion}
      tone="text-teal-600 dark:text-teal-400"
      accent="bg-teal-500/10"
      count={rows.length}
    >
      <div className="flex flex-col gap-1">
        {rows.map((row) => (
          <QuestionRow key={row.submissionId} row={row} now={now} />
        ))}
      </div>
    </TriageSection>
  );
}

/**
 * One person waiting on one answer.
 *
 * A row per question rather than per assignment, unlike `AssignmentRow`: grouping would throw away
 * both the asker and what they asked.
 *
 * **It opens the fellow's record, not the grading queue.** The queue drops `NOT_STARTED` rows and
 * falls back to the first of its list, so a question asked before anything was handed in would
 * open a different fellow's report under a URL naming this one.
 */
function QuestionRow({ row, now }: { row: Waiting; now: Date }) {
  return (
    /*
      A link with a button beside it rather than a link containing one, which is not allowed and
      would swallow the press. The hover treatment moves out here so both halves still light up as
      one row.
    */
    <div className="flex items-center gap-2 rounded-lg border border-transparent pr-3 transition-colors hover:border-border hover:bg-muted/50">
      <Link
        href={studentHref(row.assignment.courseId, row.student.id, row.submissionId)}
        className="flex min-w-0 flex-1 items-center gap-4 px-3 py-3"
      >
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-sm font-medium">{row.askedBy}</p>
            {row.team && (
              <span className="shrink-0 text-xs text-muted-foreground">{row.team.name}</span>
            )}
            {row.student.testStudentNumber !== null && <TestStudentBadge />}
            {/* How many have piled up since the last thing an instructor said. */}
            {row.waitingCount > 1 && (
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                {row.waitingCount}
              </span>
            )}
          </div>
          {/*
          The question itself, because the assignment alone does not say whether this is thirty
          seconds or a conversation. One line: the answer is written on the other screen.
        */}
          <p className="truncate text-sm text-muted-foreground">
            {row.assignment.title}
            {/* Empty for a comment that is only code or a table, which has no prose to show. */}
            {row.excerpt && ` — ${row.excerpt}`}
          </p>
        </div>

        <div className="hidden items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground sm:flex">
          <Clock className="size-3.5" />
          {formatRelative(row.lastCommentAt, now)}
        </div>

        <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
      </Link>

      {/*
        Answering is not the only way a question stops waiting: some are settled in person, and some
        the fellow works out before anybody reads this. Clearing one from here means not opening it
        to write a reply that says nothing.
      */}
      <ResolveQuestionButton submissionId={row.submissionId} resolved={false} size="icon" />
    </div>
  );
}

/** One section of the work list: the assignments in it, in the order they were given. */
function TriageDueSection({
  label,
  description,
  icon,
  tone,
  accent,
  groups,
  now,
}: {
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: string;
  accent: string;
  groups: AssignmentGroup<Row>[];
  now: Date;
}) {
  const count = groups.reduce((total, group) => total + group.rows.length, 0);

  return (
    <TriageSection
      label={label}
      description={description}
      icon={icon}
      tone={tone}
      accent={accent}
      count={count}
    >
      <div className="flex flex-col gap-1">
        {groups.map((group) => (
          <AssignmentRow key={group.assignmentId} group={group} now={now} />
        ))}
      </div>
    </TriageSection>
  );
}

/**
 * One assignment in the list: its title, three figures about its waiting submissions, who they
 * are, and when it was due.
 *
 * **A row per assignment rather than per submission**, because that is the unit of work. Opening
 * it goes to the assignment's grading queue with nothing selected, which is where the twelve are
 * worked through one after another — naming a submission here would pick one of them arbitrarily
 * and then require going back for the rest.
 *
 * The names are the reason this stays scannable: an instructor looking for whether a particular
 * student is in the pile can see it without opening the assignment, and past three names the list
 * stops being scannable and becomes a paragraph.
 *
 * Below the `md` width each figure's words stay in the markup as `sr-only`, so a screen reader
 * still announces which figure is which.
 */
function AssignmentRow({ group, now }: { group: AssignmentGroup<Row>; now: Date }) {
  const anyTestStudent = group.rows.some((row) => row.student.testStudentNumber !== null);
  const total = group.rows.length;
  /*
    Late in the sense the school cares about: a missed deadline that was not renegotiated. A fellow
    who agreed a new date and met it is not counted — see `lateness`, and `lateByStudent` for the
    same rule in the gradebook's column.
  */
  const late = lateCount(group.rows);
  const oldest = oldestWaitingSince(group.rows);
  const days = oldest === null ? null : daysWaiting(oldest, now);
  // `relative` keeps each badge's `sr-only` words, which are absolutely positioned, anchored to
  // the badge. Without it they resolve against the page shell and can stretch a long list.
  const badge =
    "relative inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap tabular-nums";
  const icon = "size-3 shrink-0";
  const words = "sr-only md:not-sr-only";

  return (
    <Link
      href={gradingQueueHref(group.courseId, group.assignmentId)}
      className="flex items-center gap-4 rounded-lg border border-transparent px-3 py-3 transition-colors hover:border-border hover:bg-muted/50"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate text-sm font-medium">{group.title}</p>
          <span
            className={cn(badge, TONE_CLASSES.pending)}
            title={`${total} ${total === 1 ? "submission" : "submissions"} waiting for a grade`}
          >
            <FileText aria-hidden="true" className={icon} />
            {total}
            <span className={words}>{total === 1 ? "submission" : "submissions"}</span>
          </span>
          {late > 0 && (
            <span
              className={cn(badge, TONE_CLASSES.danger)}
              title={`${late} of them handed in late`}
            >
              <ClockAlert aria-hidden="true" className={icon} />
              {late}
              <span className={words}>late</span>
            </span>
          )}
          {days !== null && (
            <span
              className={cn(badge, TONE_CLASSES.neutral)}
              title={
                days === 0
                  ? "The oldest of them was handed in less than a day ago"
                  : `The oldest of them was handed in ${days} ${days === 1 ? "day" : "days"} ago`
              }
            >
              <Hourglass aria-hidden="true" className={icon} />
              <span className={words}>oldest:</span>
              {days === 0 ? (
                <>
                  <span aria-hidden="true" className="md:hidden">
                    0
                  </span>
                  <span className={words}>today</span>
                </>
              ) : (
                <>
                  {days}
                  <span className={words}>{days === 1 ? "day" : "days"}</span>
                </>
              )}
            </span>
          )}
          {/* So a pile of work to grade says which of it is a rehearsal. */}
          {anyTestStudent && <TestStudentBadge />}
        </div>
        <p className="truncate text-sm text-muted-foreground">{nameSubtext(group.studentNames)}</p>
      </div>

      {/* The due date, because it is what the list is ordered by and what makes a row urgent. */}
      <div className="hidden items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground sm:flex">
        <CalendarClock className="size-3.5" />
        {group.dueAt === null ? "No due date" : `Due ${formatDueDateShort(group.dueAt)}`}
      </div>

      <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}
