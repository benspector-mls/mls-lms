"use client";

import { Combobox } from "@base-ui/react/combobox";
import { useQueries } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { schoolDayOf } from "@/lib/school-time";
import {
  assignmentRows,
  dayRows,
  fellowPageRows,
  fellowRows,
  instructorPageRows,
  lessonRows,
  searchRows,
  type SearchRow,
  type SearchScope,
  type SearchView,
} from "@/lib/site-search";
import { useTRPC } from "@/trpc/client";

/** How many rows each group shows before saying how many more matched. */
const ROWS_PER_GROUP = 8;

/**
 * Whether the browser runs on a Mac, iPhone or iPad, the check `rich-markdown-editor.tsx` makes for
 * its own Cmd+K. Read when it is asked, in the browser, since the server has no `navigator`.
 */
function onMac() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/**
 * The Search button in the header, and the box it opens: type part of a page, an assignment, a
 * fellow, a day or a lesson, and open it. Cmd+K opens it too, or Ctrl+K off a Mac.
 *
 * **Cmd+K is left alone wherever somebody is writing.** The formatted-text editor uses it to add a
 * link, and an instructor writing feedback who pressed it would otherwise have this box open over
 * their draft. This listens on the window and skips a press that arrives already handled, or from
 * inside formatted text or a text area, which is where Cmd+K means "add a link" in every editor.
 * A one-line field, such as a filter box, still opens search.
 *
 * Nothing is fetched until the box opens. The box is drawn inside the dialog's popup, which is not
 * mounted while the dialog is closed, so its typed text starts empty each time.
 */
