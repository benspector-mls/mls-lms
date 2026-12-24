// Central place for the routes the instructor screens deep-link into, so the triage list and the
// gradebook cells agree on where a submission opens.
//
// **There are two scopes now, and each address names exactly one of them.** A program address names
// a program — its attendance, its roster, its settings. A course address names one course of
// one program — its triage, gradebook, curriculum, team sets, settings.
// The program is never in a course address: it is resolved from the course, because carrying both
// would give every link two ids that could disagree and nothing to reconcile them with.
//
// Every one of them takes an id, because every instructor route names its scope in the URL. That is
// what lets the sidebar say where you are without guessing: the address is the only place the
// current program and course are recorded, so a link that omitted one would land the reader
// somewhere the switcher could not describe.
//
// The two groups of views are the two sidebar groups, and they are listed here in the order the
// sidebar offers them. `sameViewInCourse` and `sameViewInProgram` at the foot are what make
// switching keep the view, and each has to know all of its own group — a view missing from one
// silently falls back to settings, so the reader would land somewhere they did not ask for and the
// switcher would look broken for that screen alone.

// ---------------------------------------------------------------------------------------------
// The program's three views
//
// Attendance, Fellows and Settings. Attendance is the morning's operation. Fellows is every screen
// about the people on the roster: the roster itself, how they are doing, and what has been agreed
// with them in coaching, as tabs that each have an address. Settings is what is set up once a year,
// which is where placing fellows in cohorts and enrolling them sit, beside the courses and the
// instructors.
// ---------------------------------------------------------------------------------------------

/** Every program the caller belongs to. The way out of all of them. */
export function programsHref(): string {
  return "/programs";
}

/**
 * The tabs of the Attendance screen, in the order they are offered. Each is an address, as the
 * Fellows screen's are: Today is the bare `attendance` address, and the rest sit one segment
 * beneath it.
 */
export const ATTENDANCE_TABS = ["today", "term", "schedule"] as const;
export type AttendanceTab = (typeof ATTENDANCE_TABS)[number];

/** What each Attendance tab is called, on its tab strip and in search. */
export const ATTENDANCE_TAB_LABEL: Record<AttendanceTab, string> = {
  today: "Today",
  term: "The whole term",
  schedule: "Schedule",
};

/**
 * Attendance: today's check-in, the whole term behind it, and the schedule that makes the days.
 *
 * **The program's, not a course's.** A fellow arrives at the building once, so there is one morning
 * to open and one code to type however many courses they are taking.
 *
 * **Today is the bare address**, because taking attendance is what this screen is opened for every
 * morning, and every link that names no tab means it.
 */
export function attendanceHref(programId: string, tab: AttendanceTab = "today"): string {
  const base = `/instructor/programs/${programId}/attendance`;
  return tab === "today" ? base : `${base}/${tab}`;
}

/**
 * One earlier session, for correcting it.
 *
 * A drill-down rather than a third tab: it is reached by naming a day, from the grid's column
 * headings or the list beneath them, and a tab for "some day you have not chosen yet" would have
 * nothing to show until you had.
 *
 * `day/` stands in the path rather than the date sitting directly under `attendance/`, so that a
 * later sibling segment can never be mistaken for a date and a date can never shadow one.
 */
export function attendanceDayHref(programId: string, day: string): string {
  return `/instructor/programs/${programId}/attendance/day/${day}`;
}

/**
 * The projected code, on its own address and outside the shell.
 *
 * Its own window is the point: it goes on a second monitor, or it is the one window shared into
 * Zoom — and neither works if the page carries a sidebar naming every other program.
 */
export function attendancePresentHref(programId: string): string {
  return `/present/attendance/${programId}`;
}

/**
 * Three weeks of codes, laid out to be printed and left at the front desk.
 *
 * Beside the projector page and outside the shell for the same reason: what comes out of a printer
 * should be the sheet and nothing else.
 */
export function attendanceCodesHref(programId: string): string {
  return `/present/attendance/${programId}/codes`;
}

/** A fellow's own attendance record for one program. */
export function myAttendanceHref(programId: string): string {
  return `/programs/${programId}/attendance`;
}

/** A fellow's own goals and coaching history for one program. */
export function myGoalsHref(programId: string): string {
  return `/programs/${programId}/goals`;
}

/**
 * The tabs of the Fellows screen, in the order they are offered. Each is an address: the roster is
 * the bare `fellows` address, and the rest sit one segment beneath it.
 */
