"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Loader2,
  PencilLine,
  Plus,
  Save,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";

import { TemplateFilesEditor } from "@/components/instructor/template-files";
import {
  Field,
  RetiredSections,
  SearchablePicker,
  SectionList,
  StructureSuggestion,
  type SectionDraft,
  type SuggestSource,
} from "@/components/instructor/section-editor";
import { studentRepoName } from "@/lib/courses/course-slug";
import { MarkdownEditor } from "@/components/markdown-editor";
import { PageHeader } from "@/components/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  normalizeRepoRef,
  parseRepoRef,
  repoNameFromRef,
  repoPathFromRef,
} from "@/lib/assignments/repo-ref";
import {
  CATEGORY_META,
  UNIT_CATEGORIES,
  compareByPosition,
  startingUnitId,
} from "@/lib/course-units";
import { curriculumHref } from "@/lib/links";
import {
  END_OF_DAY,
  instantAtSchoolClock,
  schoolClockOf,
  schoolDayOf,
  type SchoolClock,
  type SchoolDay,
} from "@/lib/school-time";
import { hasUnconvertedSections, newSectionKey } from "@/lib/assignments/spec";
import type { AssignmentKind, HandInMethod } from "@/lib/generated/prisma/enums";
import { NO_RUNNER, RUNNER_PRESETS } from "@/lib/sandbox/presets";
import {
  formatBytes,
  isUploadFileTypeKey,
  MAX_UPLOAD_BYTES,
  UPLOAD_FILE_TYPE_KEYS,
  extensionsOf,
  UPLOAD_FILE_TYPES,
  type UploadFileTypeKey,
} from "@/lib/uploads/file-types";
import { useTRPC, useTRPCClient } from "@/trpc/client";
import type { RouterOutputs } from "@/trpc/types";

/**
 * Creating and editing an assignment.
 *
 * Two properties this screen is built around.
 *
 * **An assignment says which repositories it uses.** For a repository assignment an instructor
 * pastes two URLs — the template every student's repository is generated from, and the private
 * repository holding the reference solutions. Everything that can follow from those does: the
 * repository name follows the template's own name until it is changed, the runner follows what
 * the template's `package.json` declares, and the answer keys are ticked from a listing of the
 * repository that was named. What is left to enter is what genuinely needs a person: the
 * title, point values, the due date, and whether the test suite covers each section.
 *
 * **Nothing an instructor can select is typed by hand.** The module, the section type, and the
 * runner preset and the rubric are all selects, and answer key paths come from a directory
 * listing. A typo in any of them is a grading failure discovered weeks
 * later, and the cheapest fix is an interface where the wrong value cannot be expressed.
 *
 * Validation runs on the server as fields change — the same function the write refuses on, so
 * the form cannot say a draft is fine and then have saving fail. It is debounced because it
 * makes real GitHub calls.
 */

/**
 * The select's value for "not team work". Not a set id, so it cannot collide with one, and
 * not the empty string, which Base UI treats as no selection at all.
 */
const INDIVIDUAL_WORK = "individual";

type Context = RouterOutputs["assignments"]["authoringContext"];
type Draft = RouterOutputs["assignments"]["getDraft"];

/**
 * From the enum rather than spelled out, so a kind added to the schema is a compile error in
 * `KIND_META` and `toDraft` — the two places that have to say something about every one — rather
 * than a value this form silently cannot express.
 */
type Kind = AssignmentKind;

/**
 * One flat state for every kind, narrowed into the right shape by `toDraft` below.
 *
 * Flat rather than a union mirroring `assignmentSpecSchema`, because a form's job is to hold
 * what has been typed — including the repository fields an instructor filled in before
 * switching the kind, which a union would discard on every switch. What crosses to the server
 * is the narrowed shape, and `.strict()` on the other side is what makes that mandatory
 * rather than a convention: a Drive draft carrying `templateRepo: ""` is a validation
 * error, not a field quietly ignored.
 */
type FormState = {
  kind: Kind;
  title: string;
  /**
   * The module, project, or assessment this belongs to.
   *
   * One field, because an assignment has one parent. All three categories are course units, so
   * there is nothing to derive and nothing that can disagree — the form asks the question once
   * and the answer is what gets saved.
   */
  courseUnitId: string;
  completionThreshold: number;
  dueAt: Date | null;
  /** As pasted. Normalized to owner/repo on the way out — see toDraft. */
  templateRepo: string;
  /** As pasted, and only a REPO assignment has one. */
  answerKeyRepo: string;
  /**
   * The directory inside it whose contents are the reference solutions. "" is the root.
   *
   * Part of the draft rather than local state, because it is stored: every file under it is
   * what grading reads, so it is the assignment's answer to "where are the solutions" and not
   * a place the form happens to be looking.
   */
  answerKeyDir: string;
  assignmentRepoName: string;
  githubOrg: string;
  templateRef: string | null;
  runnerPreset: string;
  runnerConfig: null;
  templateDriveUrl: string;
  /**
   * The two reference documents a non-repository assignment may hand the model, both optional
   * and both Google Doc links. Sent only by the two kinds that have them.
   */
  exemplarDocUrl: string;
  answerKeyDocUrl: string;
  /**
   * Whether a fellow may mark a task done themselves. Only a TASK assignment sends it.
   *
   * Held for every kind like every other field here, so that switching the kind twice while
   * deciding does not lose the answer — `toDraft` is what narrows it away for the three kinds
   * that are not asked.
   */
  studentMayMarkDone: boolean;
  /**
   * How a fellow may hand this in. Only a SELF_DIRECTED assignment sends these, and it must
   * send at least one.
   */
  handInMethods: HandInMethod[];
  /** Keys of UPLOAD_FILE_TYPES. Sent only when FILE is one of `handInMethods`. */
  acceptedFileTypes: UploadFileTypeKey[];
  submissionInstructions: string;
  /**
   * The set of teams this is handed in by, or null for work each student does alone.
   *
   * One field rather than a tick-box beside a select, because pointing at a set *is* what makes
   * an assignment team work — two fields could disagree and nothing would say which was right.
   * The tick-box below writes this and reads it; it holds no state of its own.
   */
  teamSetId: string | null;
  /** The one rubric the model grades every section against; empty until one is chosen. */
  rubricId: string;
  /** The template file read as the instructions; empty for none. */
  instructionsPath: string;
  /** The template commit the instructions are read at, or null until a save records it. */
  instructionsCommitSha: string | null;
  /** The template files whose changes are graded. */
  gradedPaths: string[];
  /** Whether files the fellow created are graded. */
  gradesCreatedFiles: boolean;
  sections: SectionDraft[];
  /**
   * Sections removed after a review scored them. Shown under the section list, where
   * each can be restored, and never sent: the save procedure retires a removed section itself.
   */
  retired: SectionDraft[];
};

/** What the kind is called on screen, and what it means in one line. */
const KIND_META: Record<Kind, { label: string; hint: string }> = {
  REPO: {
    label: "GitHub repository",
    hint: "Generated from a template. The student opens a pull request, and the pipeline grades it.",
  },
  GOOGLE_DRIVE: {
    label: "Google Drive",
    hint: "Students take their own copy of a template Doc, Sheet, or Slides deck and submit the link. Graded by hand or by the model.",
  },
  SELF_DIRECTED: {
    label: "Link or file upload",
    hint: "Students hand in a link, a file, or either. There is no template. Graded by hand or by the model.",
  },
  TASK: {
    label: "Task",
    hint: "Something to do with nothing to hand in, such as setting up a laptop or joining Slack. Worth one point.",
  },
};

/**
 * The two ways a self-directed assignment can be handed in, as they are offered.
 *
 * The hints name real services rather than describing the mechanism, because an instructor
 * deciding whether to tick File is picturing what a fellow will turn in, not a request body.
 */
const HAND_IN_METHOD_META: { key: HandInMethod; label: string; hint: string }[] = [
  { key: "LINK", label: "A link", hint: "Google Drive, Canva, Loom, a deployed site" },
  { key: "FILE", label: "A file", hint: "uploaded and stored privately" },
];

/** True when this kind has a repository, a template, and a suite that can run. */
function isRepoKind(kind: Kind): boolean {
  return kind === "REPO";
}

/**
 * True when this kind has nothing handed in and therefore nothing to grade.
 *
 * Named beside `isRepoKind` because it is used the same way and reads the same axis: it decides
 * which fields the form draws at all. A task has no sections, no point total to show, no
 * completion threshold to apply, and no way in to choose — so most of this form is absent for
 * one, and every one of those absences asks this.
 */
function isTaskKind(kind: Kind): boolean {
  return kind === "TASK";
}

/**
 * The draft as the procedures want it, per kind.
 *
 * The repository fields are *omitted* for the kinds that have none rather than sent as null, which
 * the schema's own defaults then fill in. Sending `templateRepo: ""` would fail validation and
 * sending `null` would work — omitting says what is meant, which is that a document assignment
 * has no opinion about repositories at all.
 */
