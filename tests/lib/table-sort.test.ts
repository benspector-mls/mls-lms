import {
  compareValues,
  offeredLevels,
  pressColumn,
  replacesSeveralColumns,
  sameSort,
  sortRows,
  type SortOption,
  type SortValue,
} from "@/lib/table-sort";

type Row = { id: string; name: string; missing: number; late: number; score: number | null };

const ada: Row = { id: "ada", name: "Ada", missing: 0, late: 2, score: 0.9 };
const grace: Row = { id: "grace", name: "Grace", missing: 3, late: 0, score: 0.5 };
const kat: Row = { id: "kat", name: "Katherine", missing: 0, late: 4, score: null };
const mary: Row = { id: "mary", name: "Mary", missing: 3, late: 1, score: null };

const roster = [mary, grace, kat, ada];

const valueOf: Record<string, (row: Row) => SortValue> = {
  name: (row) => row.name,
  missing: (row) => row.missing,
  late: (row) => row.late,
  score: (row) => row.score,
};

const byName = (a: Row, b: Row) => a.name.localeCompare(b.name);

const ids = (rows: Row[]) => rows.map((row) => row.id);

describe("sorting rows by up to three columns", () => {
  it("falls back to the given order when the sort is empty", () => {
    expect(ids(sortRows(roster, [], valueOf, byName))).toEqual(["ada", "grace", "kat", "mary"]);
  });

  it("orders text alphabetically and reverses it", () => {
    expect(ids(sortRows(roster, [{ key: "name", direction: "asc" }], valueOf, byName))).toEqual([
      "ada",
      "grace",
      "kat",
      "mary",
    ]);
    expect(ids(sortRows(roster, [{ key: "name", direction: "desc" }], valueOf, byName))).toEqual([
      "mary",
      "kat",
      "grace",
      "ada",
    ]);
  });

  it("breaks a tie on the first column with the fallback when there is no second column", () => {
    const sorted = sortRows(roster, [{ key: "missing", direction: "desc" }], valueOf, byName);
    expect(ids(sorted)).toEqual(["grace", "mary", "ada", "kat"]);
  });

  it("breaks a tie on the first column with the second column", () => {
    const sorted = sortRows(
      roster,
      [
        { key: "missing", direction: "desc" },
        { key: "late", direction: "desc" },
      ],
      valueOf,
      byName,
    );
    // Mary and Grace both have 3 missing; Mary handed in more late. Kat and Ada both have 0.
    expect(ids(sorted)).toEqual(["mary", "grace", "kat", "ada"]);
  });

  it("lets a later column move a row only among the rows it ties with", () => {
    const sorted = sortRows(
      roster,
      [
        { key: "missing", direction: "asc" },
        { key: "late", direction: "desc" },
      ],
      valueOf,
      byName,
    );
    // Kat handed in the most late of everybody, but stays below no one with fewer missing.
    expect(ids(sorted)).toEqual(["kat", "ada", "mary", "grace"]);
  });

  it("puts an empty cell last, whichever way the column points", () => {
    const up = sortRows(roster, [{ key: "score", direction: "asc" }], valueOf, byName);
    const down = sortRows(roster, [{ key: "score", direction: "desc" }], valueOf, byName);
    expect(ids(up)).toEqual(["grace", "ada", "kat", "mary"]);
    expect(ids(down)).toEqual(["ada", "grace", "kat", "mary"]);
  });

  it("orders two empty cells by the next column", () => {
    const sorted = sortRows(
      roster,
      [
        { key: "score", direction: "desc" },
        { key: "late", direction: "asc" },
      ],
      valueOf,
      byName,
    );
    // Kat and Mary have no score; Mary handed in fewer late.
    expect(ids(sorted)).toEqual(["ada", "grace", "mary", "kat"]);
  });

  it("skips a column the table no longer has, such as one a filter hid", () => {
    const sorted = sortRows(
      roster,
      [
        { key: "hidden-assignment", direction: "desc" },
        { key: "late", direction: "asc" },
      ],
      valueOf,
      byName,
    );
    expect(ids(sorted)).toEqual(["grace", "mary", "ada", "kat"]);
  });

  it("does not reorder the array it was given", () => {
    const before = ids(roster);
    sortRows(roster, [{ key: "late", direction: "desc" }], valueOf, byName);
    expect(ids(roster)).toEqual(before);
  });
});

