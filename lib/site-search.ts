/**
 * Search across the application: type a few letters of a page, an assignment, a fellow, a day or a
 * lesson, and open it.
 *
 * **It finds things by name and opens them; it does not search inside them.** Every row is a name
 * and an address, built from lists the browser already reads for the sidebar and the course
 * screens, and matching happens in the browser as each letter is typed. Searching the text of the
 * lessons is the lessons' own search box, `lessons.search`.
 *
 * Everything here is plain data in and plain data out, so the rules can be tested without a
 * browser. `components/site-search.tsx` fetches the lists and draws the rows.
 */

import {
  ATTENDANCE_TAB_LABEL,
  ATTENDANCE_TABS,
  FELLOWS_TAB_LABEL,
  FELLOWS_TABS,
  STAFF_TAB_LABEL,
  STAFF_TABS,
  adminLessonsHref,
  attendanceDayHref,
  attendanceHref,
  coachingFormsHref,
  competenciesHref,
  courseLessonsHref,
  fellowsHref,
  gcfHref,
  gradingQueueHref,
  instructorLessonsHref,
  myAttendanceHref,
  myGoalsHref,
  programStudentHref,
  programsHref,
  rubricsHref,
  staffHref,
  studentAssignmentHref,
} from "@/lib/links";
import { displayNameOf } from "@/lib/people";
import { addSchoolDays, dateColumnFor, formatSchoolDay, type SchoolDay } from "@/lib/school-time";

// ---------------------------------------------------------------------------------------------
// Rows, and the rule that matches them
// ---------------------------------------------------------------------------------------------

export type SearchGroup = "pages" | "assignments" | "fellows" | "attendance" | "lessons";

/** The order the groups are drawn in, and the heading over each. */
export const SEARCH_GROUPS: { group: SearchGroup; label: string }[] = [
  { group: "pages", label: "Pages" },
  { group: "assignments", label: "Assignments" },
  { group: "fellows", label: "Fellows" },
  { group: "attendance", label: "Attendance" },
  { group: "lessons", label: "Lessons" },
];

/** One thing search can open. */
export type SearchRow = {
  /** Unique across every row, for React and for the combobox. */
  key: string;
  group: SearchGroup;
  /** What the row is called, such as "Intro to Programming → Triage". */
  label: string;
  /** Where the row belongs, drawn quietly beside the label, or null when the label says enough. */
  context: string | null;
  href: string;
  /** The words a query is matched against, from `wordsOf`. */
  words: string[];
};

/**
 * Letters that carry their mark as part of the letter rather than as an accent that can be removed,
 * written as the letters somebody without that keyboard types instead.
 */
const FOLDED: Record<string, string> = {
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  æ: "ae",
  œ: "oe",
  ß: "ss",
  ı: "i",
};

/**
 * The words in some text, lowercased, with accents and apostrophes removed and everything that is
 * not a letter, a digit or `/` treated as a space.
 *
 * Accents and apostrophes go so that `jose` finds José and `obrien` finds O'Brien, and the letters
 * in `FOLDED` are written plainly so that `soren` finds Søren. A letter is a letter of any
 * alphabet, so a name written in Cyrillic or Chinese is found by what it is written in. `/` stays
 * so that `11/12` is one word, which is how a date is typed.
 */
