"use client";

import { Pencil, Trash2 } from "lucide-react";
import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Markdown } from "@/components/markdown";
import { MarkdownEditor } from "@/components/markdown-editor";
import { initials } from "@/lib/people";
import { MAX_COMMENT_LENGTH } from "@/lib/submissions/comments";
import { formatRelative } from "@/lib/status";
import { cn } from "@/lib/utils";

import type { Comment } from "./types";

/**
 * One message. The only thing that draws a comment, so the thread and the card under a round of
 * feedback cannot disagree about what one looks like.
 *
 * `now` is a prop, as on every screen here: a component reading its own clock renders a different
 * string on the server than in the browser.
 */
export function CommentItem({
  comment,
  now,
  onDelete,
  deleting = false,
  onEdit,
  /** Whether to say which round this is about. False inside that round's own card. */
  showRound = true,
}: {
  comment: Comment;
  now: Date;
  onDelete?: (commentId: string) => void;
  deleting?: boolean;
  /** Saves new words. Rejects with the server's refusal, which the edit box shows. */
  onEdit?: (commentId: string, body: string) => Promise<unknown>;
  showRound?: boolean;
}) {
  const withdrawn = comment.body === null;
  // The words being edited, or null when the comment is not being edited.
  const [draft, setDraft] = React.useState<string | null>(null);

  return (
    <li
      className={cn(
        "group flex flex-col gap-2 rounded-lg border border-border p-3",
        // One tint, not two colours: the badge already names the role.
        comment.author.isInstructor ? "bg-muted/40" : "bg-background",
      )}
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-medium text-primary"
        >
          {initials(comment.author.name)}
        </span>

        <span className="min-w-0 truncate text-sm font-medium">{comment.author.name}</span>

        {comment.author.isInstructor && (
          <Badge variant="secondary" className="shrink-0 font-normal">
            Instructor
          </Badge>
        )}

        {showRound && comment.round && (
          <Badge variant="outline" className="shrink-0 font-normal">
            <span className="sr-only">About </span>Review {comment.round.number}
          </Badge>
        )}

        <span className="ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground">
          {formatRelative(comment.createdAt, now)}
          {comment.editedAt && !withdrawn && " · Edited"}
        </span>

        {/*
          Collapsed to no width rather than `hidden`, so Tab still reaches the buttons; focusing
          one opens the row the same way hovering does.
        */}
        {comment.isMine && !withdrawn && draft === null && (onEdit || onDelete) && (
          <span className="-ml-2 flex max-w-0 shrink-0 items-center overflow-hidden transition-[max-width,margin] group-focus-within:ml-0 group-focus-within:max-w-20 group-focus-within:overflow-visible group-hover:ml-0 group-hover:max-w-20">
            {onEdit && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Edit your comment"
                className="size-7 shrink-0 text-muted-foreground"
                onClick={() => setDraft(comment.body ?? "")}
              >
                <Pencil className="size-3.5" />
              </Button>
            )}

            {onDelete && (
              <DeleteComment onConfirm={() => onDelete(comment.id)} pending={deleting} />
            )}
          </span>
        )}
      </div>

      {withdrawn ? (
        // It keeps its place, or the reply below answers whatever floats into the gap.
        <p className="text-sm text-muted-foreground italic">This comment was deleted.</p>
      ) : draft !== null && onEdit ? (
        <EditComment
          value={draft}
          onChange={setDraft}
          onSave={(body) => onEdit(comment.id, body)}
          onDone={() => setDraft(null)}
        />
      ) : (
        <Markdown content={comment.body ?? ""} />
      )}
    </li>
  );
}

/**
 * Changing the words of your own message, in the box it was written in.
 *
 * The draft is held by `CommentItem`, so closing this is all Cancel has to do. A refusal stays
 * beside the box, as the composer's does, because it is about what was typed.
 */
function EditComment({
  value,
  onChange,
  onSave,
  onDone,
}: {
  value: string;
  onChange: (next: string) => void;
  onSave: (body: string) => Promise<unknown>;
  onDone: () => void;
}) {
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const body = value.trim();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (body === "" || saving) return;

    setSaving(true);
    setError(null);
    try {
      await onSave(body);
      onDone();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the comment.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <MarkdownEditor
        ariaLabel="Edit your comment"
        rows={4}
        autoFocus
        value={value}
        maxLength={MAX_COMMENT_LENGTH}
        className="text-xs"
        onChange={onChange}
        // Cmd or Ctrl and Enter saves, as it posts in the composer; Enter alone is a new line.
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.closest("form")?.requestSubmit();
          }
        }}
      />

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={body === "" || saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

/** Withdrawing your own message, behind the confirmation shape the release dialog already uses. */
function DeleteComment({
  onConfirm,
  pending,
  className,
}: {
  onConfirm: () => void;
  pending: boolean;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Delete your comment"
        className={cn("size-7 shrink-0 text-muted-foreground", className)}
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-3.5" />
      </Button>

      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete this comment?</DialogTitle>
          <DialogDescription>
            It stays in the comments as a deleted message, so any reply to it still makes sense.
            Nobody will be able to read what it said.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline">Cancel</Button>} />
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() => {
              onConfirm();
              setOpen(false);
            }}
          >
            {pending ? "Deleting…" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
