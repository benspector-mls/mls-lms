"use client";

// A client component because the tooltips are. `triage-overview.tsx` is a server component and
// renders these badges, which is allowed — a server component may render a client one — but the
// directive has to be here or the Base UI tooltip's hooks run in the wrong place.
import {
  AlertTriangle,
  Blocks,
  BookOpen,
  Check,
  CircleCheck,
  ClipboardCheck,
  Code,
  FileText,
  Files,
  Link as LinkIcon,
  NotebookText,
  PlayCircle,
  Upload,
  Users,
} from "lucide-react";
import type * as React from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { handInMethodsFor, type HandInShape } from "@/lib/assignments/spec";
import { MARKER_META, type DevelopmentMarker } from "@/lib/coaching";
import { CATEGORY_META } from "@/lib/course-units";
import type {
  AttendanceStatus,
  CheckLevel,
  CourseUnitCategory,
  GradingDraftStatus,
  ResourceKind,
  SubmissionStatus,
} from "@/lib/generated/prisma/enums";
import { CATEGORY_LABEL, LEVEL_DEFINITION, LEVEL_NAME, levelCategory } from "@/lib/checks/levels";
import { RESOURCE_KIND_LABEL } from "@/lib/resources/spec";
import {
  assignmentKindMeta,
  ATTENDANCE_STATUS_META,
  completionMeta,
  CONFIDENCE_META,
  DRAFT_STATUS_META,
  flagMeta,
  formatDate,
  formatDueDateShort,
  formatPercent,
  LATENESS_META,
  meetsCompletionThreshold,
  STUDENT_STATUS_META,
  SUBMISSION_STATUS_META,
  TONE_CLASSES,
  type StatusMeta,
} from "@/lib/status";
import { lateness, type LatenessFacts } from "@/lib/submissions/hand-in";
import { cn } from "@/lib/utils";

/**
 * Wraps a badge in its own explanation.
 *
 * A real tooltip rather than the native `title` these used to carry. `title` waits about a
 * second and renders as an unstyled system tooltip, which for a vocabulary of eighteen flag
 * codes meant the explanation existed and nobody found it.
 *
 * The trigger is `render`ed as the badge itself rather than wrapped in a button, so the markup
 * stays one element and the badge keeps its own layout.
 *
 * **What this deliberately does not do is add a tab stop.** Base UI's trigger defaults to a
 * `button`, but rendered as a `span` it gains no `tabIndex`, so the tooltip opens on hover and
 * not on focus — the same reach the `title` it replaces had. Making each pill focusable would
 * put four to eight tab stops in front of the controls that actually do something on this
 * screen, which is a worse trade for a keyboard user than the explanation is worth. If the flag
 * vocabulary ever needs to be readable without a pointer, a legend listing all of them is the
 * better answer than eighteen tab stops.
 *
 * No description means no tooltip, rather than an empty one.
 */
function WithExplanation({
  description,
  children,
}: {
  description?: string;
  children: React.ReactElement;
}) {
  if (!description) return children;

  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{description}</TooltipContent>
    </Tooltip>
  );
}

function BadgeShell({
  meta,
  className,
  children,
}: {
  meta: StatusMeta;
  className?: string;
  /** Drawn in place of `meta.label`, for a badge that carries a mark beside its words. */
  children?: React.ReactNode;
}) {
  return (
    <WithExplanation description={meta.description}>
      <span
        className={cn(
          "inline-flex cursor-help items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
          TONE_CLASSES[meta.tone],
          className,
        )}
      >
        {children ?? meta.label}
      </span>
    </WithExplanation>
  );
}

/**
 * Where an answer to a check for understanding sits: three dots, filled as far as its category.
 *
 * **Deliberately without colour.** Every other badge here is a verdict — late, missing, approved —
 * and its tone says so. A check is not a verdict, and red, amber, and green would lend it stakes it
 * is designed not to have. So this is the neutral pill with a small scale on it: one dot filled for
 * Blocked, two for Understands facts, three for Making connections.
 *
 * Its own component rather than a `BadgeShell` because its tooltip and padding change with
 * `dotsOnly`, which a `StatusMeta` has no way to say. The SOLO name and its definition are in the
 * tooltip, so a fellow is not shown the jargon unless they go looking for it. Both sides of the application use this one badge.
 */