function toDraft(state: FormState): unknown {
  const shared = {
    title: state.title,
    courseUnitId: state.courseUnitId,
    completionThreshold: state.completionThreshold,
    dueAt: state.dueAt,
    sections: state.sections,
    // Held only while the model grades the sections. A rubric chosen before the assignment was
    // switched to hand grading stays in the form, so switching back finds it, and is not sent.
    rubricId:
      state.sections.some((section) => section.grading === "ai") && state.rubricId !== ""
        ? state.rubricId
        : null,
    // Empty is absent. A textarea an instructor cleared should read as no instructions
    // rather than as instructions that happen to be blank.
    submissionInstructions: state.submissionInstructions.trim() || null,
    teamSetId: state.teamSetId,
  };

  if (state.kind === "REPO") {
    return {
      ...shared,
      kind: "REPO",
      /*
        Both sent as typed. The schema normalizes them, so a pasted URL and a typed
        owner/repo are the same value by the time anything checks or stores one — and
        normalizing here as well would mean two implementations of the same rule, with the
        server's being the one that decides.
      */
      templateRepo: state.templateRepo,
      answerKeyRepo: state.answerKeyRepo,
      answerKeyDir: state.answerKeyDir,
      assignmentRepoName: state.assignmentRepoName,
      githubOrg: state.githubOrg,
      templateRef: state.templateRef,
      runnerPreset: state.runnerPreset,
      runnerConfig: state.runnerConfig,
      // Sent only while the model grades the sections, which is when the form shows the choice.
      // An assignment graded by hand reads no instructions, and sending the default would make
      // the save ask GitHub for a commit the instructor never sees.
      instructionsPath:
        state.instructionsPath !== "" && state.sections.some((section) => section.grading === "ai")
          ? state.instructionsPath
          : null,
      instructionsCommitSha: state.instructionsCommitSha,
      gradedPaths: state.gradedPaths,
      gradesCreatedFiles: state.gradesCreatedFiles,
    };
  }

  // Empty is absent, as for the instructions: a cleared box is no document rather than a
  // document whose address is blank.
  const referenceDocs = {
    exemplarDocUrl: state.exemplarDocUrl.trim() || null,
    answerKeyDocUrl: state.answerKeyDocUrl.trim() || null,
  };

  if (state.kind === "GOOGLE_DRIVE") {
    return {
      ...shared,
      kind: "GOOGLE_DRIVE",
      templateDriveUrl: state.templateDriveUrl.trim(),
      ...referenceDocs,
    };
  }

  /*
    A task carries almost nothing: what it is called, where it lives, when it is due, whether a
    team hands it in, and what to do. `sections` is sent empty rather than omitted, because
    `shared` above always carries whatever the section editor last held and a task's branch of
    the schema refuses a non-empty list — an instructor who typed sections, then switched the
    kind to Task, would otherwise be refused a save with nothing on screen to explain it.

    `completionThreshold` goes with them, and is the one field here whose absence is worth a
    word: a task is complete or it is not, so there is no ratio for a threshold to be compared
    against. The schema's default stands on the column and nothing reads it.
  */
  if (state.kind === "TASK") {
    return {
      ...shared,
      kind: "TASK",
      sections: [],
      // A box emptied before switching to Task falls back to the schema's default, so it cannot
      // refuse a save over a field this kind does not draw. Otherwise the stored value is kept.
      completionThreshold: Number.isFinite(state.completionThreshold)
        ? state.completionThreshold
        : undefined,
      studentMayMarkDone: state.studentMayMarkDone,
    };
  }

  /*
    File types are sent only when a file is one of the ways in, and omitted otherwise rather than
    sent empty — the schema refuses a link-only assignment that carries them, so an instructor who
    ticks File, picks PDF, then unticks File does not save a set nothing reads.

    What the student is asked to make, and where, is prose in `submissionInstructions` rather than
    a field — see the schema's own note on why there is no column for a starting link.
  */
  return {
    ...shared,
    kind: "SELF_DIRECTED",
    handInMethods: state.handInMethods,
    ...(state.handInMethods.includes("FILE") ? { acceptedFileTypes: state.acceptedFileTypes } : {}),
    ...referenceDocs,
  };
}

const DEBOUNCE_MS = 600;

/**
 * Where the reference solution browser starts, and where it returns to when the answer key
 * repository changes: the repository root.
 *
 * The template's name usually finds the assignment's folder (see `findAnswerKeyDir`), so this
 * is where an instructor lands only when it does not. The root is the one folder every
 * repository has, and from it an instructor can see the whole layout — `answer-keys/`,
 * `answer-keys-py/`, or however a repository of their own is arranged — and walk to the folder
 * themselves.
 */
const ANSWER_KEYS_START_DIR = "";

