"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import Link from "next/link";
import * as React from "react";
import { Archive, Eye, EyeOff, FlaskConical, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { useServerMutation } from "@/hooks/use-server-mutation";
import { CohortManager } from "@/components/instructor/cohort-manager";
import { ExpectedStudents } from "@/components/instructor/expected-students";
import { countLabel, Detail } from "@/components/instructor/impact-detail";
import { NewCourseDialog } from "@/components/instructor/new-course-dialog";
import { JoinLinkCard } from "@/components/instructor/roster";
import { SortableList, SortableRow } from "@/components/sortable-list";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DISCIPLINES,
  DISCIPLINE_ITEMS,
  DISCIPLINE_META,
  type Discipline,
} from "@/lib/competencies";
import { competenciesHref, programsHref, rubricsHref, triageHref } from "@/lib/links";
import { displayNameOf } from "@/lib/people";
import { MOCK_MAX, PROCTORED_SCALE } from "@/lib/gcf";
import type { Bars } from "@/lib/programs/bars";
import { completedTitle } from "@/lib/programs/performance";
import { formatDate } from "@/lib/status";
import { useTRPC } from "@/trpc/client";
import type { RouterOutputs } from "@/trpc/types";
import { ProgramInstructors } from "@/components/instructor/program-instructors";

/**
 * The program itself: what it is, its courses, when a fellow counts as late, and how it is
 * retired.
 *
 * **The counterpart of the course's own settings screen, and the split is what the program above the
 * course bought.** Everything here is the same for every course of the year — the lateness rule, the
 * roster the courses share, the archive that retires all of them — so it is set once. What stayed on
 * the course is what genuinely differs between two courses of one year: its publication, its short
 * name, and its own retirement.
 *
 * **Its name and its term are facts rather than fields.** Both are in the unique key that tells two
 * years of one program apart, they are what the join link and every repository name were chosen
 * against, and a program somebody renamed in March would leave every reader of an older CSV holding
 * a name that no longer exists. Getting one wrong is a program created again, which is cheap: a
 * program is created empty.
 */

type Data = RouterOutputs["programs"]["settings"];
type Cohorts = RouterOutputs["cohorts"]["listForProgram"];
type Memberships = RouterOutputs["cohorts"]["membershipsForProgram"];
type Expected = RouterOutputs["enrollments"]["roster"];

export function ProgramSettings({
  data,
  courses,
  cohorts,
  memberships,
  expected,
  activeFellows,
}: {
  data: Data;
  courses: CopyableCourses;
  /** The program's cohorts with their counts, unnarrowed, for the Cohorts card. */
  cohorts: Cohorts;
  /** Every active fellow and where they are placed, for the Cohorts card. */
  memberships: Memberships;
  /** The expected list, for the Enrollment card. */
  expected: Expected;
  /** How many real fellows are enrolled, which the join link's confirmation names. */
  activeFellows: number;
}) {
  const archived = data.program.archivedAt !== null;

  return (
    <div className="flex flex-col gap-6">
      {/*
        The banner lives here, beside the control that caused it. It answers "why is nothing
        happening" across every course of the program at once, which is what archiving a
        program reaches.
      */}
      {archived && (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
          <Archive className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p className="text-muted-foreground">
            This program is archived. Everything stays readable, but nothing new can be handed in.
          </p>
        </div>
      )}

      {/*
        Ordered by how often somebody comes for each. What the program is and what it teaches are
        read in the first week of a term; who instructs it is read when somebody joins or leaves;
        enrolling fellows and placing them in cohorts are a September afternoon and a few revisions
        after; and ending the year is read at the end of the year. Attendance is set up on its own
        screen.
      */}
      <IdentityCard data={data} />
      {/*
        Keyed by the saved bars so the inputs start again from them whenever they change: a form
        still holding the numbers it opened with would save over another instructor's change. Each
        card is keyed on its own numbers only, so saving one does not clear the other's edits.
      */}
      <BarsCard
        key={JSON.stringify({ ...data.bars, gcf: null })}
        programId={data.program.id}
        bars={data.bars}
      />
      <GcfCard key={JSON.stringify(data.bars.gcf)} programId={data.program.id} bars={data.bars} />
      <CoursesCard data={data} courses={courses} />
      <ProgramInstructors data={data} />
      <EnrollmentCard data={data} expected={expected} activeFellows={activeFellows} />
      <CohortsCard data={data} cohorts={cohorts} memberships={memberships} />
      <ArchiveCard data={data} />
      {/*
        Only on an archived program, and only for whoever owns it — the same two conditions the
        procedures enforce. A control that can destroy a year and then refuses is worse than one that
        is not there.
      */}
      {archived && data.callerActsAsOwner && <DeleteProgramCard data={data} />}
    </div>
  );
}

