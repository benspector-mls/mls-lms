"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import * as React from "react";
import {
  BookCheck,
  BookDashed,
  CalendarClock,
  Copy,
  Eye,
  Link2,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useServerMutation } from "@/hooks/use-server-mutation";
import { editAssignmentHref, studentAssignmentHref } from "@/lib/links";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

import { CopyAssignmentDialog } from "./copy-assignment-dialog";
import { ExtensionsSheet } from "./extensions-sheet";
import { RemoveAssignmentDialog } from "./remove-assignment-dialog";

/**
 * What can be done to one assignment: preview it as a student, edit it, publish or unpublish it,
 * agree extensions on it, copy the link fellows open it at, copy it, remove it.
 *
 * **Two buttons and a menu.** Preview and edit are the two an instructor presses over and over
 * while reading their own curriculum, so they are buttons and cost one press. Publishing, copying
 * and removing are occasional or destructive, and a menu is the right price for those: it keeps
 * the row short, and it puts a deliberate second press in front of the three that change what
 * students can see, duplicate an assignment, or destroy one.
 *
 * **On a phone the two buttons fold into the menu as well**, at the same 768px the rest of the
 * application calls mobile. A title, a due date and three controls already fill a narrow row, and
 * the buttons would wrap onto a line of their own and crowd out the assignment they belong to.
 * The menu holds all five there, so nothing becomes unreachable.
 *
 * **Chosen in CSS rather than by measuring the window.** `useIsMobile` reports false until an
 * effect has run, so a phone would draw the buttons for a frame and then swap them for menu items
 * — a flash and a reflow on every row of the screen. `hidden md:flex` on the buttons, against
 * `md:hidden` on the two items that repeat them, has neither; and whichever half is not showing
 * is `display: none`, so it is out of the accessibility tree too and a screen reader is never
 * offered one action twice.
 *
 * Its own file because the Coursework screen draws it on every assignment row inside every
 * unit. The copy dialog and the typed-confirmation remove dialog are the same two it has
 * always opened.
 *
 * **The row it sits on carries no grading figures.** Triage is the screen for what needs
 * grading, and these buttons are about the assignment rather than about the work handed in
 * against it — so they need no submission count to render, and the destructive one says
 * "with student work" only where the removal dialog will.
 */

/** The parts of an assignment this reads, structural so any payload carrying them satisfies it. */
export type ActionableAssignment = {
  id: string;
  title: string;
  distributedAt: Date | string | null;
  /** Read only to decide whether extensions are offered — there is nothing to extend without one. */
  dueAt: Date | string | null;
};

export function AssignmentActions({
  courseId,
  assignment,
  onPreview,
  unitName,
}: {
  courseId: string;
  assignment: ActionableAssignment;
  /** Opens the read-only student preview of this assignment, in the panel `Curriculum` holds. */
  onPreview: () => void;
  /**
   * The unit this belongs to, which the copy dialog shows so a reader knows what it is copying
   * out of. Optional because the caller usually *is* that unit's section and has it to hand;
   * where it is absent the dialog simply does not name it.
   */
  unitName?: string;
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const [removing, setRemoving] = React.useState(false);
  const [copying, setCopying] = React.useState(false);
  const [extending, setExtending] = React.useState(false);

  const published = assignment.distributedAt !== null;

  /*
    Offered only where a grant could succeed. `grantExtensions` refuses a draft — nobody has been
    given its deadline — and work with no deadline, which cannot be late and so has nothing to
    extend. A menu that opened a sheet whose every action the server would refuse is a door with
    nothing behind it.
  */
  const extendable = published && assignment.dueAt !== null;

  const publish = useMutation(
    trpc.assignments.publish.mutationOptions(
      settled({
        onSuccess: () => {
          toast.success(`${assignment.title} is now visible to students.`);
        },
      }),
    ),
  );
  const unpublish = useMutation(
    trpc.assignments.unpublish.mutationOptions(
      settled({
        onSuccess: () => {
          toast.success(`${assignment.title} is hidden from students. Their work is untouched.`);
        },
      }),
    ),
  );
  const busy = publish.isPending || unpublish.isPending;

  /*
    The address a fellow's own course page shows with this assignment open, so an instructor can
    paste it into Slack without first opening the course as a student. The origin is read at click
    time because a preview deployment and production share this code. A draft is still copyable,
    so the link can be written into an announcement before publishing, and the toast says that
    fellows cannot open it yet.
  */
  const copyLink = () => {
    const url = `${window.location.origin}${studentAssignmentHref(courseId, assignment.id)}`;
    navigator.clipboard.writeText(url).then(
      () => {
        toast.success(
          published
            ? `Copied the link to ${assignment.title}.`
            : `Copied the link to ${assignment.title}. Fellows can open it once it is published.`,
        );
      },
      () => {
        toast.error(`The browser refused to copy. The link is ${url}`);
      },
    );
  };

  return (
    <>
      <div className="hidden shrink-0 items-center gap-2 md:flex">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Preview ${assignment.title}`}
                onClick={onPreview}
              >
                <Eye />
              </Button>
            }
          />
          <TooltipContent>Preview this assignment</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                href={editAssignmentHref(courseId, assignment.id)}
                aria-label={`Edit ${assignment.title}`}
                className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))}
              >
                <Pencil />
              </Link>
            }
          />
          <TooltipContent>Edit this assignment</TooltipContent>
        </Tooltip>
      </div>

      {/*
        The three that are always here, plus — on a narrow screen — the two that are buttons
        above. An item that repeats a button hides itself at the width that button appears at, so
        one action is never offered twice on one row. The dialogs and the two mutations below are
        shared between both shapes rather than duplicated.
      */}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={`More actions for ${assignment.title}`}
              className="shrink-0"
            >
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem className="md:hidden" onClick={onPreview}>
            <Eye data-icon="inline-start" />
            Preview as a student
          </DropdownMenuItem>
          <DropdownMenuItem
            className="md:hidden"
            render={
              <Link href={editAssignmentHref(courseId, assignment.id)}>
                <Pencil data-icon="inline-start" />
                Edit
              </Link>
            }
          />
          {published ? (
            <DropdownMenuItem onClick={() => unpublish.mutate({ assignmentId: assignment.id })}>
              <BookDashed data-icon="inline-start" />
              Unpublish
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onClick={() => publish.mutate({ assignmentId: assignment.id })}>
              <BookCheck data-icon="inline-start" />
              Publish
            </DropdownMenuItem>
          )}
          {extendable && (
            <DropdownMenuItem onClick={() => setExtending(true)}>
              <CalendarClock data-icon="inline-start" />
              Extensions…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={copyLink}>
            <Link2 data-icon="inline-start" />
            Copy link to assignment
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setCopying(true)}>
            <Copy data-icon="inline-start" />
            Copy to…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {/*
            The dialog behind this is the one that counts submissions and requires the title to be
            typed. Naming the consequence here as well would need a count this row deliberately
            does not fetch, and the dialog states it before anything can happen.
          */}
          <DropdownMenuItem variant="destructive" onClick={() => setRemoving(true)}>
            <Trash2 data-icon="inline-start" />
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ExtensionsSheet
        assignmentId={assignment.id}
        title={assignment.title}
        open={extending}
        onOpenChange={setExtending}
      />

      <CopyAssignmentDialog
        assignmentId={assignment.id}
        title={assignment.title}
        unitName={unitName}
        courseId={courseId}
        open={copying}
        onOpenChange={setCopying}
      />

      <RemoveAssignmentDialog
        assignmentId={assignment.id}
        title={assignment.title}
        open={removing}
        onOpenChange={setRemoving}
      />
    </>
  );
}