export function wordsOf(...texts: (string | null | undefined)[]): string[] {
  return texts
    .filter((text): text is string => Boolean(text))
    .join(" ")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/['’]/g, "")
    .replace(/[øłđðþæœßı]/g, (letter) => FOLDED[letter])
    .split(/[^\p{L}\p{N}/]+/u)
    .filter(Boolean);
}

/**
 * Whether a row matches a query, and how well: null for no match, otherwise the number of query
 * words that equal one of the row's words exactly.
 *
 * **Every query word has to match one of the row's words.** A word made only of digits must equal
 * a whole word; any other word may match the start of one. Digits are held to the whole word
 * because a day number is a word of every date: if `1` matched the start of a word, `nov 1` would
 * also find November 10 to 19, and `11/2` would be found by `1` as well. Letters match the start,
 * so `tues` finds Tuesday and `intro tri` finds a course's Triage.
 *
 * The score is used to put the rows that match most exactly first, so `nov 2` lists November 2
 * above anything that only begins with what was typed.
 */
export function scoreOf(rowWords: string[], queryWords: string[]): number | null {
  let exact = 0;

  for (const queryWord of queryWords) {
    const digitsOnly = /^\d+$/.test(queryWord);
    const found = rowWords.some((rowWord) =>
      digitsOnly ? rowWord === queryWord : rowWord.startsWith(queryWord),
    );
    if (!found) return null;
    if (rowWords.includes(queryWord)) exact += 1;
  }

  return exact;
}

/** One group of matching rows: at most `limit` of them, and how many more matched. */
export type SearchResultGroup = {
  group: SearchGroup;
  label: string;
  rows: SearchRow[];
  more: number;
};

/**
 * The rows matching a query, in groups, each group at most `limit` rows long.
 *
 * Within a group the most exactly matched rows come first, and rows that match equally keep the
 * order they were built in, which each builder below chooses. An empty query matches nothing,
 * because a list of everything is not an answer to anything.
 */
export function searchRows(rows: SearchRow[], query: string, limit: number): SearchResultGroup[] {
  const queryWords = wordsOf(query);
  if (queryWords.length === 0) return [];

  const hits = new Map<SearchGroup, { row: SearchRow; score: number; index: number }[]>();
  rows.forEach((row, index) => {
    const score = scoreOf(row.words, queryWords);
    if (score === null) return;
    const list = hits.get(row.group) ?? [];
    list.push({ row, score, index });
    hits.set(row.group, list);
  });

  const groups: SearchResultGroup[] = [];
  for (const { group, label } of SEARCH_GROUPS) {
    const list = hits.get(group);
    if (!list) continue;
    list.sort((a, b) => b.score - a.score || a.index - b.index);
    groups.push({
      group,
      label,
      rows: list.slice(0, limit).map((hit) => hit.row),
      more: Math.max(0, list.length - limit),
    });
  }
  return groups;
}

// ---------------------------------------------------------------------------------------------
// What is searched: the program in the address, or every running program
// ---------------------------------------------------------------------------------------------

/** A program search covers. */
export type ScopeProgram = {
  id: string;
  name: string;
  term: string;
  /** Whether the program asks for the GCF, without which its GCF pages are not offered. */
  gcfRequired: boolean;
};

/** A course search covers, with the program it belongs to. */
export type ScopeCourse = {
  id: string;
  name: string;
  programId: string;
  /** Null when the course shows no lessons, which is whether its lessons are searched. */
  curriculumId: string | null;
};

export type SearchScope = {
  programs: ScopeProgram[];
  courses: ScopeCourse[];
  /**
   * Whether more than one program is searched. When so, every row that belongs to a program names
   * it, because every term runs the same courses under the same names.
   */
  labelPrograms: boolean;
  /**
   * Whether a fellow is offered their own GCF results: any program they have been enrolled in asks
   * for the GCF, archived or left ones included. The sidebar's link and `gcf.mine` read the same
   * rule, so search never offers a page the sidebar hides, or the reverse.
   */
  gcfOffered: boolean;
};

/**
 * Which programs and courses search covers.
 *
 * **For an instructor, the program the address names, as the sidebar shows it.** An address that
 * names none — Rubrics, All programs, the admin screens — searches every program they instruct
 * that is not archived. An admin instructs every program, so for them that is every running one.
 *
 * **For a fellow, every running program they are an active member of**, and the published
 * courses in it. A fellow has no program switcher, and is in one running program at a time.
 */
export function searchScope({
  role,
  programs,
  courses,
  addressProgramId,
}: {
  role: "instructor" | "student";
  programs: {
    id: string;
    name: string;
    term: string;
    archivedAt: Date | null;
    instructs: boolean;
    enrolledAs: string | null;
    gcfRequired: boolean;
  }[];
  courses: {
    id: string;
    name: string;
    curriculumId: string | null;
    publishedAt: Date | null;
    teaches: boolean;
    enrolledAs: string | null;
    program: { id: string };
  }[];
  /** The program the address names, directly or through its course, or null. */
  addressProgramId: string | null;
}): SearchScope {
  let scoped: typeof programs;
  let coursesIn: typeof courses;

  if (role === "instructor") {
    const instructed = programs.filter((program) => program.instructs);
    const named = instructed.find((program) => program.id === addressProgramId);
    scoped = named ? [named] : instructed.filter((program) => program.archivedAt === null);
    const ids = new Set(scoped.map((program) => program.id));
    coursesIn = courses.filter((course) => course.teaches && ids.has(course.program.id));
  } else {
    scoped = programs.filter(
      (program) => program.enrolledAs === "ACTIVE" && program.archivedAt === null,
    );
    const ids = new Set(scoped.map((program) => program.id));
    coursesIn = courses.filter(
      (course) =>
        course.enrolledAs === "ACTIVE" && course.publishedAt !== null && ids.has(course.program.id),
    );
  }

  return {
    programs: scoped.map(({ id, name, term, gcfRequired }) => ({ id, name, term, gcfRequired })),
    courses: coursesIn.map((course) => ({
      id: course.id,
      name: course.name,
      programId: course.program.id,
      curriculumId: course.curriculumId,
    })),
    labelPrograms: scoped.length > 1,
    gcfOffered:
      role === "student" &&
      programs.some((program) => program.enrolledAs !== null && program.gcfRequired),
  };
}

/** How a row names its program when more than one is searched, or null when only one is. */
function programContext(scope: SearchScope, programId: string): string | null {
  if (!scope.labelPrograms) return null;
  const program = scope.programs.find((candidate) => candidate.id === programId);
  return program ? `${program.name}, ${program.term}` : null;
}

/** Context parts joined by a dot, leaving out the missing ones, or null when none are left. */
function joinContext(...parts: (string | null)[]): string | null {
  const present = parts.filter((part): part is string => Boolean(part));
  return present.length > 0 ? present.join(" · ") : null;
}

/** A row, with its words taken from its label and its context. */
function row(
  key: string,
  group: SearchGroup,
  label: string,
  context: string | null,
  href: string,
  extraWords: (string | null | undefined)[] = [],
): SearchRow {
  return { key, group, label, context, href, words: wordsOf(label, context, ...extraWords) };
}

// ---------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------

/** One of the sidebar's views of a program or a course: `PROGRAM_VIEWS` and `COURSE_VIEWS`. */
export type SearchView = { title: string; segment: string; href: (id: string) => string };

/**
 * The tabs of a program view, for the two that have them. Each tab is an address, so search lists
 * one row per tab rather than one for the view.
 */
const PROGRAM_VIEW_TABS: Record<string, { label: string; href: (programId: string) => string }[]> =
  {
    attendance: ATTENDANCE_TABS.map((tab) => ({
      label: ATTENDANCE_TAB_LABEL[tab],
      href: (programId: string) => attendanceHref(programId, tab),
    })),
    fellows: FELLOWS_TABS.map((tab) => ({
      label: FELLOWS_TAB_LABEL[tab],
      href: (programId: string) => fellowsHref(programId, tab),
    })),
  };

/**
 * The pages an instructor can open: every view of each program and of each of its courses, as the
 * sidebar lists them, and the screens outside any program.
 *
 * **Built from the sidebar's own lists**, so a view added to the sidebar is found by search without
 * a second edit. A course view is "Intro to Programming → Triage", so `triage` lists every course's
 * Triage and `intro` lists every view of that course. A program's settings are "Program settings",
 * so `settings` lists them beside each course's.
 */
export function instructorPageRows({
  scope,
  programViews,
  courseViews,
  isAdmin,
}: {
  scope: SearchScope;
  programViews: readonly SearchView[];
  courseViews: readonly SearchView[];
  isAdmin: boolean;
}): SearchRow[] {
  const rows: SearchRow[] = [];

  for (const program of scope.programs) {
    const context = programContext(scope, program.id);

    for (const view of programViews) {
      if (view.segment === "gcf" && !program.gcfRequired) continue;
      const tabs = PROGRAM_VIEW_TABS[view.segment];
      if (tabs) {
        for (const tab of tabs) {
          rows.push(
            row(
              `page:${program.id}:${view.segment}:${tab.label}`,
              "pages",
              `${view.title} → ${tab.label}`,
              context,
              tab.href(program.id),
            ),
          );
        }
      } else {
        const label = view.segment === "settings" ? "Program settings" : view.title;
        rows.push(
          row(`page:${program.id}:${view.segment}`, "pages", label, context, view.href(program.id)),
        );
      }
    }

    for (const course of scope.courses.filter((candidate) => candidate.programId === program.id)) {
      for (const view of courseViews) {
        rows.push(
          row(
            `page:${course.id}:${view.segment}`,
            "pages",
            `${course.name} → ${view.title}`,
            context,
            view.href(course.id),
          ),
        );
      }
    }
  }

  rows.push(row("page:programs", "pages", "All programs", null, programsHref()));
  rows.push(row("page:rubrics", "pages", "Rubrics", null, rubricsHref()));

  if (isAdmin) {
    for (const tab of STAFF_TABS) {
      rows.push(
        row(
          `page:staff:${tab}`,
          "pages",
          `Staff → ${STAFF_TAB_LABEL[tab]}`,
          "Admin",
          staffHref(tab),
        ),
      );
    }
    rows.push(row("page:competencies", "pages", "Competencies", "Admin", competenciesHref()));
    rows.push(row("page:coaching-forms", "pages", "Coaching forms", "Admin", coachingFormsHref()));
    rows.push(row("page:curricula", "pages", "Lessons", "Admin", adminLessonsHref()));
  }

  return rows;
}

/**
 * The pages a fellow can open, as their sidebar lists them: the dashboard, their GCF results when
 * one of their programs asks for the GCF, each program's attendance and goals, and each course
 * with its lessons.
 */
export function fellowPageRows({ scope }: { scope: SearchScope }): SearchRow[] {
  const rows: SearchRow[] = [row("page:dashboard", "pages", "Dashboard", null, "/dashboard")];
  if (scope.gcfOffered) {
    rows.push(row("page:gcf", "pages", "My GCF", null, gcfHref()));
  }

  for (const program of scope.programs) {
    const context = programContext(scope, program.id);
    rows.push(
      row(
        `page:${program.id}:attendance`,
        "pages",
        "Attendance",
        context,
        myAttendanceHref(program.id),
      ),
    );
    rows.push(row(`page:${program.id}:goals`, "pages", "Goals", context, myGoalsHref(program.id)));
  }

  for (const course of scope.courses) {
    const context = programContext(scope, course.programId);
    rows.push(row(`page:${course.id}`, "pages", course.name, context, `/courses/${course.id}`));
    if (course.curriculumId) {
      rows.push(
        row(
          `page:${course.id}:lessons`,
          "pages",
          `${course.name} → Lessons`,
          context,
          courseLessonsHref(course.id),
        ),
      );
    }
  }

  return rows;
}

// ---------------------------------------------------------------------------------------------
// Assignments, fellows, days and lessons
// ---------------------------------------------------------------------------------------------

/**
 * One course's assignments, from `courseUnits.listForCourse`, in the order the course lists them.
 *
 * An instructor's row opens the assignment's grading queue and a fellow's opens the assignment on
 * their course page. A fellow never receives an assignment that has not been handed out —
 * `listForCourse` leaves those out for a fellow — and an instructor's row says Draft for one.
 *
 * Found by the module's and the course's names as well as the title, so `mod 4` lists a module's
 * work.
 */
export function assignmentRows({
  scope,
  course,
  units,
  side,
}: {
  scope: SearchScope;
  course: ScopeCourse;
  units: {
    name: string;
    assignments: { id: string; title: string; distributedAt: Date | null }[];
  }[];
  side: "instructor" | "student";
}): SearchRow[] {
  return units.flatMap((unit) =>
    unit.assignments.map((assignment) =>
      row(
        `assignment:${assignment.id}`,
        "assignments",
        assignment.title,
        joinContext(
          course.name,
          unit.name,
          side === "instructor" && assignment.distributedAt === null ? "Draft" : null,
          programContext(scope, course.programId),
        ),
        side === "instructor"
          ? gradingQueueHref(course.id, assignment.id)
          : studentAssignmentHref(course.id, assignment.id),
      ),
    ),
  );
}

/**
 * One program's active fellows, from `enrollments.listForProgram`, opening each one's record.
 *
 * Found by their GitHub username as well as their name. Test students are left out: they exist so
 * that an instructor can see a course as a fellow does, and are not anybody to look up.
 */
export function fellowRows({
  scope,
  programId,
  people,
}: {
  scope: SearchScope;
  programId: string;
  people: {
    id: string;
    displayName: string | null;
    email: string | null;
    githubUsername: string | null;
    testStudentNumber: number | null;
  }[];
}): SearchRow[] {
  return people
    .filter((person) => person.testStudentNumber === null)
    .map((person) =>
      row(
        `fellow:${programId}:${person.id}`,
        "fellows",
        displayNameOf(person, "Unnamed fellow"),
        programContext(scope, programId),
        programStudentHref(programId, person.id),
        [person.githubUsername],
      ),
    );
}

/**
 * The words a school day can be found by: its weekday, its month written short and long, its day
 * number, the day written `11/12`, its year, and "today", "yesterday" or "tomorrow" when it is one
 * of them.
 *
 * Built here rather than from `formatSchoolDay`'s text, because that text has no month number and
 * no year, and it is read as a UTC date for the reason `lib/school-time.ts` gives.
 */
export function dayWords(day: SchoolDay, today: SchoolDay): string[] {
  const at = dateColumnFor(day);
  const part = (options: Intl.DateTimeFormatOptions) =>
    at.toLocaleDateString("en-US", { timeZone: "UTC", ...options });

  const relative =
    day === today
      ? "today"
      : day === addSchoolDays(today, -1)
        ? "yesterday"
        : day === addSchoolDays(today, 1)
          ? "tomorrow"
          : null;

  return wordsOf(
    part({ weekday: "long" }),
    part({ month: "short" }),
    part({ month: "long" }),
    String(at.getUTCDate()),
    `${at.getUTCMonth() + 1}/${at.getUTCDate()}`,
    String(at.getUTCFullYear()),
    relative,
  );
}

/**
 * One program's attendance days, from `attendance.days`, opening each day's screen.
 *
 * Nearest to today first, so `tues` lists this week's Tuesday before the term's others. Today's
 * own row opens the bare Attendance address, which the day screen would redirect to anyway.
 */
export function dayRows({
  scope,
  programId,
  days,
  today,
}: {
  scope: SearchScope;
  programId: string;
  days: SchoolDay[];
  today: SchoolDay;
}): SearchRow[] {
  const distance = (day: SchoolDay) =>
    Math.abs(dateColumnFor(day).getTime() - dateColumnFor(today).getTime());

  return [...days]
    .sort((a, b) => distance(a) - distance(b))
    .map((day) => ({
      key: `day:${programId}:${day}`,
      group: "attendance" as const,
      label: formatSchoolDay(day),
      context: programContext(scope, programId),
      href: day === today ? attendanceHref(programId) : attendanceDayHref(programId, day),
      words: [...dayWords(day, today), ...wordsOf(programContext(scope, programId))],
    }));
}

/**
 * One course's lessons, from `lessons.tree`, opening each chapter — under the instructor's lessons
 * or the fellow's, whichever side is searching. Found by title, module and course.
 */
export function lessonRows({
  scope,
  course,
  lessons,
  side,
}: {
  scope: SearchScope;
  course: ScopeCourse;
  lessons: { slug: string; title: string; moduleTitle: string }[];
  side: "instructor" | "student";
}): SearchRow[] {
  return lessons.map((lesson) =>
    row(
      `lesson:${course.id}:${lesson.slug}`,
      "lessons",
      lesson.title,
      joinContext(course.name, lesson.moduleTitle, programContext(scope, course.programId)),
      side === "instructor"
        ? instructorLessonsHref(course.id, lesson.slug)
        : courseLessonsHref(course.id, lesson.slug),
    ),
  );
}