/** What `NewCourseDialog` needs to offer a course to copy from. */
type CopyableCourses = React.ComponentProps<typeof NewCourseDialog>["courses"];

/** Whoever the program belongs to, for the sentences that have to name them. */
function ownerNameIn(data: Data): string {
  const owner = data.program.instructors.find((row) => row.user.id === data.ownerId);
  return owner ? displayNameOf(owner.user, "its owner") : "its owner";
}

/**
 * What this program is: its name and term, when it was started, which fellowship it runs, and
 * whether it is a rehearsal.
 *
 * The name and the term are read-only, and the doc comment above says why. They are shown rather
 * than left off the screen because the term is what tells two years of one program apart everywhere
 * else in the application — in the switcher, in every breadcrumb, in the name of every exported
 * file — and a screen called Settings that did not show it would be the one place the reader could
 * not check it.
 *
 * The discipline and the test flag live in this card rather than in cards of their own because all
 * four are facts about what the program *is*, where the courses, the instructors and the archive
 * below are things it *does*.
 */
function IdentityCard({ data }: { data: Data }) {
  return (
    <section
      id="program"
      className="scroll-mt-(--outline-offset) flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">{data.program.name}</h2>
        <p className="text-xs text-muted-foreground">
          {data.program.term} · started {formatDate(data.program.createdAt)} ·{" "}
          {countLabel(data.program.instructors.length, "instructor")}
        </p>
        <p className="text-xs text-muted-foreground">
          The name and term cannot be changed. If either is wrong, create the program again.
        </p>
      </div>
      <DisciplineField data={data} />
      <RuleSetField data={data} />
      <TestProgramField data={data} />
    </section>
  );
}

/**
 * Which fellowship this program runs, and so which competencies its fellows set goals against.
 *
 * **A field, where the name and the term above are facts.** Those two are half of the program's
 * identity each; this one decides which part of the competency list the goal picker offers, and
 * nothing else. Changing it does not touch a goal already set: a goal keeps its own copy of the
 * wording it was built on, so a fellow moved between fellowships keeps reading exactly what they
 * wrote.
 *
 * Saved on choosing rather than behind a Save button, which is the one-control-one-act shape: the
 * select has nothing to be submitted alongside.
 */
