"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import * as React from "react";
import {
  ChevronRight,
  FileText,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Table2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import {
  AssignmentKindIcon,
  TeamWorkIcon,
  UNIT_CATEGORY_ICON,
  UnitCategoryIcon,
} from "@/components/status-badge";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/list-states";
import { OutlinedPage } from "@/components/outlined-page";
import { ResourceItem } from "@/components/resource-item";
import { SortableList, SortableRow } from "@/components/sortable-list";
import { AssignmentPanel } from "@/components/student/assignment-panel";
import { UnitList } from "@/components/unit-list";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { panelSurface } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useServerMutation } from "@/hooks/use-server-mutation";
import { CATEGORY_META, UNIT_CATEGORIES, partCount, unitSectionId } from "@/lib/course-units";
import type { CourseUnitCategory } from "@/lib/generated/prisma/enums";
import {
  checkAttemptsHref,
  gradingQueueHref,
  newAssignmentHref,
  sectionScoresHref,
} from "@/lib/links";
import { formatDueDateShort } from "@/lib/status";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";
import type { RouterOutputs } from "@/trpc/types";

import { AssignmentActions } from "./assignment-actions";
import { ResourceDialog } from "./resource-dialog";
import { ResourceActions } from "./resource-actions";

/**
 * The whole of a course's curriculum on one screen: its modules, projects, and assessments, and
 * the assignments and resources inside each.
 *
 * **This replaces three screens** — Modules, Coursework, and Resources — and the reason is the
 * reason the three collapsed into one model. A module, a project, and an assessment are the same
 * kind of thing, so an instructor asking "what is in Mod 4" and "what is in the capstone" was
 * being sent to different places to find out. Everything that belongs to a unit is now inside
 * that unit, and everything is created from inside the unit it goes in — so the form never has
 * to ask which one, because the button was already there.
 *
 * **No grading figures at all**, deliberately. The screen this replaced carried a graded count
 * and a "to grade" count per assignment, and reproducing what Triage already says is most of what
 * made it too busy to read. Triage is the screen for what needs grading.
 *
 * Drafts are shown and marked rather than hidden. A truer mirror would omit what a student
 * cannot see, and then a unit that is full to the instructor and empty to the cohort reads as
 * simply empty — which is the confusion this screen exists to remove.
 *
 * **Resources are shown as students meet them**, through the same `ResourceItem` their course
 * page renders: a note opens into rendered markdown, a video plays where it sits. An instructor
 * reading their own course should be reading what the cohort reads, not a description of it.
 */

type Unit = RouterOutputs["courseUnits"]["listForCourse"][number];

/**
 * The curriculum with an outline of its units, so an instructor can jump to one without
 * scrolling past every unit before it.
 *
 * A wrapper around the body rather than a change inside it, because the outline needs the page
 * header and the unit list together, and the body returns early while the list loads or fails.
 * Both read the same query, and React Query answers the two from one request.
 */
export function Curriculum({ courseId, header }: { courseId: string; header: React.ReactNode }) {
  const trpc = useTRPC();
  const units = useQuery(trpc.courseUnits.listForCourse.queryOptions({ courseId }));
  const sections = (units.data ?? []).map((unit) => ({
    id: unitSectionId(unit.id),
    label: unit.name,
    icon: UNIT_CATEGORY_ICON[unit.category],
  }));

  return (
    <OutlinedPage width="4xl" header={header} sections={sections}>
      <CurriculumBody courseId={courseId} />
    </OutlinedPage>
  );
}