export function CheckLevelBadge({
  level,
  dotsOnly = false,
  className,
}: {
  level: CheckLevel;
  /**
   * Only the dots, with the category moved into the tooltip. For a table, where a legend beneath it
   * says what the dots mean and a column of repeated labels would crowd out the answers.
   */
  dotsOnly?: boolean;
  className?: string;
}) {
  const category = levelCategory(level);
  const definition = `${LEVEL_NAME[level]}: ${LEVEL_DEFINITION[level]}`;

  return (
    <WithExplanation
      description={dotsOnly ? `${CATEGORY_LABEL[category]}. ${definition}` : definition}
    >
      <span
        className={cn(
          "inline-flex cursor-help items-center gap-1.5 rounded-full border py-0.5 text-xs font-medium whitespace-nowrap",
          dotsOnly ? "px-1.5" : "px-2",
          TONE_CLASSES.neutral,
          className,
        )}
      >
        <CheckLevelDots category={category} />
        <span className="sr-only">Level {category} of 3: </span>
        {dotsOnly ? (
          <span className="sr-only">{CATEGORY_LABEL[category]}</span>
        ) : (
          CATEGORY_LABEL[category]
        )}
      </span>
    </WithExplanation>
  );
}

/** Three dots, filled as far as a category. Also what the legend beneath a table of levels draws. */
export function CheckLevelDots({ category }: { category: 1 | 2 | 3 }) {
  return (
    <span aria-hidden="true" className="flex items-center gap-0.5">
      {[1, 2, 3].map((dot) => (
        <span
          key={dot}
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            dot <= category ? "bg-foreground/70" : "border border-muted-foreground/50",
          )}
        />
      ))}
    </span>
  );
}

/**
 * How sure the model was about a section.
 *
 * Through the same badge as everything else. It used to be assembled at the call site from
 * `TONE_CLASSES` directly, which is how it ended up as the one pill on the review screen with
 * no explanation at all — there was no `description` for it to show.
 */
export function ConfidenceBadge({
  confidence,
  className,
}: {
  confidence: "HIGH" | "LOW";
  className?: string;
}) {
  return <BadgeShell meta={CONFIDENCE_META[confidence]} className={className} />;
}

/**
 * `audience` is not decoration. The instructor vocabulary names states the student must
 * never be shown — a pipeline failure is not the student's problem to read about — so
 * every student-facing use has to pass it explicitly.
 */
export function SubmissionStatusBadge({
  status,
  audience = "instructor",
  className,
}: {
  status: SubmissionStatus;
  audience?: "instructor" | "student";
  className?: string;
}) {
  const meta =
    audience === "student" ? STUDENT_STATUS_META[status] : SUBMISSION_STATUS_META[status];
  return <BadgeShell meta={meta} className={className} />;
}

/**
 * Whether work arrived late, and the deadline agreed with an instructor where there is one.
 *
 * **Draws nothing for work that was on time with no extension**, which is why this returns null
 * rather than a badge saying so: the common case earns no pill, and a row with nothing on it reads
 * correctly.
 *
 * **The extension is drawn whenever one was agreed, not only when the work needed it.** An
 * instructor scanning the queue for who was given more time has to find every one of them: the
 * fellow who has not handed in yet, the one who handed in before the class deadline anyway, and
 * the one who missed the agreed date too. Drawn only for work that arrived between the two
 * deadlines, as the `extended` verdict is, the badge would leave all three out. The date is on it
 * because the date is what an instructor chasing a fellow needs next. This badge is drawn only on
 * instructor screens; a fellow's own page names the verdict through `LATENESS_META` instead.
 *
 * Takes the columns rather than a verdict, so no caller has to remember which they are or how they
 * combine. That was the failure this replaces — lateness was written out at six call sites as
 * `isLate && <Badge>Late</Badge>`, and every one of them would have had to learn about extensions
 * separately.
 *
 * The deadline is a separate prop because it belongs to the assignment rather than to the row, and
 * a caller passing the wrong one — a fellow's agreed date in place of the class's — would quietly
 * turn every extension into an on-time hand-in.
 */
export function LatenessBadge({
  dueAt,
  submission,
  className,
}: {
  /** The assignment's own deadline. Taken separately because it is not a column on the row. */
  dueAt: Date | string | null;
  submission: Omit<LatenessFacts, "dueAt"> | null | undefined;
  className?: string;
}) {
  if (!submission) return null;

  const verdict = lateness({ ...submission, dueAt });
  const extendedDueAt =
    submission.extendedDueAt == null ? null : new Date(submission.extendedDueAt);

  return (
    <>
      {verdict === "late" && <BadgeShell meta={LATENESS_META.late} className={className} />}
      {extendedDueAt && (
        <BadgeShell
          meta={{
            ...LATENESS_META.extended,
            label: `Extended to ${formatDueDateShort(extendedDueAt)}`,
            description:
              verdict === "extended"
                ? LATENESS_META.extended.description
                : "A later deadline agreed with an instructor.",
          }}
          className={className}
        />
      )}
    </>
  );
}

