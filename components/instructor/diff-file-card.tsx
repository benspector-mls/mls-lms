"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ExternalLink, Loader2 } from "lucide-react";
import * as React from "react";

import { Markdown } from "@/components/markdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useDiffHighlight } from "@/hooks/use-diff-highlight";
import {
  changedRanges,
  parseUnifiedPatch,
  previewChanges,
  type ChangedRange,
  type DiffHunk,
  type DiffLine,
  type PreviewChanges,
} from "@/lib/diff/patch";
import { DIFF_KIND_META, TONE_CLASSES } from "@/lib/status";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";
import type { RouterOutputs } from "@/trpc/types";

type DiffFile = RouterOutputs["pullRequests"]["diffForSubmission"]["files"][number];

/** How a Markdown file is shown: rendered, or as its diff. */
export type DiffView = "preview" | "diff";

/**
 * The most lines of one file this panel will draw.
 *
 * **A cap on rows instead of a scroll region inside a column that already scrolls.** The column
 * beside the grade has its own scrollbar, and a second one nested inside it would capture the
 * wheel wherever the pointer happened to be — the interaction failure that makes a diff viewer
 * unusable. So one committed lockfile is stopped from making the column forty thousand rows tall
 * by drawing five hundred of them and saying how many there were.
 */
const MAX_RENDERED_LINES = 500;

/** What a hunk header and its lines look like as a flat list of rows, with the cap applied. */
type Row =
  | { kind: "hunk"; hunk: DiffHunk; key: string }
  | { kind: "line"; line: DiffLine; index: number; key: string };

/**
 * One changed file: what happened to it, and the change itself when it is asked for.
 *
 * Its own component because it owns the parse and the syntax colours for its own file, and both
 * are wanted only once somebody expands it. Which files are open is decided by the panel above,
 * so this is controlled rather than holding its own state: Expand all is then one change rather
 * than one per card.
 */