function CurriculumBody({ courseId }: { courseId: string }) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const units = useQuery(trpc.courseUnits.listForCourse.queryOptions({ courseId }));

  const [adding, setAdding] = React.useState<CourseUnitCategory | null>(null);
  const [newName, setNewName] = React.useState("");
  /** The placement select's value: `"end"`, `"start"`, or `"after:<id>"`. See `parsePlacement`. */
  const [newPlacement, setNewPlacement] = React.useState("end");
  const [renaming, setRenaming] = React.useState<string | null>(null);

  /*
    Which assignment is being previewed as a student would see it, or null for none. The panel is
    the student's own `AssignmentPanel`, told it is a preview, so what the instructor reads is the
    component a student reads rather than a description of it — the rule `ResourceItem` below
    already follows for resources.
  */
  const [previewId, setPreviewId] = React.useState<string | null>(null);

  /*
    Created here rather than read on the server and passed down, which is the convention wherever
    a time is rendered. The convention exists so a relative time is the same string in both render
    passes — and a preview renders no time at all: `now` reaches only the feedback history and the
    comment thread, and the panel draws neither in a preview.
  */
  const [now] = React.useState(() => new Date());

  /*
    The student-shaped payload the panel is typed against, asked for only once the first preview
    is opened and served from the cache for every one after it. `courseUnits.listForCourse`, which
    draws this page, carries none of what the panel shows — the instructions, the hand-in methods,
    the template document. This read hands drafts to an instructor too, and previewing a draft
    before publishing it is the main reason to press the eye.
  */
  const studentAssignments = useQuery({
    ...trpc.assignments.listForCourse.queryOptions({ courseId }),
    enabled: previewId !== null,
  });

  const create = useMutation(
    trpc.courseUnits.create.mutationOptions(
      settled({
        onSuccess: (row) => {
          toast.success(`Created "${row.name}".`);
          setAdding(null);
          setNewName("");
          setNewPlacement("end");
        },
      }),
    ),
  );

  const update = useMutation(
    trpc.courseUnits.update.mutationOptions(settled({ onSuccess: () => setRenaming(null) })),
  );
  /*
    Neither reorder goes through `settled()`, and the difference is what makes a drag cheap.

    `settled()` invalidates every client query and re-runs the page's server components on each
    success. That is right for a rename or a removal, and it is most of what made moving a unit
    slow: each move waited for a round trip and a full re-render before the next one was allowed.
    Nothing on this route is server-rendered from the unit list — see the page, which renders a
    static header and this client component — so a reorder needs neither the blanket invalidation
    nor the refresh.
  */
  const queryClient = useQueryClient();
  const unitsKey = trpc.courseUnits.listForCourse.queryKey({ courseId });

  /**
   * The four options that make a reorder optimistic, for both of the sequences on this screen.
   *
   * Written once because the two are the same mutation with a different cache rewrite. Both drop
   * into the same query — a unit's resources are part of the unit list — so both cancel the same
   * refetch, roll back to the same snapshot, and invalidate the same key, and only `rewrite`
   * differs. Copied instead, the second would be the one whose `cancelQueries` was forgotten.
   */
  function orderingOptions<TInput>(
    scopeId: string,
    mutationKey: readonly unknown[],
    rewrite: (current: Unit[] | undefined, input: TInput) => Unit[] | undefined,
  ) {
    return {
      /*
        **One scope, so these run one after another rather than at once.** Every reorder rewrites
        a whole sequence, so concurrent requests are not merely wasteful — the order that sticks
        is whichever one the server happens to finish last, which need not be the last one the
        instructor dragged. Serialising them makes the final state the final drag.
      */
      scope: { id: scopeId },

      /*
        The list moves on the drop, not on the reply. The refetch in flight is cancelled first,
        or it could land after this write and put the old order back.
      */
      onMutate: async (input: TInput) => {
        await queryClient.cancelQueries({ queryKey: unitsKey });
        const previous = queryClient.getQueryData(unitsKey);
        queryClient.setQueryData(unitsKey, (current) => rewrite(current, input));
        return { previous };
      },

      /*
        Put the order back and say why. The procedures' own refusals already read "Reload the page
        and try again — someone may have added or removed one", which is the case this is for.
      */
      onError: (error: { message: string }, _input: TInput, context?: { previous?: Unit[] }) => {
        if (context?.previous) queryClient.setQueryData(unitsKey, context.previous);
        toast.error(error.message);
      },

      /*
        One refetch per burst rather than one per drag: with the mutations serialised, this is the
        last of them when nothing else is still queued. The units query only — the whole point is
        not to re-fetch the rest of the screen for a move.
      */
      onSettled: () => {
        if (queryClient.isMutating({ mutationKey: [...mutationKey] }) === 1) {
          void queryClient.invalidateQueries({ queryKey: unitsKey });
        }
      },
    };
  }

  const reorder = useMutation(
    trpc.courseUnits.reorder.mutationOptions(
      orderingOptions(
        `reorder-units-${courseId}`,
        trpc.courseUnits.reorder.mutationKey(),
        (current, { courseUnitIds }: { courseUnitIds: string[] }) =>
          reordered(current, courseUnitIds),
      ),
    ),
  );

  /**
   * The same, for the resources inside one unit.
   *
   * One mutation for every unit on the screen, under one scope, so a drag in Mod 3 queues behind
   * a drag in Mod 4 even though their sequences are independent. That is deliberate rather than a
   * limitation: both rewrite the *same* cached query, and two of them interleaving their snapshot
   * and their rollback is how a failed move in one module puts back an order the other module had
   * meanwhile changed.
   */
  const reorderResources = useMutation(
    trpc.resources.reorder.mutationOptions(
      orderingOptions(
        `reorder-resources-${courseId}`,
        trpc.resources.reorder.mutationKey(),
        (current, { courseUnitId, resourceIds }: { courseUnitId: string; resourceIds: string[] }) =>
          current?.map((unit) =>
            unit.id === courseUnitId
              ? { ...unit, resources: reordered(unit.resources, resourceIds) ?? unit.resources }
              : unit,
          ),
      ),
    ),
  );
  const remove = useMutation(
    trpc.courseUnits.remove.mutationOptions(
      settled({ onSuccess: (row) => toast.success(`Removed "${row.name}".`) }),
    ),
  );

  /*
    Deliberately without either reorder's `isPending`. The other three change what the list
    contains, so a move computed against the old list would be refused; a move is applied in the
    browser at once and needs nothing disabled while it is confirmed. Nothing here disables a grip
    either — a drag that has not been confirmed yet is still a list the next drag can reorder.
  */
  const busy = create.isPending || update.isPending || remove.isPending;

  if (units.isPending) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }

  /*
    A failed read is said out loud rather than falling through to the list below.

    Without this the screen has one way to draw nothing and two reasons to reach it: `units.data`
    is undefined when the query fails, the empty state renders, and a course whose modules the
    server could not send is indistinguishable from a course that has none. That is not a
    hypothetical — it is how a schema change that the running server had not caught up with
    presented itself, as two courses that had apparently lost their curriculum.

    The message carries the procedure's own words. "Something went wrong" tells an instructor to
    call somebody; the sentence underneath is what makes the call short.
  */
  if (units.error) {
    return (
      <ErrorState
        title="Could not load this curriculum"
        description={units.error.message}
        onRetry={() => void units.refetch()}
      />
    );
  }

  const rows = units.data;
  const placements = placementOptions(rows);

  return (
    <div className="flex flex-col gap-4">
      {/*
        Three buttons rather than one with a category picker. The category cannot be changed
        afterwards, so it is not a setting on a form — it is which of three things you are
        making, and saying so at the point of the click is the clearest that gets.
      */}
      <div className="flex flex-wrap items-center gap-2">
        {UNIT_CATEGORIES.map((category) => (
          <Button
            key={category}
            type="button"
            size="sm"
            variant={category === "MODULE" ? "default" : "outline"}
            disabled={busy}
            onClick={() => {
              setAdding(category);
              setNewName("");
              setNewPlacement("end");
            }}
          >
            <Plus data-icon="inline-start" />
            New {CATEGORY_META[category].noun}
          </Button>
        ))}
      </div>

      {adding && (
        <form
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!newName.trim()) return;
            create.mutate({
              courseId,
              category: adding,
              name: newName.trim(),
              overview: null,
              placement: parsePlacement(newPlacement),
            });
          }}
        >
          <Input
            autoFocus
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder={adding === "MODULE" ? "Mod 8 - Capstone" : "Mod 4 Project"}
            aria-label={`New ${CATEGORY_META[adding].noun} name`}
            className="min-w-48 flex-1"
          />

          {/*
            Where it goes, chosen when it is made.

            A unit added to a course of ten and belonging after Mod 4 used to be created at the end
            and then walked up the list one click at a time. The sequence is already on screen, so
            the question can simply be asked — and the answer names a unit rather than a number,
            which is the form the server accepts.

            Absent for the first unit of a course, because there is nothing to place it relative to
            and "At the end" of an empty list is not a choice.
          */}
          {rows.length > 0 && (
            <div className="flex shrink-0 items-center gap-2">
              <Label htmlFor="unit-placement" className="text-xs text-muted-foreground">
                Place
              </Label>
              <Select
                value={newPlacement}
                onValueChange={(next) => next && setNewPlacement(next as string)}
                items={placements}
              >
                <SelectTrigger id="unit-placement" size="sm" className="max-w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(placements).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <Button type="submit" size="sm" disabled={busy || !newName.trim()}>
            {create.isPending && <Loader2 data-icon="inline-start" className="animate-spin" />}
            Add {CATEGORY_META[adding].noun}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>
            Cancel
          </Button>
        </form>
      )}

      {rows.length === 0 ? (
        <EmptyState
          icon={<Layers />}
          title="Nothing in this course yet"
          description="Add a module, a project, or an assessment. Assignments and resources go inside one."
        />
      ) : (
        <div className="flex flex-col gap-6">
          <SortableList
            ids={rows.map((row) => row.id)}
            announce={(id) => rows.find((row) => row.id === id)?.name ?? "this unit"}
            onReorder={(courseUnitIds) => reorder.mutate({ courseId, courseUnitIds })}
          >
            {rows.map((unit) => (
              <UnitSection
                key={unit.id}
                courseId={courseId}
                unit={unit}
                busy={busy}
                onPreview={setPreviewId}
                onReorderResources={(resourceIds) =>
                  reorderResources.mutate({ courseUnitId: unit.id, resourceIds })
                }
                renaming={renaming === unit.id}
                onRename={() => setRenaming(unit.id)}
                onCancelRename={() => setRenaming(null)}
                onSaveName={(name) =>
                  update.mutate({ courseUnitId: unit.id, name, overview: unit.overview })
                }
                onRemove={() => remove.mutate({ courseUnitId: unit.id })}
              />
            ))}
          </SortableList>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Students see units in this order. Assignments are listed by due date; resources are in the
        order you drag them into.
      </p>

      {/*
        One panel serving every row, the way the student's course page holds one. It opens the
        moment the eye is pressed rather than when the payload lands, so the press answers at
        once; the body fills in when the read returns. The fallback covers the wait and the two
        ways the body can fail to arrive: the read erroring, and the read returning without the
        pressed row in it. Each says what it is — an open sheet that stays silently empty is
        indistinguishable from a slow load.
      */}
      <AssignmentPanel
        preview
        assignment={studentAssignments.data?.find((row) => row.id === previewId) ?? null}
        now={now}
        open={previewId !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreviewId(null);
        }}
        fallback={
          studentAssignments.isError ? (
            <ErrorState
              className="m-4"
              title="The preview did not load"
              description={studentAssignments.error.message}
              onRetry={() => void studentAssignments.refetch()}
            />
          ) : studentAssignments.data ? (
            <EmptyState
              className="m-4"
              title="This assignment is no longer in the course"
              description="It may have been removed since this page loaded. Close the panel and the list will catch up."
            />
          ) : (
            <div className="p-4">
              <ListSkeleton rows={4} />
            </div>
          )
        }
      />
    </div>
  );
}