function DisciplineField({ data }: { data: Data }) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const save = useMutation(
    trpc.programs.setDiscipline.mutationOptions(
      settled({
        onSuccess: (result) =>
          toast.success(
            `Fellows of this program now set goals from the ${
              DISCIPLINE_META[result.discipline].label
            } competencies.`,
          ),
      }),
    ),
  );

  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium" htmlFor="discipline">
        Discipline
      </label>
      <Select
        value={data.program.discipline}
        items={DISCIPLINE_ITEMS}
        onValueChange={(value) =>
          value && save.mutate({ programId: data.program.id, discipline: value as Discipline })
        }
      >
        <SelectTrigger id="discipline" className="w-full sm:w-72" disabled={save.isPending}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {DISCIPLINES.map((option) => (
            <SelectItem key={option} value={option}>
              {DISCIPLINE_META[option].label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        Decides which{" "}
        <Link href={competenciesHref()} className="underline underline-offset-2">
          competencies
        </Link>{" "}
        fellows set goals against. Changing it does not change goals already set.
      </p>
    </div>
  );
}

/**
 * The grading rules every report in this program follows: the tone, the layout, the labels.
 *
 * **An admin's field; everybody else reads it.** A rubric follows the program's rules unless it
 * names its own, so this one choice is the voice of nearly every report the program sends. A
 * program with none cannot use AI grading at all, and the assignment form and the review screen
 * both say to ask an admin — which is why the field is shown to an instructor rather than hidden:
 * they need to see that it is empty and whose call it is.
 *
 * Saved on choosing, like the discipline above. Takes effect on the next report generated; a
 * draft already written keeps the version it was written against.
 */
function RuleSetField({ data }: { data: Data }) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const ruleSets = useQuery(trpc.rubrics.listRuleSets.queryOptions());
  const save = useMutation(
    trpc.programs.setRuleSet.mutationOptions(
      settled({
        onSuccess: (result) =>
          toast.success(
            result.ruleSetId
              ? "Reports in this program now follow those rules."
              : "This program has no grading rules, so AI grading is off until an admin chooses some.",
          ),
      }),
    ),
  );

  const current = ruleSets.data?.find((ruleSet) => ruleSet.id === data.program.ruleSetId) ?? null;

  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium" htmlFor="rule-set">
        Grading rules
      </label>
      {data.callerIsAdmin ? (
        <Select
          value={data.program.ruleSetId ?? ""}
          onValueChange={(value) =>
            save.mutate({ programId: data.program.id, ruleSetId: value || null })
          }
          items={Object.fromEntries(
            (ruleSets.data ?? []).map((ruleSet) => [ruleSet.id, ruleSet.name]),
          )}
        >
          <SelectTrigger
            id="rule-set"
            className="w-full sm:w-72"
            disabled={save.isPending || ruleSets.isPending}
          >
            <SelectValue placeholder="None chosen" />
          </SelectTrigger>
          <SelectContent>
            {(ruleSets.data ?? []).map((ruleSet) => (
              <SelectItem key={ruleSet.id} value={ruleSet.id}>
                {ruleSet.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <p id="rule-set" className="text-sm">
          {current ? current.name : data.program.ruleSetId ? "Chosen" : "None chosen"}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        The voice every report in this program is written in — see{" "}
        <Link href={rubricsHref()} className="underline underline-offset-2">
          Rubrics
        </Link>
        . {data.callerIsAdmin ? "Only an admin can change it." : "An admin chooses it."}{" "}
        {data.program.ruleSetId === null
          ? "Until one is chosen, no assignment in this program can be graded by AI."
          : "Changing it reaches every report generated from now on."}
      </p>
    </div>
  );
}

/**
 * Whether this program is a rehearsal.
 *
 * **It changes the Salesforce feed and nothing else**, and marking a real program by mistake is
 * silent: the feed simply stops carrying the term, nothing in this application looks any different,
 * and Salesforce keeps whatever it already holds. So the sentence states which of the two a reader
 * is looking at and names the consequence rather than the setting.
 */
function TestProgramField({ data }: { data: Data }) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const isTest = data.program.isTest;

  const setTest = useMutation(
    trpc.programs.setTest.mutationOptions(
      settled({
        onSuccess: (result) =>
          toast.success(
            result.isTest
              ? `${result.name} is a test program. Nothing in it is sent to Salesforce.`
              : `${result.name} is a real program again, and will be sent to Salesforce.`,
          ),
      }),
    ),
  );

  return (
    <div className="flex flex-col gap-2">
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        disabled={setTest.isPending}
        onClick={() => setTest.mutate({ programId: data.program.id, isTest: !isTest })}
      >
        <FlaskConical data-icon="inline-start" />
        {isTest ? "Mark as a real program" : "Mark as a test program"}
      </Button>
      <p className="text-xs text-muted-foreground">
        {isTest
          ? "Nothing in this program is sent to Salesforce."
          : "Mark as a test to keep this program out of Salesforce."}
      </p>
    </div>
  );
}

/** Every figure with a bar, in the order the Performance tab draws its columns. */
const BAR_FIELDS: {
  key: string;
  label: string;
  read: (bars: Bars) => number;
  write: (bars: Bars, value: number) => Bars;
}[] = [
  {
    key: "attendance",
    label: "Attendance",
    read: (bars) => bars.attendance,
    write: (bars, attendance) => ({ ...bars, attendance }),
  },
  {
    key: "arrivals",
    label: "On-time Arrivals",
    read: (bars) => bars.arrivals,
    write: (bars, arrivals) => ({ ...bars, arrivals }),
  },
  {
    key: "deadlines",
    label: "Deadlines Hit",
    read: (bars) => bars.deadlines,
    write: (bars, deadlines) => ({ ...bars, deadlines }),
  },
  {
    key: "submitted",
    label: "Assignments Submitted",
    read: (bars) => bars.submitted,
    write: (bars, submitted) => ({ ...bars, submitted }),
  },
  ...(["MODULE", "PROJECT", "ASSESSMENT"] as const).map((category) => ({
    key: category,
    label: completedTitle(category),
    read: (bars: Bars) => bars.completion[category],
    write: (bars: Bars, value: number) => ({
      ...bars,
      completion: { ...bars.completion, [category]: value },
    }),
  })),
];

/**
 * The share of each figure a fellow must reach to meet the bar.
 *
 * **Above the courses because it is read before them**: it decides the color of every figure on
 * the Performance tab and every flag on a fellow's Trends card, in every course of the program.
 * Saved together behind one button, because the seven numbers are one standard and a reader
 * changing two of them should not see the tab recolored halfway.
 */
function BarsCard({ programId, bars }: { programId: string; bars: Bars }) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const [values, setValues] = React.useState(() =>
    Object.fromEntries(BAR_FIELDS.map((field) => [field.key, String(field.read(bars))])),
  );

  const save = useMutation(
    trpc.programs.setBars.mutationOptions(
      settled({ onSuccess: () => toast.success("The bars are saved.") }),
    ),
  );

  const parsed = BAR_FIELDS.map((field) => Number(values[field.key]));
  const valid = parsed.every((value) => Number.isInteger(value) && value >= 1 && value <= 100);
  const changed = BAR_FIELDS.some((field, index) => parsed[index] !== field.read(bars));

  return (
    <section
      id="bars"
      className="scroll-mt-(--outline-offset) flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <h2 className="text-sm font-medium">Bar for each figure</h2>

      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          const next = BAR_FIELDS.reduce(
            (built, field, index) => field.write(built, parsed[index]!),
            bars,
          );
          save.mutate({ programId, bars: next });
        }}
      >
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {BAR_FIELDS.map((field) => (
            <label key={field.key} className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium">{field.label}</span>
              <span className="flex items-center gap-1.5 text-sm">
                <Input
                  value={values[field.key]}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      [field.key]: event.target.value.replace(/\D/g, "").slice(0, 3),
                    }))
                  }
                  inputMode="numeric"
                  className="w-16 text-right"
                />
                %
              </span>
            </label>
          ))}
        </div>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={!valid || !changed || save.isPending}
        >
          Save
        </Button>
      </form>

      <p className="text-xs text-muted-foreground">
        A fellow with any figure under its bar is in Not meeting the bar on the Performance tab, and
        the figure is flagged on their Trends card. A change recolors every date range, earlier ones
        included. Each bar is a whole number from 1 to 100.
      </p>
    </section>
  );
}