export function SiteSearch({
  role,
  isAdmin,
  scope,
  programViews,
  courseViews,
}: {
  role: "instructor" | "student";
  isAdmin: boolean;
  scope: SearchScope;
  /** The sidebar's own lists of views, so search lists every page the sidebar does. */
  programViews: readonly SearchView[];
  courseViews: readonly SearchView[];
}) {
  const [open, setOpen] = React.useState(false);
  /*
    Null until the page is running in the browser, because the server cannot tell a Mac from
    anything else, and a hint that changed between the server's page and the browser's would be a
    hydration mismatch.
  */
  const [shortcut, setShortcut] = React.useState<string | null>(null);

  React.useEffect(() => {
    const mac = onMac();
    setShortcut(mac ? "⌘K" : "Ctrl K");

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      // Some autofill tools send a key press with no `key` at all.
      if (typeof event.key !== "string" || event.key.toLowerCase() !== "k") return;
      if (event.altKey || event.shiftKey) return;
      if (!(mac ? event.metaKey : event.ctrlKey)) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.tagName === "TEXTAREA")
      ) {
        return;
      }

      // Without this, Ctrl+K in Chrome on Windows also moves to the address bar.
      event.preventDefault();
      setOpen((current) => !current);
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label="Search"
            className="text-muted-foreground"
          />
        }
      >
        <Search />
        <span className="hidden sm:inline">Search</span>
        {shortcut && (
          <kbd className="hidden rounded border border-border px-1 font-sans text-[0.7rem] sm:inline">
            {shortcut}
          </kbd>
        )}
      </DialogTrigger>
      {/*
        `translate-y-0` with a fixed `top` replaces the dialog's centring, so the box stays where it
        opened while the list beneath it grows and shrinks with each letter typed.
      */}
      <DialogContent
        showCloseButton={false}
        className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <SearchBox
          role={role}
          isAdmin={isAdmin}
          scope={scope}
          programViews={programViews}
          courseViews={courseViews}
          onDone={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Each list's data, in the order the lists were asked for, and whether any is still loading.
 *
 * Given to `useQueries` as its `combine`. TanStack Query keeps the object this returns the same for
 * as long as the data in it is unchanged, which is what lets the rows be rebuilt only when a list
 * arrives.
 */
function listsOf<T>(results: { data: T | undefined; isPending: boolean }[]) {
  return {
    data: results.map((result) => result.data),
    pending: results.some((result) => result.isPending),
  };
}

/** A group of results in the shape the combobox reads: its items, and how many more matched. */
type ResultGroup = { value: string; label: string; items: SearchRow[]; more: number };

/**
 * The text box and the results beneath it.
 *
 * **The lists are the ones the screens already read.** A course's modules and assignments come
 * from `courseUnits.listForCourse`, which the Coursework screen and the assignment picker read, and
 * which leaves out work not yet handed out when a fellow asks; its lessons from `lessons.tree`,
 * which the lessons sidebar reads; a program's fellows from `enrollments.listForProgram` and its
 * days from `attendance.days`. Each carries its own check of who may read it, so search shows
 * nobody anything their screens would not. The requests made at one moment travel as one, and a
 * list already in the cache is not asked for again.
 *
 * A list that fails to load leaves its rows out rather than failing the box, so one refused
 * course does not hide every other result.
 */
function SearchBox({
  role,
  isAdmin,
  scope,
  programViews,
  courseViews,
  onDone,
}: {
  role: "instructor" | "student";
  isAdmin: boolean;
  scope: SearchScope;
  programViews: readonly SearchView[];
  courseViews: readonly SearchView[];
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const router = useRouter();
  const [query, setQuery] = React.useState("");

  const coursesWithLessons = scope.courses.filter((course) => course.curriculumId !== null);
  const programsToRead = role === "instructor" ? scope.programs : [];

  const units = useQueries({
    queries: scope.courses.map((course) =>
      trpc.courseUnits.listForCourse.queryOptions({ courseId: course.id }),
    ),
    combine: listsOf,
  });
  const trees = useQueries({
    queries: coursesWithLessons.map((course) =>
      trpc.lessons.tree.queryOptions({ courseId: course.id }),
    ),
    combine: listsOf,
  });
  const rosters = useQueries({
    queries: programsToRead.map((program) =>
      trpc.enrollments.listForProgram.queryOptions({ programId: program.id }),
    ),
    combine: listsOf,
  });
  const days = useQueries({
    queries: programsToRead.map((program) =>
      trpc.attendance.days.queryOptions({ programId: program.id }),
    ),
    combine: listsOf,
  });

  const loading = units.pending || trees.pending || rosters.pending || days.pending;

  /*
    Built when a list arrives rather than on every letter typed. Each attendance day formats its
    date several ways, which costs about a tenth of a millisecond, so a term of days for each of
    several programs rebuilt on every key press would make the typing visibly stutter.
  */
  const rows = React.useMemo(() => {
    const today = schoolDayOf(new Date());
    // The same two lists as above, derived again so the memo depends only on what it lists below.
    const programsRead = role === "instructor" ? scope.programs : [];
    const coursesRead = scope.courses.filter((course) => course.curriculumId !== null);
    const built: SearchRow[] =
      role === "instructor"
        ? instructorPageRows({ scope, programViews, courseViews, isAdmin })
        : fellowPageRows({ scope });

    scope.courses.forEach((course, index) => {
      const data = units.data[index];
      if (data) built.push(...assignmentRows({ scope, course, units: data, side: role }));
    });
    programsRead.forEach((program, index) => {
      const people = rosters.data[index];
      if (people) built.push(...fellowRows({ scope, programId: program.id, people }));
    });
    programsRead.forEach((program, index) => {
      const held = days.data[index];
      if (held) {
        const heldDays = held.map((entry) => entry.day);
        built.push(...dayRows({ scope, programId: program.id, days: heldDays, today }));
      }
    });
    coursesRead.forEach((course, index) => {
      const tree = trees.data[index];
      if (tree) built.push(...lessonRows({ scope, course, lessons: tree.lessons, side: role }));
    });

    return built;
  }, [
    role,
    isAdmin,
    scope,
    programViews,
    courseViews,
    units.data,
    trees.data,
    rosters.data,
    days.data,
  ]);

  const groups: ResultGroup[] = searchRows(rows, query, ROWS_PER_GROUP).map((group) => ({
    value: group.group,
    label: group.label,
    items: group.rows,
    more: group.more,
  }));

  function go(row: SearchRow) {
    router.push(row.href);
    onDone();
  }

  const typed = query.trim() !== "";

  return (
    <Combobox.Root
      inline
      open
      items={groups}
      filteredItems={groups}
      inputValue={query}
      onInputValueChange={setQuery}
      value={null}
      onValueChange={(row: SearchRow | null) => {
        if (row) go(row);
      }}
      itemToStringLabel={(row: SearchRow) => row.label}
      isItemEqualToValue={(a: SearchRow, b: SearchRow) => a.key === b.key}
      autoHighlight
    >
      <div className="flex items-center gap-2 border-b border-border px-3">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <Combobox.Input
          autoFocus
          aria-label="Search"
          placeholder={
            role === "instructor"
              ? "Search pages, assignments, fellows, days and lessons"
              : "Search pages, assignments and lessons"
          }
          className="h-11 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>
      {typed && (
        <Combobox.Empty className="px-3 py-4 text-sm text-muted-foreground empty:hidden">
          {loading ? "Loading…" : `Nothing matches “${query.trim()}”.`}
        </Combobox.Empty>
      )}
      <Combobox.List className="max-h-[min(60vh,28rem)] overflow-y-auto p-1 empty:hidden">
        {(group: ResultGroup) => (
          <Combobox.Group
            key={group.value}
            items={group.items}
            className="not-first:mt-1 not-first:border-t not-first:border-border not-first:pt-1"
          >
            <Combobox.GroupLabel className="px-2 py-1 text-xs font-semibold text-muted-foreground">
              {group.label}
            </Combobox.GroupLabel>
            <Combobox.Collection>
              {(row: SearchRow) => (
                <Combobox.Item
                  key={row.key}
                  value={row}
                  className="flex w-full cursor-default items-baseline gap-3 rounded-md px-2 py-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  <span className="min-w-0 truncate">{row.label}</span>
                  {row.context && (
                    <span className="ml-auto min-w-0 shrink truncate text-xs text-muted-foreground">
                      {row.context}
                    </span>
                  )}
                </Combobox.Item>
              )}
            </Combobox.Collection>
            {/*
              Said rather than left out, because a list cut at eight with nothing beneath it reads
              as everything there is.
            */}
            {group.more > 0 && (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                {group.more} more. Type more of the name to narrow the list.
              </p>
            )}
          </Combobox.Group>
        )}
      </Combobox.List>
    </Combobox.Root>
  );
}
