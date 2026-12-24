import type * as React from "react";

import { stickyColumn, TableCell, TableRow } from "@/components/ui/table";
import { median, type ClassSpread } from "@/lib/class-spread";
import { cn } from "@/lib/utils";

/** A row that summarizes every column of a roster table above the fellows' own rows. */
export type SummaryRow = "average" | "median" | "distribution";

const ROW_LABEL: Record<SummaryRow, string> = {
  average: "Average",
  median: "Median",
  distribution: "Distribution",
};

/** One fellow's figure in a column, and the fill of their dot in the Distribution row. */
export type SummaryDot = { value: number; fill: string };

/**
 * One column as the summary rows read it. The table builds these from its own columns, so the
 * rows sit under the same headings as the figures they summarize.
 */
export type SummaryColumn = {
  key: string;
  /** Added to every summary cell in the column, such as the border that starts a band. */
  className?: string;
  /**
   * One dot per fellow read in this column. Null leaves the column's summary cells empty, for a
   * figure that does not come down to one number, such as "2 of 3 sittings".
   */
  dots: readonly SummaryDot[] | null;
  /** The lowest and highest figure the column can hold, which the dots are placed between. */
  range: readonly [number, number];
  /** An average or a median as the table prints it. */
  format: (value: number) => React.ReactNode;
  /** An average or a median as a downloaded file holds it. */
  csv: (value: number) => string;
  /** What the dots say, for the hover text and a screen reader: how many fellows sit where. */
  describe: (dots: readonly SummaryDot[]) => string;
  /**
   * The class median and one spread either side, drawn behind the dots as a line and a shaded
   * stretch. Only the Skills grid passes one, because only it colors fellows by the class.
   */
  spread?: ClassSpread | null;
};

/**
 * The rows that sit between a roster table's header and its fellows: an average, a median, and a
 * distribution of each column, in whichever combination the table asks for.
 *
 * **Each table chooses its rows** because each asks a different question of its columns. Section
 * scores read an average, because the summary above that table compares sections by their average.
 * The Skills and Performance grids read a median, because one very low figure moves a median
 * least. All three draw a Distribution row, because a single figure hides the shape of the class:
 * whether a low figure is the whole class or a few fellows far below the rest.
 *
 * Every row is read from the same dots, so the average, the median and the picture beneath them
 * cannot describe different sets of fellows. A downloaded file holds the average and the median
 * and leaves the Distribution row out, because a picture has no figure a spreadsheet could hold.
 */
export function SummaryRows({
  rows,
  columns,
  emptyText,
}: {
  rows: readonly SummaryRow[];
  columns: readonly SummaryColumn[];
  /** The hover text of a dash, in a column where nobody has a figure to read yet. */
  emptyText: string;
}) {
  return (
    <>
      {rows.map((row) => (
        <TableRow
          key={row}
          className="bg-muted/40"
          data-csv-skip={row === "distribution" ? true : undefined}
        >
          <TableCell className={cn(stickyColumn, "font-medium")}>{ROW_LABEL[row]}</TableCell>
          {columns.map((column) =>
            row === "distribution" ? (
              <DistributionCell key={column.key} column={column} emptyText={emptyText} />
            ) : (
              <FigureCell key={column.key} column={column} row={row} emptyText={emptyText} />
            ),
          )}
        </TableRow>
      ))}
    </>
  );
}

/** A column's average or median, or a dash where nobody in it has a figure yet. */
function FigureCell({
  column,
  row,
  emptyText,
}: {
  column: SummaryColumn;
  row: "average" | "median";
  emptyText: string;
}) {
  const className = cn("align-top", column.className);
  if (column.dots === null) return <TableCell className={className} />;
  if (column.dots.length === 0) {
    return (
      <TableCell className={className} title={emptyText}>
        <span className="text-muted-foreground tabular-nums">—</span>
      </TableCell>
    );
  }
  const values = column.dots.map((dot) => dot.value);
  const value =
    row === "median" ? median(values) : values.reduce((sum, v) => sum + v, 0) / values.length;
  return (
    <TableCell className={className} data-csv={column.csv(value)}>
      <div className="font-medium tabular-nums">{column.format(value)}</div>
    </TableCell>
  );
}

/** How many equal steps a distribution divides its column's range into: 5% each. */
const DISTRIBUTION_BINS = 20;

/**
 * The tallest a stack of dots is drawn, in pixels, and the step between dots below that. A column
 * where many fellows share one step packs its dots closer rather than making the row taller than
 * the rows of fellows it sits above.
 */
const DISTRIBUTION_MAX_PX = 40;
const DOT_STEP_PX = 6;

/**
 * Every fellow read in a column, as a dot histogram drawn across the column's range.
 *
 * Each dot is one fellow, placed in the 5% step of the range that holds their figure, stacked on
 * the fellows already in that step, and filled as the table chooses. Where the table passes the
 * class's spread, the stretch one spread either side of the median is shaded behind the dots and
 * the median is a line through them.
 */
function DistributionCell({ column, emptyText }: { column: SummaryColumn; emptyText: string }) {
  const [low, high] = column.range;
  if (column.dots === null) return <TableCell className={column.className} />;
  if (column.dots.length === 0 || high <= low) {
    return (
      <TableCell className={cn("align-top", column.className)} title={emptyText}>
        <span className="text-muted-foreground tabular-nums">—</span>
      </TableCell>
    );
  }

  const share = (x: number) => Math.min(1, Math.max(0, (x - low) / (high - low)));
  const at = (x: number) => share(x) * 100;
  const perBin = new Array<number>(DISTRIBUTION_BINS).fill(0);
  const placed = [...column.dots]
    .sort((a, b) => a.value - b.value)
    .map((dot) => {
      const bin = Math.min(DISTRIBUTION_BINS - 1, Math.floor(share(dot.value) * DISTRIBUTION_BINS));
      const level = perBin[bin];
      perBin[bin] += 1;
      return { ...dot, bin, level };
    });
  const tallest = Math.max(...perBin);
  const step = Math.min(DOT_STEP_PX, DISTRIBUTION_MAX_PX / tallest);
  const dotPx = Math.max(2, step - 1);
  const summary = column.describe(column.dots);
  const { spread } = column;

  return (
    <TableCell
      className={cn("align-bottom", column.className)}
      title={`${summary}\nEach dot is one fellow, placed in steps of 5% of the column's scale.`}
    >
      <div
        role="img"
        aria-label={summary}
        className="relative"
        style={{ height: `${tallest * step + 1}px` }}
      >
        {spread && (
          <>
            <span
              className="absolute inset-y-0 bg-foreground/10"
              style={{
                left: `${at(spread.center - spread.spread)}%`,
                width: `${at(spread.center + spread.spread) - at(spread.center - spread.spread)}%`,
              }}
            />
            <span
              className="absolute inset-y-0 w-0.5 rounded-full bg-foreground"
              style={{ left: `calc(${at(spread.center)}% - 1px)` }}
            />
          </>
        )}
        {placed.map((dot, index) => (
          <span
            key={index}
            className={cn(
              "absolute -translate-x-1/2 rounded-full ring-1 ring-background",
              dot.fill,
            )}
            style={{
              left: `${((dot.bin + 0.5) / DISTRIBUTION_BINS) * 100}%`,
              bottom: `${dot.level * step}px`,
              width: `${dotPx}px`,
              height: `${dotPx}px`,
            }}
          />
        ))}
      </div>
    </TableCell>
  );
}
