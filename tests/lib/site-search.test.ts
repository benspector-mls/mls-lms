import {
  attendanceDayHref,
  attendanceHref,
  courseSettingsHref,
  fellowsHref,
  gradebookHref,
  gradingQueueHref,
  programGcfHref,
  programSettingsHref,
  staffHref,
  studentAssignmentHref,
  triageHref,
} from "@/lib/links";
import {
  assignmentRows,
  dayRows,
  fellowPageRows,
  fellowRows,
  instructorPageRows,
  scoreOf,
  searchRows,
  searchScope,
  wordsOf,
  type SearchScope,
  type SearchView,
} from "@/lib/site-search";

const PROGRAM = "77777777-7777-4777-8777-777777777777";
const OLD_PROGRAM = "88888888-8888-4888-8888-888888888888";
const INTRO = "11111111-1111-4111-8111-111111111111";
const WEB = "22222222-2222-4222-8222-222222222222";
const ASSIGNMENT = "33333333-3333-4333-8333-333333333333";
const DRAFT = "44444444-4444-4444-8444-444444444444";

/** The sidebar's lists, in the shape search reads: `PROGRAM_VIEWS` and `COURSE_VIEWS`. */
const PROGRAM_VIEWS: SearchView[] = [
  { title: "Attendance", segment: "attendance", href: (id) => attendanceHref(id) },
  { title: "Fellows", segment: "fellows", href: (id) => fellowsHref(id) },
  { title: "GCF", segment: "gcf", href: programGcfHref },
  { title: "Settings", segment: "settings", href: programSettingsHref },
];
const COURSE_VIEWS: SearchView[] = [
  { title: "Triage", segment: "triage", href: triageHref },
  { title: "Gradebook", segment: "gradebook", href: gradebookHref },
  { title: "Settings", segment: "settings", href: courseSettingsHref },
];

const ONE_PROGRAM: SearchScope = {
  programs: [
    { id: PROGRAM, name: "Software Engineering Fellowship", term: "Fall 2026", gcfRequired: false },
  ],
  courses: [
    { id: INTRO, name: "Intro to Programming", programId: PROGRAM, curriculumId: "c" },
    { id: WEB, name: "Web Development", programId: PROGRAM, curriculumId: null },
  ],
  labelPrograms: false,
  gcfOffered: false,
};

const labels = (groups: ReturnType<typeof searchRows>) =>
  groups.flatMap((group) => group.rows.map((row) => row.label));

describe("wordsOf", () => {
  it("ignores case, accents and apostrophes, and keeps a date's slash", () => {
    expect(wordsOf("José O'Brien", "11/12")).toEqual(["jose", "obrien", "11/12"]);
  });

  it("writes letters with a built-in mark plainly, and keeps the letters of every alphabet", () => {
    expect(wordsOf("Søren Łukasz Æsa")).toEqual(["soren", "lukasz", "aesa"]);
    expect(wordsOf("Иван Петров")).toEqual(["иван", "петров"]);
  });

  it("splits on everything else", () => {
    expect(wordsOf("Mod 4 - Interactive & Data-Driven")).toEqual([
      "mod",
      "4",
      "interactive",
      "data",
      "driven",
    ]);
  });
});

describe("scoreOf", () => {
  it("lets a word of letters match the start of a word", () => {
    expect(scoreOf(["tuesday"], ["tues"])).toBe(0);
  });

  it("holds a word made only of digits to the whole word", () => {
    // Otherwise `1` would find the 10th to the 19th, and every date written 11/x.
    expect(scoreOf(["nov", "12", "11/12"], ["1"])).toBeNull();
    expect(scoreOf(["nov", "1", "11/1"], ["1"])).toBe(1);
  });

  it("needs every query word to match", () => {
    expect(scoreOf(["intro", "triage"], ["intro", "grade"])).toBeNull();
  });
});

describe("attendance days", () => {
  const today = "2026-11-17"; // a Tuesday
  const days = [
    "2026-11-01",
    "2026-11-02",
    "2026-11-10",
    "2026-11-12",
    "2026-11-16",
    "2026-11-17",
    "2026-11-24",
  ];
  const rows = dayRows({ scope: ONE_PROGRAM, programId: PROGRAM, days, today });
  const find = (query: string) => searchRows(rows, query, 8)[0]?.rows.map((row) => row.key) ?? [];
  const key = (day: string) => `day:${PROGRAM}:${day}`;

  it("finds one day by month and number, and not the days whose number begins the same way", () => {
    expect(find("nov 12")).toEqual([key("2026-11-12")]);
    expect(find("nov 1")).toEqual([key("2026-11-01")]);
    expect(find("november 2")).toEqual([key("2026-11-02")]);
  });

  it("finds a day written as 11/12", () => {
    expect(find("11/12")).toEqual([key("2026-11-12")]);
  });

  it("finds today and yesterday by name", () => {
    expect(find("today")).toEqual([key("2026-11-17")]);
    expect(find("yesterday")).toEqual([key("2026-11-16")]);
  });

  it("lists a weekday's days nearest to today first", () => {
    expect(find("tues")).toEqual([key("2026-11-17"), key("2026-11-10"), key("2026-11-24")]);
  });

  it("opens today on the bare Attendance address and any other day on its own", () => {
    const href = (day: string) => rows.find((row) => row.key === key(day))?.href;
    expect(href("2026-11-17")).toBe(attendanceHref(PROGRAM));
    expect(href("2026-11-12")).toBe(attendanceDayHref(PROGRAM, "2026-11-12"));
  });
});