/**
 * Where a fellow stands on one goal, or the quiet statement that nobody has assessed it yet.
 *
 * The null state is a pill rather than nothing, because on a list of goals an absent badge reads
 * as a rendering failure where "Not yet assessed" reads as a fact — a new goal is an agreement,
 * not a judgment, and the marker arrives in a later conversation.
 */
export function GoalMarkerBadge({
  marker,
  className,
}: {
  marker: DevelopmentMarker | null;
  className?: string;
}) {
  const meta =
    marker === null
      ? {
          label: "Not yet assessed",
          tone: "neutral" as const,
          description:
            "A new goal is an agreement, not a judgment — the marker arrives in a later conversation.",
        }
      : MARKER_META[marker];

  return <BadgeShell meta={meta} className={className} />;
}

/**
 * That the fellow has marked a goal completed, drawn beside the goal's marker badge and absent
 * while the goal is still being worked on. Both the fellow and an instructor read the
 * explanation, so the sentence names nobody.
 */
export function GoalCompletedBadge({
  completedAt,
  className,
}: {
  completedAt: Date | null;
  className?: string;
}) {
  if (completedAt === null) return null;

  return (
    <WithExplanation description={`Marked completed on ${formatDate(completedAt)}.`}>
      <span
        className={cn(
          "inline-flex cursor-help items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
          TONE_CLASSES.success,
          className,
        )}
      >
        <Check aria-hidden="true" className="size-3 shrink-0" />
        Completed
      </span>
    </WithExplanation>
  );
}

export function AttendanceStatusBadge({
  status,
  className,
}: {
  status: AttendanceStatus;
  className?: string;
}) {
  return <BadgeShell meta={ATTENDANCE_STATUS_META[status]} className={className} />;
}

export function DraftStatusBadge({
  status,
  score,
  completionThreshold,
  className,
}: {
  status: GradingDraftStatus;
  /** What the draft would record if released now. Shown only on a draft awaiting approval. */
  score?: { earned: number; possible: number } | null;
  /**
   * The assignment's completion threshold, as a share from 0 to 1. With a score, a draft that
   * meets it carries a check mark, and the tooltip says which side of it the draft falls on.
   */
  completionThreshold?: number;
  className?: string;
}) {
  const meta = DRAFT_STATUS_META[status];
  const awaitsApproval = status === "READY" || status === "NEEDS_MANUAL_REVIEW";
  if (score && awaitsApproval) {
    const label = `Draft ${score.earned}/${score.possible}`;
    if (completionThreshold === undefined) {
      return <BadgeShell meta={{ ...meta, label }} className={cn("tabular-nums", className)} />;
    }

    /*
      The rule approval applies, so the check mark predicts the Complete or Incomplete the row
      shows once this draft is released. Only a pass is marked: the score is printed beside it, so
      a draft without the mark is below the threshold rather than unknown.

      The verdict is also written out for a screen reader, which cannot see the mark and never
      reaches the tooltip, because these badges add no tab stop.
    */
    const meets = meetsCompletionThreshold(score.earned, score.possible, completionThreshold);
    const verdict = `${meets ? "Meets" : "Below"} the ${formatPercent(completionThreshold)} completion threshold.`;
    return (
      <BadgeShell
        meta={{ ...meta, label, description: `${meta.description} ${verdict}` }}
        className={cn("tabular-nums", className)}
      >
        {meets && (
          <Check
            aria-hidden="true"
            className={cn("size-3 shrink-0", completionMeta(true)?.className)}
          />
        )}
        {label}
        <span className="sr-only"> — {verdict}</span>
      </BadgeShell>
    );
  }
  return <BadgeShell meta={meta} className={className} />;
}

