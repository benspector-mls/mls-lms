"use client";

import * as React from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronsUpDown, Plus, X } from "lucide-react";

import { SortableList, SortableRow } from "@/components/sortable-list";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableHead } from "@/components/ui/table";
import {
  MAX_SORT_LEVELS,
  pressColumn,
  replacesSeveralColumns,
  sameSort,
  type SortDirection,
  type SortLevel,
  type SortOption,
} from "@/lib/table-sort";
import { cn } from "@/lib/utils";

/**
 * The Sort button beside a table's Full screen button, and the panel it opens.
 *
 * **The panel is where a sort of more than one column is built, and the only place a column leaves
 * the sort.** A header press sorts by that one column or reverses a column already in the sort (see
 * `pressColumn` and `useHeaderSort`), so the panel is needed only to combine columns, remove one,
 * or reset.
 *
 * Each row of the panel is one column of the sort. The top row decides the order and each row
 * below it orders only the rows that tie on the rows above. An instructor drags a row by its handle
 * to change which column decides first.
 *
 * `levels` is the sort as the table applies it, holding only columns the table offers. `defaults`
 * is the order the table opens in, which Reset sorting returns to. `emptyText` says what order the
 * rows are in when no column is chosen, because each table has its own fallback.
 */
export function SortMenu({
  options,
  levels,
  defaults,
  onChange,
  emptyText,
}: {
  options: readonly SortOption[];
  levels: readonly SortLevel[];
  defaults: readonly SortLevel[];
  onChange: (levels: SortLevel[]) => void;
  emptyText: string;
}) {
  const byKey = new Map(options.map((option) => [option.key, option]));
  const used = new Set(levels.map((level) => level.key));
  const unused = options.filter((option) => !used.has(option.key));

  /*
    What the trigger of a column list shows. The group goes in front of the title because the
    trigger has no group heading above it, and "Deadlines Hit" alone does not say which course.
  */
  const triggerText = Object.fromEntries(options.map((option) => [option.key, fullLabel(option)]));

  const replace = (index: number, level: SortLevel) =>
    onChange(levels.map((current, i) => (i === index ? level : current)));

  const add = (key: string) => {
    const option = byKey.get(key);
    if (!option) return;
    onChange([...levels, { key, direction: option.opens }]);
  };

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button type="button" variant="outline" size="sm">
            <ArrowUpDown data-icon="inline-start" />
            {/*
              Words for screen readers only on a phone, for the reason the Full screen button
              beside it gives: the full-screen bar does not wrap, and cannot hold them all.
            */}
            <span className="max-sm:sr-only">Sort</span>
          </Button>
        }
      />
      <PopoverContent className="flex w-[min(34rem,calc(100vw-2rem))] flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-medium">Sort rows</h2>
          <p className="text-xs text-muted-foreground">
            The first column decides the order. Each column below it orders the rows that tie on the
            columns above.
          </p>
        </div>

        {levels.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            {emptyText}
          </p>
        ) : (
          <ol className="flex flex-col gap-2">
            <SortableList
              ids={levels.map((level) => level.key)}
              onReorder={(keys) =>
                onChange(keys.map((key) => levels.find((level) => level.key === key)!))
              }
              announce={(key) => (byKey.get(key) ? fullLabel(byKey.get(key)!) : key)}
            >
              {levels.map((level, index) => {
                const option = byKey.get(level.key)!;
                const choices = options.filter(
                  (candidate) => candidate.key === level.key || !used.has(candidate.key),
                );

                return (
                  <SortableRow
                    key={level.key}
                    id={level.key}
                    label={fullLabel(option)}
                    as="li"
                    className="rounded-lg bg-popover"
                  >
                    {(handle) => (
                      <div className="flex items-center gap-2">
                        {handle}
                        <span className="w-4 shrink-0 text-center text-xs tabular-nums text-muted-foreground">
                          {index + 1}
                        </span>

                        <Select
                          value={level.key}
                          items={triggerText}
                          onValueChange={(key) => {
                            const next = key ? byKey.get(key) : undefined;
                            if (next) replace(index, { key: next.key, direction: next.opens });
                          }}
                        >
                          <SelectTrigger
                            size="sm"
                            className="min-w-0 flex-1"
                            aria-label={`Column ${index + 1}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <ColumnChoices options={choices} />
                        </Select>

                        <Select
                          value={level.direction}
                          items={directionWords(option.kind)}
                          onValueChange={(direction) =>
                            direction && replace(index, { ...level, direction })
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            className="w-32 shrink-0"
                            aria-label={`Direction of column ${index + 1}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false} align="start">
                            {(["asc", "desc"] as const).map((direction) => (
                              <SelectItem key={direction} value={direction}>
                                {directionWords(option.kind)[direction]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <button
                          type="button"
                          onClick={() => onChange(levels.filter((_, i) => i !== index))}
                          aria-label={`Remove ${fullLabel(option)} from the sort`}
                          className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    )}
                  </SortableRow>
                );
              })}
            </SortableList>
          </ol>
        )}

        <div className="flex items-center justify-between gap-2">
          {/*
            A list rather than a button, so the column is chosen in the same press that adds it.
            The value stays empty, which keeps the placeholder showing after each choice.
          */}
          <Select
            value={null}
            items={triggerText}
            onValueChange={(key) => key && add(key)}
            disabled={levels.length >= MAX_SORT_LEVELS || unused.length === 0}
          >
            <SelectTrigger size="sm" aria-label="Add a column to the sort">
              <Plus className="size-3.5 text-muted-foreground" />
              <SelectValue
                placeholder={
                  levels.length >= MAX_SORT_LEVELS
                    ? `Up to ${MAX_SORT_LEVELS} columns`
                    : "Add column"
                }
              />
            </SelectTrigger>
            <ColumnChoices options={unused} />
          </Select>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onChange([...defaults])}
            disabled={sameSort(levels, defaults)}
          >
            Reset sorting
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * What a table's headers do when pressed, and the dialog that asks before a press discards a sort of
 * several columns.
 *
 * The problem the dialog solves: a sort of two or three columns exists only because an instructor
 * built it in the Sort panel, and pressing an unsorted header replaces it with one column. Without a
 * warning, one stray press would undo that work, and the instructor would have to work out what the
 * sort had been in order to rebuild it. The dialog names the columns that would be lost and lets the
 * instructor keep them. A press that keeps the sort, or a press while the sort has one column, goes
 * through without asking.
 *
 * The table renders `confirmation` anywhere in its tree; the dialog draws itself above the page and
 * above a table in full screen.
 */
export function useHeaderSort({
  options,
  levels,
  onChange,
}: {
  options: readonly SortOption[];
  levels: readonly SortLevel[];
  onChange: (levels: SortLevel[]) => void;
}): { press: (key: string) => void; confirmation: React.ReactNode } {
  const [pending, setPending] = React.useState<string | null>(null);
  const byKey = new Map(options.map((option) => [option.key, option]));

  const press = (key: string) => {
    if (replacesSeveralColumns(levels, key)) setPending(key);
    else onChange(pressColumn(levels, key, options));
  };

  const pendingOption = pending === null ? undefined : byKey.get(pending);
  const current = levels
    .map((level) => byKey.get(level.key))
    .filter((option): option is SortOption => option !== undefined)
    .map(columnWithBand);

  const confirmation = (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Replace the sort?</DialogTitle>
          {/*
            A container rather than the description's own paragraph, so each sentence can be a
            paragraph of its own; paragraphs cannot nest.
          */}
          <DialogDescription render={<div />} className="flex flex-col gap-2">
            <p>The rows are sorted by {current.length} columns:</p>
            <ul className="list-disc pl-5 marker:text-muted-foreground">
              {current.map((label) => (
                <li key={label} className="font-medium text-foreground/80">
                  {label}
                </li>
              ))}
            </ul>
            <p>
              Sorting by{" "}
              <span className="font-medium text-foreground/80">
                {pendingOption ? columnWithBand(pendingOption) : "this column"}
              </span>{" "}
              replaces them with that one column.
            </p>
            <p>To add it to the sort instead, use the Sort button.</p>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => setPending(null)}>
            Keep the current sort
          </Button>
          <Button
            type="button"
            onClick={() => {
              if (pending !== null) onChange(pressColumn(levels, pending, options));
              setPending(null);
            }}
          >
            Replace the sort
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { press, confirmation };
}

/** The list of columns to choose from, under a heading for each group in the table's order. */
function ColumnChoices({ options }: { options: readonly SortOption[] }) {
  const groups: { name: string | undefined; options: SortOption[] }[] = [];
  for (const option of options) {
    const last = groups[groups.length - 1];
    if (last && last.name === option.group) last.options.push(option);
    else groups.push({ name: option.group, options: [option] });
  }

  return (
    <SelectContent alignItemWithTrigger={false} align="start" className="max-h-80 min-w-56">
      {groups.map((group, index) => (
        <SelectGroup key={`${group.name ?? ""}-${index}`}>
          {group.name !== undefined && <SelectLabel>{group.name}</SelectLabel>}
          {group.options.map((option) => (
            <SelectItem key={option.key} value={option.key}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      ))}
    </SelectContent>
  );
}

function fullLabel(option: SortOption): string {
  if (option.group === undefined || option.group === option.label) return option.label;
  return `${option.group} · ${option.label}`;
}

/** A column's title with its group after it in parentheses: "Deadlines Hit (All courses)". */
function columnWithBand(option: SortOption): string {
  if (option.group === undefined || option.group === option.label) return option.label;
  return `${option.label} (${option.group})`;
}

function directionWords(kind: SortOption["kind"]): Record<SortDirection, string> {
  return kind === "text"
    ? { asc: "A to Z", desc: "Z to A" }
    : { asc: "Low to high", desc: "High to low" };
}

/**
 * What a table header shows about the sort: an arrow for the direction when its column is in the
 * sort, and the column's position when the sort holds more than one column. An unsorted column
 * shows a faint up-and-down mark, which tells the reader the header can be pressed.
 *
 * Without the position a reader looking at two arrows cannot tell which column decides the order.
 * The words after the arrow are for a screen reader, because `aria-sort` names one column only.
 */
export function SortIndicator({
  levels,
  columnKey,
  className,
}: {
  levels: readonly SortLevel[];
  columnKey: string;
  className?: string;
}) {
  const index = levels.findIndex((level) => level.key === columnKey);
  if (index === -1) {
    return (
      <ChevronsUpDown
        className={cn("size-3 shrink-0 text-muted-foreground/60", className)}
        aria-hidden
      />
    );
  }
  const { direction } = levels[index]!;

  return (
    <span className={cn("inline-flex shrink-0 items-center gap-0.5 text-foreground", className)}>
      {direction === "asc" ? (
        <ArrowUp className="size-3" aria-hidden />
      ) : (
        <ArrowDown className="size-3" aria-hidden />
      )}
      {levels.length > 1 && (
        <span className="text-[10px] leading-none font-medium tabular-nums" aria-hidden>
          {index + 1}
        </span>
      )}
      <span className="sr-only">
        {levels.length > 1 ? `, sort column ${index + 1}` : ", sorted"},{" "}
        {direction === "asc" ? "ascending" : "descending"}
      </span>
    </span>
  );
}

/**
 * A table header whose label is a button that sorts by its column, with the arrow and position the
 * sort gives it. Pressing it sorts by this column alone, or reverses it if it is already in the
 * sort; see `useHeaderSort`.
 */
export function SortableHead({
  label,
  sort,
  columnKey,
  onSort,
  className,
  center,
  end,
}: {
  label: React.ReactNode;
  sort: readonly SortLevel[];
  columnKey: string;
  onSort: (key: string) => void;
  className?: string;
  center?: boolean;
  end?: boolean;
}) {
  const active = sort.some((level) => level.key === columnKey);

  return (
    <TableHead className={className} aria-sort={ariaSortFor(sort, columnKey)}>
      <button
        type="button"
        onClick={() => onSort(columnKey)}
        className={cn(
          "flex items-center gap-1 rounded-sm transition-colors hover:text-foreground",
          center && "mx-auto",
          end && "ml-auto",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
        <SortIndicator levels={sort} columnKey={columnKey} />
      </button>
    </TableHead>
  );
}

/**
 * A column's heading as a sort button alone, for a table that draws its own header cell, such as a
 * cell with a fixed width that wraps its label. Pressing it sorts by this column alone, or reverses
 * it if it is already in the sort; see `useHeaderSort`.
 *
 * The button has no `aria-label`: its name is the label followed by the words `SortIndicator` writes
 * for a screen reader, which give the column's place in a sort of several columns. `aria-sort` on
 * the header cell names only the first column, so a label here would hide the second and third.
 */
export function SortButton({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: string;
  sort: readonly SortLevel[];
  onSort: (key: string) => void;
}) {
  const active = sort.some((level) => level.key === sortKey);

  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={cn(
        "flex items-end gap-1 rounded-sm text-left transition-colors hover:text-foreground",
        active ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <span>{label}</span>
      <SortIndicator levels={sort} columnKey={sortKey} className="mb-0.5" />
    </button>
  );
}

/** The header's `aria-sort`, which belongs to the column that decides the order and no other. */
export function ariaSortFor(
  levels: readonly SortLevel[],
  columnKey: string,
): "ascending" | "descending" | undefined {
  const first = levels[0];
  if (first?.key !== columnKey) return undefined;
  return first.direction === "asc" ? "ascending" : "descending";
}
