"use client";

import { SlidersHorizontal } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  chosenMeasures,
  MEASURE_LABEL,
  MEASURES,
  MEASURES_PARAM,
  type Measure,
} from "@/lib/programs/performance";
import { rememberPerformanceFilter } from "@/lib/programs/performance-memory";

/** The coloured columns each measure covers, so a reader can tell Submissions from Completion. */
const COVERS: Record<Measure, string> = {
  attendance: "Attendance, On-time Arrivals",
  deadlines: "Every Deadlines Hit",
  submissions: "Every Assignments Submitted",
  completion: "Every Graded … Completed",
  gcf: "Passing Sittings",
};

/**
 * Which measures are colored and counted on the Performance grid.
 *
 * **It decides what is read, not what is drawn.** Every column stays on the grid. A column of a
 * measure left out is never coloured, and the Red Cells count, the worst-first order and the
 * Performance Summary read only the measures chosen, so an instructor can ask who is under the bar
 * for attendance and deadlines and find nobody at the top of the roster who is there for
 * completion alone.
 *
 * **The choice lives in the query string**, as the course filter's does, so a narrowed grid can be
 * linked and survives a reload. It is also remembered in the browser for this program, as the
 * course choice is; see `PERFORMANCE_MEMORY`.
 *
 * **The last ticked measure cannot be unticked.** A grid reading no measure would color nothing
 * and count no red cells, which answers no question.
 */
export function MeasureFilter({
  offered = MEASURES,
}: {
  /** The measures this program has. GCF is one only for a program that asks for the GCF. */
  offered?: readonly Measure[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // A remembered choice holding none of the measures offered reads as all of them, as the grid does.
  const asked = chosenMeasures(searchParams.get(MEASURES_PARAM));
  const kept = offered.filter((measure) => asked.has(measure));
  const chosen = new Set(kept.length > 0 ? kept : offered);
  const chosenOffered = [...chosen];
  const narrowed = chosenOffered.length < offered.length;

  // Every offered measure is written as no parameter at all, so the plain address stays the default.
  function choose(next: ReadonlySet<Measure>) {
    const params = new URLSearchParams(searchParams.toString());
    if (offered.every((measure) => next.has(measure))) params.delete(MEASURES_PARAM);
    else params.set(MEASURES_PARAM, offered.filter((measure) => next.has(measure)).join(","));
    rememberPerformanceFilter("measures", params.get(MEASURES_PARAM), pathname);
    const query = params.toString();
    router.replace(query ? `?${query}` : "?", { scroll: false });
  }

  function toggle(measure: Measure, checked: boolean) {
    const next = new Set(chosen);
    if (checked) next.add(measure);
    else next.delete(measure);
    choose(next);
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Choose which measures to read"
          >
            <SlidersHorizontal data-icon="inline-start" />
            {narrowed ? `${chosenOffered.length} of ${offered.length} measures` : "All measures"}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            Which measures are colored and counted under Red Cells. Columns of a measure left out
            stay on the grid and are never coloured.
          </DropdownMenuLabel>
          {offered.map((measure) => (
            <DropdownMenuCheckboxItem
              key={measure}
              checked={chosen.has(measure)}
              disabled={chosen.has(measure) && chosenOffered.length === 1}
              onCheckedChange={(checked) => toggle(measure, checked)}
              // Kept open, since choosing measures is usually several presses in a row.
              closeOnClick={false}
            >
              <span className="flex min-w-0 flex-col">
                <span>{MEASURE_LABEL[measure]}</span>
                <span className="truncate text-xs text-muted-foreground">{COVERS[measure]}</span>
              </span>
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        {narrowed && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => choose(new Set(offered))}>
              Read every measure
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