/**
 * A kind, as the icon that stands for it.
 *
 * **Deliberately not a badge, and outside the tone system every badge above uses.** Those
 * describe where a submission stands and are coloured accordingly; a kind never changes and
 * nothing is waiting on it, so colour would read as a state needing attention. It was a pill
 * carrying an icon and a word, and the word was the problem: on a row it sat between the title
 * and the controls at the end, so a list of fifty rows had fifty labels competing with the fifty
 * titles that are the reason anybody is reading. The icon alone, in front of the title, marks the
 * row without becoming another thing to read down.
 *
 * **The word is still there twice over.** A tooltip gives it to a pointer, and an `sr-only` span
 * gives it to a screen reader — which is what keeps this an abbreviation rather than a loss: an
 * icon nobody can expand is a glyph the reader has to guess at, and the pill it replaced did say
 * the word out loud.
 *
 * The tooltip is hover-only and adds no tab stop, for the reasons `WithExplanation` sets out.
 *
 * One shell for assignments and resources both. The two vocabularies differ and their maps live
 * apart, but a kind marker is one thing on both sides of the application — the same size, the
 * same colour, the same explanation on hover — and two of these would be two of them to keep in
 * step.
 */
function KindIcon({
  icon: Icon,
  label,
  description,
  className,
}: {
  icon: React.ElementType;
  /** The kind's name, read out where the icon cannot be seen. */
  label: string;
  /** What hovering says. The label on its own where there is nothing more to add. */
  description: string;
  className?: string;
}) {
  return (
    <WithExplanation description={description}>
      <span
        className={cn(
          "inline-flex shrink-0 cursor-help items-center text-muted-foreground",
          className,
        )}
      >
        <Icon aria-hidden="true" className="size-4" />
        <span className="sr-only">{label}</span>
      </span>
    </WithExplanation>
  );
}

/**
 * The icon for what a student hands in.
 *
 * A function rather than a `Record` keyed by kind, for the same reason `assignmentKindMeta` is:
 * a self-directed assignment is a link, a file, or either, and four kinds cannot key six
 * answers. `Files` is the either case — two sheets, one behind the other, reading as "more than
 * one form of the same thing" where `Upload` and `LinkIcon` each name exactly one.
 */
export function kindIconFor(assignment: HandInShape): React.ElementType {
  switch (assignment.kind) {
    case "REPO":
      return Code;
    case "GOOGLE_DRIVE":
      return FileText;
    case "SELF_DIRECTED": {
      const methods = handInMethodsFor(assignment);
      if (methods.includes("LINK") && methods.includes("FILE")) return Files;
      return methods.includes("FILE") ? Upload : LinkIcon;
    }
    // A tick, because the whole of a task is whether it is ticked. Every other icon here names
    // the shape of a thing handed in, and a task hands nothing in.
    case "TASK":
      return CircleCheck;
  }
}

/**
 * What a student hands in for this assignment.
 *
 * Shown to both audiences, and the same words to each: a student needs to know whether to
 * expect a repository or a document, and there is nothing about the answer they should not be
 * told. That is the exception rather than the rule on this screen — see
 * `SubmissionStatusBadge`, where the two vocabularies genuinely differ.
 *
 * The tooltip names the kind and then says how the work is handed in, because the second half is
 * the part that changes what a student does next — "a pull request from your own copy of a
 * repository" is an instruction, and "Code" on its own is a category.
 */
export function AssignmentKindIcon({
  assignment,
  className,
}: {
  assignment: HandInShape;
  className?: string;
}) {
  const meta = assignmentKindMeta(assignment);

  return (
    <KindIcon
      icon={kindIconFor(assignment)}
      label={meta.label}
      description={`${meta.label} — ${meta.description}`}
      className={className}
    />
  );
}

/**
 * What kind of unit this is: a module, a project, or an assessment.
 *
 * **On the header of the unit itself**, in front of its name, where the three currently differ
 * only by a grey word. A course page is eighteen sections of identical shape, and the icon is
 * what lets somebody find the project among them without reading every heading.
 *
 * No colour, for the reason `KindIcon` sets out above and `lib/status.ts` depends on: hue in this
 * application means a status that wants attention, and it is already spent on the six tones there.
 * A category is not a state — a project is not more urgent than a module — so it gets shape.
 *
 * `BookOpen` for a module, which is the ordinary teaching unit; `Blocks` for a project, several
 * assignments that assemble into one piece of work; `ClipboardCheck` for an assessment, which is
 * where the work is marked. The tick is `ClipboardCheck` rather than the plain `CircleCheck` that
 * `kindIconFor` gives a task, so the two do not collide in a list holding both.
 *
 * The tooltip and the `sr-only` label matter more here than anywhere else this file draws an icon.
 * A student's course page shows no badge on a module at all, deliberately, so on that screen this
 * icon is the only thing naming the kind — and an icon nobody can expand is a glyph to be guessed
 * at. Hovering gives the word and the sentence saying what the category is for.
 *
 * Exported for the outlines on the course pages, which draw the bare icon: there it sits inside a
 * link, and a tooltip trigger nested in a link would make one entry two things to point at.
 */
