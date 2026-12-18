"use client";

import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";
import { ArrowUpDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DEFAULT_TRIAGE_SORT,
  parseTriageSort,
  TRIAGE_SORTS,
  type TriageSort,
} from "@/lib/grade/triage-groups";
import { triageHref } from "@/lib/links";

/** The address parameter that carries the chosen order of the assignments. */
export const TRIAGE_SORT_PARAM = "sort";

export const TRIAGE_SORT_LABEL: Record<TriageSort, string> = {
  due_oldest: "Due date, oldest first",
  due_newest: "Due date, newest first",
  most_submissions: "Most submissions first",
  most_late: "Most late submissions first",
  longest_waiting: "Longest waiting first",
};

/**
 * The order the assignments with waiting work are listed in.
 *
 * Two screens draw it: triage, and the grading queue's list of every ungraded submission, which is
 * the same pile of work. Both read the order from the address with `parseTriageSort`, and this
 * control writes it there.
 *
 * **Remembered in localStorage for each course, under one key for both screens**, so the order
 * chosen on triage is the order the ungraded list opens in and the reverse. The key is built from
 * the course's triage address, which is the key triage used when it was the only screen with this
 * menu. The sidebar's links carry no query string, so without the memory the order would return to
 * the default on every visit. The address wins, and the memory fills in when the address names no
 * order. The default is written as no parameter and no memory.
 *
 * Both writes start from `window.location.search` rather than from `searchParams`. `WorkFilter`
 * restores its own memory in an effect on the same mount, and an address built from the
 * `searchParams` of that render would not hold what `WorkFilter` had just written, so this write
 * would remove the restored filter.
 */
export function TriageSortMenu({
  courseId,
  sort,
  className,
}: {
  courseId: string;
  /** The order in force, parsed from the address by the caller. */
  sort: TriageSort;
  className?: string;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const storageKey = `triage-sort:${triageHref(courseId)}`;

  function choose(next: TriageSort) {
    const params = new URLSearchParams(window.location.search);
    try {
      if (next === DEFAULT_TRIAGE_SORT) {
        params.delete(TRIAGE_SORT_PARAM);
        window.localStorage.removeItem(storageKey);
      } else {
        params.set(TRIAGE_SORT_PARAM, next);
        window.localStorage.setItem(storageKey, next);
      }
    } catch {
      // Storage can refuse. The address still carries the order for this visit.
    }

    const query = params.toString();
    window.history.replaceState(null, "", query ? `?${query}` : pathname);
  }

  React.useEffect(() => {
    if (searchParams.has(TRIAGE_SORT_PARAM)) return;

    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(storageKey);
    } catch {
      return;
    }
    // An unknown stored value parses to the default, which is written as no parameter.
    const remembered = parseTriageSort(stored);
    if (remembered === DEFAULT_TRIAGE_SORT) return;

    const params = new URLSearchParams(window.location.search);
    if (params.has(TRIAGE_SORT_PARAM)) return;
    params.set(TRIAGE_SORT_PARAM, remembered);
    window.history.replaceState(null, "", `?${params.toString()}`);
  }, [storageKey, searchParams]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="outline" size="sm" className={className}>
            <ArrowUpDown data-icon="inline-start" />
            Sort: {TRIAGE_SORT_LABEL[sort]}
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="w-64">
        {/* The label sits inside the group, which Base UI requires. See `WorkFilter`. */}
        <DropdownMenuRadioGroup
          value={sort}
          onValueChange={(value) => choose(parseTriageSort(value))}
        >
          <DropdownMenuLabel>Sort assignments by</DropdownMenuLabel>
          {TRIAGE_SORTS.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {TRIAGE_SORT_LABEL[option]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
