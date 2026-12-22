import {
  daysWaiting,
  groupByAssignment,
  lateCount,
  nameSubtext,
  oldestWaitingSince,
  parseTriageSort,
  rowNames,
  sortGroups,
  triageStudentName,
  waitingSince,
  type GroupableRow,
  type TimedRow,
} from "@/lib/grade/triage-groups";

const COURSE = "course-1";

function row(
  id: string,
  assignmentId: string,
  title: string,
  student: Partial<GroupableRow["student"]> = {},
  dueAt: Date | null = null,
): GroupableRow {
  return {
    id,
    assignment: { id: assignmentId, courseId: COURSE, title, dueAt },
    student: { displayName: `Student ${id}`, email: `${id}@example.com`, ...student },
  };
}

/** One row handed in by a team, with the member holding it first, as the payload builds it. */
function teamRow(id: string, assignmentId: string, title: string, members: string[]): GroupableRow {
  return {
    ...row(id, assignmentId, title, { displayName: members[0] }),
    team: {
      members: members.map((name) => ({ displayName: name, email: `${name}@example.com` })),
    },
  };
}

describe("who a row is waiting on", () => {
  it("is the student, for work they did alone", () => {
    expect(rowNames(row("1", "a1", "Recursion", { displayName: "Ada" }))).toEqual(["Ada"]);
  });

  it("is every member, for work a team handed in", () => {
    // The whole point. Naming only the member holding the row answers "is Liz in the pile?"
    // wrongly for everybody else on the team — and which member holds it is an accident of who
    // pressed Accept first.
    expect(rowNames(teamRow("1", "a1", "Project", ["Ben Spector", "Liz Treacy"]))).toEqual([
      "Ben Spector",
      "Liz Treacy",
    ]);
  });

  it("falls back the same way for a member with no display name", () => {
    expect(
      rowNames({
        ...row("1", "a1", "Project"),
        team: { members: [{ displayName: null, email: "liz@example.com" }] },
      }),
    ).toEqual(["liz@example.com"]);
  });

  it("treats a null team as work done alone", () => {
    expect(
      rowNames({ ...row("1", "a1", "Recursion", { displayName: "Ada" }), team: null }),
    ).toEqual(["Ada"]);
  });
});

describe("grouping the pile by assignment", () => {
  it("names every member of a team under the assignment's title", () => {
    const groups = groupByAssignment([
      teamRow("1", "a1", "Project", ["Ben Spector", "Liz Treacy"]),
    ]);

    expect(groups[0]!.studentNames).toEqual(["Ben Spector", "Liz Treacy"]);
    // One row, two people: the count of work and the count of names are different questions.
    expect(groups[0]!.rows).toHaveLength(1);
  });

  it("gathers the members of several teams on one assignment", () => {
    const groups = groupByAssignment([
      teamRow("1", "a1", "Project", ["Ada", "Grace"]),
      teamRow("2", "a1", "Project", ["Katherine", "Dorothy"]),
    ]);

    expect(groups[0]!.studentNames).toEqual(["Ada", "Grace", "Katherine", "Dorothy"]);
    expect(nameSubtext(groups[0]!.studentNames)).toBe("Ada, Grace, Katherine and 1 more");
  });

  it("does not name somebody twice", () => {
    // A set is a partition, so two rows for one assignment cannot share a member — but a subtext
    // naming the same person twice would read as two people with the same name.
    const groups = groupByAssignment([
      teamRow("1", "a1", "Project", ["Ada", "Grace"]),
      teamRow("2", "a1", "Project", ["Ada", "Katherine"]),
    ]);

    expect(groups[0]!.studentNames).toEqual(["Ada", "Grace", "Katherine"]);
  });

  it("puts every row of one assignment in one group", () => {
    const groups = groupByAssignment([
      row("1", "a1", "Recursion"),
      row("2", "a1", "Recursion"),
      row("3", "a2", "Loops"),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.assignmentId === "a1")?.rows).toHaveLength(2);
    expect(groups.find((g) => g.assignmentId === "a2")?.rows).toHaveLength(1);
  });

  /*
    The property the screen's heading rests on. "N submissions left to grade" counts rows, and the
    groups beneath it are a way of drawing those same rows — so the two can only agree if nothing
    is lost or duplicated in the grouping.
  */
  it("keeps every row, so the groups and the heading count the same work", () => {
    const rows = [
      row("1", "a1", "Recursion"),
      row("2", "a2", "Loops"),
      row("3", "a1", "Recursion"),
      row("4", "a3", "Arrays"),
    ];

    const total = groupByAssignment(rows).reduce((sum, group) => sum + group.rows.length, 0);
    expect(total).toBe(rows.length);
  });

  it("orders the earliest due date first, because that work has waited longest", () => {
    const groups = groupByAssignment([
      row("1", "a1", "Recursion", {}, new Date("2026-10-10T23:59:00Z")),
      row("2", "a2", "Loops", {}, new Date("2026-10-03T23:59:00Z")),
      row("3", "a2", "Loops", {}, new Date("2026-10-03T23:59:00Z")),
      row("4", "a3", "Arrays", {}, new Date("2026-10-17T23:59:00Z")),
    ]);

    expect(groups.map((g) => g.title)).toEqual(["Loops", "Recursion", "Arrays"]);
  });

  // An assignment with no deadline cannot be more urgent than one that has a deadline.
  it("puts work with no due date last", () => {
    const groups = groupByAssignment([
      row("1", "a1", "Undated"),
      row("2", "a2", "Dated", {}, new Date("2026-12-01T23:59:00Z")),
    ]);

    expect(groups.map((g) => g.title)).toEqual(["Dated", "Undated"]);
  });

  // Without a tie-break the order would come from whatever the payload happened to hold, which
  // can differ between two renders of one screen.
  it("breaks a tie on title, so the order is total", () => {
    const due = new Date("2026-10-10T23:59:00Z");
    const groups = groupByAssignment([
      row("1", "a2", "Zebras", {}, due),
      row("2", "a1", "Arrays", {}, due),
      row("3", "a4", "Yaks"),
      row("4", "a3", "Badgers"),
    ]);
    expect(groups.map((g) => g.title)).toEqual(["Arrays", "Zebras", "Badgers", "Yaks"]);
  });

  it("carries the due date, so the screen can show it and split on it", () => {
    const due = new Date("2026-10-10T23:59:00Z");
    expect(groupByAssignment([row("1", "a1", "Recursion", {}, due)])[0]!.dueAt).toEqual(due);
  });

  it("collects the students who are waiting, in row order", () => {
    const groups = groupByAssignment([
      row("1", "a1", "Recursion", { displayName: "Ada" }),
      row("2", "a1", "Recursion", { displayName: "Grace" }),
    ]);

    expect(groups[0]!.studentNames).toEqual(["Ada", "Grace"]);
  });

  it("names a student by email when they have no display name", () => {
    const groups = groupByAssignment([
      row("1", "a1", "Recursion", { displayName: null, email: "ada@example.com" }),
    ]);

    expect(groups[0]!.studentNames).toEqual(["ada@example.com"]);
  });

  it("falls back to a placeholder rather than an empty name", () => {
    expect(triageStudentName({ displayName: null, email: null })).toBe("Unknown student");
  });

  it("carries the course, so a row can link into the queue", () => {
    const groups = groupByAssignment([row("1", "a1", "Recursion")]);
    expect(groups[0]!.courseId).toBe(COURSE);
  });

  it("has nothing to group when the bucket is empty", () => {
    expect(groupByAssignment([])).toEqual([]);
  });
});