/**
 * The GCF requirement: whether this program has one, the score each kind of sitting must reach,
 * and how many sittings must reach it.
 *
 * **Its own card and its own Save**, because it is a yes-or-no about the program before it is a
 * set of numbers, and most programs answer no. Off, the three numbers are kept and only the switch
 * matters: GCF leaves the menu, the Performance and Trends tabs, and every fellow's record.
 */
function GcfCard({ programId, bars }: { programId: string; bars: Bars }) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const [required, setRequired] = React.useState(bars.gcf.required);
  const [values, setValues] = React.useState({
    proctored: String(bars.gcf.proctored),
    mock: String(bars.gcf.mock),
    minimum: String(bars.gcf.minimum),
  });

  const save = useMutation(
    trpc.programs.setBars.mutationOptions(
      settled({ onSuccess: () => toast.success("The GCF requirement is saved.") }),
    ),
  );

  const next = {
    required,
    proctored: Number(values.proctored),
    mock: Number(values.mock),
    minimum: Number(values.minimum),
  };
  const within = (value: number, min: number, max: number) =>
    Number.isInteger(value) && value >= min && value <= max;
  const valid =
    within(next.proctored, PROCTORED_SCALE.min, PROCTORED_SCALE.max) &&
    within(next.mock, 1, MOCK_MAX) &&
    within(next.minimum, 1, 50);
  const changed = (["required", "proctored", "mock", "minimum"] as const).some(
    (key) => next[key] !== bars.gcf[key],
  );

  const field = (key: "proctored" | "mock" | "minimum", label: string) => (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium">{label}</span>
      <Input
        value={values[key]}
        disabled={!required}
        onChange={(event) =>
          setValues((current) => ({
            ...current,
            [key]: event.target.value.replace(/\D/g, "").slice(0, 4),
          }))
        }
        inputMode="numeric"
        className="w-20 text-right"
      />
    </label>
  );

  return (
    <section
      id="gcf"
      className="scroll-mt-(--outline-offset) flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <h2 className="text-sm font-medium">GCF requirement</h2>

      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          save.mutate({ programId, bars: { ...bars, gcf: next } });
        }}
      >
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={required} onCheckedChange={(value) => setRequired(value === true)} />
          Fellows in this program must pass the GCF
        </label>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          {field("proctored", "Proctored score to reach")}
          {field("mock", "Mock score to reach")}
          {field("minimum", "Passing sittings needed")}
        </div>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={!valid || !changed || save.isPending}
        >
          Save
        </Button>
      </form>

      <p className="text-xs text-muted-foreground">
        Turning this on adds GCF to the program menu and to the Performance and Trends tabs, and
        shows it on every fellow&apos;s record. A sitting counts once it reaches the score for its
        kind, and a sitting with an integrity flag never counts. A proctored score runs from{" "}
        {PROCTORED_SCALE.min} to {PROCTORED_SCALE.max}, and a mock score from 1 to {MOCK_MAX}.
      </p>
    </section>
  );
}