describe("comparing two figures", () => {
  it("compares numbers and text in the chosen direction", () => {
    expect(compareValues(1, 2, "asc")).toBeLessThan(0);
    expect(compareValues(1, 2, "desc")).toBeGreaterThan(0);
    expect(compareValues("a", "b", "asc")).toBeLessThan(0);
  });

  it("puts null after a figure in both directions, and ties two nulls", () => {
    expect(compareValues(null, 0, "asc")).toBeGreaterThan(0);
    expect(compareValues(null, 0, "desc")).toBeGreaterThan(0);
    expect(compareValues(null, null, "asc")).toBe(0);
  });
});

describe("the sort the panel shows", () => {
  const options: SortOption[] = [
    { key: "name", label: "Student", kind: "text", opens: "asc" },
    { key: "late", label: "Handed in late", kind: "number", opens: "desc" },
  ];

  it("keeps only the columns the table offers, in order", () => {
    expect(
      offeredLevels(
        [
          { key: "late", direction: "desc" },
          { key: "gone", direction: "asc" },
          { key: "name", direction: "asc" },
        ],
        options,
      ),
    ).toEqual([
      { key: "late", direction: "desc" },
      { key: "name", direction: "asc" },
    ]);
  });

  it("tells whether two sorts are the same, which decides whether Reset sorting can be pressed", () => {
    const name = { key: "name", direction: "asc" as const };
    expect(sameSort([name], [name])).toBe(true);
    expect(sameSort([name], [{ ...name, direction: "desc" }])).toBe(false);
    expect(sameSort([], [name])).toBe(false);
  });
});

describe("pressing a column's header", () => {
  const options: SortOption[] = [
    { key: "name", label: "Student", kind: "text", opens: "asc" },
    { key: "missing", label: "Missing", kind: "number", opens: "desc" },
    { key: "late", label: "Handed in late", kind: "number", opens: "desc" },
  ];
  const built = [
    { key: "missing", direction: "desc" as const },
    { key: "late", direction: "desc" as const },
  ];

  it("sorts by an unsorted column alone, in the direction it opens in", () => {
    expect(pressColumn(built, "name", options)).toEqual([{ key: "name", direction: "asc" }]);
    expect(pressColumn([], "late", options)).toEqual([{ key: "late", direction: "desc" }]);
  });

  it("reverses a column in the sort where it stands, and keeps the other columns", () => {
    expect(pressColumn(built, "missing", options)).toEqual([
      { key: "missing", direction: "asc" },
      { key: "late", direction: "desc" },
    ]);
    expect(pressColumn(built, "late", options)).toEqual([
      { key: "missing", direction: "desc" },
      { key: "late", direction: "asc" },
    ]);
  });

  it("alternates between two directions and never removes a column", () => {
    const once = pressColumn(built, "late", options);
    const twice = pressColumn(once, "late", options);
    const thrice = pressColumn(twice, "late", options);
    expect(twice).toEqual(built);
    expect(thrice).toEqual(once);
  });

  it("leaves the sort alone for a column the table does not offer", () => {
    expect(pressColumn(built, "gone", options)).toEqual(built);
  });
});

describe("whether a header press needs confirming", () => {
  const built = [
    { key: "missing", direction: "desc" as const },
    { key: "late", direction: "desc" as const },
  ];

  it("asks only when an unsorted column would replace a sort of several columns", () => {
    expect(replacesSeveralColumns(built, "name")).toBe(true);
    expect(replacesSeveralColumns(built, "late")).toBe(false);
    expect(replacesSeveralColumns([built[0]!], "name")).toBe(false);
    expect(replacesSeveralColumns([], "name")).toBe(false);
  });
});