export const FELLOWS_TABS = ["roster", "performance", "trends", "skills", "coaching"] as const;
export type FellowsTab = (typeof FELLOWS_TABS)[number];

/** What each Fellows tab is called, on its tab strip and in search. */
export const FELLOWS_TAB_LABEL: Record<FellowsTab, string> = {
  roster: "Roster",
  performance: "Performance",
  skills: "Skills",
  coaching: "Coaching",
  trends: "Trends",
};

/**
 * The Fellows screen: everybody on the program's roster, and the readings of them.
 *
 * **One screen with five tabs, because the two jobs an instructor comes here for both begin from
 * the same list.** Finding one fellow by name to open their record starts from the roster; the
 * cohort meeting reads the Performance, Skills and Coaching tabs of the same people. The roster
 * is the tab the bare address lands on, because it is also where a program's name leads from
 * everywhere else, and the other four are one segment deeper so a link, a bookmark and the back
 * button can each name a tab.
 *
 * **The roster is the program's, and this is the duplication it removed.** One roster where there
 * used to be one per course, entered once instead of once per course of a term.
 */
export function fellowsHref(programId: string, tab: FellowsTab = "roster"): string {
  const base = `/instructor/programs/${programId}/fellows`;
  return tab === "roster" ? base : `${base}/${tab}`;
}

/**
 * One skill or sub-skill across the roster: every fellow's figure for it and their work on each
 * assignment section behind it. Beneath the Skills tab's segment, so the tab strip still shows
 * Skills as open. A caller carries `?cohort=` on, as the tab links do.
 */
export function fellowsSkillHref(programId: string, skillId: string): string {
  return `${fellowsHref(programId, "skills")}/${skillId}`;
}

/**
 * The program's GCF results: every fellow's sittings, the import from CodeSignal, and a sitting
 * recorded by hand. Only a program that asks for the GCF offers it; see `GcfRequirement`.
 */
export function programGcfHref(programId: string): string {
  return `/instructor/programs/${programId}/gcf`;
}

/** The program's own settings: what it is, its courses, who instructs it, and how it ends. */
export function programSettingsHref(programId: string): string {
  return `/instructor/programs/${programId}/settings`;
}

/**
 * The tabs of a fellow's record, in the order they are offered. They are the Fellows screen's tabs
 * less the roster, because the record is one row of it. Performance is the bare record address.
 */
export const RECORD_TABS = ["performance", "trends", "skills", "coaching", "tutor"] as const;
export type RecordTab = (typeof RECORD_TABS)[number];

/**
 * One fellow, across the whole program.
 *
 * **About the person rather than about their work**, which is what makes it a different screen from
 * `studentHref` below: who they are, their attendance and arrival averages, which cohort they are
 * in, their GCF history, and a row per course linking into the record of what they did in it. It is
 * what the roster's rows point at.
 *
 * **The tab is part of the address.** A name in the Coaching table opens the record's Coaching tab,
 * and finishing a session returns there; every other link lands on Performance, which is the bare
 * address. A coaching session sits beneath the Coaching tab's segment, see `coachingSessionHref`.
 */
export function programStudentHref(
  programId: string,
  studentId: string,
  tab: RecordTab = "performance",
): string {
  const base = `/instructor/programs/${programId}/students/${studentId}`;
  return tab === "performance" ? base : `${base}/${tab}`;
}

/**
 * One skill or sub-skill on a fellow's record: its figures, the assignments behind them, and its
 * sub-skills. Beneath the Skills tab's segment, so the tab strip still shows Skills as open.
 */
export function programStudentSkillHref(
  programId: string,
  studentId: string,
  skillId: string,
): string {
  return `${programStudentHref(programId, studentId, "skills")}/${skillId}`;
}

/**
 * One coaching session with one fellow: the check-in form, the goals agreed in the room, and the
 * strip showing what completing it will record. Under the fellow's record, because the record is
 * what both people are looking at while it is filled in.
 */
export function coachingSessionHref(
  programId: string,
  studentId: string,
  sessionId: string,
): string {
  return `${programStudentHref(programId, studentId)}/coaching/${sessionId}`;
}

/**
 * A fellow's own General Coding Framework results.
 *
 * **The one address here that names no scope at all**, and deliberately: the GCF is sat at
 * CodeSignal on a fellow's own schedule, a result carries no program, and somebody who repeats
 * a program should find one history rather than two halves of it. Scoping it would mean choosing
 * which of their enrollments a sitting belonged to, and there is no honest answer.
 *
 * A function taking nothing rather than a bare string, so it is reached the same way as every other
 * address here and moving it is one edit.
 */