export const UNIT_CATEGORY_ICON: Record<CourseUnitCategory, React.ElementType> = {
  MODULE: BookOpen,
  PROJECT: Blocks,
  ASSESSMENT: ClipboardCheck,
};

/**
 * That this piece of work is handed in by a team rather than by each fellow.
 *
 * **Drawn only for team work, with nothing in its place for the rest**, because work a fellow does
 * alone is what almost every row is: a marker on every solo row would be forty repetitions of the
 * default, and a reader scanning for the two group projects would have to read past all of them.
 *
 * **Both audiences, and the same marker to each**: a fellow's course page and an instructor's
 * curriculum. There is nothing about "a team hands this in" that either should be told differently,
 * which is why this takes no `audience` — unlike `SubmissionStatusBadge`, where the two vocabularies
 * genuinely differ. The team's name appears when the reader is on one, and the wording stands
 * without it for an instructor, who is on none.
 *
 * Through `KindIcon` like the kind marker beside it, so it is the same size, the same colour, and
 * expands the same way — a tooltip for a pointer and an `sr-only` name for a screen reader, adding
 * no tab stop. That matters more here than for the kind, because this one changes what a fellow is
 * supposed to do: one hand-in exists for the whole team, and somebody who misreads it starts their
 * own copy of work that is already being done.
 *
 * A fellow on none of the set's teams still sees the marker, because the assignment is still team
 * work and that is the fact worth knowing — who they are with is a question for their instructor.
 */
export function TeamWorkIcon({
  teamName,
  className,
}: {
  /** The reader's own team, where they are on one. */
  teamName?: string | null;
  className?: string;
}) {
  return (
    <KindIcon
      icon={Users}
      label="Team work"
      description={
        teamName
          ? `Team work — handed in once by ${teamName}, for everyone on it.`
          : "Team work — one hand-in for the whole team."
      }
      className={className}
    />
  );
}

export function UnitCategoryIcon({
  category,
  className,
}: {
  category: CourseUnitCategory;
  className?: string;
}) {
  const meta = CATEGORY_META[category];

  return (
    <KindIcon
      icon={UNIT_CATEGORY_ICON[category]}
      label={meta.noun}
      description={`${meta.noun.charAt(0).toUpperCase()}${meta.noun.slice(1)} — ${meta.blurb}`}
      className={className}
    />
  );
}

const RESOURCE_KIND_ICON: Record<ResourceKind, React.ElementType> = {
  LINK: LinkIcon,
  TEXT: NotebookText,
  VIDEO: PlayCircle,
};

/**
 * What kind of resource this is.
 *
 * The words are the ones the authoring form offers, from one map, so a resource is not a "Note"
 * on one screen and "Rich text" on the next.
 *
 * **The tooltip is that word and nothing else**, unlike an assignment's. There is a sentence
 * about each kind in `RESOURCE_KIND_BLURB`, and it is written for whoever is *choosing* a kind on
 * the authoring form rather than for whoever is reading one — a student hovering a note does not
 * need to be told it is stored as markdown. What the pill said was one word, so this says that
 * word.
 */
export function ResourceKindIcon({ kind, className }: { kind: ResourceKind; className?: string }) {
  const label = RESOURCE_KIND_LABEL[kind];

  return (
    <KindIcon
      icon={RESOURCE_KIND_ICON[kind]}
      label={label}
      description={label}
      className={className}
    />
  );
}

/**
 * One grading flag. Faults carry a warning icon and heavier weight so an instructor does
 * not approve past a missing test run by mistaking it for a neutral note.
 *
 * Instructor screens only — these are internal labels, and a student never sees one.
 */
export function FlagBadge({ code, className }: { code: string; className?: string }) {
  const meta = flagMeta(code);

  return (
    <WithExplanation description={meta.description}>
      <span
        className={cn(
          "inline-flex cursor-help items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
          TONE_CLASSES[meta.tone],
          meta.fault && "font-semibold",
          className,
        )}
      >
        {meta.fault ? <AlertTriangle aria-hidden="true" className="size-3" /> : null}
        {meta.label}
      </span>
    </WithExplanation>
  );
}