describe("the names under an assignment's title", () => {
  it("lists them plainly when they fit", () => {
    expect(nameSubtext(["Ada", "Grace"])).toBe("Ada, Grace");
  });

  it("shows exactly three without a remainder", () => {
    expect(nameSubtext(["Ada", "Grace", "Katherine"])).toBe("Ada, Grace, Katherine");
  });

  /*
    A count rather than a bare ellipsis. "and 9 more" says how much is behind it, which is the
    thing a reader deciding what to pick up actually needs; "…" says only that there is some.
  */
  it("counts the rest rather than trailing off", () => {
    const names = ["Ada", "Grace", "Katherine", "Dorothy", "Mary"];
    expect(nameSubtext(names)).toBe("Ada, Grace, Katherine and 2 more");
  });

  it("says nothing when there is nobody", () => {
    expect(nameSubtext([])).toBe("");
  });
});

/** A row with the columns the counts and the sorts read. Handed in when `submittedAt` says. */
function timedRow(
  id: string,
  assignmentId: string,
  title: string,
  dueAt: Date | null,
  submittedAt: string | null,
  rest: Partial<TimedRow> = {},
): TimedRow {
  return {
    ...row(id, assignmentId, title, {}, dueAt),
    status: "SUBMITTED",
    submittedAt: submittedAt === null ? null : new Date(submittedAt),
    lastActivityAt: submittedAt === null ? null : new Date(submittedAt),
    extendedDueAt: null,
    ...rest,
  };
}

const DUE = new Date("2026-11-24T23:59:00Z");

describe("how many of an assignment's waiting submissions are late", () => {
  it("counts the rows handed in after the deadline", () => {
    const rows = [
      timedRow("1", "a1", "Loops", DUE, "2026-11-24T20:00:00Z"),
      timedRow("2", "a1", "Loops", DUE, "2026-11-26T20:00:00Z"),
      timedRow("3", "a1", "Loops", DUE, "2026-11-30T20:00:00Z"),
    ];
    expect(lateCount(rows)).toBe(2);
  });

  it("does not count a fellow who met an agreed extension", () => {
    const rows = [
      timedRow("1", "a1", "Loops", DUE, "2026-11-26T20:00:00Z", {
        extendedDueAt: new Date("2026-11-27T23:59:00Z"),
      }),
    ];
    expect(lateCount(rows)).toBe(0);
  });

  it("counts nothing late on an assignment with no due date", () => {
    expect(lateCount([timedRow("1", "a1", "Loops", null, "2026-11-26T20:00:00Z")])).toBe(0);
  });
});