/** One course's row, drawn the same whether or not there is a handle in front of it. */
function CourseRow({ course }: { course: Data["program"]["courses"][number] }) {
  return (
    <Link
      href={triageHref(course.id)}
      className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm hover:bg-muted/50"
    >
      <span className="min-w-0 flex-1 truncate font-medium">{course.name}</span>
      <code className="shrink-0 font-mono text-xs text-muted-foreground">{course.slug}</code>
      {course.archivedAt !== null ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <Archive className="size-3" />
          Archived
        </span>
      ) : course.publishedAt === null ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
          <EyeOff className="size-3" />
          Not published
        </span>
      ) : (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <Eye className="size-3" />
          Visible
        </span>
      )}
    </Link>
  );
}

/**
 * The courses of this program, in the order they are read in, which the owner sets by dragging.
 *
 * **This is where a course is created**, and not the course list. Publication
 * is shown and not set here: it is the course's own control, on the course's own settings screen.
 *
 * **The order reaches every list of them** — this card, and the sidebar for every instructor and
 * every fellow of the program. It was creation order everywhere before, which made the order an
 * accident of which course somebody happened to add first.
 *
 * **Only the owner may change it, and only the handle drags.** Ownership is a program fact, so a
 * co-teaching instructor sees the list exactly as it is drawn for a fellow: rows that are links and
 * nothing else. The handle is separate from the link for the reason `SortableList` gives — a
 * row-wide drag listener and a navigation on the same element fight each other.
 */