export function AssignmentForm({
  courseId,
  existing,
  initialCourseUnitId,
}: {
  courseId: string;
  /** Absent when creating. */
  existing?: Draft;
  /**
   * The unit this assignment is being written into, from `?unit=`.
   *
   * A starting value for the unit selector rather than a lock: the form opened from inside a
   * project on the Coursework screen arrives with it chosen, and an instructor who changes their
   * mind can still pick another. Ignored when editing, since an existing assignment already
   * carries its own answer.
   */
  initialCourseUnitId?: string;
}) {
  const trpc = useTRPC();
  const router = useRouter();

  /*
    How many times this form has been saved or discarded since it was mounted, and part of
    `Editor`'s key.

    Next.js keeps the last few pages a person visited mounted inside a hidden boundary, so that
    going back to one restores it as it was left. Saving an assignment leaves for the Coursework
    screen, and "Add assignment" there comes back to this same page — which is therefore not
    mounted afresh but revealed, with every field still holding the assignment just saved. The
    second assignment would open as a copy of the first, and the unit it was opened into would be
    ignored, because an initial value is read once on mount.

    Counting saves and discards into the key remounts `Editor` after each one, so every initial
    value is read again, and a discarded edit is not waiting in the form when it is next opened. The unit is in the key as well, so a form opened from a different unit's button starts
    in that unit rather than in whichever one it was last left on.
  */
  const [saved, setSaved] = React.useState(0);

  const context = useQuery(trpc.assignments.authoringContext.queryOptions({ courseId }));

  if (context.isPending) return <FormSkeleton />;
  if (context.error) {
    return (
      <div className="mx-auto w-full max-w-5xl p-4 md:p-6">
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>Could not open the form</AlertTitle>
          <AlertDescription>{context.error.message}</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <Editor
      key={`${saved}:${initialCourseUnitId ?? ""}`}
      courseId={courseId}
      context={context.data}
      existing={existing}
      initialCourseUnitId={initialCourseUnitId}
      onSaved={(assignmentId) => {
        setSaved((count) => count + 1);
        /*
          To the Coursework screen, which is where an instructor sees the result in context —
          the new row, its draft badge, and its place inside the unit it belongs to.

          Written as the bare course address until the cohort's views became seven addresses,
          at which point that address stopped being a page and became a redirect to Settings.
          So saving an assignment landed on the cohort's name and slug, with nothing on screen
          to say the save had worked but a toast that was already fading. The lesson is the
          reason `lib/links.ts` exists: an address assembled from a template does not move when
          the routes do, and this was the one place still assembling one by hand.
        */
        router.push(curriculumHref(courseId));
        void assignmentId;
      }}
      onDiscarded={() => {
        setSaved((count) => count + 1);
        router.push(curriculumHref(courseId));
      }}
    />
  );
}

function Editor({
  courseId,
  context,
  existing,
  initialCourseUnitId,
  onSaved,
  onDiscarded,
}: {
  courseId: string;
  context: Context;
  existing?: Draft;
  initialCourseUnitId?: string;
  onSaved: (assignmentId: string) => void;
  /** Leaves for the Coursework screen without saving. */
  onDiscarded: () => void;
}) {
  const trpc = useTRPC();

  /**
   * The course's units in the order the instructor put them, which is one sequence across all
   * three categories — the same order the Coursework screen and a student's course page show.
   *
   * Sorted here rather than trusted from the payload, because the select groups them by category
   * below and a group's items have to stay in course order within it.
   */
  const units = React.useMemo(
    () => [...context.course.courseUnits].sort(compareByPosition),
    [context.course.courseUnits],
  );

  /**
   * Which unit this belongs to.
   *
   * Held outside `state` for the reason `kind` is: the form reads it while deciding what else to
   * show, and an existing assignment always has one because the column is not nullable.
   *
   * `startingUnitId` decides rather than a chain of `??` here, because one of its rules is silent:
   * a `?unit=` naming something that is not one of this course's units would reach the select as a
   * value it has no label for, and the trigger would render a raw uuid where the unit's name should
   * be. Both this and the draft below read the same function, so the field and the value that gets
   * saved cannot start out disagreeing.
   */
  const startingUnit = startingUnitId({
    existing: existing?.courseUnitId,
    requested: initialCourseUnitId,
    units,
  });

  const [courseUnitId, setCourseUnitId] = React.useState<string>(startingUnit);

  /*
    The unit this form opened into, for the heading.

    Looked up from `startingUnit` rather than from `initialCourseUnitId`, so the heading always names
    whatever the field below is actually on and the two cannot contradict each other. A stale
    `?unit=` therefore reads as "Adding to Mod 1" — true about the form, and better than naming a
    unit the field is not on or than saying nothing while the field says something.
  */
  const openedInUnit =
    initialCourseUnitId !== undefined
      ? (units.find((unit) => unit.id === startingUnit) ?? null)
      : null;

  /*
    The draft lives here rather than a level up, because it can only be built once the
    authoring context has loaded: a new repository assignment starts with this course's own
    organization and answer-key repository already filled in, and neither is known before
    then. `Editor` renders only after that, so the initial value is a real starting draft
    rather than a null the form has to render around.
  */
  /*
    The time of day a due date was last set to, so that clearing the date and choosing another
    does not quietly reset a deliberate 5pm deadline to 11:59pm. It is a ref rather than state
    because nothing renders from it — the time input reads the stored instant, and this is
    consulted only when there is no instant to read a time from.
  */
  const lastDueClock = React.useRef<SchoolClock>(
    existing?.dueAt ? schoolClockOf(existing.dueAt) : END_OF_DAY,
  );
  /*
    The date input's own string, held beside the stored instant rather than read back from it. A
    date input reports every keystroke in its year field, so typing 2026 passes through 0002 and
    0202, and redrawing the input from the instant each time writes back "202-10-02" — which is not
    a value a date input accepts — under the cursor of somebody still typing. Only the two due date
    inputs change `dueAt`, so the two cannot drift apart.
  */
  const [dueDay, setDueDay] = React.useState<SchoolDay>(() =>
    existing?.dueAt ? schoolDayOf(existing.dueAt) : "",
  );

  const [state, setState] = React.useState<FormState | null>(() =>
    existing
      ? fromDraft(existing)
      : blankDraft({
          kind: "REPO",
          courseUnitId: startingUnit,
          defaults: {
            githubOrg: context.defaultGithubOrg,
            answerKeyRepo: context.defaultAnswerKeyRepo,
          },
          existingState: null,
        }),
  );

  /**
   * The chosen team set, for the readout under the select. Null for individual work.
   *
   * After `state` rather than beside `units`, which is where it started and where `.find` ran its
   * callback while `state` was still in its temporal dead zone. TypeScript allows a closure to
   * name a later `const`, and `.find` calls that closure immediately — so it typechecked and would
   * have thrown on the first render.
   */
  const chosenTeamSet = context.teamSets.find((set) => set.id === state?.teamSetId) ?? null;

  // Held outside `state` because a kind can be chosen before the rest of the form is filled
  // in, and switching it rebuilds the draft into that kind's shape.
  const [kind, setKind] = React.useState<Kind>((existing?.kind as Kind) ?? "REPO");

  // What the server has been asked about. Trails the form by DEBOUNCE_MS so that typing a
  // point value does not make a GitHub request per keystroke.
  const [settled, setSettled] = React.useState<FormState | null>(state);
  React.useEffect(() => {
    const timer = setTimeout(() => setSettled(state), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [state]);

  /*
    Read off the *settled* draft, so the listing does not issue a request per keystroke while a
    URL is being pasted.
  */
  const answerKeyRepo = isRepoKind(kind) ? (settled?.answerKeyRepo ?? "") : "";
  const answerKeyDir = state?.answerKeyDir ?? "";

  /*
    What the named directory resolves to: the files grading will read, and what it skipped.

    Read-only. Nothing is chosen here — the folder *is* the answer, and this says what naming
    it means. It is the same function `loadGradingAssets` calls at grading time, so what an
    instructor is shown is what the model will be given rather than a second opinion about it.
  */
  const answerKeys = useQuery({
    ...trpc.assignments.answerKeyPreview.queryOptions({
      courseId,
      answerKeyRepo,
      dir: settled?.answerKeyDir ?? "",
    }),
    enabled: answerKeyRepo.length > 0,
  });

  /*
    What the template says about how it runs, applied once rather than asked for.

    Keyed on the template rather than on the repository name, which is what it is actually
    about — and guarded on having already been applied for that template, so an instructor
    who deliberately set the runner to something else does not have it overwritten on the
    next keystroke.
  */
  const detection = useQuery({
    ...trpc.assignments.inferFromTemplate.queryOptions({
      courseId,
      templateRepo: settled?.templateRepo ?? "",
    }),
    enabled: !existing && Boolean(settled?.templateRepo),
  });

  const applied = React.useRef<{ runner?: string; pasted?: string; answerKeyDir?: string }>({});

  /*
    A pasted address that points inside the repository *is* the answer.

    `https://github.com/org/guides/tree/main/answer-keys/mod-1-js-fundamentals/swe-1-2-…` says
    both which repository and which folder, and every file under that folder is the reference
    set — so pasting the address of the folder an instructor already has open finishes the
    question rather than starting a search.

    Two cases, and they differ:

    - The address carries a path: take it.
    - It does not, but names a *different* repository than before: reset to the starting
      folder, because a directory from the previous repository almost certainly does not exist
      in this one.

    Otherwise the directory is left alone, so an instructor who navigated somewhere keeps that
    place rather than being pulled back by an unrelated keystroke. Guarded on the exact pasted
    string, so this settles once per paste.
  */
  React.useEffect(() => {
    const pasted = settled?.answerKeyRepo;
    if (pasted === undefined || applied.current.pasted === pasted) return;
    const previous = applied.current.pasted;
    applied.current.pasted = pasted;

    const within = repoPathFromRef(pasted);
    const changedRepository =
      previous !== undefined && normalizeRepoRef(previous) !== normalizeRepoRef(pasted);

    if (within) setState((prev) => (prev ? { ...prev, answerKeyDir: within } : prev));
    else if (changedRepository) {
      setState((prev) => (prev ? { ...prev, answerKeyDir: ANSWER_KEYS_START_DIR } : prev));
    }
  }, [settled?.answerKeyRepo, setState]);

  /*
    The answer key folder the template's name points at, looked up once both repositories are
    named. A template called `swe-1-4-loops` finds
    `answer-keys/mod-1-js-fundamentals/swe-1-4-loops`, which an instructor would otherwise reach
    by clicking through two levels of folders.
  */
  const templateRepo = isRepoKind(kind) ? (settled?.templateRepo ?? "") : "";
  const answerKeyMatch = useQuery({
    ...trpc.assignments.findAnswerKeyDir.queryOptions({ courseId, answerKeyRepo, templateRepo }),
    enabled: !existing && answerKeyRepo.length > 0 && templateRepo.length > 0,
  });

  /*
    Applied only while the folder is still at the root or still holds what the last lookup put
    there. An instructor who pasted a folder's address or walked to one has answered the
    question, and correcting a typo in the template afterwards must not throw that answer away —
    the same rule the repository name follows below. A lookup that finds nothing returns the
    folder to the root, so a match from the previous template is not left behind.
  */
  React.useEffect(() => {
    if (!answerKeyMatch.data) return;
    const found = answerKeyMatch.data.dir ?? ANSWER_KEYS_START_DIR;
    const previous = applied.current.answerKeyDir;
    applied.current.answerKeyDir = found;

    setState((prev) =>
      prev && (prev.answerKeyDir === ANSWER_KEYS_START_DIR || prev.answerKeyDir === previous)
        ? { ...prev, answerKeyDir: found }
        : prev,
    );
  }, [answerKeyMatch.data, setState]);

  React.useEffect(() => {
    const template = settled?.templateRepo;
    if (!template || !detection.data?.confident) return;
    if (applied.current.runner === template) return;

    applied.current.runner = template;
    setState((prev) => (prev ? { ...prev, runnerPreset: detection.data.preset } : prev));
  }, [detection.data, settled?.templateRepo, setState]);

  /*
    The repository name follows the template's own name until somebody edits it.

    A suggestion rather than a derivation: it names every student's repository, so an
    instructor who wants `swe-1-4-loops` from a template called `1-4-loops-starter` has to be
    able to say so. Applied only while the field is empty, which is what makes it a default
    rather than something that fights the person typing.
  */
  React.useEffect(() => {
    const template = settled?.templateRepo;
    if (existing || !template) return;
    const suggested = repoNameFromRef(template);
    if (!suggested) return;
    setState((prev) =>
      prev && prev.assignmentRepoName === "" ? { ...prev, assignmentRepoName: suggested } : prev,
    );
  }, [settled?.templateRepo, existing, setState]);

  const validation = useQuery({
    ...trpc.assignments.validateDraft.queryOptions({
      courseId,
      assignmentId: existing?.id,
      // Narrowed to the kind's own shape, so the form is checked against exactly what saving
      // would send rather than against a superset of it.
      draft: settled ? toDraft(settled) : null,
    }),
    enabled: settled !== null,
  });

  const findings = validation.data?.findings ?? [];
  const errors = findings.filter((finding) => finding.severity === "error");
  const warnings = findings.filter((finding) => finding.severity === "warning");
  const fieldFindings = (path: string) => findings.filter((finding) => finding.path === path);

  /*
    Creating says nothing on success and leaves nowhere on its own, unlike `update` below. Handing
    the assignment out is a second write, so what to say and where to go are only known once both
    have been attempted — see `createAssignment`.
  */
  const create = useMutation(
    trpc.assignments.create.mutationOptions({
      onError: (error) => toast.error(error.message),
    }),
  );
  const update = useMutation(
    trpc.assignments.update.mutationOptions({
      onSuccess: (result) => {
        toast.success(
          result.remarked > 0
            ? `Saved ${result.assignment.title}. Re-marked ${result.remarked} graded ${result.remarked === 1 ? "submission" : "submissions"}.`
            : `Saved ${result.assignment.title}.`,
        );
        onSaved(result.assignment.id);
      },
      onError: (error) => toast.error(error.message),
    }),
  );
  /*
    Saving an existing assignment first asks what the new tags would change about rounds already
    graded. Nothing to report means the save goes straight through; otherwise the question below
    is put to the instructor, and the save carries their answer.
  */
  const client = useTRPCClient();
  const [checking, setChecking] = React.useState(false);
  const [retag, setRetag] = React.useState<{
    draft: unknown;
    impact: RouterOutputs["assignments"]["retagImpact"];
  } | null>(null);
  async function saveExisting() {
    if (!state || !existing) return;
    const draft = toDraft(state);
    setChecking(true);
    try {
      const impact = await client.assignments.retagImpact.mutate({
        assignmentId: existing.id,
        sections: state.sections,
      });
      if (impact.length === 0) update.mutate({ assignmentId: existing.id, draft });
      else setRetag({ draft, impact });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not check the graded rounds.");
    } finally {
      setChecking(false);
    }
  }
  /*
    No `onError` of its own: a failure here is reported by `createAssignment` together with the
    fact that the assignment was created anyway, which is the part the instructor needs to know.
  */
  const publish = useMutation(trpc.assignments.publish.mutationOptions({}));

  const busy = create.isPending || update.isPending || publish.isPending || checking;
  // Deliberately not "no errors": a draft the server has not seen yet has no findings, which
  // is not the same as being valid. Saving is refused until the settled draft has been checked.
  const checked = settled === state && validation.isSuccess;
  /** True for an assignment stored before sections were scored units, which only `convert:sections` may save. */
  const unconverted = existing !== undefined && hasUnconvertedSections(existing.scoredSections);
  const canSave = state !== null && checked && errors.length === 0 && !busy && !unconverted;

  /*
    Discarding leaves for the Coursework screen without saving. It asks first only when the form
    differs from how it opened, because a form with nothing typed into it has nothing to lose.
    Comparing `state` is enough: the kind, the unit and the due date are all written into it.
  */
  const [openingState] = React.useState(state);
  const [confirmingDiscard, setConfirmingDiscard] = React.useState(false);
  const hasChanges = JSON.stringify(state) !== JSON.stringify(openingState);

  const pointTotal = (state?.sections ?? []).reduce(
    (total, section) => total + (Number.isFinite(section.pointValue) ? section.pointValue : 0),
    0,
  );

  /**
   * Creates the assignment, and hands it out when that is what was asked for.
   *
   * **Two writes rather than one**, because publishing is its own procedure and an assignment is
   * created unpublished by design — a draft is the state every assignment passes through, and
   * `distributedAt` is what a student's listing reads. "Create and publish" is not a different
   * kind of creation; it is the two operations an instructor otherwise performs a screen apart.
   *
   * **A publish that fails still leaves for the Coursework screen**, and this is the case worth
   * being deliberate about. The assignment exists by then. Staying on the form would leave an
   * instructor looking at fields they have already saved, where pressing the button again makes a
   * second copy; the Coursework screen shows the draft that was made, with Publish on its row.
   */
  async function createAssignment(distribute: boolean) {
    if (!state) return;

    let created;
    try {
      created = await create.mutateAsync({ courseId, draft: toDraft(state) });
    } catch {
      // `create`'s own handler named the reason. Nothing was written, and the form is untouched
      // and can be submitted again once it is fixed.
      return;
    }

    const { assignment } = created;

    if (!distribute) {
      toast.success(`Created ${assignment.title}. It is not visible to students yet.`);
    } else {
      try {
        await publish.mutateAsync({ assignmentId: assignment.id });
        toast.success(`Created ${assignment.title} and published it to your students.`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Publishing did not go through.";
        toast.error(`Created ${assignment.title} as a draft. It was not published: ${reason}`);
      }
    }

    onSaved(assignment.id);
  }

  const runnerNames = [NO_RUNNER, ...Object.keys(RUNNER_PRESETS)];

  // Which mode this assignment is already committed to, so only that one is offered.
  const hasAiSection = (state?.sections ?? []).some((section) => section.grading === "ai");
  const hasManualSection = (state?.sections ?? []).some((section) => section.grading === "manual");

  const reviewedBySection: Readonly<Record<string, number>> =
    existing?.reviewedSubmissionsBySection ?? {};
  /**
   * Replaces the section list. A section the new list leaves out goes to the retired list when a
   * review scored it, and a retired section the new list holds leaves the retired list.
   * Every change to the list goes through here, so removing one section, switching how the
   * assignment is graded and using a suggestion all retire the same way.
   */
  /** The form with a new list of sections, and with every graded section the list drops retired. */
  const sectionsState = (current: FormState, next: SectionDraft[]): FormState => {
    const kept = new Set(next.map((section) => section.key));
    const nowRetired = current.sections.filter(
      (section) => !kept.has(section.key) && (reviewedBySection[section.key] ?? 0) > 0,
    );
    return {
      ...current,
      sections: next,
      retired: [...current.retired.filter((section) => !kept.has(section.key)), ...nowRetired],
    };
  };
  const setSections = (next: SectionDraft[]) => {
    if (state) setState(sectionsState(state, next));
  };

  /*
    What "Suggest structure" and "Suggest skills" read. A repository assignment's template, once the form names one;
    read from the settled text so a half-typed name is never sent. An assignment with no
    repository has only its rubric to read, so nothing is offered until the model grades it and
    a rubric is chosen.
  */
  let suggestSource: SuggestSource | null = null;
  if (state && isRepoKind(state.kind)) {
    const repo = (settled?.templateRepo ?? "").trim();
    if (repo !== "") {
      suggestSource = {
        kind: "template",
        templateRepo: repo,
        templateRef: state.templateRef,
        instructionsPath: state.instructionsPath === "" ? null : state.instructionsPath,
        choosesTests: hasAiSection && state.runnerPreset !== NO_RUNNER,
      };
    }
  } else if (state && hasAiSection && state.rubricId !== "") {
    suggestSource = { kind: "rubric", rubricId: state.rubricId };
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-6">
      <PageHeader
        title={existing ? `Edit ${existing.title}` : "New assignment"}
        /*
          The unit it opened into, named up here as well as chosen in the field below.

          Pressing "Add assignment" inside a unit on the Coursework screen has already answered
          which unit this goes in, and the form is a long one — a pre-selected field two thirds of
          the way down is an answer somebody has to go looking for to confirm. Saying it in the
          heading is what makes the button's promise visible without scrolling.

          Only where the unit was asked for, and only when creating. On an edit, or on a form opened
          without a `?unit=`, the field below is the only claim being made and repeating it here
          would say the reader had chosen something they had not.
        */
        description={[
          `${context.course.name} · ${context.course.term}`,
          !existing && openedInUnit ? `Adding to ${openedInUnit.name}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        /*
          The point total, and nothing to press. It is a readout of what the sections below add up
          to, which is worth seeing while they are edited; the button that commits them is at the
          foot of the form, after the fields it writes.
        */
        actions={
          state && (
            <Badge variant="outline" className="font-normal tabular-nums">
              {pointTotal} pts
            </Badge>
          )
        }
      />

      {/* ---- Which assignment ------------------------------------------------- */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Which assignment</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {/*
            The first question, because it decides everything after it: whether there are
            repositories and a runner at all, and whether the pipeline can grade this. Locked
            once the assignment exists — changing the kind of a saved assignment would change
            what its existing submissions are, and there is no migration from a pull request
            to a document.
          */}
          <Field
            label="Kind"
            findings={fieldFindings("kind")}
            hint={
              existing
                ? "Cannot be changed once the assignment exists."
                : KIND_META[state?.kind ?? kind].hint
            }
          >
            {existing ? (
              <Input value={KIND_META[existing.kind as Kind].label} disabled />
            ) : (
              <Select
                value={kind}
                onValueChange={(value) => {
                  const next = (value ?? "REPO") as Kind;
                  setKind(next);
                  setState(
                    blankDraft({
                      kind: next,
                      courseUnitId,
                      defaults: {
                        githubOrg: context.defaultGithubOrg,
                        answerKeyRepo: context.defaultAnswerKeyRepo,
                      },
                      existingState: state,
                    }),
                  );
                }}
                // Without this the trigger shows the raw enum value — `SELF_DIRECTED` — while the
                // list it was chosen from showed "File upload". Base UI's trigger renders the
                // value, not the item, so a select whose label differs from its value has to say
                // how they map. The module select below needs it for the same reason; the runner
                // preset does not, because there each label *is* its value.
                items={Object.fromEntries(
                  (Object.keys(KIND_META) as Kind[]).map((name) => [name, KIND_META[name].label]),
                )}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(KIND_META) as Kind[]).map((name) => (
                    <SelectItem key={name} value={name}>
                      {KIND_META[name].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>

          {/*
            Which module, project, or assessment this belongs to.

            **One question where there were two.** An assignment used to name a module and then,
            separately, the project it was a part of — and the second answer overrode the first,
            so the form showed a module field it was going to ignore. All three are course units
            now, so there is one parent to choose and no rule reconciling two answers.

            A course with no units cannot hold an assignment, and the foreign key says so. Stated
            rather than shown as an empty select, which would read as a loading failure.
          */}
          {units.length === 0 ? (
            <Field label="Belongs to" findings={fieldFindings("courseUnitId")}>
              <Alert>
                <AlertTriangle />
                <AlertTitle>This course has nothing to put an assignment in yet</AlertTitle>
                <AlertDescription>
                  Every assignment belongs to a module, a project, or an assessment. Create one on
                  the Coursework screen, then come back.
                </AlertDescription>
              </Alert>
            </Field>
          ) : (
            <Field
              label="Belongs to"
              findings={fieldFindings("courseUnitId")}
              hint="A module, a project, or an assessment."
            >
              <Select
                value={courseUnitId}
                onValueChange={(value) => {
                  // Base UI reports null when a select is cleared; there is no cleared state
                  // here, so an empty string keeps the rest of the form's types honest.
                  const next = value ?? "";
                  setCourseUnitId(next);
                  setState((prev) => (prev ? { ...prev, courseUnitId: next } : prev));
                }}
                // The trigger renders the value, which is a uuid. Without this it would show one.
                items={Object.fromEntries(units.map((row) => [row.id, row.name]))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Choose where this belongs" />
                </SelectTrigger>
                <SelectContent>
                  {/*
                    Grouped by category rather than listed in one sequence, so that a course with
                    twenty modules and one project does not bury the project in the middle of
                    them. Within a group the course's own order is kept, which is the order the
                    instructor arranged and the order a student meets the work in.

                    A category with no units contributes no heading. An empty "Assessments"
                    label would suggest the list had failed to load rather than that the course
                    has no assessments yet.
                  */}
                  {UNIT_CATEGORIES.map((category) => {
                    const inCategory = units.filter((row) => row.category === category);
                    if (inCategory.length === 0) return null;

                    return (
                      <SelectGroup key={category}>
                        <SelectLabel>{CATEGORY_META[category].unitsLabel}</SelectLabel>
                        {inCategory.map((row) => (
                          <SelectItem key={row.id} value={row.id}>
                            {row.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    );
                  })}
                </SelectContent>
              </Select>
            </Field>
          )}

          {/* Typed, for every kind. It is what a student sees in their list. */}
          <Field
            label="Title"
            findings={fieldFindings("title")}
            hint="What students see in their list."
          >
            <Input
              value={state?.title ?? ""}
              onChange={(event) =>
                setState((prev) => (prev ? { ...prev, title: event.target.value } : prev))
              }
            />
          </Field>

          {/*
            Whether a team hands this in, asked here because it belongs with "which assignment is
            this" rather than with how the work arrives: a team hands in a document, a file, a link
            or a repository, and which of those it is changes where the work lives rather than
            whether it belongs to a team.

            Frozen once published, and the hint says so — the same rule Kind above uses. Turning it
            on afterwards would force a choice of whose work survives out of however many students
            had already submitted separately; turning it off would leave every member but one
            holding a grade whose feedback history belonged to somebody else's submission.
          */}
          {state && (
            <Field
              label="Handed in by"
              findings={fieldFindings("teamSetId")}
              hint={
                context.teamSets.length === 0
                  ? "Make a team set on the course's Teams screen to hand an assignment in by teams."
                  : existing?.distributedAt
                    ? "Fixed once the assignment is published. Create a new one to change it."
                    : "One piece of work per team, and one grade, shared by everybody on it."
              }
            >
              <div className="flex flex-col gap-2">
                <Select
                  value={state.teamSetId ?? INDIVIDUAL_WORK}
                  disabled={context.teamSets.length === 0 || Boolean(existing?.distributedAt)}
                  onValueChange={(value) =>
                    setState((prev) =>
                      prev
                        ? {
                            ...prev,
                            teamSetId: !value || value === INDIVIDUAL_WORK ? null : String(value),
                          }
                        : prev,
                    )
                  }
                  items={{
                    [INDIVIDUAL_WORK]: "Each student, on their own",
                    ...Object.fromEntries(context.teamSets.map((set) => [set.id, set.name])),
                  }}
                >
                  <SelectTrigger className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={INDIVIDUAL_WORK}>Each student, on their own</SelectItem>
                    {context.teamSets.map((set) => (
                      <SelectItem key={set.id} value={set.id}>
                        {set.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {/*
                  The readout, and the second number is the one that matters: a fellow on no team
                  of this set has nothing to accept at all, and this is the last screen that can
                  say so before students see the assignment.
                */}
                {chosenTeamSet && (
                  <p className="text-xs text-muted-foreground">
                    {chosenTeamSet.teamCount} {chosenTeamSet.teamCount === 1 ? "team" : "teams"} ·{" "}
                    {chosenTeamSet.placedCount}{" "}
                    {chosenTeamSet.placedCount === 1 ? "fellow" : "fellows"} placed
                    {chosenTeamSet.unplacedCount > 0 && (
                      <span className="text-amber-600 dark:text-amber-500">
                        {" "}
                        · {chosenTeamSet.unplacedCount} on no team, who will have nothing to accept
                      </span>
                    )}
                  </p>
                )}
              </div>
            </Field>
          )}
        </CardContent>
      </Card>

      {/*
        A skeleton rather than instructions, because there is nothing to instruct: the draft is
        built when this component mounts, so `null` is a state the form passes through for no
        frames rather than one an instructor is meant to act on. It used to be where a
        repository assignment waited for a catalogue choice.
      */}
      {state === null ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <>
          {/* ---- Repositories --------------------------------------------- */}
          {isRepoKind(state.kind) && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Repositories</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Field
                  label="Template repository"
                  findings={fieldFindings("templateRepo")}
                  hint="Must be marked as a template on GitHub, and be public or in an organization the GitHub App is installed on."
                >
                  <Input
                    value={state.templateRepo}
                    placeholder="https://github.com/owner/swe-1-4-loops"
                    onChange={(event) => setState({ ...state, templateRepo: event.target.value })}
                  />
                  <NormalizedAs value={state.templateRepo} />
                </Field>

                <Field
                  label="Answer key repository"
                  findings={fieldFindings("answerKeyRepo")}
                  hint="Must be private and in an organization the GitHub App is installed on. Pasting the solutions folder address fills in the folder below."
                >
                  <Input
                    value={state.answerKeyRepo}
                    placeholder="https://github.com/owner/swe-assignment-grading-guides"
                    onChange={(event) => setState({ ...state, answerKeyRepo: event.target.value })}
                  />
                  <NormalizedAs value={state.answerKeyRepo} showPath />
                </Field>

                {/*
                  The folder, and what naming it means.

                  Every file under it is the reference set — nothing is selected. So this shows
                  the resolved list rather than offering one: the same function grading calls,
                  so what an instructor reads here is what the model will be given, and a
                  reference file added to the folder later is used without anybody returning to
                  this screen.
                */}
                <Field
                  label="Reference solutions"
                  findings={fieldFindings("answerKeyDir")}
                  hint="Every file under this folder is sent to the model as a reference solution. Students never see them."
                >
                  <AnswerKeyBrowser
                    courseId={courseId}
                    answerKeyRepo={state.answerKeyRepo}
                    dir={answerKeyDir}
                    onNavigate={(dir) => setState({ ...state, answerKeyDir: dir })}
                    resolved={answerKeys.data ?? null}
                    loading={answerKeys.isFetching}
                  />
                  {/*
                    Said only while the listing is still at the root, so that an instructor
                    looking at a whole repository knows the lookup ran and found nothing, rather
                    than wondering whether it ran at all.
                  */}
                  {answerKeyMatch.data?.dir === null &&
                    state.answerKeyDir === ANSWER_KEYS_START_DIR && (
                      <p className="text-xs text-muted-foreground">
                        No answer key folder matches this template’s name. Choose the folder above.
                      </p>
                    )}
                </Field>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Organization"
                    findings={fieldFindings("githubOrg")}
                    hint="Where each student's repository is created."
                  >
                    <Input
                      value={state.githubOrg}
                      onChange={(event) => setState({ ...state, githubOrg: event.target.value })}
                    />
                  </Field>

                  <Field
                    label="Repository name"
                    findings={fieldFindings("assignmentRepoName")}
                    hint={
                      existing && existing.submissionCount > 0
                        ? `${existing.submissionCount} ${existing.submissionCount === 1 ? "student has" : "students have"} accepted this, and their repositories are named after it, so it cannot be changed.`
                        : /*
                            The exact name, with the one part this screen cannot know left as a
                            placeholder. Built by `studentRepoName`, the function `accept` calls,
                            so the hint cannot drift from the repositories it describes. Written
                            in words before, as "{this}-{their github login}", which left out the
                            course's short name in front and so described a repository nobody
                            would find.

                            The team case is spelled out instead, because `teamRepoName` slugifies
                            its last part and would turn a placeholder into "team-name". The shape
                            is the student's with the team's short name where the login goes.
                          */
                          chosenTeamSet
                          ? `Each team gets ${context.course.slug}-${state.assignmentRepoName}-{team’s short name}. Follows the template’s name until you change it.`
                          : `Each student gets ${studentRepoName({
                              courseSlug: context.course.slug,
                              assignmentRepoName: state.assignmentRepoName,
                              githubLogin: "{their github login}",
                            })}. Follows the template’s name until you change it.`
                    }
                  >
                    <Input
                      value={state.assignmentRepoName}
                      disabled={Boolean(existing && existing.submissionCount > 0)}
                      onChange={(event) =>
                        setState({ ...state, assignmentRepoName: event.target.value })
                      }
                    />
                  </Field>
                </div>
              </CardContent>
            </Card>
          )}

          {/* ---- What students see ---------------------------------------- */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">What students see</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {/*
                Two inputs for one instant. Picking a date sets the time to 11:59pm, which is
                what almost every deadline is, and the instructor changes it from there. Clearing
                the date clears the whole due date: an assignment with no deadline is an ordinary
                thing and this is how it is said.
              */}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="Due date"
                  findings={fieldFindings("dueAt")}
                  hint="Late submissions are accepted and marked late."
                >
                  <Input
                    type="date"
                    value={dueDay}
                    onChange={(event) => {
                      setDueDay(event.target.value);
                      setState({
                        ...state,
                        dueAt: event.target.value
                          ? instantAtSchoolClock(
                              event.target.value,
                              dueClockOf(state.dueAt, lastDueClock.current),
                            )
                          : null,
                      });
                    }}
                  />
                </Field>
                <Field label="Due time" hint={state.dueAt ? "New York time." : "Set a date first."}>
                  <Input
                    type="time"
                    disabled={state.dueAt === null}
                    value={state.dueAt ? schoolClockOf(state.dueAt) : ""}
                    onChange={(event) => {
                      const clock = event.target.value || END_OF_DAY;
                      lastDueClock.current = clock;
                      setState({
                        ...state,
                        dueAt: state.dueAt ? instantAtSchoolClock(dueDay, clock) : null,
                      });
                    }}
                  />
                </Field>
              </div>

              {state.kind === "GOOGLE_DRIVE" && (
                <Field
                  label="Template file"
                  findings={fieldFindings("templateDriveUrl")}
                  hint="The sharing link ends in /view or /edit. When a student accepts, Google prompts them to make their own copy."
                >
                  <Input
                    value={state.templateDriveUrl}
                    placeholder="https://docs.google.com/presentation/d/…/edit"
                    onChange={(event) =>
                      setState({ ...state, templateDriveUrl: event.target.value })
                    }
                  />
                </Field>
              )}

              {/*
                Two ticks rather than a select, because the answer may be both — and both is the
                case this field exists for. A reflection an instructor will take as a document, a
                deck, or a two-minute recording is one assignment with two ways in, not two
                assignments or a format nobody is allowed to choose.
              */}
              {state.kind === "SELF_DIRECTED" && (
                <Field
                  label="How fellows may hand it in"
                  findings={fieldFindings("handInMethods")}
                  hint="At least one."
                >
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {HAND_IN_METHOD_META.map(({ key, label, hint }) => {
                      const ticked = state.handInMethods.includes(key);
                      return (
                        <label key={key} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={ticked}
                            onChange={() =>
                              setState({
                                ...state,
                                handInMethods: ticked
                                  ? state.handInMethods.filter((held) => held !== key)
                                  : [...state.handInMethods, key],
                              })
                            }
                            className="size-4 rounded border-input"
                          />
                          <span>{label}</span>
                          <span className="text-xs text-muted-foreground">{hint}</span>
                        </label>
                      );
                    })}
                  </div>
                </Field>
              )}

              {/*
                The two reference documents, only while a section the model grades exists — the
                schema refuses them on an assignment graded by hand, where nothing reads them. Two
                fields rather than one with a "public" tick, because the two are read differently
                and told to the model differently: an exemplar shows the standard and may differ
                from a correct answer; an answer key is the reference, never shown to the student.
              */}
              {!isRepoKind(state.kind) && !isTaskKind(state.kind) && hasAiSection && (
                <>
                  <Field
                    label="Exemplar"
                    findings={fieldFindings("exemplarDocUrl")}
                    hint="Optional. A public Google Doc — “Anyone with the link can view” — showing the standard expected. The model treats it as an example, not the only acceptable answer."
                  >
                    <Input
                      value={state.exemplarDocUrl}
                      placeholder="https://docs.google.com/document/d/…/edit"
                      onChange={(event) =>
                        setState({ ...state, exemplarDocUrl: event.target.value })
                      }
                    />
                  </Field>
                  <Field
                    label="Answer key"
                    findings={fieldFindings("answerKeyDocUrl")}
                    hint="Optional. A private Google Doc shared with the grading service account as a Viewer; saving is refused until it can be opened. Never shown to students. Without one, reports are less consistent and marked low confidence."
                  >
                    <Input
                      value={state.answerKeyDocUrl}
                      placeholder="https://docs.google.com/document/d/…/edit"
                      onChange={(event) =>
                        setState({ ...state, answerKeyDocUrl: event.target.value })
                      }
                    />
                  </Field>
                </>
              )}

              {/*
                Checkboxes from a fixed list rather than a text field, for the reason the runner
                preset is a select: a typo'd MIME type is not an error an instructor sees, it is
                a student being told their correct file is the wrong kind, on the due date.

                Shown when a file is one of the ways in, rather than for a whole kind — which is
                what puts it directly under the tick that turns it on, so the dependency between
                the two reads top to bottom.
              */}
              {state.handInMethods.includes("FILE") && (
                <Field
                  label="What students may hand in"
                  findings={fieldFindings("acceptedFileTypes")}
                  hint={`At least one. Other file types are refused. Files are limited to ${formatBytes(MAX_UPLOAD_BYTES)}.`}
                >
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {UPLOAD_FILE_TYPE_KEYS.map((key) => {
                      const ticked = state.acceptedFileTypes.includes(key);
                      return (
                        <label key={key} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={ticked}
                            onChange={() =>
                              setState({
                                ...state,
                                acceptedFileTypes: ticked
                                  ? state.acceptedFileTypes.filter((held) => held !== key)
                                  : [...state.acceptedFileTypes, key],
                              })
                            }
                            className="size-4 rounded border-input"
                          />
                          <span>{UPLOAD_FILE_TYPES[key].label}</span>
                          <span className="text-xs text-muted-foreground">
                            {extensionsOf(key).join(" ")}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </Field>
              )}

              <Field
                label="Assignment instructions"
                findings={fieldFindings("submissionInstructions")}
                hint="Optional. Instructions for how to set up and hand in this assignment."
              >
                <MarkdownEditor
                  rows={10}
                  value={state.submissionInstructions}
                  onChange={(next) => setState({ ...state, submissionInstructions: next })}
                  ariaLabel="Assignment instructions"
                />
              </Field>
            </CardContent>
          </Card>

          {/* ---- How it is graded ----------------------------------------- */}
          {/*
            A task is not graded, so the card that says how is replaced rather than emptied.

            Everything in it — the runner, the sections, the point total, the two grading modes —
            is a question about work somebody reads, and a task produces none. Left in place with
            its fields hidden one by one it would be an empty card headed "How it is graded" on an
            assignment that is not, which is worse than the sentence that replaces it.
          */}
          {isTaskKind(state.kind) ? (
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">How it is marked</CardTitle>
                  <Badge variant="outline" className="font-normal tabular-nums">
                    1 pt
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {/*
                  One tick rather than two radio buttons, because the two answers are not on equal
                  footing: self-marking is what a task is by default and what almost all of them
                  want, so the question an instructor is really answering is whether this one is
                  the exception. A pair of buttons would present it as an open choice they have to
                  make from scratch every time.
                */}
                <Field
                  label="Who marks it done"
                  findings={fieldFindings("studentMayMarkDone")}
                  hint="Untick if only you can confirm it is done, such as a form only you can see the responses to."
                >
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={state.studentMayMarkDone}
                      onChange={(event) =>
                        setState({ ...state, studentMayMarkDone: event.target.checked })
                      }
                      className="size-4 rounded border-input"
                    />
                    <span>Fellows can mark this done themselves</span>
                  </label>
                </Field>

                <p className="text-sm text-muted-foreground">
                  {state.studentMayMarkDone
                    ? "Marking it not done sends it back to the fellow."
                    : "Fellows cannot mark this done."}
                </p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">How it is graded</CardTitle>
                  <Badge variant="outline" className="font-normal tabular-nums">
                    {pointTotal} pts total
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {/*
                  Typed as a percent and stored as a fraction. The display drops float noise
                  rather than rounding, so a stored 0.725 reads 72.5 and is not shown as a number
                  the threshold is not. An emptied box is NaN, which validation refuses with a
                  finding under this field rather than silently keeping the old value.

                  The hint turns the percent into points, because the points are what an
                  instructor grades in. Once anyone has submitted it also says what a change does
                  to work already graded, since saving re-marks those submissions.
                */}
                <Field
                  label="Completion threshold"
                  findings={fieldFindings("completionThreshold")}
                  hint={[
                    Number.isFinite(state.completionThreshold) && pointTotal > 0
                      ? `Fellows need at least ${Number((state.completionThreshold * pointTotal).toFixed(2))} of ${pointTotal} points to be marked Complete.`
                      : null,
                    existing && existing.submissionCount > 0
                      ? "Changing it re-marks any submissions already graded."
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      className="w-24"
                      min={1}
                      max={100}
                      step="any"
                      value={
                        Number.isFinite(state.completionThreshold)
                          ? Number((state.completionThreshold * 100).toPrecision(12))
                          : ""
                      }
                      onChange={(event) =>
                        setState({
                          ...state,
                          completionThreshold:
                            event.target.value === "" ? NaN : Number(event.target.value) / 100,
                        })
                      }
                    />
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                </Field>

                {/*
                Absent rather than disabled for a kind with no repository: there is no template
                to take a suite from, so a runner is not a setting left at its default, it is a
                question that does not apply.
              */}
                {isRepoKind(state.kind) && (
                  <Field
                    label="Test runner"
                    findings={fieldFindings("runnerPreset")}
                    hint={
                      detection.data?.reason
                        ? `${detection.data.reason} The tests come from the template repository, never the student’s copy.`
                        : state.runnerPreset === NO_RUNNER
                          ? "No automated tests."
                          : "The tests come from the template repository, never the student’s copy."
                    }
                  >
                    <Select
                      value={state.runnerPreset}
                      onValueChange={(value) =>
                        setState({ ...state, runnerPreset: value ?? NO_RUNNER })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {runnerNames.map((name) => (
                          <SelectItem key={name} value={name}>
                            {name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}

                {hasAiSection && (
                  <Field
                    label="Rubric"
                    findings={fieldFindings("rubricId")}
                    hint="The model grades every section of this assignment against this rubric."
                  >
                    <SearchablePicker
                      value={state.rubricId}
                      groups={[{ value: "", items: context.rubrics }]}
                      ariaLabel="Rubric"
                      searchLabel="Search rubrics"
                      emptyText="No rubric matches."
                      placeholder="Choose a rubric"
                      onChange={(rubricId) => {
                        if (rubricId !== null) setState({ ...state, rubricId });
                      }}
                    />
                  </Field>
                )}

                {/*
                  Beneath the rubric and above what it fills in: the files, the instructions file
                  and the sections all follow from this one reading.
                */}
                <StructureSuggestion
                  courseId={courseId}
                  title={state.title}
                  source={suggestSource}
                  sections={state.sections}
                  retired={state.retired}
                  reviewedBySection={reviewedBySection}
                  skillGroups={context.skillGroups}
                  // Files are graded only where the model reads a repository.
                  gradedPaths={isRepoKind(state.kind) && hasAiSection ? state.gradedPaths : null}
                  instructionsPath={state.instructionsPath}
                  onUse={(structure) => {
                    // All in one update, so the sections, the files and the instructions file cannot
                    // come apart.
                    // An empty suggestion leaves the files as they are: clearing them would
                    // leave the assignment grading nothing.
                    const files =
                      structure.gradedPaths !== null && structure.gradedPaths.length > 0
                        ? { gradedPaths: structure.gradedPaths }
                        : {};
                    const instructions =
                      structure.instructionsPath !== null
                        ? { instructionsPath: structure.instructionsPath }
                        : {};
                    setState({
                      ...sectionsState(state, structure.sections),
                      ...files,
                      ...instructions,
                    });
                  }}
                />
                {isRepoKind(state.kind) && hasAiSection && (
                  <TemplateFilesEditor
                    courseId={courseId}
                    // The settled text, so the template is read once typing stops and not once
                    // for each character.
                    templateRepo={settled?.templateRepo ?? ""}
                    value={{
                      instructionsPath: state.instructionsPath,
                      instructionsCommitSha: state.instructionsCommitSha,
                      gradedPaths: state.gradedPaths,
                      gradesCreatedFiles: state.gradesCreatedFiles,
                    }}
                    storedInstructions={
                      existing
                        ? {
                            templateRepo: existing.templateRepo ?? "",
                            instructionsPath: existing.instructionsPath ?? "",
                          }
                        : null
                    }
                    findings={findings}
                    onChange={(files) => setState({ ...state, ...files })}
                  />
                )}

                <SectionList
                  suggestSource={suggestSource}
                  reviewedBySection={reviewedBySection}
                  sections={state.sections}
                  skillGroups={context.skillGroups}
                  findings={findings}
                  // Only a repository has a test suite, so no other kind is offered tests, even
                  // when a runner chosen before the kind was changed is still in the form.
                  hasRunner={isRepoKind(state.kind) && state.runnerPreset !== NO_RUNNER}
                  courseId={courseId}
                  title={state.title}
                  template={
                    isRepoKind(state.kind)
                      ? { templateRepo: state.templateRepo, templateRef: state.templateRef }
                      : null
                  }
                  onChange={setSections}
                />

                <RetiredSections
                  retired={state.retired}
                  reviewedBySection={reviewedBySection}
                  onRestore={(section) => {
                    // Restored in the way the sections above are graded, because an assignment
                    // grades every section one way. A hand-graded section holds no tests.
                    // Into an empty list, it keeps the way it was graded before.
                    const byHand =
                      state.sections.length === 0 ? section.grading === "manual" : hasManualSection;
                    if (!byHand) {
                      setSections([...state.sections, { ...section, grading: "ai" }]);
                      return;
                    }
                    const { key, label, heading, pointValue, skillIds } = section;
                    setSections([
                      ...state.sections,
                      {
                        grading: "manual",
                        key,
                        label,
                        pointValue,
                        ...(heading ? { heading } : {}),
                        ...(skillIds ? { skillIds } : {}),
                      },
                    ]);
                  }}
                />

                {/*
                One grading mode per assignment. A mixed assignment is refused by the schema —
                the pipeline would report on some of its sections and not others, and the
                assignment's point total would exceed what approving could record — so a second
                section can only ever be added in the mode this assignment is already in.

                Which leaves the other mode to offer as a *switch* rather than as an addition,
                and a repository assignment is offered both directions. It starts graded by
                hand — a repository nobody wants a report on is still a repository, and that is
                the more common of the two — so the switch an instructor reaches for is the one
                that asks the model to grade it. Each button says what it does: it replaces the
                sections above with a single one in the other mode, and the button beside it
                goes back.

                A kind with no repository has nothing for the pipeline to read, so hand grading
                is its only mode and no switch is offered.
              */}
                <div className="flex flex-wrap gap-2">
                  {!hasManualSection && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSections([...state.sections, aiSection()])}
                    >
                      <Plus data-icon="inline-start" />
                      Section the model grades
                    </Button>
                  )}
                  {!hasAiSection && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSections([...state.sections, manualSection()])}
                    >
                      <Plus data-icon="inline-start" />
                      Section graded by hand
                    </Button>
                  )}
                  {hasAiSection && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSections(state.sections.map(gradedByHand))}
                    >
                      <PencilLine data-icon="inline-start" />
                      Grade this by hand instead
                    </Button>
                  )}
                  {hasManualSection && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSections(state.sections.map(gradedByModel))}
                    >
                      <Sparkles data-icon="inline-start" />
                      Have the model grade this instead
                    </Button>
                  )}
                </div>

                {!isRepoKind(state.kind) && !isTaskKind(state.kind) && hasAiSection && (
                  <p className="text-xs text-muted-foreground">
                    The model reads what the fellow handed in — a Google Doc, a Slides deck, a PDF
                    or an image — and grades it whole against the rubric above. A Google Sheet or a
                    Word file is not read; grade those by hand.
                  </p>
                )}

                {isRepoKind(state.kind) && hasManualSection && (
                  <p className="text-xs text-muted-foreground">
                    This assignment is graded by hand, so no report is generated for it.
                  </p>
                )}

                {hasAiSection && (
                  <p className="text-xs text-muted-foreground">
                    Switching to hand grading keeps every section with its points and skills. The
                    tests chosen for each section are removed, because a hand-graded section has
                    none.
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          <Findings errors={errors} warnings={warnings} checking={!checked} />

          {unconverted && (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertTitle>This assignment has not been converted yet</AlertTitle>
              <AlertDescription>
                Its sections are from before sections were scored units. Saving it here would give
                them new keys and detach every round graded under them, so saving is off until
                convert:sections has run.
              </AlertDescription>
            </Alert>
          )}

          {/*
            At the end, after every field it commits and after the findings that say why it is
            disabled.

            In the header it was the first thing on the screen and the last thing that made sense:
            an instructor met "Create" before being asked what they were creating, and a disabled
            button at the top with its explanation at the bottom is a question answered three
            screens away from where it is asked. Here the order reads: fill this in, here is what
            is still wrong with it, now create it.
          */}
          {/*
            Editing an existing assignment saves it and says nothing about publishing: whether
            students can see it is already decided, and its row on the Coursework screen is where
            that is changed. Creating one decides both at once, so both are offered.
          */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Dialog open={confirmingDiscard} onOpenChange={setConfirmingDiscard}>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => (hasChanges ? setConfirmingDiscard(true) : onDiscarded())}
              >
                Discard changes
              </Button>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Discard your changes?</DialogTitle>
                  <DialogDescription>
                    {existing
                      ? `${existing.title} keeps what it had when it was last saved. Everything changed on this page since then is lost.`
                      : "Nothing on this page has been saved yet, so everything typed here is lost."}
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose render={<Button variant="outline">Keep editing</Button>} />
                  <Button variant="destructive" onClick={onDiscarded}>
                    Discard
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            {existing ? (
              <Button disabled={!canSave} onClick={() => void saveExisting()}>
                {busy ? (
                  <Loader2 data-icon="inline-start" className="animate-spin" />
                ) : (
                  <Save data-icon="inline-start" />
                )}
                Save
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  disabled={!canSave}
                  onClick={() => void createAssignment(false)}
                >
                  {busy ? (
                    <Loader2 data-icon="inline-start" className="animate-spin" />
                  ) : (
                    <Save data-icon="inline-start" />
                  )}
                  Create Draft
                </Button>
                {/*
                  The primary of the two, and not guarded by a confirmation. Publishing is one
                  click from the assignment's own row and "Hide from students" is one click back
                  from it, which is a cheaper undo than a dialog is a warning.
                */}
                <Button disabled={!canSave} onClick={() => void createAssignment(true)}>
                  {busy ? (
                    <Loader2 data-icon="inline-start" className="animate-spin" />
                  ) : (
                    <Eye data-icon="inline-start" />
                  )}
                  Create and Publish
                </Button>
              </>
            )}
          </div>
        </>
      )}

      {/*
        Put once, at the save, because it is the one moment the two readings part. A round
        section's skill is what its score was evidence of when it was graded; the declaration's
        new tag is what future rounds will be evidence of. Applying makes the past follow the
        present, which is right when the old tag was a mistake; keeping is right when the
        taxonomy's reading changed. Applying is the default because a corrected mistake is the
        commoner reason to re-tag.
      */}
      <Dialog open={retag !== null} onOpenChange={(open) => !open && setRetag(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apply the new skills to graded rounds?</DialogTitle>
            <DialogDescription>
              These sections are tagged differently from when their rounds were graded. Applying
              changes what those rounds count toward on the Skills tabs. Keeping leaves each round
              under the skills it was graded as evidence of, and only new rounds take the new tag.
            </DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-1 text-sm">
            {retag?.impact.map((entry) => (
              <li key={entry.key} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{entry.label}</span>
                <span className="text-muted-foreground">
                  {entry.from ?? "Nothing"} to {entry.to ?? "Nothing"},{" "}
                  {entry.gradedSections === 1
                    ? "1 graded section"
                    : `${entry.gradedSections} graded sections`}
                </span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                if (!retag || !existing) return;
                update.mutate({
                  assignmentId: existing.id,
                  draft: retag.draft,
                  retagRounds: false,
                });
                setRetag(null);
              }}
            >
              Keep them as graded
            </Button>
            <Button
              autoFocus
              onClick={() => {
                if (!retag || !existing) return;
                update.mutate({ assignmentId: existing.id, draft: retag.draft, retagRounds: true });
                setRetag(null);
              }}
            >
              Apply to graded rounds
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * What the server said about the draft.
 *
 * Errors and warnings are separated rather than listed together, because they mean different
 * things: an error is why the save button is disabled, and a warning is something that will
 * be true of the saved assignment. Presenting them identically would teach an instructor to
 * dismiss both.
 */
function Findings({
  errors,
  warnings,
  checking,
}: {
  errors: { path: string; message: string }[];
  warnings: { path: string; message: string }[];
  checking: boolean;
}) {
  if (checking) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        Checking against the repository…
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {errors.length > 0 && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>
            {errors.length === 1 ? "One thing to fix" : `${errors.length} things to fix`}
          </AlertTitle>
          <AlertDescription>
            <ul className="ml-4 list-disc">
              {errors.map((finding, index) => (
                <li key={index}>{finding.message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {warnings.length > 0 && (
        <Alert className="border-amber-500/40 text-amber-700 dark:text-amber-300">
          <AlertTriangle className="text-amber-600 dark:text-amber-400" />
          <AlertTitle>Worth knowing, but not a problem</AlertTitle>
          <AlertDescription>
            <ul className="ml-4 list-disc">
              {warnings.map((finding, index) => (
                <li key={index}>{finding.message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {errors.length === 0 && warnings.length === 0 && (
        <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="size-4" />
          Everything checks out against the repository and the rubrics.
        </p>
      )}
    </div>
  );
}

/**
 * What a pasted repository reference will actually be stored as, and where it pointed.
 *
 * Shown rather than rewriting the field as it is typed. Rewriting a URL to `owner/repo`
 * mid-paste moves the caret and reads as the form fighting the person; saying what it means
 * underneath answers the same question — did it understand what I pasted — without touching
 * what they typed. Absent when the field already is `owner/repo`, since repeating it back
 * would be noise.
 *
 * The directory is reported separately because it is a separate fact: the repository is what
 * gets stored, and the path is only where the listing below starts. `showPath` is off for the
 * template, where an address copied from a subdirectory means nothing.
 */
function NormalizedAs({ value, showPath = false }: { value: string; showPath?: boolean }) {
  const parsed = parseRepoRef(value);
  if (!parsed || parsed.fullName === value.trim()) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Stored as <code>{parsed.fullName}</code>
      {showPath && parsed.path !== "" && (
        <>
          , opening at <code>{parsed.path}</code>
        </>
      )}
    </p>
  );
}

/**
 * The folder whose contents are the reference solutions, and what those turn out to be.
 *
 * Two jobs in one control, because they are one question. The breadcrumb and the subdirectory
 * buttons are how a folder is reached when its address was not pasted; the list underneath is
 * what naming that folder means. **Nothing here is a choice** — the files are shown, not
 * offered, because every one of them is used.
 *
 * That is what makes the list worth showing rather than a count. "17 files" says nothing about
 * whether the right folder was named; seeing `from-scratch.js`, `modify.js`, `debug.js` says it
 * immediately, and seeing `solutions.zip — an archive` in the skipped line says the exclusion
 * happened rather than leaving it to be assumed.
 *
 * A repository that cannot be read shows nothing and says nothing here. The validation findings
 * beneath the form explain why, and they distinguish a name that is wrong from an organization
 * the App was never installed on, which this could not.
 */
function AnswerKeyBrowser({
  courseId,
  answerKeyRepo,
  dir,
  onNavigate,
  resolved,
  loading,
}: {
  courseId: string;
  answerKeyRepo: string;
  dir: string;
  onNavigate: (dir: string) => void;
  /** What the folder resolves to, from the same function grading calls. */
  resolved: {
    paths: string[];
    excluded: { path: string; reason: string }[];
    missing: boolean;
    limit: number;
  } | null;
  loading: boolean;
}) {
  const trpc = useTRPC();
  const normalized = parseRepoRef(answerKeyRepo)?.fullName ?? null;

  const listing = useQuery({
    ...trpc.assignments.browseAnswerKeys.queryOptions({
      courseId,
      answerKeyRepo: normalized ?? "",
      dir,
    }),
    enabled: Boolean(normalized),
  });

  if (!normalized) {
    return (
      <p className="text-sm text-muted-foreground">
        Name an answer key repository above and its folders appear here.
      </p>
    );
  }

  const segments = dir === "" ? [] : dir.split("/");
  const dirs = (listing.data?.entries ?? []).filter((entry) => entry.type === "dir");

  return (
    <div className="flex flex-col gap-2.5 rounded-md border border-border p-3">
      {/* Every ancestor is clickable, so going back up is one click rather than several. */}
      <div className="flex flex-wrap items-center gap-1 text-xs">
        <button
          type="button"
          className="rounded px-1.5 py-0.5 font-mono hover:bg-accent"
          onClick={() => onNavigate("")}
        >
          {normalized}
        </button>
        {segments.map((segment, index) => (
          <React.Fragment key={index}>
            <span className="text-muted-foreground">/</span>
            <button
              type="button"
              className="rounded px-1.5 py-0.5 font-mono hover:bg-accent"
              onClick={() => onNavigate(segments.slice(0, index + 1).join("/"))}
            >
              {segment}
            </button>
          </React.Fragment>
        ))}
      </div>

      {listing.isPending ? (
        <Skeleton className="h-8 w-full" />
      ) : listing.error ? (
        /*
          A failed read renders as no folders, and no folders renders as nothing at all — so a
          repository this instructor cannot reach, or a GitHub call that timed out, looked
          identical to a folder that genuinely holds no subfolders. Saying which it was is what
          tells them whether to fix the repository name or simply press again.
        */
        <p className="text-sm text-destructive">
          These folders could not be read. {listing.error.message}
        </p>
      ) : listing.data?.entries === null ? (
        <p className="text-sm text-muted-foreground">
          There is no <code>{dir}</code> in this repository. It may have been renamed.
        </p>
      ) : dirs.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {dirs.map((entry) => (
            <Button
              key={entry.name}
              type="button"
              variant="outline"
              size="sm"
              className="font-mono text-xs"
              onClick={() => onNavigate(dir === "" ? entry.name : `${dir}/${entry.name}`)}
            >
              {entry.name}
            </Button>
          ))}
        </div>
      ) : null}

      {/* What will actually be sent. Shown, not offered. */}
      {loading || resolved === null ? (
        <p className="text-xs text-muted-foreground">Reading this folder…</p>
      ) : resolved.missing ? (
        <p className="text-xs text-muted-foreground">This folder is not in the repository.</p>
      ) : resolved.paths.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No usable reference files here. The model will grade against the rubric alone.
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-muted-foreground">
            {resolved.paths.length === 1
              ? "1 reference file, sent to the model:"
              : `${resolved.paths.length} reference files, sent to the model:`}
          </p>
          <ul className="flex flex-col gap-0.5">
            {resolved.paths.map((path) => (
              // Relative to the folder, because the folder is already named in the breadcrumb
              // above and repeating it on every row makes the shape of the set harder to read.
              <li key={path} className="font-mono text-xs text-muted-foreground">
                {dir === "" ? path : path.slice(dir.length + 1)}
              </li>
            ))}
          </ul>
          {resolved.paths.length > resolved.limit && (
            <p className="text-xs text-destructive">
              Only the first {resolved.limit} are sent. Choose a folder further down.
            </p>
          )}
        </div>
      )}

      {resolved !== null && resolved.excluded.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Skipped:{" "}
          {resolved.excluded
            .map(
              (entry) =>
                `${dir === "" ? entry.path : entry.path.slice(dir.length + 1)} (${entry.reason})`,
            )
            .join(", ")}
        </p>
      )}
    </div>
  );
}

function FormSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 md:p-6">
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

/**
 * What a new section is worth until an instructor says otherwise.
 *
 * One point, because there is no number a form can guess that is right more often than it is
 * wrong, and a wrong guess that looks deliberate is worse than an obvious placeholder. Thirty
 * points reads as a decision somebody made; one point reads as a field waiting to be filled
 * in, which is what it is.
 */
const DEFAULT_POINT_VALUE = 1;

/**
 * The same section, scored by an instructor. Its key, label, heading, points and skills stay, so
 * earlier reviews still match it and it counts toward the same skills. Its tests are left
 * behind, because a hand-graded section holds none.
 */
function gradedByHand(section: SectionDraft): SectionDraft {
  const { key, label, heading, pointValue, skillIds } = section;
  return {
    grading: "manual",
    key,
    label,
    pointValue,
    ...(heading ? { heading } : {}),
    ...(skillIds ? { skillIds } : {}),
  };
}

/** The same section, scored by the model: everything it holds stays, and it chooses no tests. */
function gradedByModel(section: SectionDraft): SectionDraft {
  return { ...section, grading: "ai" };
}

/** A new section the model grades, for the instructor to name. */
function aiSection(): SectionDraft {
  return {
    grading: "ai",
    key: newSectionKey(),
    label: "",
    pointValue: DEFAULT_POINT_VALUE,
  };
}

/**
 * A new hand-graded section, called "Total Score" until the instructor renames it.
 *
 * Most assignments graded by hand have one section that is simply the whole grade, and nothing
 * else in the interface says that is a reasonable thing to type. Starting with the name filled
 * in means the common case needs no typing, and an assignment with several hand-graded parts
 * renames each for what it is.
 */
function manualSection(): SectionDraft {
  return {
    grading: "manual",
    key: newSectionKey(),
    label: "Total Score",
    pointValue: DEFAULT_POINT_VALUE,
  };
}

/**
 * Whether the sections are still the one section a new assignment was opened with, untouched: one
 * section with the starting name and points, no heading, no skills and no tests. Such a section
 * takes the new kind's starting grading mode when the kind changes, where sections somebody typed
 * are carried across as they are.
 */
function isStartingSection(sections: SectionDraft[]): boolean {
  if (sections.length !== 1) return false;
  const [only] = sections;
  return (
    (only!.label === "" || only!.label === "Total Score") &&
    only!.pointValue === DEFAULT_POINT_VALUE &&
    !only!.heading &&
    !only!.skillIds &&
    !("tests" in only! && only!.tests)
  );
}

/**
 * What a repository assignment says about setting up and handing in, until the instructor
 * writes something else.
 *
 * Every repository assignment is cloned, worked on, pushed, and opened as a pull request the
 * same way, so an instructor who wrote nothing would otherwise leave fellows to work those steps
 * out from the pipeline's behaviour. The text is a starting point rather than a rule: it sits in
 * the textarea like anything else typed there, and an instructor edits or clears it.
 */
const REPO_SUBMISSION_INSTRUCTIONS = `## Setup
* Clone the repository
* Read the instructions in \`README.md\` carefully before starting.

## Submitting
* Add, commit, and push your work to your GitHub repository on the draft branch.
* Then, make a Pull Request. The LMS will update this assignment to "Submitted" once you make your pull request.`;

/**
 * The instructions a draft of this kind starts with, given what was already typed.
 *
 * Anything the instructor typed carries across a change of kind, because a change of kind is
 * a decision about where the work lives and not about what the instructor said. The repository
 * default is the one exception: it was not typed, it names a clone and a pull request, and a
 * Google Drive assignment that kept it would tell fellows to clone a repository they do not
 * have. So an untouched default is treated like an empty field, which a repository draft fills
 * and every other kind leaves blank.
 */
function submissionInstructionsFor(kind: Kind, typed: string): string {
  const untouched = typed.trim() === "" || typed === REPO_SUBMISSION_INSTRUCTIONS;
  if (!untouched) return typed;
  return kind === "REPO" ? REPO_SUBMISSION_INSTRUCTIONS : "";
}

/**
 * A starting draft for a kind.
 *
 * One per kind rather than one for repository assignments and one for the rest, because
 * there is no longer a catalogue for a repository assignment to be opened from — every kind
 * starts from an empty form and the two repositories are pasted in.
 *
 * What was already typed carries across, so choosing the kind twice while deciding does not
 * lose a title. The defaults for the organization and the answer-key repository come from
 * this course's other repository assignments, which is where they are almost always the same.
 */
function blankDraft({
  kind,
  courseUnitId,
  defaults,
  existingState,
}: {
  kind: Kind;
  /** The unit it goes in, kept across a change of kind. */
  courseUnitId: string;
  defaults: { githubOrg: string | null; answerKeyRepo: string | null };
  existingState: FormState | null;
}): FormState {
  const repo = kind === "REPO";

  return {
    kind,
    title: existingState?.title ?? "",
    courseUnitId,
    completionThreshold: existingState?.completionThreshold ?? 0.75,
    dueAt: existingState?.dueAt ?? null,
    templateRepo: repo ? (existingState?.templateRepo ?? "") : "",
    answerKeyRepo: repo ? existingState?.answerKeyRepo || defaults.answerKeyRepo || "" : "",
    // The repository root until the template's name finds a folder, an address with a path is
    // pasted, or a folder is chosen below.
    answerKeyDir: repo ? (existingState?.answerKeyDir ?? ANSWER_KEYS_START_DIR) : "",
    // Follows the template's own name once one is named — see the effect in `Editor`.
    assignmentRepoName: repo ? (existingState?.assignmentRepoName ?? "") : "",
    githubOrg: repo ? existingState?.githubOrg || defaults.githubOrg || "" : "",
    templateRef: null,
    runnerPreset: NO_RUNNER,
    runnerConfig: null,
    templateDriveUrl: existingState?.templateDriveUrl ?? "",
    exemplarDocUrl: existingState?.exemplarDocUrl ?? "",
    answerKeyDocUrl: existingState?.answerKeyDocUrl ?? "",
    /*
      Ticked unless something already said otherwise. Self-marking is both the commoner case and
      what every task did before the field existed, so it is the answer an instructor who has no
      opinion should get — and the schema defaults to the same, so the two cannot disagree.
    */
    studentMayMarkDone: existingState?.studentMayMarkDone ?? true,
    /*
      A link unless something already said otherwise, because it is the way in that needs no
      further decisions — ticking File asks a second question about which file types, and an
      instructor who wants that will tick it. Never empty: the schema refuses an assignment
      nobody said how to hand in, and a form that starts in a refused state reads as broken.
    */
    handInMethods:
      existingState?.handInMethods && existingState.handInMethods.length > 0
        ? existingState.handInMethods
        : ["LINK"],
    // Ticked rather than empty, because an assignment handed in as a file needs at least one and
    // a PDF is what almost all of them want. An instructor changes it; they cannot forget it.
    acceptedFileTypes:
      existingState?.acceptedFileTypes && existingState.acceptedFileTypes.length > 0
        ? existingState.acceptedFileTypes
        : ["pdf"],
    submissionInstructions: submissionInstructionsFor(
      kind,
      existingState?.submissionInstructions ?? "",
    ),
    // Kept across a change of kind. A team hands in a document, a file, a link or a repository;
    // which of those it is changes where the work lives, not whether it belongs to a team.
    teamSetId: existingState?.teamSetId ?? null,
    /*
      A repository assignment starts with a section the model grades, because a report is what
      nearly every repository assignment wants; "Grade this by hand instead" changes it. A
      document, a file or a link starts with a section graded by hand.

      Sections already typed carry across a change of kind whenever the new kind allows them:
      every kind takes either mode, and a section that chose tests loses them on a kind with no
      repository, which the server does on save.

      **A task has none, and empty is the only shape its branch of the schema accepts.** It is the
      one kind where nothing is read, so there is nothing to write a section against. Sections
      typed before the kind was switched are dropped here and again in `toDraft`, so neither the
      form nor the payload can carry one onto an assignment that refuses them.
    */
    sections:
      kind === "TASK"
        ? []
        : !existingState || existingState.sections.length === 0
          ? [repo ? aiSection() : manualSection()]
          : isStartingSection(existingState.sections)
            ? // The same section in the new kind's starting mode, keeping its key.
              existingState.sections.map(repo ? gradedByModel : gradedByHand)
            : existingState.sections,
    retired: existingState?.retired ?? [],
    rubricId: existingState?.rubricId ?? "",
    // A repository assignment reads its README as the instructions until the instructor chooses
    // another file. A kind with no repository has no template to choose any of these from.
    instructionsPath: repo ? existingState?.instructionsPath || "README.md" : "",
    instructionsCommitSha: repo ? (existingState?.instructionsCommitSha ?? null) : null,
    gradedPaths: repo ? (existingState?.gradedPaths ?? []) : [],
    gradesCreatedFiles: repo ? (existingState?.gradesCreatedFiles ?? false) : false,
  };
}

function fromDraft(draft: Draft): FormState {
  // Empty for an assignment saved before `scored_sections` existed, which the form shows and
  // refuses to save until `convert:sections` has written its declaration.
  const stored = (Array.isArray(draft.scoredSections) ? draft.scoredSections : []) as (
    SectionDraft | (SectionDraft & { retired: true })
  )[];
  return {
    kind: draft.kind as Kind,
    title: draft.title,
    courseUnitId: draft.courseUnitId,
    completionThreshold: draft.completionThreshold,
    dueAt: draft.dueAt,
    templateRepo: draft.templateRepo ?? "",
    answerKeyRepo: draft.answerKeyRepo ?? "",
    answerKeyDir: draft.answerKeyDir ?? "",
    assignmentRepoName: draft.assignmentRepoName ?? "",
    githubOrg: draft.githubOrg ?? "",
    templateRef: draft.templateRef,
    runnerPreset: draft.runnerPreset,
    runnerConfig: null,
    templateDriveUrl: draft.templateDriveUrl ?? "",
    exemplarDocUrl: draft.exemplarDocUrl ?? "",
    answerKeyDocUrl: draft.answerKeyDocUrl ?? "",
    /*
      Ticked when the stored assignment says nothing, which is what a row of any other kind holds
      and what a task saved before the column existed held. `taskIsSelfMarked` reads a null the
      same way, so the form and the server agree about a row neither of them wrote.
    */
    studentMayMarkDone: draft.studentMayMarkDone ?? true,
    /*
      A link when the stored assignment names nothing, which is what a draft saved before this
      field existed holds. That is the same answer `blankDraft` starts from, and it keeps the form
      out of a state the schema would refuse the moment it was validated.
    */
    handInMethods: draft.handInMethods.length > 0 ? draft.handInMethods : ["LINK"],
    acceptedFileTypes: (draft.acceptedFileTypes ?? []).filter(isUploadFileTypeKey),
    submissionInstructions: draft.submissionInstructions ?? "",
    teamSetId: draft.teamSetId ?? null,
    rubricId: draft.rubricId ?? "",
    instructionsPath: draft.instructionsPath ?? "",
    instructionsCommitSha: draft.instructionsCommitSha,
    gradedPaths: draft.gradedPaths,
    gradesCreatedFiles: draft.gradesCreatedFiles,
    sections: stored.filter((section) => !("retired" in section)).map(withoutRetiredMark),
    retired: stored.filter((section) => "retired" in section).map(withoutRetiredMark),
  };
}

/** A stored section as the form holds it, without the mark that says it is retired. */
function withoutRetiredMark(section: SectionDraft & { retired?: true }): SectionDraft {
  const copy = { ...section };
  delete copy.retired;
  return copy;
}

/**
 * The time of day to keep when the calendar date changes.
 *
 * The time the due date already holds where there is one, so moving a deadline from Friday to
 * Monday moves the date and nothing else. Where there is none — a new assignment, or one whose
 * date was just cleared — the last time the instructor chose, which is 11:59pm until they choose
 * another.
 */
function dueClockOf(dueAt: Date | null, fallback: SchoolClock): SchoolClock {
  return dueAt ? schoolClockOf(dueAt) : fallback;
}