export function gcfHref(): string {
  return "/gcf";
}

/**
 * The tabs of the Staff screen, in the order they are offered. Each is an address, as the Fellows
 * screen's are: People is the bare `/admin` address, and Invitations sits one segment beneath it.
 */
export const STAFF_TABS = ["people", "invitations"] as const;
export type StaffTab = (typeof STAFF_TABS)[number];

/** What each Staff tab is called, on its tab strip and in search. */
export const STAFF_TAB_LABEL: Record<StaffTab, string> = {
  people: "People",
  invitations: "Invitations",
};

/**
 * Who may teach, and who may decide that: the accounts with staff access, and the invitations
 * that grant it. Admins only. Takes no scope, like `gcfHref`, because staff access is granted for
 * the application rather than for a program.
 */
export function staffHref(tab: StaffTab = "people"): string {
  return tab === "people" ? "/admin" : `/admin/${tab}`;
}

/**
 * The coaching forms, which admins write and every program's sessions are run through.
 *
 * Under `/admin` beside the competency list and for the same reason: there is one set of forms
 * for the application, and a session copies the one it starts with. Takes nothing, like `gcfHref`.
 */
export function coachingFormsHref(): string {
  return "/admin/coaching-forms";
}

/** One coaching form, open in the builder. */
export function coachingFormHref(templateId: string): string {
  return `${coachingFormsHref()}/${templateId}`;
}

/**
 * The competency list, which admins write and every program shares.
 *
 * Under `/admin` rather than under a program, because there is one list for the application: a
 * program says which *discipline* it runs, and the list says which disciplines each competency is
 * offered to. Takes nothing, like `gcfHref` above and for the same reason.
 */
export function competenciesHref(): string {
  return "/admin/competencies";
}

/**
 * The skills list, which admins write and the Skills tabs of every program read. Under `/admin`
 * for the reason the competency list is: one list for the application, with each skill saying
 * which disciplines it is offered to.
 */
export function skillsAdminHref(): string {
  return "/admin/skills";
}

/**
 * The rubrics and rule sets, which every instructor reads and picks from when authoring.
 *
 * Under `/instructor` and not under a program, because a rubric is not a program's: the four
 * ported ones grade every repository assignment in every program, and one an instructor writes
 * for a resume is as usable next term as this one. Takes nothing, like `competenciesHref`.
 */
export function rubricsHref(): string {
  return "/instructor/rubrics";
}

export function newRubricHref(): string {
  return "/instructor/rubrics/new";
}

export function rubricHref(rubricId: string): string {
  return `/instructor/rubrics/${rubricId}`;
}

export function newRuleSetHref(): string {
  return "/instructor/rubrics/rules/new";
}

export function ruleSetHref(ruleSetId: string): string {
  return `/instructor/rubrics/rules/${ruleSetId}`;
}

/**
 * The curricula: the GitHub repositories the lessons are copied from, which admins register and
 * every course with lessons chooses from. Under `/admin` beside the competency list, because there
 * is one set for the application. Takes nothing, like `competenciesHref`.
 */
export function adminLessonsHref(): string {
  return "/admin/lessons";
}

// ---------------------------------------------------------------------------------------------
// The course's six views
// ---------------------------------------------------------------------------------------------

export function triageHref(courseId: string): string {
  return `/instructor/courses/${courseId}/triage`;
}

/**
 * The whole of the course's curriculum: its modules, projects, and assessments, and the assignments
 * and resources inside each.
 *
 * One address where there were three. Modules, Coursework, and Resources were separate screens
 * because a project used to be a different kind of row from a module; all three are course units
 * now, so there is one place to see what is in a course.
 */
export function curriculumHref(courseId: string): string {
  return `/instructor/courses/${courseId}/curriculum`;
}

/** Every fellow's attempts at one check for understanding, reached from its resource's row. */
export function checkAttemptsHref(courseId: string, checkId: string): string {
  return `/instructor/courses/${courseId}/curriculum/checks/${checkId}`;
}

export function gradingQueueHref(
  courseId: string,
  assignmentId: string,
  submissionId?: string,
): string {
  const base = `/instructor/courses/${courseId}/curriculum/${assignmentId}`;
  return submissionId ? `${base}?submission=${submissionId}` : base;
}