describe("an instructor's pages", () => {
  const rows = instructorPageRows({
    scope: ONE_PROGRAM,
    programViews: PROGRAM_VIEWS,
    courseViews: COURSE_VIEWS,
    isAdmin: false,
  });

  it("lists every course's Triage for `triage`", () => {
    const found = searchRows(rows, "triage", 8)[0];
    expect(found.rows.map((row) => [row.label, row.href])).toEqual([
      ["Intro to Programming → Triage", triageHref(INTRO)],
      ["Web Development → Triage", triageHref(WEB)],
    ]);
  });

  it("narrows to one course as its name is typed", () => {
    expect(labels(searchRows(rows, "intro tri", 8))).toEqual(["Intro to Programming → Triage"]);
  });

  it("lists the program's settings beside each course's for `settings`", () => {
    expect(labels(searchRows(rows, "settings", 8))).toEqual([
      "Program settings",
      "Intro to Programming → Settings",
      "Web Development → Settings",
    ]);
  });

  it("lists each tab of Attendance and Fellows as a page of its own", () => {
    const found = searchRows(rows, "attendance", 8)[0].rows;
    expect(found.map((row) => [row.label, row.href])).toEqual([
      ["Attendance → Today", attendanceHref(PROGRAM)],
      ["Attendance → The whole term", attendanceHref(PROGRAM, "term")],
      ["Attendance → Schedule", attendanceHref(PROGRAM, "schedule")],
    ]);
    expect(labels(searchRows(rows, "fellows perf", 8))).toEqual(["Fellows → Performance"]);
  });

  it("offers the admin screens to an admin only", () => {
    expect(searchRows(rows, "staff", 8)).toEqual([]);

    const adminRows = instructorPageRows({
      scope: ONE_PROGRAM,
      programViews: PROGRAM_VIEWS,
      courseViews: COURSE_VIEWS,
      isAdmin: true,
    });
    expect(searchRows(adminRows, "invitations", 8)[0].rows.map((row) => row.href)).toEqual([
      staffHref("invitations"),
    ]);
  });
});

describe("GCF in search", () => {
  const withGcf: SearchScope = {
    ...ONE_PROGRAM,
    programs: ONE_PROGRAM.programs.map((program) => ({ ...program, gcfRequired: true })),
    gcfOffered: true,
  };
  const offered = (scope: SearchScope) =>
    labels(
      searchRows(
        instructorPageRows({
          scope,
          programViews: PROGRAM_VIEWS,
          courseViews: COURSE_VIEWS,
          isAdmin: false,
        }),
        "gcf",
        8,
      ),
    );

  it("offers a program's GCF page only where the program asks for the GCF", () => {
    expect(offered(ONE_PROGRAM)).toEqual([]);
    expect(offered(withGcf)).toEqual(["GCF"]);
  });

  it("offers a fellow their own GCF only where one of their programs asks for it", () => {
    expect(labels(searchRows(fellowPageRows({ scope: ONE_PROGRAM }), "my gcf", 8))).toEqual([]);
    expect(labels(searchRows(fellowPageRows({ scope: withGcf }), "my gcf", 8))).toEqual(["My GCF"]);
  });
});

describe("a fellow's pages", () => {
  it("lists each course, and its lessons only where it has some", () => {
    const rows = fellowPageRows({ scope: ONE_PROGRAM });
    expect(labels(searchRows(rows, "lessons", 8))).toEqual(["Intro to Programming → Lessons"]);
  });
});

describe("assignments", () => {
  const units = [
    {
      name: "Mod 4",
      assignments: [
        { id: ASSIGNMENT, title: "Strings and Conditionals", distributedAt: new Date() },
        { id: DRAFT, title: "Loops", distributedAt: null },
      ],
    },
  ];
  const course = ONE_PROGRAM.courses[0];

  it("opens the grading queue for an instructor and marks a draft", () => {
    const rows = assignmentRows({ scope: ONE_PROGRAM, course, units, side: "instructor" });
    expect(rows.map((row) => [row.href, row.context])).toEqual([
      [gradingQueueHref(INTRO, ASSIGNMENT), "Intro to Programming · Mod 4"],
      [gradingQueueHref(INTRO, DRAFT), "Intro to Programming · Mod 4 · Draft"],
    ]);
  });

  it("opens the course page for a fellow", () => {
    const rows = assignmentRows({
      scope: ONE_PROGRAM,
      course,
      units: units.slice(0, 1),
      side: "student",
    });
    expect(rows[0].href).toBe(studentAssignmentHref(INTRO, ASSIGNMENT));
    expect(rows[0].context).toBe("Intro to Programming · Mod 4");
  });

  it("is found by its module", () => {
    const rows = assignmentRows({ scope: ONE_PROGRAM, course, units, side: "instructor" });
    expect(labels(searchRows(rows, "mod 4", 8))).toEqual(["Strings and Conditionals", "Loops"]);
  });
});

