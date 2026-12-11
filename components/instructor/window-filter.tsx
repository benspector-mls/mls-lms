"use client";

import { CalendarRange } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { datesMemory, rememberPerformanceFilter } from "@/lib/programs/performance-memory";
import {
  presetWindow,
  WINDOW_PARAMS,
  WINDOW_PRESET_LABEL,
  WINDOW_PRESETS,
  windowPreset,
  type RecentWindow,
  type WindowPreset,
} from "@/lib/recent-window";
import type { SchoolDay } from "@/lib/school-time";

/**
 * The dates every figure on the Performance tab is counted over.
 *
 * **It changes what is counted, and what the groups read.** Every column counts the sessions and
 * deadlines that fell inside these days, so an instructor can ask how the roster did over the last
 * fortnight, over the whole term, or since the last cohort meeting. A cell marks where a fellow's
 * figure over these days sits well above or below their whole term.
 *
 * **Four presets and two date fields.** The presets count back from the last day a range can
 * reach; the date fields take any other range. A preset shows as chosen whenever the dates are its
 * dates, typed or pressed. The last day is today while the program runs, and the program's last
 * session or deadline once it is over, because a range reaching past that day can only add empty
 * days. The server clamps the end there whatever the address says — see `parseRecentWindow`.
 *
 * **The choice lives in the query string**, as the course filter's does, so a chosen range can be
 * linked and survives a reload. The default preset is written as no parameter at all, so the plain
 * address keeps meaning it as the days go by: the last two weeks, or the whole term for a finished
 * program, which the server reads that way. Otherwise the whole term is written as a start alone,
 * which the server reads to the last day, so a linked whole term stays the whole term, and every other
 * preset is written as both dates, so a linked "last week" shows the week the sender saw.
 *
 * **The choice is also remembered in the browser** for this program, and an address with no dates
 * reads the memory: a preset by its name, so it counts back from the latest day, and a typed range
 * as typed. See `PERFORMANCE_MEMORY`.
 */
export function WindowFilter({
  window,
  lastDay,
  termStart,
  defaultPreset,
}: {
  window: RecentWindow;
  /** The latest day a range can reach: today, or the program's last session or deadline. */
  lastDay: SchoolDay;
  termStart: SchoolDay;
  /** The preset the plain address means; see the server's `performance` procedure. */
  defaultPreset: WindowPreset;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const chosen = windowPreset(window, lastDay, termStart);

  function go(params: URLSearchParams) {
    const query = params.toString();
    router.replace(query ? `?${query}` : "?", { scroll: false });
  }

  function choose(next: Partial<RecentWindow>) {
    const days = { from: next.from ?? window.from, to: next.to ?? window.to };
    rememberPerformanceFilter("dates", datesMemory(days), pathname);
    const params = new URLSearchParams(searchParams.toString());
    params.set(WINDOW_PARAMS.from, days.from);
    params.set(WINDOW_PARAMS.to, days.to);
    go(params);
  }

  function choosePreset(preset: WindowPreset) {
    rememberPerformanceFilter(
      "dates",
      preset === defaultPreset ? null : datesMemory(preset),
      pathname,
    );
    const params = new URLSearchParams(searchParams.toString());
    params.delete(WINDOW_PARAMS.from);
    params.delete(WINDOW_PARAMS.to);
    if (preset !== defaultPreset) {
      const days = presetWindow(preset, lastDay, termStart);
      params.set(WINDOW_PARAMS.from, days.from);
      if (preset !== "term") params.set(WINDOW_PARAMS.to, days.to);
    }
    go(params);
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <ToggleGroup
        variant="outline"
        size="sm"
        spacing={0}
        value={chosen ? [chosen] : []}
        onValueChange={(value) => {
          // Pressing the preset already chosen empties the group; that changes nothing here.
          if (value.length > 0) choosePreset(value[0] as WindowPreset);
        }}
        aria-label="Dates"
      >
        {WINDOW_PRESETS.map((preset) => (
          <ToggleGroupItem key={preset} value={preset}>
            {WINDOW_PRESET_LABEL[preset]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarRange aria-hidden className="size-3.5" />
        <span>Deadlines and sessions from</span>
        <label className="flex items-center gap-1.5">
          <span className="sr-only">First day counted</span>
          <Input
            type="date"
            value={window.from}
            max={window.to}
            onChange={(event) => event.target.value && choose({ from: event.target.value })}
            className="h-8 w-[9.5rem]"
          />
        </label>
        <span>to</span>
        <label className="flex items-center gap-1.5">
          <span className="sr-only">Last day counted</span>
          <Input
            type="date"
            value={window.to}
            min={window.from}
            max={lastDay}
            onChange={(event) => event.target.value && choose({ to: event.target.value })}
            className="h-8 w-[9.5rem]"
          />
        </label>
      </div>
    </div>
  );
}