function UnitSection({
  courseId,
  unit,
  busy,
  onPreview,
  onReorderResources,
  renaming,
  onRename,
  onCancelRename,
  onSaveName,
  onRemove,
}: {
  courseId: string;
  unit: Unit;
  busy: boolean;
  /** Opens the read-only student preview of one assignment, in the panel `Curriculum` holds. */
  onPreview: (assignmentId: string) => void;
  onReorderResources: (resourceIds: string[]) => void;
  renaming: boolean;
  onRename: () => void;
  onCancelRename: () => void;
  onSaveName: (name: string) => void;
  onRemove: () => void;
}) {
  const meta = CATEGORY_META[unit.category];
  const [open, setOpen] = React.useState(unit.assignments.length > 0 || unit.resources.length > 0);
  const [name, setName] = React.useState(unit.name);
  const [addingResource, setAddingResource] = React.useState(false);

  return (
    <SortableRow id={unit.id} label={unit.name}>
      {(handle) => (
        <Collapsible open={open} onOpenChange={setOpen}>
          {/*
            `clip` rather than `hidden`, so the header below can stick. `hidden` would make this
            section a scroll container, and the header would stick to a box that never scrolls.
          */}
          <section
            id={unitSectionId(unit.id)}
            className={cn(panelSurface, "scroll-mt-(--outline-offset) overflow-clip")}
          >
            {/*
              Sticky at every width, so an instructor partway down a long unit can still see
              which unit the rows belong to; the next unit's header pushes it away.
              `--outline-sticky-top` is the bottom of the shell's header — see `OutlinedPage`.
              `z-1` keeps rows that scroll under it from painting over it, and
              stays beneath a unit being dragged.
            */}
            <div className="sticky top-(--outline-sticky-top) z-1 flex flex-wrap items-center gap-2 bg-muted px-2 py-2">
              {/*
            The grip sits where the up and down buttons sat, and it is the only part of this
            header that drags — the name, the rename form, and the collapse control all still do
            what they look like they do. Dragging is not the only way to move a unit: the grip
            takes focus and space picks it up, which is the keyboard path the two buttons were.
          */}
              {handle}

              {renaming ? (
                <form
                  className="flex min-w-0 flex-1 items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (name.trim()) onSaveName(name.trim());
                  }}
                >
                  <Input
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="h-8"
                  />
                  <Button type="submit" size="sm" disabled={busy || !name.trim()}>
                    Save
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={onCancelRename}>
                    Cancel
                  </Button>
                </form>
              ) : (
                <>
                  <h2 className="min-w-0 flex-1">
                    <CollapsibleTrigger className="group flex w-full items-center gap-2 text-left">
                      <ChevronRight
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90"
                      />
                      {/*
                    The category on every unit, including a module. Labelling only two of the
                    three would make "no badge" the way a module is recognised, which is a rule a
                    reader has to be told rather than one they can see.

                    Twice over, as a shape and as a word. This is the screen an instructor arranges
                    a course on, where the word is worth its space and the icon is what makes a
                    long list scannable; a student's course page shows the icon alone and keeps the
                    badge for the two categories a word tells them something about.
                  */}
                      <UnitCategoryIcon category={unit.category} />
                      <Badge variant="secondary" className="shrink-0 font-normal">
                        {meta.noun}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate text-base font-semibold">
                        {unit.name}
                      </span>
                    </CollapsibleTrigger>
                  </h2>

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={onRename}
                    disabled={busy}
                  >
                    <Pencil data-icon="inline-start" />
                    Rename
                  </Button>

                  {/*
                Absent rather than disabled while the unit holds work. The procedure refuses it
                and so does the foreign key; offering a button that cannot succeed asks the
                reader to discover the rule by breaking it.
              */}
                  {unit._count.assignments === 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      onClick={onRemove}
                      disabled={busy}
                    >
                      <Trash2 data-icon="inline-start" />
                      Remove
                    </Button>
                  )}
                </>
              )}
            </div>

            <CollapsibleContent>
              {/*
            The two ways to put something in this unit, inside the unit. Neither has to ask which
            unit it goes in, because the button was already in one — which is the whole point of
            the screen. The assignment form arrives with this unit chosen and its heading naming
            it, and the field stays changeable: the address answers the question rather than
            settling it, so an instructor who reaches for the wrong unit fixes it on the form
            instead of going back.
          */}
              <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2 bg-muted/40">
                <Link
                  href={newAssignmentHref(courseId, unit.id)}
                  className={cn(buttonVariants({ size: "sm", variant: "ghost" }))}
                >
                  <Plus data-icon="inline-start" />
                  Add {meta.partNoun}
                </Link>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setAddingResource(true)}
                >
                  <FileText data-icon="inline-start" />
                  Add resource
                </Button>

                {unit.assignments.length === 0 && unit.resources.length === 0 && (
                  <span className="text-xs text-muted-foreground">
                    Nothing in this {meta.noun} yet.
                  </span>
                )}
              </div>
              {unit.assignments.length > 0 && (
                /*
              Named, the way the resources beneath are. Without a heading the two lists ran into
              each other and only the second said what it was, so the first read as "the unit's
              contents" and the second as an afterthought — when they are two kinds of thing that
              happen to live in the same place.

              The word follows the category, so a project's list reads "Deliverables" and an
              assessment's "Parts". That is the vocabulary every other screen uses for the work
              inside a unit, and it comes from one place rather than being chosen here.

              The count is part of the heading — "2 assignments", "3 deliverables" — rather than a
              figure in the unit's header row. The header row named the unit and gave four numbers
              about it, and a reader counting the assignments had to hold the label from one line
              and the number from another. Here the number sits on the list it counts.
            */
                <UnitList heading={partCount(unit.category, unit.assignments.length)}>
                  {unit.assignments.map((assignment) => (
                    <li
                      key={assignment.id}
                      className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {/*
                      What is handed in, in front of the title rather than labelled after it. The
                      icon is the same one the student's row carries, and hovering it says which
                      kind and how the work arrives.
                    */}
                        <AssignmentKindIcon assignment={assignment} />
                        <Link
                          href={gradingQueueHref(courseId, assignment.id)}
                          className="truncate font-medium hover:underline"
                        >
                          {assignment.title}
                        </Link>
                        {assignment.distributedAt === null && (
                          <Badge variant="outline">Draft</Badge>
                        )}
                        {/*
                      That a team hands this in, the same marker a fellow's own course page
                      carries. Nothing marks work done alone, which is nearly every row.

                      At the end of the row's title group so every title begins at the same place,
                      immediately after the kind marker — and so the two group projects in a term
                      are findable by running an eye down the right of the names rather than by
                      reading each one.

                      No team is named. An instructor is on none of them, and which teams a set
                      holds is a question this row does not ask.
                    */}
                        {assignment.teamSetId !== null && <TeamWorkIcon />}
                      </div>
                      {/*
                    The time as well as the date, because the instructor set one and it decides
                    which submissions are recorded as late. Wide enough for "Oct 9, 11:59 PM"
                    without wrapping, so the column edge is read straight down the list.
                  */}
                      <span className="w-36 shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground">
                        {assignment.dueAt ? formatDueDateShort(assignment.dueAt) : "No due date"}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0"
                        aria-label={`Section scores for ${assignment.title}`}
                        title="Section scores"
                        render={<Link href={sectionScoresHref(courseId, assignment.id)} />}
                      >
                        <Table2 />
                      </Button>
                      <AssignmentActions
                        courseId={courseId}
                        assignment={assignment}
                        onPreview={() => onPreview(assignment.id)}
                      />
                    </li>
                  ))}
                </UnitList>
              )}

              {unit.resources.length > 0 && (
                /*
              Beneath the assignments, under a heading of their own, and never interleaved with
              them. That is what makes the ordering question go away rather than needing an answer:
              assignments sort by due date and resources by the order an instructor dragged them
              into, and two sequences cannot be merged into one without inventing a rule for
              comparing a deadline to a place in a list.
            */
                <UnitList
                  heading={`${unit.resources.length} ${unit.resources.length === 1 ? "resource" : "resources"}`}
                  muted
                >
                  {/*
                A second sortable list, inside the one the unit itself is a row of. Only the grips
                drag, so a resource's grip belongs to this list and the unit's to the outer one,
                and neither list will accept the other's rows.
              */}
                  <SortableList
                    ids={unit.resources.map((resource) => resource.id)}
                    announce={(id) =>
                      unit.resources.find((resource) => resource.id === id)?.title ??
                      "this resource"
                    }
                    onReorder={onReorderResources}
                  >
                    {unit.resources.map((resource) => (
                      /*
                    **The student's row, with the instructor's controls on the end of it.** A note
                    opens here into the rendered markdown a fellow will read, and a video plays in
                    the same frame theirs does — because this is that component rather than a
                    listing that describes it. The alternative was a title and a kind, which told
                    an instructor that a note exists and nothing about whether it says what they
                    meant; checking meant opening the edit form and reading the source.
                  */
                      <SortableRow
                        key={resource.id}
                        id={resource.id}
                        label={resource.title}
                        as="li"
                      >
                        {(handle) => (
                          <ResourceItem
                            resource={resource}
                            handle={handle}
                            actions={
                              <>
                                {resource.check && (
                                  <CheckAnsweredLink
                                    courseId={courseId}
                                    checkId={resource.check.id}
                                  />
                                )}
                                <ResourceActions courseId={courseId} resource={resource} />
                              </>
                            }
                          />
                        )}
                      </SortableRow>
                    ))}
                  </SortableList>
                </UnitList>
              )}
            </CollapsibleContent>
          </section>

          <ResourceDialog
            open={addingResource}
            onOpenChange={setAddingResource}
            courseId={courseId}
            defaultCourseUnitId={unit.id}
            resource={null}
          />
        </Collapsible>
      )}
    </SortableRow>
  );
}