function CoursesCard({ data, courses }: { data: Data; courses: CopyableCourses }) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const fromServer = data.program.courses;
  const serverOrder = fromServer.map((course) => course.id).join(" ");

  /*
    The order to draw while a move is in flight, or null when the server's own order is the one to
    draw. A drag has to move the row under the pointer immediately, and this screen is server
    rendered — `settled()` refreshes it, which is a round trip, and a list that waited for it would
    spring back under the hand that moved it.

    `basedOn` is what retires the local order: when a refresh brings a different list, whatever
    this held is about a list that no longer exists. That covers the move landing, and it covers
    somebody else adding or removing a course while this was open.
  */
  const [dragged, setDragged] = React.useState<string[] | null>(null);
  const [basedOn, setBasedOn] = React.useState(serverOrder);

  if (basedOn !== serverOrder) {
    setBasedOn(serverOrder);
    setDragged(null);
  }

  const reorder = useMutation(
    trpc.courses.reorder.mutationOptions(
      settled({
        /*
          Put the order back and say why. The procedure's own refusal reads "Reload the page and try
          again — someone may have added or removed one", which is the case this is for.
        */
        onError: (error) => {
          setDragged(null);
          toast.error(error.message);
        },
      }),
    ),
  );

  const byId = new Map(fromServer.map((course) => [course.id, course]));
  const ordered = (dragged ?? fromServer.map((course) => course.id))
    .map((id) => byId.get(id))
    .filter((course) => course !== undefined);

  /* Nothing to drag with one row, and nothing to offer somebody who would be refused. */
  const mayReorder = data.callerActsAsOwner && ordered.length > 1;

  function move(ids: string[]) {
    setDragged(ids);
    reorder.mutate({ programId: data.program.id, courseIds: ids });
  }

  const list = (
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
      {ordered.map((course) =>
        mayReorder ? (
          <SortableRow key={course.id} id={course.id} label={course.name} as="li">
            {(handle) => (
              <div className="flex items-center bg-background pl-2">
                {handle}
                <CourseRow course={course} />
              </div>
            )}
          </SortableRow>
        ) : (
          <li key={course.id} className="flex">
            <CourseRow course={course} />
          </li>
        ),
      )}
    </ul>
  );

  return (
    <section
      id="courses"
      className="scroll-mt-(--outline-offset) flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">Courses</h2>
          <p className="text-xs text-muted-foreground">
            Everyone on the roster is automatically enrolled in every published course.
          </p>
        </div>
        <NewCourseDialog programId={data.program.id} term={data.program.term} courses={courses} />
      </div>

      {ordered.length === 0 ? (
        <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">
          No courses yet. Add one, or copy last year&apos;s.
        </p>
      ) : mayReorder ? (
        <>
          {/*
            `announce` is given an id because that is all `SortableList` has; the name is what an
            instructor needs to hear.
          */}
          <SortableList
            ids={ordered.map((course) => course.id)}
            onReorder={move}
            announce={(id) => byId.get(id)?.name ?? "this course"}
          >
            {list}
          </SortableList>
          <p className="text-xs text-muted-foreground">
            The order here is how it will appear for everyone.
          </p>
        </>
      ) : (
        list
      )}
    </section>
  );
}

/**
 * Who may join this program, and the link that enrolls them.
 *
 * **The expected list above the join link, because it is the first step rather than an extra
 * one**: the link admits nobody who is not on this list, so an instructor who meets the link first
 * has a program that silently refuses everybody they send it to.
 */
function EnrollmentCard({
  data,
  expected,
  activeFellows,
}: {
  data: Data;
  expected: Expected;
  activeFellows: number;
}) {
  return (
    <section
      id="enrollment"
      className="scroll-mt-(--outline-offset) flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">Enrollment</h2>
        <p className="text-xs text-muted-foreground">
          Who is expected, and the link that enrolls them. Enrolled fellows are on the Fellows
          screen.
        </p>
      </div>
      <ExpectedStudents programId={data.program.id} entries={expected} />
      <JoinLinkCard
        programId={data.program.id}
        joinToken={data.program.joinToken}
        active={activeFellows}
      />
    </section>
  );
}

/**
 * Dividing the roster among instructors.
 *
 * **Never narrowed by anybody's cohort filter**, which is the point of it being here rather than
 * under the picker on the Fellows screen: a list narrowed to one cohort could not show the fellow
 * who is in none, who is exactly who somebody opens this to place.
 */
function CohortsCard({
  data,
  cohorts,
  memberships,
}: {
  data: Data;
  cohorts: Cohorts;
  memberships: Memberships;
}) {
  return (
    <section
      id="cohorts"
      className="scroll-mt-(--outline-offset) flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <h2 className="text-sm font-medium">Cohorts</h2>
      <CohortManager programId={data.program.id} data={cohorts} memberships={memberships} />
    </section>
  );
}