describe("how long work has waited", () => {
  it("measures a first submission from when it was handed in", () => {
    const first = timedRow("1", "a1", "Loops", DUE, "2026-11-20T12:00:00Z", {
      lastActivityAt: new Date("2026-11-22T12:00:00Z"),
    });
    expect(waitingSince(first)).toEqual(new Date("2026-11-20T12:00:00Z"));
  });

  // `submittedAt` never moves after the first hand-in, so it predates the first grade.
  it("measures a resubmission from when it was handed in again", () => {
    const again = timedRow("1", "a1", "Loops", DUE, "2026-11-20T12:00:00Z", {
      status: "RESUBMITTED",
      lastActivityAt: new Date("2026-12-10T12:00:00Z"),
    });
    expect(waitingSince(again)).toEqual(new Date("2026-12-10T12:00:00Z"));
  });

  // A graded row returns to triage when the fellow pushes and a new report is drafted.
  it("measures graded work that came back from when it last moved", () => {
    const pushedAgain = timedRow("1", "a1", "Loops", DUE, "2026-11-01T12:00:00Z", {
      status: "GRADED",
      lastActivityAt: new Date("2026-12-14T12:00:00Z"),
    });
    expect(waitingSince(pushedAgain)).toEqual(new Date("2026-12-14T12:00:00Z"));
  });

  it("finds the row that has waited longest", () => {
    const rows = [
      timedRow("1", "a1", "Loops", DUE, "2026-11-25T12:00:00Z"),
      timedRow("2", "a1", "Loops", DUE, "2026-11-21T12:00:00Z"),
      timedRow("3", "a1", "Loops", DUE, null),
    ];
    expect(oldestWaitingSince(rows)).toEqual(new Date("2026-11-21T12:00:00Z"));
  });

  it("has no oldest row when no time was recorded", () => {
    expect(oldestWaitingSince([timedRow("1", "a1", "Loops", DUE, null)])).toBeNull();
  });

  it("counts whole days, and never fewer than zero", () => {
    const now = new Date("2026-12-16T12:00:00Z");
    expect(daysWaiting(new Date("2026-12-13T13:00:00Z"), now)).toBe(2);
    expect(daysWaiting(new Date("2026-12-16T09:00:00Z"), now)).toBe(0);
    expect(daysWaiting(new Date("2026-12-17T09:00:00Z"), now)).toBe(0);
  });
});

describe("the order of the assignments", () => {
  const early = new Date("2026-11-20T23:59:00Z");
  const middle = new Date("2026-11-24T23:59:00Z");
  const recent = new Date("2026-12-08T23:59:00Z");

  /*
    Early: one submission, on time, handed in Nov 20.
    Middle: three submissions, two late, the oldest handed in Nov 23.
    Recent: two submissions, one late, the oldest handed in Nov 10 (before the others' deadlines).
    Undated: one submission with no hand-in time.
  */
  const groups = groupByAssignment([
    timedRow("1", "early", "Early", early, "2026-11-20T12:00:00Z"),
    timedRow("2", "middle", "Middle", middle, "2026-11-23T12:00:00Z"),
    timedRow("3", "middle", "Middle", middle, "2026-11-26T12:00:00Z"),
    timedRow("4", "middle", "Middle", middle, "2026-11-27T12:00:00Z"),
    timedRow("5", "recent", "Recent", recent, "2026-11-10T12:00:00Z"),
    timedRow("6", "recent", "Recent", recent, "2026-12-09T12:00:00Z"),
    timedRow("7", "undated", "Undated", null, null),
  ]);
  const titles = (sort: Parameters<typeof sortGroups>[1]) =>
    sortGroups(groups, sort).map((group) => group.title);

  it("keeps the earliest due date first by default", () => {
    expect(titles("due_oldest")).toEqual(["Early", "Middle", "Recent", "Undated"]);
  });

  it("puts the latest due date first, with undated work still last", () => {
    expect(titles("due_newest")).toEqual(["Recent", "Middle", "Early", "Undated"]);
  });

  it("puts the most submissions first, and keeps due date order between equals", () => {
    expect(titles("most_submissions")).toEqual(["Middle", "Recent", "Early", "Undated"]);
  });

  it("puts the most late submissions first, and keeps due date order between equals", () => {
    expect(titles("most_late")).toEqual(["Middle", "Recent", "Early", "Undated"]);
  });

  it("puts the longest-waiting submission first, and work with no hand-in time last", () => {
    expect(titles("longest_waiting")).toEqual(["Recent", "Early", "Middle", "Undated"]);
  });

  it("leaves the groups it was given in their own order", () => {
    sortGroups(groups, "due_newest");
    expect(groups.map((group) => group.title)).toEqual(["Early", "Middle", "Recent", "Undated"]);
  });

  it("reads an unknown or missing sort as the default", () => {
    expect(parseTriageSort("most_late")).toBe("most_late");
    expect(parseTriageSort("sideways")).toBe("due_oldest");
    expect(parseTriageSort(null)).toBe("due_oldest");
  });
});