describe("fellows", () => {
  const rows = fellowRows({
    scope: ONE_PROGRAM,
    programId: PROGRAM,
    people: [
      {
        id: "a",
        displayName: "Maria Lopez",
        email: null,
        githubUsername: "mlopez-dev",
        testStudentNumber: null,
      },
      {
        id: "b",
        displayName: "Test Student 1",
        email: null,
        githubUsername: null,
        testStudentNumber: 1,
      },
    ],
  });

  it("finds a fellow by name or GitHub username, and leaves test students out", () => {
    expect(labels(searchRows(rows, "mar lo", 8))).toEqual(["Maria Lopez"]);
    expect(labels(searchRows(rows, "mlopez", 8))).toEqual(["Maria Lopez"]);
    expect(searchRows(rows, "test", 8)).toEqual([]);
  });
});

describe("searchRows", () => {
  it("matches nothing for an empty query", () => {
    const rows = fellowPageRows({ scope: ONE_PROGRAM });
    expect(searchRows(rows, "   ", 8)).toEqual([]);
  });

  it("cuts a group at the limit and says how many more matched", () => {
    const rows = instructorPageRows({
      scope: ONE_PROGRAM,
      programViews: PROGRAM_VIEWS,
      courseViews: COURSE_VIEWS,
      isAdmin: false,
    });
    const [pages] = searchRows(rows, "settings", 2);
    expect(pages.rows).toHaveLength(2);
    expect(pages.more).toBe(1);
  });
});

describe("searchScope", () => {
  const programs = [
    {
      id: PROGRAM,
      name: "SEF",
      term: "Fall 2026",
      archivedAt: null,
      instructs: true,
      enrolledAs: null,
      gcfRequired: false,
    },
    {
      id: OLD_PROGRAM,
      name: "SEF",
      term: "Fall 2025",
      archivedAt: null,
      instructs: true,
      enrolledAs: null,
      gcfRequired: false,
    },
    {
      id: "archived",
      name: "SEF",
      term: "Fall 2024",
      archivedAt: new Date(),
      instructs: true,
      enrolledAs: null,
      gcfRequired: false,
    },
  ];
  const courses = [
    {
      id: INTRO,
      name: "Intro",
      curriculumId: null,
      publishedAt: new Date(),
      teaches: true,
      enrolledAs: null,
      program: { id: PROGRAM },
    },
    {
      id: WEB,
      name: "Intro",
      curriculumId: null,
      publishedAt: new Date(),
      teaches: true,
      enrolledAs: null,
      program: { id: OLD_PROGRAM },
    },
  ];

  it("searches only the program the address names", () => {
    const scope = searchScope({ role: "instructor", programs, courses, addressProgramId: PROGRAM });
    expect(scope.programs.map((program) => program.id)).toEqual([PROGRAM]);
    expect(scope.courses.map((course) => course.id)).toEqual([INTRO]);
    expect(scope.labelPrograms).toBe(false);
  });

  it("searches every running program when the address names none, and names each", () => {
    const scope = searchScope({ role: "instructor", programs, courses, addressProgramId: null });
    expect(scope.programs.map((program) => program.id)).toEqual([PROGRAM, OLD_PROGRAM]);
    expect(scope.labelPrograms).toBe(true);
  });

  it("offers a fellow their GCF through any program that asks for it, archived or left", () => {
    const scope = searchScope({
      role: "student",
      programs: [
        { ...programs[0], instructs: false, enrolledAs: "ACTIVE" },
        { ...programs[1], instructs: false, enrolledAs: "REMOVED", gcfRequired: true },
      ],
      courses: [],
      addressProgramId: null,
    });
    expect(scope.gcfOffered).toBe(true);
  });

  it("gives a fellow only the published courses of a program they are active in", () => {
    const scope = searchScope({
      role: "student",
      programs: [
        { ...programs[0], instructs: false, enrolledAs: "ACTIVE" },
        { ...programs[1], instructs: false, enrolledAs: "REMOVED" },
      ],
      courses: [
        { ...courses[0], teaches: false, enrolledAs: "ACTIVE" },
        {
          ...courses[0],
          id: "unpublished",
          publishedAt: null,
          teaches: false,
          enrolledAs: "ACTIVE",
        },
        { ...courses[1], teaches: false, enrolledAs: "REMOVED" },
      ],
      addressProgramId: null,
    });
    expect(scope.programs.map((program) => program.id)).toEqual([PROGRAM]);
    expect(scope.courses.map((course) => course.id)).toEqual([INTRO]);
  });
});
