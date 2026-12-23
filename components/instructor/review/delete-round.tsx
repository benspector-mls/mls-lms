"use client";

import { useMutation } from "@tanstack/react-query";
import * as React from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useServerMutation } from "@/hooks/use-server-mutation";
import { roundPoints } from "@/lib/grade/report-text";
import { useTRPC } from "@/trpc/client";
import {
  type Draft,
  type QueueSubmission,
  effectiveScore,
} from "@/components/instructor/review/shared";

type ChosenStatus = "GRADED" | "RESUBMITTED";

/**
 * Deletes one released round, after a confirmation that lists everything deleting it changes.
 *
 * Shown on the released card and on each round in the History tab. The confirmation needs every
 * released round, not only this one, because what deleting does to the grade depends on where this
 * round falls among them: only the newest round is the grade, and only when an older round remains
 * is there a status to choose. `deleteReleased` decides the same thing on the server from the same
 * rows, and refuses when the choice is missing.
 */
export function DeleteRound({
  submission,
  round,
  rounds,
}: {
  submission: QueueSubmission;
  round: Draft;
  /** Every round on this submission, in any order and of any status. */
  rounds: Draft[];
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const [open, setOpen] = React.useState(false);
  const [status, setStatus] = React.useState<ChosenStatus | null>(null);

  // The server's order: release time, then creation time, both newest first.
  const released = rounds
    .filter((entry) => entry.status === "APPROVED")
    .sort(
      (a, b) =>
        (b.approvedAt?.getTime() ?? 0) - (a.approvedAt?.getTime() ?? 0) ||
        b.createdAt.getTime() - a.createdAt.getTime(),
    );
  const isNewest = released[0]?.id === round.id;
  const restored = isNewest ? (released[1] ?? null) : null;

  // Rounded as `deleteReleased` rounds the grade it records, so the dialog states that figure.
  const restoredEarned =
    restored &&
    roundPoints(restored.sections.reduce((sum, s) => sum + (effectiveScore(s) ?? 0), 0));
  const restoredPossible =
    restored && roundPoints(restored.sections.reduce((sum, s) => sum + (s.scorePossible ?? 0), 0));

  const remove = useMutation(
    trpc.gradingDrafts.deleteReleased.mutationOptions(
      settled({
        onSuccess: (result) => {
          const outcome =
            result.status === null
              ? "The grade is unchanged."
              : result.status === "SUBMITTED"
                ? "The work is back in the grading queue with no grade."
                : result.status === "GRADED"
                  ? "The earlier round is the grade again."
                  : "The earlier round is the grade again, and the work is back in the grading queue.";
          toast.success(`Deleted the feedback. ${outcome}`);
          setOpen(false);
        },
      }),
    ),
  );

  const recipient = submission.team
    ? `Every member of ${submission.team.name} will`
    : "The fellow will";

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="text-destructive hover:text-destructive"
        onClick={() => {
          /*
            Resubmitted is chosen in advance when the fellow has already handed in revised work,
            because choosing Graded would take that work out of the grading queue with nobody
            having looked at it.
          */
          setStatus(submission.status === "RESUBMITTED" ? "RESUBMITTED" : null);
          setOpen(true);
        }}
      >
        <Trash2 data-icon="inline-start" />
        Delete
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this feedback?</DialogTitle>
            {/* Rendered as a div because the description is a paragraph by default, and a list
                inside a paragraph is invalid HTML that React warns about. */}
            <DialogDescription render={<div />}>
              <ul className="flex list-disc flex-col gap-1.5 pl-5">
                <li>{recipient} no longer see this feedback in the LMS.</li>
                {!isNewest && (
                  <li>The grade stays as it is, because a later round is the current grade.</li>
                )}
                {isNewest && restored && (
                  <li>
                    The grade goes back to the earlier round&apos;s score, {restoredEarned} /{" "}
                    {restoredPossible}.
                  </li>
                )}
                {isNewest && !restored && (
                  <li>
                    The grade is cleared, and the work goes back to the grading queue as Submitted.
                  </li>
                )}
                {round.postedPrCommentId !== null && (
                  <li>The comment on the pull request stays. Delete it on GitHub if needed.</li>
                )}
                <li>A Slack message about this feedback, if one was sent, stays in Slack.</li>
                <li>This cannot be undone.</li>
              </ul>
            </DialogDescription>
          </DialogHeader>

          {isNewest && restored && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">Status after deleting</legend>
              <StatusOption
                value="GRADED"
                chosen={status}
                onChoose={setStatus}
                label="Graded"
                helper="The earlier round is the grade, and the work leaves the grading queue."
              />
              <StatusOption
                value="RESUBMITTED"
                chosen={status}
                onChoose={setStatus}
                label="Resubmitted"
                helper="The earlier round is the grade, and the work goes back to the grading queue for a new round."
              />
            </fieldset>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={remove.isPending || (isNewest && restored !== null && status === null)}
              onClick={() => remove.mutate({ draftId: round.id, status: status ?? undefined })}
            >
              {remove.isPending && <Loader2 data-icon="inline-start" className="animate-spin" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function StatusOption({
  value,
  chosen,
  onChoose,
  label,
  helper,
}: {
  value: ChosenStatus;
  chosen: ChosenStatus | null;
  onChoose: (value: ChosenStatus) => void;
  label: string;
  helper: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <input
        type="radio"
        name="status-after-deleting"
        value={value}
        checked={chosen === value}
        onChange={() => onChoose(value)}
        className="mt-0.5 size-4 accent-primary"
      />
      <span className="flex flex-col">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">{helper}</span>
      </span>
    </label>
  );
}