/**
 * The placement select's options, in the order the course is in.
 *
 * Every unit is offered as something to sit after, whatever its category, because the three share
 * one sequence — a project goes after Mod 4 as readily as Mod 5 does.
 */
function placementOptions(rows: readonly Unit[]): Record<string, string> {
  const options: Record<string, string> = { end: "At the end", start: "At the beginning" };
  for (const unit of rows) options[`after:${unit.id}`] = `After ${unit.name}`;
  return options;
}

/** The select's value as the procedure's `placement`. Anything unrecognised is the end. */
function parsePlacement(value: string) {
  if (value === "start") return { at: "start" } as const;
  if (value.startsWith("after:")) {
    return { at: "after", courseUnitId: value.slice("after:".length) } as const;
  }
  return { at: "end" } as const;
}

/**
 * A cached list in a new order, for the optimistic write in `onMutate`.
 *
 * Generic over anything with an id and a position, because the two sequences on this screen are
 * the same problem at two scales: the units of the course, and the resources inside one unit.
 *
 * `position` is renumbered along with the order rather than left as it was, so the cache says the
 * same thing the server is about to — anything reading a position from it, now or later, reads the
 * order on screen instead of the one before the drag.
 *
 * A list that does not account for exactly the rows in the cache is left alone. That is the state
 * both `reorder` procedures refuse server-side, and guessing at a partial order in the browser
 * would show an arrangement that is about to be rejected.
 */