export function DiffFileCard({
  submissionId,
  file,
  changeScope,
  showsRemoved,
  view,
  onViewChange,
  open,
  onOpenChange,
}: {
  submissionId: string;
  file: DiffFile;
  /** Where the changes are measured from, as words: "in this pull request" or "since Review 1". */
  changeScope: string;
  /**
   * Whether the preview shows passages the diff removed. True when the diff starts from a review:
   * a removed passage is then the answer the fellow replaced after feedback. Measured from the
   * template, a removed passage is mostly placeholder text the fellow wrote over.
   */
  showsRemoved: boolean;
  /** Preview or Diff, for a Markdown file. Held above this card so it survives a new diff. */
  view: DiffView;
  onViewChange: (view: DiffView) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  /*
    A Markdown file opens rendered, because a short response is answered inside the template's own
    file and reading the answers is why it is opened. Every Markdown file follows the one rule, a
    README in a coding project included, since telling the two apart would need something to tell
    them apart by. A removed file has no final version to render.
  */
  const previewable = file.language === "markdown" && file.kind !== "removed";
  const showsPreview = previewable && view === "preview";

  const hunks = React.useMemo(
    () => (open && file.patch !== null ? parseUnifiedPatch(file.patch).hunks : null),
    [open, file.patch],
  );

  /*
    The whole file at the head commit, so a docstring or block comment that opens above the first
    hunk is colored as one. Only for a modified or renamed file: an added or removed file's patch
    already holds the whole file. Not for a file with a `bulkReason`, such as a lockfile or a
    generated bundle, where exact colors are not worth a request per student. Shared with the Markdown preview's query, so a file read in one
    view is not fetched again for the other. No retry, because a file GitHub will not return is
    usually one too large to fetch, and the diff is colored from its hunks instead.
  */
  const trpc = useTRPC();
  const wantsHeadFile =
    hunks !== null &&
    hunks.length > 0 &&
    !showsPreview &&
    file.language !== null &&
    !file.bulkReason &&
    (file.kind === "modified" || file.kind === "renamed");
  const headFile = useQuery({
    ...trpc.pullRequests.fileAtHead.queryOptions({ submissionId, path: file.path }),
    enabled: wantsHeadFile,
    retry: false,
  });
  const headFileSettled = !wantsHeadFile || !headFile.isPending;

  // Coloured only when the diff is what is showing; the preview has no use for the tokens.
  const tokens = useDiffHighlight(
    showsPreview || !headFileSettled ? null : hunks,
    file.language,
    headFile.data?.text ?? null,
  );

  /*
    The lines of the new file this diff added or edited, which the preview marks. None for a file
    this diff shows as new: every block of it is the fellow's, and shading all of them says
    nothing that the sentence above the preview does not.
  */
  const changes = React.useMemo(() => {
    if (!hunks || !showsPreview || file.kind === "added") return undefined;
    const found = previewChanges(hunks);
    return showsRemoved ? found : { ...found, removedPassages: [] };
  }, [hunks, showsPreview, file.kind, showsRemoved]);

  /*
    Indexed the same way as `tokens`: the nth line drawn is the nth entry. Computed only while the
    diff is showing, as `changes` is only while the preview is: each compares every edited line
    word by word, and neither view reads the other's.
  */
  const changed = React.useMemo(
    () => (hunks && !showsPreview ? changedRanges(hunks) : null),
    [hunks, showsPreview],
  );

  const rendered = React.useMemo(() => {
    if (!hunks) return null;

    const rows: Row[] = [];
    let lines = 0;
    let total = 0;

    for (const [hunkIndex, hunk] of hunks.entries()) {
      total += hunk.lines.length;
      if (lines >= MAX_RENDERED_LINES) continue;

      rows.push({ kind: "hunk", hunk, key: `h${hunkIndex}` });
      for (const [lineIndex, line] of hunk.lines.entries()) {
        if (lines >= MAX_RENDERED_LINES) break;
        // The index into the flat token list, which `highlightDiffLines` produced by walking the
        // hunks in this same order. Counted here rather than derived, so the two cannot drift.
        /*
          `lines` is the index into the flat token list as well as the count: `highlightDiffLines`
          walked the hunks in this same order, and rows are drawn contiguously from the first, so
          the nth line drawn is the nth line it tokenized.
        */
        rows.push({ kind: "line", line, index: lines, key: `h${hunkIndex}l${lineIndex}` });
        lines += 1;
      }
    }

    return { rows, shown: lines, total };
  }, [hunks]);

  const meta = DIFF_KIND_META[file.kind];

  const itemRef = React.useRef<HTMLLIElement>(null);
  const headerRef = React.useRef<HTMLDivElement>(null);

  /*
    Collapsing a long file from its stuck header would otherwise leave the column's scroll position
    where it was, while everything below the file moves up by the height of the file. The
    instructor would land partway through the next file, or in the test output, with no sign of
    where the file they closed went.

    So when the header has moved below the top of its own file, which happens only while the
    header is stuck, the column scrolls up by that distance first and the file collapses second.
    The header's natural place then lies exactly where it was stuck. Scrolling first means nothing
    here depends on when the browser redraws: collapsing removes only what is below the header,
    so the header stays where the scroll put it. A file whose top is already in view collapses
    without any scroll, because nothing above it moves.

    The distance is measured from inside the item's top border (`clientTop`), because `divide-y`
    gives every file after the first a 1px border above its header, and measuring from the outer
    edge would count every header as stuck. Only the nearest scrolling box is moved, rather than
    using `scrollIntoView`, which also scrolls every scrollable ancestor and could move the page
    around the pane.
  */
  const handleOpenChange = (next: boolean) => {
    const item = itemRef.current;
    const header = headerRef.current;
    if (!next && item && header) {
      const stuckBy =
        header.getBoundingClientRect().top - (item.getBoundingClientRect().top + item.clientTop);
      if (stuckBy > 0) {
        let scroller = item.parentElement;
        while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
          scroller = scroller.parentElement;
        }
        scroller?.scrollBy({ top: -stuckBy });
      }
    }
    onOpenChange(next);
  };

  return (
    <li ref={itemRef}>
      <Collapsible open={open} onOpenChange={handleOpenChange}>
        {/*
          The trigger and the link out are siblings. Base UI's trigger renders a button, and an
          anchor inside a button is invalid markup and unreachable by keyboard — the same problem
          `UploadedFileRow` solves by putting its own trigger beside its download.
        */}
        {/*
          Sticky within this file's own list item, so the header stays at the top of the column
          while the file is being read and the next file's header pushes it away. `z-10` keeps it
          above any positioned element in the file's content, which would otherwise scroll over it.
          The top is `--sticky-top`, which the scrolling box in `GradingReview` sets to its own top
          padding, negated, so the header reaches the box's edge instead of stopping at its padding.
        */}
        <div
          ref={headerRef}
          className="sticky top-[var(--sticky-top,0px)] z-10 flex items-start gap-2 bg-card px-3 py-2"
        >
          <CollapsibleTrigger className="group flex min-w-0 flex-1 items-start gap-2 text-left">
            <Badge variant="outline" className={cn("shrink-0", TONE_CLASSES[meta.tone])}>
              {meta.label}
            </Badge>

            <span className="min-w-0 flex-1 font-mono text-xs break-all">
              {file.previousPath && (
                <>
                  <span className="text-muted-foreground">{file.previousPath}</span>
                  <span className="px-1 text-muted-foreground">→</span>
                </>
              )}
              <FilePath path={file.path} />
              {/*
                Named rather than hidden. `promptExclusionReason` decides what must never be sent
                to a model; an instructor is the opposite case — a committed `.env` is exactly what
                they need to read, because they are the person who tells the student to rotate the
                key. So bulk is sorted last, labelled, and left closed, never withheld.
              */}
              {file.bulkReason && (
                <span className="pl-1.5 font-sans text-muted-foreground">({file.bulkReason})</span>
              )}
            </span>

            <span className="shrink-0 tabular-nums">
              {file.additions > 0 && (
                <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
              )}
              {file.deletions > 0 && (
                <span className="pl-1.5 text-destructive">−{file.deletions}</span>
              )}
            </span>

            <ChevronDown
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180"
            />
          </CollapsibleTrigger>

          {file.blobUrl && (
            <a
              href={file.blobUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${file.path} on GitHub`}
              className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
            >
              <ExternalLink className="size-3.5" />
            </a>
          )}
        </div>

        <CollapsibleContent>
          <div className="border-t border-border">
            {previewable && (
              <div className="flex items-center gap-1.5 border-b border-border px-3 py-1.5">
                {(["preview", "diff"] as const).map((option) => (
                  <Button
                    key={option}
                    size="xs"
                    variant={view === option ? "default" : "outline"}
                    aria-pressed={view === option}
                    onClick={() => onViewChange(option)}
                  >
                    {option === "preview" ? "Preview" : "Diff"}
                  </Button>
                ))}
              </div>
            )}

            {showsPreview ? (
              <MarkdownPreview
                submissionId={submissionId}
                file={file}
                changeScope={changeScope}
                changes={changes}
              />
            ) : file.patch === null ? (
              <NoPatch file={file} />
            ) : rendered === null || rendered.rows.length === 0 ? (
              /*
                A patch this application cut before its first hunk, which happens only to a file
                whose first hunk alone is larger than the per-file ceiling. The same state a binary
                file gets, because the reader's position is the same: the diff is on GitHub.
              */
              <NoPatch file={file} />
            ) : (
              <>
                {/*
                  Long lines wrap rather than scroll. A horizontal scrollbar here would be a second
                  scroller inside the column that already scrolls, and a reader dragging it would lose
                  the gutter and the marker that say which line they are looking at.
                */}
                <div className="font-mono text-xs">
                  {rendered.rows.map((row) =>
                    row.kind === "hunk" ? (
                      /*
                        The gap between hunks as well as the header of one. A diff's hunks are not
                        adjacent regions of the file, and a reader who cannot see where one ends
                        reads two distant pieces of code as one.
                      */
                      <div
                        key={row.key}
                        className="bg-muted/60 px-3 py-1 text-muted-foreground select-none"
                      >
                        {`@@ -${row.hunk.oldStart},${row.hunk.oldCount} +${row.hunk.newStart},${row.hunk.newCount} @@`}
                        {row.hunk.section && (
                          <span className="pl-2 opacity-70">{row.hunk.section}</span>
                        )}
                      </div>
                    ) : (
                      <CodeLine
                        key={row.key}
                        line={row.line}
                        tokens={tokens?.[row.index] ?? null}
                        changed={changed?.[row.index] ?? []}
                      />
                    ),
                  )}
                </div>

                {rendered.shown < rendered.total && (
                  <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                    {rendered.shown} of {rendered.total} changed lines shown.{" "}
                    <a
                      href={file.blobUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-foreground hover:underline"
                    >
                      Open this file on GitHub
                    </a>{" "}
                    to read the rest.
                  </p>
                )}

                {file.truncated && rendered.shown === rendered.total && (
                  <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                    This diff is too large to show in full.{" "}
                    <a
                      href={file.blobUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-foreground hover:underline"
                    >
                      Open this file on GitHub
                    </a>{" "}
                    to read all of it.
                  </p>
                )}
              </>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/**
 * A Markdown file as the fellow left it, rendered, with what this diff added and edited marked. The diff
 * starts from the template or from a previous review, and `changeScope` names which.
 *
 * Fetched only while it is showing, and through a query, so stepping back to a student or
 * switching between Preview and Diff reads it from the cache. The loading and error states are the
 * ones `UploadedCode` uses, for the same reasons: the error is a sentence about the file, and a
 * retry would read the same file again.
 */
function MarkdownPreview({
  submissionId,
  file,
  changeScope,
  changes,
}: {
  submissionId: string;
  file: DiffFile;
  changeScope: string;
  changes: PreviewChanges | undefined;
}) {
  const trpc = useTRPC();
  const contents = useQuery(
    trpc.pullRequests.fileAtHead.queryOptions({ submissionId, path: file.path }),
  );

  if (contents.isPending) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 size-4 animate-spin" />
        Opening…
      </div>
    );
  }

  if (contents.error) {
    return <p className="px-3 py-2.5 text-xs text-muted-foreground">{contents.error.message}</p>;
  }

  /*
    Named for the shading rather than the bar, because a phone shows the shading alone. A patch
    this application cut leaves the lines after the cut unknown, so the sentence says so rather
    than letting an unshaded answer read as template text.
  */
  const added = (changes?.addedLines.size ?? 0) > 0;
  const edited = (changes?.editedLines.size ?? 0) > 0;
  const removed = (changes?.removedPassages.length ?? 0) > 0;
  const legend =
    file.kind === "added"
      ? `This file is new ${changeScope}, so all of it is the fellow's writing.`
      : [
          added && `Passages shaded green were added ${changeScope}.`,
          edited &&
            `Passages marked in amber were edited ${changeScope}: the words added are marked ` +
              "green and the words taken out are struck through in red.",
          removed &&
            `Passages shaded red were removed ${changeScope}, and are shown as plain text, ` +
              "without their Markdown formatting.",
          !added &&
            !edited &&
            !removed &&
            `Nothing in this file reads differently ${changeScope}. The changes are to spacing ` +
              "or line endings, which Diff shows.",
          file.truncated &&
            "The diff is too large to show in full, so some later changes may not be marked.",
        ]
          .filter(Boolean)
          .join(" ");

  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      <p className="text-xs text-muted-foreground">{legend}</p>
      <Markdown content={contents.data.text} reading changes={changes} />
    </div>
  );
}

/**
 * The directory muted and the filename not.
 *
 * A path is read for its last segment, and `src/components/forms/AddressFields.tsx` in one weight
 * makes the eye scan the whole string to find it.
 */
function FilePath({ path }: { path: string }) {
  const cut = path.lastIndexOf("/");
  if (cut === -1) return <span className="text-foreground">{path}</span>;
  return (
    <>
      <span className="text-muted-foreground">{path.slice(0, cut + 1)}</span>
      <span className="text-foreground">{path.slice(cut + 1)}</span>
    </>
  );
}

/**
 * A file with no diff to draw, said in the words that are true of it.
 *
 * Never an error tone and never a spinner: nothing failed, and nothing is coming. A rename with no
 * content change is a complete account of what happened to that file, and a binary or very large
 * file is one GitHub declined to send a diff for, which is a fact about GitHub rather than about
 * the student.
 */
function NoPatch({ file }: { file: DiffFile }) {
  if (file.patchAbsence === "no-content-change") {
    return (
      <p className="px-3 py-2.5 text-xs text-muted-foreground">
        {file.previousPath
          ? "Renamed, with no change to its contents."
          : "No change to its contents."}
      </p>
    );
  }

  return (
    <p className="px-3 py-2.5 text-xs text-muted-foreground">
      GitHub did not send a diff for this file, which happens with binary files and with very large
      ones.{" "}
      {file.blobUrl && (
        <a
          href={file.blobUrl}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-foreground hover:underline"
        >
          Open it on GitHub
        </a>
      )}{" "}
      to read it.
    </p>
  );
}

/** The tint for a row, applied to the row and never to the text, so it composes with the colours. */
const LINE_TINT = {
  add: "bg-emerald-500/[0.07] dark:bg-emerald-400/[0.09]",
  remove: "bg-destructive/[0.07] dark:bg-destructive/[0.10]",
  context: "",
} as const;

/** The darker shade over the characters that changed within a row, on top of `LINE_TINT`. */
const CHANGED_TINT = {
  add: "bg-emerald-500/25 dark:bg-emerald-400/25",
  remove: "bg-destructive/20 dark:bg-destructive/35",
  context: "",
} as const;

const LINE_MARKER = { add: "+", remove: "−", context: "" } as const;

type Piece = { content: string; htmlStyle?: Record<string, string> };

/**
 * The line's pieces, cut again wherever a changed range begins or ends, each marked with whether
 * it lies inside one.
 *
 * Needed because the ranges are measured in characters and a syntax-coloured piece can be a whole
 * phrase: in a string literal the edit may begin partway through a piece, and shading the whole
 * piece would mark characters that did not change. `ranges` are in order and never overlap.
 */
function splitAtRanges(pieces: Piece[], ranges: ChangedRange[]) {
  if (ranges.length === 0) return pieces.map((piece) => ({ ...piece, changed: false }));

  const out: (Piece & { changed: boolean })[] = [];
  let offset = 0;
  for (const piece of pieces) {
    const end = offset + piece.content.length;
    let cursor = offset;
    while (cursor < end) {
      const inside = ranges.find((range) => range.start <= cursor && cursor < range.end);
      const upcoming = ranges.find((range) => range.start > cursor);
      const next = Math.min(inside ? inside.end : (upcoming?.start ?? end), end);
      out.push({
        content: piece.content.slice(cursor - offset, next - offset),
        htmlStyle: piece.htmlStyle,
        changed: inside !== undefined,
      });
      cursor = next;
    }
    offset = end;
  }
  return out;
}

function CodeLine({
  line,
  tokens,
  changed,
}: {
  line: DiffLine;
  tokens: Piece[] | null;
  changed: ChangedRange[];
}) {
  // Shown as a visible mark rather than left invisible. Without it a student's line-ending commit
  // is a diff where every line changed and every line looks identical, and there is nothing on
  // screen an instructor can point at to explain why.
  const carriageReturn = line.text.endsWith("\r");
  const text = carriageReturn ? line.text.slice(0, -1) : line.text;

  return (
    <>
      <div className={cn("grid grid-cols-[3rem_3rem_1rem_1fr]", LINE_TINT[line.kind])}>
        {/*
          `select-none` on the gutter and the marker, which together with the marker being stripped
          from the text is what makes selecting a block of this and pasting it produce code that
          compiles rather than a column of numbers.
        */}
        <span className="px-1 text-right text-muted-foreground/60 tabular-nums select-none">
          {line.oldLine ?? ""}
        </span>
        <span className="px-1 text-right text-muted-foreground/60 tabular-nums select-none">
          {line.newLine ?? ""}
        </span>
        <span className="text-center text-muted-foreground select-none">
          {LINE_MARKER[line.kind]}
        </span>
        {/*
          `wrap-anywhere` rather than `break-words`: a minified line or a long URL has no space to
          break at, and `break-words` leaves such a line to widen the grid column instead.
        */}
        <code className="shiki-code min-w-0 pr-3 whitespace-pre-wrap wrap-anywhere">
          {splitAtRanges(tokens ?? [{ content: text }], changed).map((piece, index) => (
            <span
              key={index}
              style={piece.htmlStyle as React.CSSProperties}
              className={piece.changed ? CHANGED_TINT[line.kind] : undefined}
            >
              {piece.content}
            </span>
          ))}
          {carriageReturn && (
            <span
              className={cn(
                "text-muted-foreground/60",
                // A range reaches past the visible text only when it covers the carriage return.
                changed.some((range) => range.end > text.length) && CHANGED_TINT[line.kind],
              )}
            >
              ␍
            </span>
          )}
        </code>
      </div>

      {line.noNewlineAtEof && (
        // An annotation on the line above rather than a line of the file: no numbers, no tint.
        <div className="grid grid-cols-[3rem_3rem_1rem_1fr] text-muted-foreground/60">
          <span />
          <span />
          <span />
          <code className="pr-3 whitespace-pre">\ No newline at end of file</code>
        </div>
      )}
    </>
  );
}
