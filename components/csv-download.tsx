"use client";

import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { csvDateStamp, gridCsv, type GridCell } from "@/lib/csv";

/**
 * Hands over a CSV file: every download in the application is this button.
 *
 * **`csv` is the finished file or a function that builds it, for two kinds of caller.** The
 * gradebook, attendance and coaching downloads are placed by server components, which build the
 * file in the same render that drew the screen and can pass a string to a client component but
 * not a function. A table that offers a download passes `() => tableCsv(ref.current!)` instead,
 * because its sort and filters change after the page loads and the file has to say what the
 * table says at the moment of the press.
 *
 * **`filename` is the name without the date or the extension.** The date is read at the moment of
 * the press rather than at render, so a download taken late in the evening is stamped with the
 * reader's day rather than the server's, which is already tomorrow in UTC. `dated={false}` leaves
 * it off, for a name that already carries the range of days the file covers.
 */
export function CsvDownload({
  csv,
  filename,
  dated = true,
}: {
  csv: string | (() => string);
  filename: string;
  dated?: boolean;
}) {
  function download() {
    const text = typeof csv === "function" ? csv() : csv;

    /*
      The byte order mark is what makes Excel read this as UTF-8. Without it, it falls back to the
      system code page and a name with an accent in it arrives mangled — in files whose entire job
      is to name people correctly.
    */
    const blob = new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);

    /*
      A real anchor in the document, rather than a detached one or a navigation. `download` is what
      saves the file instead of opening it, and the attribute is only honored on an element that is
      in the document — a detached anchor navigates away in Safari. Revoking on a timeout for the
      same reason: the browser reads the blob after the click returns.
    */
    const link = document.createElement("a");
    link.href = url;
    link.download = `${dated ? `${filename}-${csvDateStamp(new Date())}` : filename}.csv`;
    document.body.append(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  // The words are for screen readers only on a compact screen, where they take room from the grid.
  return (
    <Button variant="outline" size="sm" className="compact:pr-1.5" onClick={download}>
      <Download data-icon="inline-start" />
      <span className="compact:sr-only">Download CSV</span>
    </Button>
  );
}

/** A control's `aria-label` names an action rather than a value, so it never stands in for text. */
const CONTROL = "button, a, input, select, textarea, [role='button']";

/**
 * The text a sighted reader sees in an element, read from the page.
 *
 * Text a screen reader alone announces — `sr-only`, such as "Red: below the bar" beside a
 * colored figure — and text hidden from it — `aria-hidden`, such as the dot between two scores —
 * are both skipped, so the file says what the table shows. An element with no text but a label,
 * such as a state icon labelled "On pace", contributes the label, because there the icon is the
 * value. A popover's text is not in the page until it opens, so it never arrives here.
 *
 * CSS is ignored, so a column hidden on a narrow screen is still read, and the same table gives
 * the same file on any device.
 */
function shownText(element: Element): string {
  if (element.getAttribute("aria-hidden") === "true" || element.classList.contains("sr-only")) {
    return "";
  }

  let text = "";
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? "";
    // A space either side, so "Best" and "target 250" on two lines read as two words.
    else if (child instanceof Element) text += ` ${shownText(child)} `;
  }

  const label = element.getAttribute("aria-label");
  if (text.trim() === "" && label !== null && !element.matches(CONTROL)) return label;
  return text;
}

/**
 * A cell's value: its `data-csv` attribute where the table set one, and otherwise its shown text.
 *
 * `data-csv` is for a cell whose shown text would make a poor spreadsheet value: a name with the
 * avatar's initials before it, a figure with a second figure beneath it, or a time such as
 * "3 days ago" that is wrong in a saved file by the next day.
 */
function cellText(cell: HTMLTableCellElement): string {
  const given = cell.getAttribute("data-csv");
  if (given !== null) return given;
  return shownText(cell).replace(/\s+/g, " ").trim();
}

/**
 * A table on the page as a CSV, exactly as it is sorted and filtered now.
 *
 * A row marked `data-csv-skip` is left out, such as the row of responses that opens beneath a
 * fellow. A header cell marked `data-csv-skip` takes its column with it, such as a column of
 * Remove buttons.
 */
export function tableCsv(table: HTMLTableElement): string {
  function read(rows: HTMLTableRowElement[]): GridCell[][] {
    return rows
      .filter((row) => !row.hasAttribute("data-csv-skip"))
      .map((row) =>
        Array.from(row.cells).map((cell) => ({
          text: cellText(cell),
          colSpan: cell.colSpan,
          rowSpan: cell.rowSpan,
          skipColumn: cell.hasAttribute("data-csv-skip"),
        })),
      );
  }

  const header = table.tHead ? Array.from(table.tHead.rows) : [];
  const body = Array.from(table.tBodies).flatMap((group) => Array.from(group.rows));
  return gridCsv(read(header), read(body));
}