function reordered<T extends { id: string; position: number }>(
  rows: T[] | undefined,
  ids: string[],
): T[] | undefined {
  if (!rows) return rows;

  const byId = new Map(rows.map((row) => [row.id, row]));
  const next: T[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row) next.push(row);
  }
  if (next.length !== rows.length) return rows;

  return next.map((row, position) => ({ ...row, position }));
}

/**
 * How many fellows have answered a resource's check for understanding, linking to their attempts.
 *
 * On the row's end, beside the actions, so it reads with the row closed. Each row asks for the
 * course's checks rather than being handed its entry; every row asks the same question, so it is
 * one request for the whole screen, already shared with the edit dialog.
 */
function CheckAnsweredLink({ courseId, checkId }: { courseId: string; checkId: string }) {
  const trpc = useTRPC();
  const checks = useQuery(trpc.checks.forCourse.queryOptions({ courseId }));
  const entry = checks.data?.checks.find((check) => check.checkId === checkId);

  return (
    <Link
      href={checkAttemptsHref(courseId, checkId)}
      className="text-xs whitespace-nowrap text-muted-foreground hover:text-foreground hover:underline"
    >
      {entry && checks.data
        ? `${entry.answered} of ${checks.data.activeStudents} answered`
        : "Check attempts"}
    </Link>
  );
}