/** One assignment's scores by section, a row per fellow. Beside the assignment's grading queue. */
export function sectionScoresHref(courseId: string, assignmentId: string): string {
  return `/instructor/courses/${courseId}/curriculum/${assignmentId}/sections`;
}

/**
 * The grading queue opened on every ungraded submission in the course rather than on one
 * assignment. Under `curriculum/` beside the assignment ids, so the sidebar keeps Curriculum lit
 * exactly as it does for one assignment's queue.
 */
export function ungradedQueueHref(courseId: string): string {
  return `/instructor/courses/${courseId}/curriculum/ungraded`;
}

export function newAssignmentHref(courseId: string, courseUnitId?: string): string {
  const base = `/instructor/courses/${courseId}/curriculum/new`;
  /*
    Carried in the query rather than the path, because it is a starting value for a field on the
    form rather than a different form. Opened from inside a unit on the Coursework screen the form
    arrives with that unit chosen and its heading naming it — which is the whole reason that screen
    puts the button inside the unit — and the field stays changeable, so this answers the question
    rather than settling it.

    Not to be trusted on arrival: `startingUnitId` ignores an id that is not one of the course's
    units, because the select has no label for one and would render a raw uuid.
  */
  return courseUnitId ? `${base}?unit=${courseUnitId}` : base;
}

export function editAssignmentHref(courseId: string, assignmentId: string): string {
  return `/instructor/courses/${courseId}/curriculum/${assignmentId}/edit`;
}

export function gradebookHref(courseId: string): string {
  return `/instructor/courses/${courseId}/gradebook`;
}

/**
 * The team sets of one course: the divisions of the program's fellows that hand work in together.
 *
 * Its own screen rather than a card on the roster it used to share, because the roster moved up to
 * the program and a team set did not — a set divides a program's fellows for one course's
 * projects, so it belongs beside that course's curriculum.
 */
export function teamsHref(courseId: string): string {
  return `/instructor/courses/${courseId}/teams`;
}

/**
 * The course's own settings: what it is called, how its repositories are named, whether fellows can
 * see it, and how it is retired.
 *
 * The last of the six and the least often opened: these are read in the week a course is set up
 * and rarely again, which is why naming a course and nothing more lands on its triage instead.
 */
export function courseSettingsHref(courseId: string): string {
  return `/instructor/courses/${courseId}/settings`;
}

/**
 * One fellow's work in one course.
 *
 * The course is in it because work only means anything inside one — a fellow who repeats a program
 * has two sets of submissions, and a page that named only the person would have to pick one and be
 * wrong half the time. `programStudentHref` above is the screen about the person rather than the
 * work, and it links here once per course.
 */
export function studentHref(
  courseId: string,
  studentId: string,
  submissionId?: string,
  tab?: ReviewTab,
): string {
  const base = `/instructor/courses/${courseId}/students/${studentId}`;
  if (!submissionId) return base;
  return tab
    ? `${base}?submission=${submissionId}&tab=${tab}`
    : `${base}?submission=${submissionId}`;
}

/**
 * The review pane's tabs, as a link may name one to open on.
 *
 * Outside grading mode the pane opens on the work, so a link that means "read the feedback" has to
 * say so; the fellow's record links its skill history here with `report`.
 */
export const REVIEW_TABS = ["work", "report", "conversation", "history"] as const;
export type ReviewTab = (typeof REVIEW_TABS)[number];

export function isReviewTab(value: string | null): value is ReviewTab {
  return value !== null && (REVIEW_TABS as readonly string[]).includes(value);
}

/**
 * A course's lessons as its instructors read them: the curriculum the course shows, or one lesson
 * of it by its slug — the lesson's path in the repository without `.md`. Under the course, beside
 * its other views, so the sidebar keeps the course's group while an instructor reads.
 */
export function instructorLessonsHref(courseId: string, slug?: string): string {
  const base = `/instructor/courses/${courseId}/lessons`;
  return slug ? `${base}/${slug}` : base;
}

/**
 * A course's lessons as its fellows read them, beside the course's coursework at `/courses/<id>`.
 * See `instructorLessonsHref` for the slug.
 */
export function courseLessonsHref(courseId: string, slug?: string): string {
  const base = `/courses/${courseId}/lessons`;
  return slug ? `${base}/${slug}` : base;
}

