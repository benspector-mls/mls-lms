/**
 * Putting a roster in order: the two rules that make a sorted table readable, and the direction a
 * column opens in.
 */
import {
  DEFAULT_ROSTER_SORT,
  ROSTER_SORT_OPTIONS,
  rosterSortValues,
  type RosterSortColumn,
} from "@/lib/roster";
import { sortRows, type SortLevel } from "@/lib/table-sort";

type Row = { name: string; github: string | null; cohort: string | null };

const ROWS: Row[] = [
  { name: "Oswaldo", github: "oswaldo", cohort: "Tuesday" },
  { name: "ana", github: null, cohort: "Monday" },
  { name: "Brianna", github: "bri", cohort: null },
  { name: "Caleb", github: "caleb", cohort: "Monday" },
];

const text = (row: Row, by: RosterSortColumn) =>
  by === "name" ? row.name : by === "github" ? row.github : row.cohort;

const values = rosterSortValues(text);
const byName = (a: Row, b: Row) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

const order = (levels: SortLevel[], rows: Row[] = ROWS) =>
  sortRows(rows, levels, values, byName).map((row) => row.name);

describe("the roster's columns", () => {
  it("opens every column ascending, because they are all text", () => {
    expect(ROSTER_SORT_OPTIONS.every((option) => option.opens === "asc")).toBe(true);
  });
});

describe("sorting the roster", () => {
  it("orders by name, ignoring case", () => {
    expect(order(DEFAULT_ROSTER_SORT)).toEqual(["ana", "Brianna", "Caleb", "Oswaldo"]);
  });

  it("reverses", () => {
    expect(order([{ key: "name", direction: "desc" }])).toEqual([
      "Oswaldo",
      "Caleb",
      "Brianna",
      "ana",
    ]);
  });

  /*
    The rule worth having a test for: a fellow with no GitHub account is not alphabetically first,
    and reversing the column must not haul every blank to the top.
  */
  it("puts a row with nothing in that column last, whichever way it points", () => {
    expect(order([{ key: "github", direction: "asc" }]).at(-1)).toBe("ana");
    expect(order([{ key: "github", direction: "desc" }]).at(-1)).toBe("ana");
    expect(order([{ key: "cohort", direction: "asc" }]).at(-1)).toBe("Brianna");
    expect(order([{ key: "cohort", direction: "desc" }]).at(-1)).toBe("Brianna");
  });

  it("treats an empty string as an empty cell", () => {
    const rows = [...ROWS, { name: "Dana", github: "", cohort: "Monday" }];
    expect(order([{ key: "github", direction: "asc" }], rows).slice(-2)).toEqual(["ana", "Dana"]);
  });

  it("breaks ties on the name, so the order is total", () => {
    expect(order([{ key: "cohort", direction: "asc" }])).toEqual([
      "ana",
      "Caleb",
      "Oswaldo",
      "Brianna",
    ]);
  });
});