/**
 * Retiring a whole program, or bringing it back.
 *
 * Two clicks to archive and one to unarchive, deliberately asymmetric. Archiving is the one that
 * changes what every fellow on the roster sees, in every course at once, so it says what it will do
 * first; unarchiving only undoes it, and a confirmation on an undo is a confirmation nobody reads.
 *
 * **It reaches every course.** Archiving one course of the year is that course's own control, and it
 * is the right one for a prework course that ends in September while the fellowship runs on. This is
 * for the end of the year itself.
 *
 * **The owner's, in both directions.** Reopening is the same gate because it is the same mutation
 * with a boolean, and the consequence is worth stating: a co-teacher can read an archived
 * program in full and cannot bring it back.
 */
function ArchiveCard({ data }: { data: Data }) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const [confirming, setConfirming] = React.useState(false);

  const archived = data.program.archivedAt !== null;

  const setArchived = useMutation(
    trpc.programs.setArchived.mutationOptions(
      settled({
        onSuccess: (result) => {
          toast.success(
            result.archivedAt === null
              ? `${result.name} is active again.`
              : `${result.name} is archived.`,
          );
          setConfirming(false);
        },
      }),
    ),
  );

  const courseCount = data.program.courses.length;

  return (
    <section
      id="archive"
      className="scroll-mt-(--outline-offset) flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">
          {archived ? "Reopen" : "Archive"} {data.program.term}
        </h2>
        {!archived && (
          <p className="text-xs text-muted-foreground">
            Archives all {countLabel(courseCount, "course")}. Fellows keep their feedback, but
            nothing new can be handed in. This can be undone.
          </p>
        )}
      </div>

      {!data.callerActsAsOwner ? (
        /*
          Said rather than shown as a disabled button. A control that cannot be used is a question —
          is it broken, am I doing it wrong — and the answer here is a fact about who to ask.
        */
        <p className="text-xs text-muted-foreground">
          Only {ownerNameIn(data)}, the owner, can {archived ? "reopen" : "archive"} this program.
        </p>
      ) : archived ? (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          disabled={setArchived.isPending}
          onClick={() => setArchived.mutate({ programId: data.program.id, archived: false })}
        >
          <RotateCcw data-icon="inline-start" />
          Reopen this program
        </Button>
      ) : confirming ? (
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={setArchived.isPending}
            onClick={() => setArchived.mutate({ programId: data.program.id, archived: true })}
          >
            Archive — fellows keep their feedback
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => setConfirming(true)}
        >
          <Archive data-icon="inline-start" />
          Archive this program
        </Button>
      )}
    </section>
  );
}

/**
 * Deleting a program, which is the largest thing in this application that cannot be undone.
 *
 * **The counts come first and the confirmation second.** "This cannot be undone" is a generality
 * nobody reads; "4 courses, 24 fellows, 187 submissions, 143 released grades" is a sentence somebody
 * can weigh, and it is read before the box that unlocks the button rather than beside it.
 *
 * **The term is what has to be typed, not the name.** A program runs every year under the
 * same name, so typing "Software Engineering Fellowship" would confirm the wrong year as readily as
 * the right one — and the term is the thing that is unique to this one. That is the mirror image of
 * deleting a course, which asks for the short name because a program runs the same courses every
 * year. The procedure is what enforces it; this only decides when to offer the button.
 */