/**
 * The course itself, which is a redirect to its triage rather than a screen.
 *
 * Kept as its own function because it is still a meaningful address — the thing a link
 * means when it names a cohort and nothing more — and because callers that had it should
 * not have to know where it currently resolves to.
 */
export function courseHref(courseId: string): string {
  return `/instructor/courses/${courseId}`;
}

/**
 * One assignment on the student's own course page — the address a notification hands a fellow.
 *
 * The query parameter is what `components/student/course-detail.tsx` scrolls to; the shape lives
 * here so a DM and the page cannot drift apart about it.
 */
export function studentAssignmentHref(courseId: string, assignmentId: string): string {
  return `/courses/${courseId}?assignment=${assignmentId}`;
}

/**
 * The same view in a different cohort, for the course switcher.
 *
 * Switching course should keep you where you were — an instructor comparing two courses'
 * triage wants the other cohort's triage, not to be dropped back at its front page. That
 * only holds for the views that exist in every course; an assignment belongs to exactly
 * one, so its queue and its edit form cannot carry across and land on the course instead.
 *
 * `curriculum` is the one segment that means two things. On its own it is the whole course,
 * which every cohort has and which carries across; followed by an id or by `new` it is one
 * assignment, which does not.
 *
 * `attendance` is the other. Its two tabs are one address, which carries; one *day* is not,
 * because the other cohort may not have met that day — and landing on an empty screen offering to
 * record a morning that never happened is worse than landing on today.
 *
 * **Everything that cannot carry lands on triage**, which is also where a course name clicked from
 * outside any course goes. Triage leads the sidebar and answers the question an instructor opens
 * this application to ask; settings, which this used to fall through to, answers a question asked
 * in the week a course is set up and almost never after.
 */
export function sameViewInCourse(pathname: string, courseId: string): string {
  const segments = pathname.split("/").filter(Boolean);

  // ["instructor", "courses", <id>, ...rest]
  const rest = segments[0] === "instructor" && segments[1] === "courses" ? segments.slice(3) : [];

  if (rest[0] === "triage") return triageHref(courseId);
  if (rest[0] === "curriculum" && rest.length === 1) return curriculumHref(courseId);
  // To the other course's first lesson rather than this one's: the two may teach different curricula.
  if (rest[0] === "lessons") return instructorLessonsHref(courseId);
  if (rest[0] === "gradebook") return gradebookHref(courseId);
  if (rest[0] === "teams") return teamsHref(courseId);
  if (rest[0] === "settings") return courseSettingsHref(courseId);

  /*
    Everything else — one assignment's queue, its edit form, a fellow's record in this course —
    belongs to one course and cannot travel. So does every address outside a course altogether: a
    program's roster, `/programs`, the dashboard. Triage rather than the bare course address, which
    would only redirect here anyway.
  */
  return triageHref(courseId);
}

/**
 * The same view in a different program, for the program switcher.
 *
 * The counterpart of `sameViewInCourse`, and it exists for the same reason: somebody comparing two
 * years' attendance wants the other year's attendance rather than to be dropped at its front page.
 *
 * **One day of attendance does not travel**, which is the one case worth naming. The other
 * program may not have met that day, and landing on an empty screen offering to record a
 * morning that never happened is worse than landing on today.
 *
 * A fellow's record does not travel either: a person is on one roster or another, and a page naming
 * somebody who is not on this one would refuse rather than render.
 *
 * **A Fellows tab or an Attendance tab travels as that tab.** Somebody comparing two years'
 * Performance wants the other year's Performance, and every program has every tab.
 */
export function sameViewInProgram(pathname: string, programId: string): string {
  const segments = pathname.split("/").filter(Boolean);

  // ["instructor", "programs", <id>, ...rest]
  const rest = segments[0] === "instructor" && segments[1] === "programs" ? segments.slice(3) : [];

  if (rest[0] === "attendance") {
    if (rest.length === 1) return attendanceHref(programId);
    // Only a tab travels. `day` is not in the list, so one day falls through to settings below.
    const tab = ATTENDANCE_TABS.find((candidate) => candidate === rest[1]);
    if (tab) return attendanceHref(programId, tab);
  }
  if (rest[0] === "fellows") {
    const tab = FELLOWS_TABS.find((candidate) => candidate === rest[1]);
    return fellowsHref(programId, tab ?? "roster");
  }
  if (rest[0] === "settings") return programSettingsHref(programId);

  return programSettingsHref(programId);
}
