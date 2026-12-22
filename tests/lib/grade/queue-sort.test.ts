import { parseQueueSort, sortQueueRows } from "@/lib/grade/queue-sort";

type TestRow = { name: string; submittedAt: Date | null };

const rows: TestRow[] = [
  { name: "Grace", submittedAt: new Date("2026-11-24T12:00:00Z") },
  { name: "Ada", submittedAt: null },
  { name: "Katherine", submittedAt: new Date("2026-11-20T12:00:00Z") },
  { name: "Barbara", submittedAt: new Date("2026-11-28T12:00:00Z") },
];
const names = (sort: Parameters<typeof sortQueueRows>[1]) =>
  sortQueueRows(rows, sort, (row) => row.name).map((row) => row.name);

describe("the order of a grading queue's rows", () => {
  it("leaves the server's order alone by default", () => {
    expect(names("status")).toEqual(["Grace", "Ada", "Katherine", "Barbara"]);
  });

  it("puts the earliest hand-in first, and a row never handed in last", () => {
    expect(names("handed_in_oldest")).toEqual(["Katherine", "Grace", "Barbara", "Ada"]);
  });

  it("puts the latest hand-in first, and a row never handed in still last", () => {
    expect(names("handed_in_newest")).toEqual(["Barbara", "Grace", "Katherine", "Ada"]);
  });

  it("orders by the name the list shows", () => {
    expect(names("name")).toEqual(["Ada", "Barbara", "Grace", "Katherine"]);
  });

  it("returns a new array, so the rows it was given keep their order", () => {
    sortQueueRows(rows, "name", (row) => row.name);
    expect(rows.map((row) => row.name)).toEqual(["Grace", "Ada", "Katherine", "Barbara"]);
  });

  it("reads an unknown or missing sort as the default", () => {
    expect(parseQueueSort("name")).toBe("name");
    expect(parseQueueSort("sideways")).toBe("status");
    expect(parseQueueSort(null)).toBe("status");
  });
});