function DeleteProgramCard({ data }: { data: Data }) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");

  // Only when asked for. It counts a year's worth of submissions, and this card sits at the bottom
  // of a screen most people open for the lateness rule.
  const impact = useQuery({
    ...trpc.programs.removalImpact.queryOptions({ programId: data.program.id }),
    enabled: open,
  });

  const remove = useMutation(
    trpc.programs.remove.mutationOptions(
      settled({
        onSuccess: (result) => {
          /*
            What was destroyed, and what was not. The two leftovers are named rather than implied —
            the repositories are still on GitHub and the files that would not go are in a bucket
            nothing points at any more, so this message is the only record of either.
          */
          const parts = [
            `${result.name} · ${result.term} is gone`,
            `${result.courses} ${result.courses === 1 ? "course" : "courses"}`,
            `${result.enrollments} ${result.enrollments === 1 ? "fellow" : "fellows"}`,
            `${result.submissions} ${result.submissions === 1 ? "submission" : "submissions"}`,
          ];
          if (result.orphanedRepositories.length > 0) {
            parts.push(
              `${result.orphanedRepositories.length} GitHub ${
                result.orphanedRepositories.length === 1 ? "repository is" : "repositories are"
              } untouched`,
            );
          }
          if (result.uploadsLeftBehind.length > 0) {
            parts.push(`${result.uploadsLeftBehind.length} uploaded files could not be removed`);
          }
          toast.success(parts.join(" · "), { duration: 12_000 });
          router.push(programsHref());
        },
      }),
    ),
  );

  const ready =
    typed.trim() !== "" && impact.data?.confirm.toLowerCase() === typed.trim().toLowerCase();

  if (!open) {
    return (
      <section
        id="delete"
        className="scroll-mt-(--outline-offset) flex flex-col gap-3 rounded-lg border border-destructive/40 p-4"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">Delete this program</h2>
          <p className="text-xs text-muted-foreground">
            Permanently deletes {data.program.name} · {data.program.term}: every course, assignment,
            submission, and grade, the roster, and the attendance record. This cannot be undone.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="self-start text-destructive hover:text-destructive"
          onClick={() => setOpen(true)}
        >
          <Trash2 data-icon="inline-start" />
          Delete this program
        </Button>
      </section>
    );
  }

  return (
    <section
      id="delete"
      className="scroll-mt-(--outline-offset) flex flex-col gap-3 rounded-lg border border-destructive/40 p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">
          Delete {data.program.name} · {data.program.term}?
        </h2>
        <p className="text-xs text-muted-foreground">This cannot be undone.</p>
      </div>

      {impact.isPending ? (
        <p className="text-xs text-muted-foreground">Counting what would go…</p>
      ) : impact.data ? (
        <>
          <dl className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-sm">
            <Detail
              label="Courses"
              value={`${countLabel(impact.data.courses, "course")}, and everything in them`}
            />
            <Detail
              label="Roster"
              value={`${countLabel(impact.data.enrollments, "enrollment")} in ${countLabel(
                impact.data.cohorts,
                "cohort",
              )}`}
            />
            <Detail
              label="Attendance"
              value={`${countLabel(impact.data.attendanceSessions, "day")}, ${countLabel(
                impact.data.attendanceRecords,
                "record",
              )}`}
            />
            <Detail
              label="Submissions"
              value={`${impact.data.submissions}, of which ${impact.data.releasedGrades} carry a released grade`}
            />
            <Detail
              label="Also"
              value={`${countLabel(impact.data.instructors, "instructor row")}, ${countLabel(
                impact.data.drafts,
                "grading draft",
              )}, ${countLabel(impact.data.testRuns, "test run")}, ${countLabel(
                impact.data.uploadedFiles,
                "uploaded file",
              )}`}
            />
            {/*
              Named rather than counted silently, because this is the one thing here that survives: a
              fellow's repository holds their own work and they can reach it on GitHub whether or not
              this application still knows about it.
            */}
            <Detail
              label="Left alone"
              value={
                impact.data.repositories > 0
                  ? `${countLabel(impact.data.repositories, "GitHub repository")}, which stay exactly as they are`
                  : "No GitHub repositories were ever generated"
              }
            />
          </dl>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium" htmlFor="confirm-term">
              Type <code className="font-mono">{impact.data.confirm}</code> to confirm
            </label>
            <Input
              id="confirm-term"
              value={typed}
              autoComplete="off"
              placeholder={impact.data.confirm}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        </>
      ) : (
        <p className="text-xs text-destructive">
          {impact.error?.message ?? "Could not read what deleting this would destroy."}
        </p>
      )}

      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          className="text-destructive hover:text-destructive"
          disabled={!ready || remove.isPending}
          onClick={() => remove.mutate({ programId: data.program.id, confirmTerm: typed.trim() })}
        >
          {remove.isPending && <Loader2 data-icon="inline-start" className="animate-spin" />}
          Delete this program permanently
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={remove.isPending}
          onClick={() => {
            setOpen(false);
            setTyped("");
          }}
        >
          Keep it
        </Button>
      </div>
    </section>
  );
}
