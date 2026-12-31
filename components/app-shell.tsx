"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import {
  BarChart3,
  BookOpen,
  CalendarCheck,
  ClipboardList,
  Target,
  ChevronsUpDown,
  GraduationCap,
  Gauge,
  Layers,
  LayoutDashboard,
  ListChecks,
  LogOut,
  NotebookPen,
  MessageSquarePlus,
  School,
  Settings,
  ShieldCheck,
  UserRound,
  UsersRound,
  Users,
} from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarTrigger,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PersonAvatar } from "@/components/person-avatar";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { formatSchoolDay } from "@/lib/school-time";
import { SiteSearch } from "@/components/site-search";
import { ThemeToggle } from "@/components/theme-toggle";
import { ViewAsBanner } from "@/components/view-as-banner";
import { feedbackFormUrl } from "@/lib/feedback-form";
import {
  attendanceHref,
  coachingFormsHref,
  competenciesHref,
  skillsAdminHref,
  curriculumHref,
  courseSettingsHref,
  gradebookHref,
  gradingQueueHref,
  gcfHref,
  programGcfHref,
  adminLessonsHref,
  courseLessonsHref,
  instructorLessonsHref,
  myAttendanceHref,
  myGoalsHref,
  fellowsHref,
  programSettingsHref,
  programsHref,
  rubricsHref,
  sameViewInCourse,
  sameViewInProgram,
  STAFF_TABS,
  staffHref,
  teamsHref,
  triageHref,
} from "@/lib/links";
import { LAST_PLACE_COOKIE, LAST_PLACE_MAX_AGE, viewPlaceOf } from "@/lib/instructor/last-place";
import { slugFromSegments } from "@/lib/lessons/summary";
import { searchScope } from "@/lib/site-search";
import { photoSrc } from "@/lib/people";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * What the sidebar offers, which is not the same question as which page you are on.
 *
 * v0 derived this from the pathname — anything under /instructor was the instructor
 * view. That is a prototype convenience and would be wrong here twice over: a student
 * who typed an instructor URL would be shown instructor navigation, and an instructor
 * looking at their own course list would lose it. The role comes from the profile, and
 * the procedures enforce it independently.
 */
type Role = "student" | "instructor";

/**
 * Which course the reader is in, according to the address and nothing else.
 *
 * The URL is the only record of it. There is no remembered "current course", which is
 * deliberate: a remembered one disagrees with the page the moment you open a link, and a
 * sidebar that names a different course than the screen is worse than one that names none.
 *
 * So this returns null rather than a guess. It used to fall back to the first course in
 * the list, which is newest-first, and the result was a switcher confidently naming last
 * term's course while you graded this term's work.
 */
function useActiveCourseId(): string | null {
  const segments = usePathname().split("/").filter(Boolean);

  if (segments[0] === "instructor" && segments[1] === "courses" && segments[2]) {
    return segments[2];
  }
  // The student side has carried it all along: /courses/[courseId].
  if (segments[0] === "courses" && segments[1]) return segments[1];
  return null;
}

/**
 * Which program the reader is in, according to the address and nothing else.
 *
 * The counterpart of `useActiveCourseId`, and null rather than a guess for the same reason: a
 * sidebar naming a different program than the screen is worse than one naming none.
 *
 * **It reads only program addresses.** A course address names a course and resolves its program
 * from the course list — see `programOfCourse` — because carrying both identifiers in one URL would
 * give every link two scopes that could disagree and nothing to reconcile them with.
 *
 * **`/profile` carries it in the query string**, put there by the Profile link in `UserMenu`. The
 * profile belongs to no program, but an instructor who opens it mid-task expects the switcher and
 * the program's views to still be there when they look back at the sidebar, rather than a
 * placeholder and an empty sidebar that they have to find their way out of.
 */
function useActiveProgramId(): string | null {
  const segments = usePathname().split("/").filter(Boolean);
  const searchParams = useSearchParams();

  if (segments[0] === "instructor" && segments[1] === "programs" && segments[2]) {
    return segments[2];
  }
  // The fellow-facing side: /programs, and /programs/[programId]/attendance.
  if (segments[0] === "programs" && segments[1]) return segments[1];
  if (segments[0] === "profile" && segments.length === 1) return searchParams.get("program");
  return null;
}

/**
 * The program a course belongs to, from the list the sidebar already holds.
 *
 * A course address names no program, and the sidebar still has to draw the program group while an
 * instructor is inside a course. Reading it off `courses.listMine` rather than fetching it is what
 * keeps that free: every course in that payload carries its program, so this is a lookup
 * rather than a request.
 *
 * Null where the list has no row for the id — an address naming a course the caller is not in,
 * which every procedure behind the screen refuses anyway.
 */
function programOfCourse(
  courses: { id: string; program: { id: string } }[],
  courseId: string | null,
): string | null {
  if (!courseId) return null;
  return courses.find((course) => course.id === courseId)?.program.id ?? null;
}

// ---------------------------------------------------------------------------
// Breadcrumbs derived from the pathname + mock data
// ---------------------------------------------------------------------------

interface Crumb {
  label: string;
  href?: string;
}

function useBreadcrumbs(
  courses: { id: string; name: string; program: { id: string } }[],
  programs: { id: string; name: string; term: string }[],
): Crumb[] {
  const trpc = useTRPC();
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);

  // ["instructor", "courses", <courseId>, ...rest]
  const inCourse = segments[0] === "instructor" && segments[1] === "courses" && segments[2];
  const rest = inCourse ? segments.slice(3) : [];

  /*
    The assignment routes: .../curriculum/<id> and .../curriculum/<id>/edit. "new", "checks" and
    "ungraded" are siblings of the ids rather than ones of them — a new assignment, a check for
    understanding's attempts at .../curriculum/checks/<checkId>, and the queue of every ungraded
    submission — so they are excluded here and named below. Taken for an id, "checks" would be
    fetched as an assignment, refused, and shown as the "Grading queue" placeholder.
  */
  const assignmentId =
    rest[0] === "curriculum" && rest[1] !== "new" && rest[1] !== "checks" && rest[1] !== "ungraded"
      ? rest[1]
      : undefined;

  // Only fetched where the path names an assignment, because the title is the one label on
  // these screens the course list in memory cannot supply.
  const assignment = useQuery({
    ...trpc.assignments.get.queryOptions({ assignmentId: assignmentId ?? "" }),
    enabled: Boolean(assignmentId),
  });

  /*
    A course's lessons, on either side: `/instructor/courses/<id>/lessons/<slug…>` and
    `/courses/<id>/lessons/<slug…>`. The module and the lesson are steps of the trail, so a reader
    can climb from a chapter to its module's page, and their titles come from the course's lesson
    list, fetched only on these screens.
  */
  let lessonsCourseId: string | undefined;
  let lessonSlug = "";
  if (inCourse && rest[0] === "lessons") {
    lessonsCourseId = segments[2];
    lessonSlug = slugFromSegments(rest.slice(1));
  } else if (segments[0] === "courses" && segments[2] === "lessons") {
    lessonsCourseId = segments[1];
    lessonSlug = slugFromSegments(segments.slice(3));
  }
  const lessonTree = useQuery({
    ...trpc.lessons.tree.queryOptions({ courseId: lessonsCourseId ?? "" }),
    enabled: Boolean(lessonsCourseId),
  });
  const searching = Boolean(useSearchParams().get("q")?.trim());

  /**
   * "Lessons", then the module, then the lesson. The bare address shows the first lesson, or the
   * results of a search when it carries `?q=`. "Lessons" leads to the lessons' start, as
   * "Coursework" leads to its list, unless that is the screen open. Titles lose their backticks,
   * which a breadcrumb cannot draw as code. The module's step leads to the module's page, unless
   * that page is the one open or is not listed.
   */
  const lessonCrumbs = (courseId: string, instructor: boolean): Crumb[] => {
    const lessonHref = instructor ? instructorLessonsHref : courseLessonsHref;
    const atStart = lessonSlug === "" && !searching;
    const crumbs: Crumb[] = [
      { label: "Lessons", href: atStart ? undefined : lessonHref(courseId) },
    ];
    if (lessonSlug === "" && searching) return [...crumbs, { label: "Search results" }];
    if (lessonSlug === "tutor") return [...crumbs, { label: "Tutor" }];

    const lessons = lessonTree.data?.lessons ?? [];
    const slug = lessonSlug === "" ? lessons[0]?.slug : lessonSlug;
    const lesson = lessons.find((entry) => entry.slug === slug);
    if (!lesson) return crumbs;

    const plain = (title: string) => title.replaceAll("`", "");
    if (lesson.slug !== lesson.moduleSlug) {
      const listed = lessons.some((entry) => entry.slug === lesson.moduleSlug);
      crumbs.push({
        label: plain(lesson.moduleTitle),
        href: listed ? lessonHref(courseId, lesson.moduleSlug) : undefined,
      });
    }
    crumbs.push({ label: plain(lesson.title) });
    return crumbs;
  };

  /*
    The term as well as the name, because a program runs every term under the same name:
    "Software Engineering Fellowship" is the first step of an identical trail in every year of it,
    and the term is what tells two of them apart.

    Parenthesised rather than a middot, because a breadcrumb already separates its steps and a
    second free-standing separator inside one step reads as another step.

    "Program" where the list has no row for the id — an address naming a program the caller
    is not in, which every procedure behind the screen refuses anyway. There is no term to give
    alongside it, which is why the fallback is the bare word rather than a half-built label.
  */
  const programLabel = (id: string) => {
    const program = programs.find((p) => p.id === id);
    return program ? `${program.name} (${program.term})` : "Program";
  };

  /*
    The course's own name and nothing else. It sits under the program crumb, which carries the
    term, so repeating the term here would say the same thing twice in one trail.
  */
  const courseLabel = (id: string) => courses.find((c) => c.id === id)?.name ?? "Course";

  /*
    A step that leads to the screen already open is drawn as plain text instead.

    A course's step leads to its triage and a program's leads to its roster, and both of those are
    screens a reader can be standing on — so on triage the course would link to triage, and on the
    roster the program would link to the roster. Clicking such a step reloads the page and nothing
    about the screen changes, which reads as a broken control rather than as a trail that has run
    out of places to go. The destination is compared without its query string, because a step's
    address is the screen and not the row selected on it.
  */
  const unlessHere = (href: string) => (href.split("?")[0] === pathname ? undefined : href);

  /**
   * Every crumb before the view, for a screen scoped to a course, on either side of the
   * application.
   *
   * **Two steps rather than one, and this is what the program above the course changed.** The
   * trail used to begin with the course, because a course was the whole scope; a course now
   * belongs to a program, and reading "Fullstack Software Engineering" without knowing
   * which year of it leaves the same question the sidebar used to answer wrongly.
   *
   * **Where each step leads, given that neither a program nor a course has a home screen.** The
   * program leads to its Fellows screen, whose first tab is the roster, because the roster is the
   * list of everybody in the program and "the program" is what a reader means when they are
   * looking for a person in it. The course
   * leads to its triage, which is where the bare course address already redirects — so the step
   * lands where naming the course has always landed.
   *
   * **A fellow's trail keeps both as plain text.** Both addresses are an instructor's and are
   * refused to anybody else, so a fellow following one would be turned away from a step their own
   * breadcrumb offered them. There is nothing above a fellow's course to point at instead: the
   * sidebar lists every course they are in, and a step leading somewhere they did not ask for
   * would be worse than a trail that only says where they are.
   */
  const courseTrail = (courseId: string, instructor: boolean): Crumb[] => {
    const programId = programOfCourse(courses, courseId);
    return [
      ...(programId
        ? [
            {
              label: programLabel(programId),
              href: instructor ? unlessHere(fellowsHref(programId)) : undefined,
            },
          ]
        : []),
      {
        label: courseLabel(courseId),
        href: instructor ? unlessHere(triageHref(courseId)) : undefined,
      },
    ];
  };

  if (inCourse) {
    const courseId = segments[2];
    const crumbs: Crumb[] = courseTrail(courseId, true);

    if (rest[0] === "triage") crumbs.push({ label: "Grading triage" });
    else if (rest[0] === "gradebook") crumbs.push({ label: "Gradebook" });
    else if (rest[0] === "teams") crumbs.push({ label: "Teams" });
    else if (rest[0] === "settings") crumbs.push({ label: "Settings" });
    else if (rest[0] === "lessons") crumbs.push(...lessonCrumbs(courseId, true));
    else if (rest[0] === "curriculum") {
      // The list is a screen of its own, so it is a step on the trail rather than a heading
      // the deeper screens skip past.
      const listCrumb: Crumb = {
        label: "Coursework",
        href: rest.length > 1 ? curriculumHref(courseId) : undefined,
      };
      crumbs.push(listCrumb);

      if (rest[1] === "new") crumbs.push({ label: "New assignment" });
      else if (rest[1] === "checks") crumbs.push({ label: "Check for understanding" });
      else if (rest[1] === "ungraded") crumbs.push({ label: "Grading · All ungraded submissions" });
      else if (rest[1]) {
        crumbs.push({
          label: assignment.data ? `Grading · ${assignment.data.title}` : "Grading queue",
          href: rest[2] === "edit" ? gradingQueueHref(courseId, rest[1]) : undefined,
        });
        if (rest[2] === "edit") crumbs.push({ label: "Edit" });
      }
    } else if (rest[0] === "students") crumbs.push({ label: "Work in this course" });

    return crumbs;
  }

  // ["instructor", "programs", <programId>, ...rest]
  if (segments[0] === "instructor" && segments[1] === "programs" && segments[2]) {
    const programId = segments[2];
    const programRest = segments.slice(3);
    const crumbs: Crumb[] = [
      { label: programLabel(programId), href: unlessHere(fellowsHref(programId)) },
    ];

    if (programRest[0] === "attendance") {
      // A link only from one day, which is the one address beneath Attendance that is not a tab.
      // On a tab the crumb is the screen being read, as Fellows' is, so it links nowhere.
      crumbs.push({
        label: "Attendance",
        href: programRest[1] === "day" ? attendanceHref(programId) : undefined,
      });

      // The tabs get no crumb of their own, as Fellows' do not: the strip on the page already says
      // which is open. A day does, and the date is already the label a reader wants — "Friday,
      // Aug 14" rather than the id of a session nobody has seen. `formatSchoolDay` takes the
      // segment as it stands in the URL.
      if (programRest[1] === "day" && programRest[2]) {
        crumbs.push({ label: formatSchoolDay(programRest[2]) });
      }
    } else if (programRest[0] === "fellows") {
      // The four tabs get no crumb of their own, the rule Attendance's tabs follow: the strip on
      // the page already says which is open, and the label a reader wants is the screen's.
      crumbs.push({ label: "Fellows" });
    } else if (programRest[0] === "gcf") crumbs.push({ label: "GCF" });
    else if (programRest[0] === "cohorts") crumbs.push({ label: "Cohorts" });
    else if (programRest[0] === "instructors") crumbs.push({ label: "Instructors" });
    else if (programRest[0] === "settings") crumbs.push({ label: "Settings" });
    else if (programRest[0] === "students") {
      // A record is one row of the Fellows screen, so the screen is a step on its trail, the way
      // Attendance is a step above one day of it.
      crumbs.push({ label: "Fellows", href: fellowsHref(programId) });
      crumbs.push({ label: "Fellow record" });
    }

    return crumbs;
  }

  // ["instructor", "rubrics", ...rest]. The list holds both rubrics and rule sets, so it is the
  // step above each of them. A rubric's own crumb names the kind of screen, because its heading
  // already shows the name.
  if (segments[0] === "instructor" && segments[1] === "rubrics") {
    const rubricsRest = segments.slice(2);
    const crumbs: Crumb[] = [
      { label: "Rubrics", href: rubricsRest.length > 0 ? rubricsHref() : undefined },
    ];

    if (rubricsRest[0] === "new") crumbs.push({ label: "New rubric" });
    else if (rubricsRest[0] === "rules") {
      crumbs.push({ label: rubricsRest[1] === "new" ? "New rule set" : "Rule set" });
    } else if (rubricsRest[0]) crumbs.push({ label: "Rubric" });

    return crumbs;
  }

  // `/instructor` itself, which shows nothing and redirects into a course's triage.
  if (segments[0] === "instructor") return [{ label: "Grading triage" }];

  /*
    A student's screens that are not one course. One step and no parent: the dashboard spans every
    course rather than sitting under one, and a trail claiming otherwise would be describing a
    hierarchy this side of the application does not have. The GCF is the same case for a sharper
    reason — a result carries no program at all.
  */
  if (segments[0] === "dashboard") return [{ label: "Dashboard" }];
  if (segments[0] === "gcf") return [{ label: "My GCF" }];

  /*
    A fellow's own attendance, which is the one screen on this side addressed by program. Its
    parent is the program rather than a course, because there is one morning to check into
    however many courses somebody is taking.
  */
  if (segments[0] === "programs" && segments[1]) {
    return [{ label: programLabel(segments[1]) }, { label: "Attendance" }];
  }

  if (segments[0] === "programs") return [{ label: "Programs" }];

  /*
    One course of a fellow's own. The same two steps the instructor screens take — the program with
    its term, then the course — because the question a bare course name leaves open is the same on
    both sides: a program runs every year under one name, and only the term tells two of them apart.

    Neither step leads anywhere, which is what the `false` says. `courseTrail` records why.
  */
  if (segments[0] === "courses" && segments[1]) {
    const crumbs = courseTrail(segments[1], false);
    if (segments[2] === "lessons") crumbs.push(...lessonCrumbs(segments[1], false));
    return crumbs;
  }

  /*
    The screens that belong to the reader rather than to a program: their own account, and the
    lists an admin keeps. One step each, because none sits under anything — a coaching form open
    in the builder is a second step under its list, the one exception.
  */
  if (segments[0] === "profile") return [{ label: "Profile" }];
  if (segments[0] === "admin" && segments[1] === "coaching-forms") {
    return segments[2]
      ? [{ label: "Coaching forms", href: coachingFormsHref() }, { label: "Form" }]
      : [{ label: "Coaching forms" }];
  }
  if (segments[0] === "admin" && segments[1] === "competencies") return [{ label: "Competencies" }];
  if (segments[0] === "admin" && segments[1] === "lessons") return [{ label: "Lessons" }];
  if (segments[0] === "admin") return [{ label: "Staff" }];

  /*
    An address this function does not recognise, which draws no trail at all. Every route in the
    application is named above, so an invented label here could only be wrong — and a breadcrumb
    that names the wrong screen is worse than a header with no breadcrumb in it.
  */
  return [];
}

// ---------------------------------------------------------------------------
// Sidebar navigation
// ---------------------------------------------------------------------------

/**
 * Which program an instructor is working in, and the way into another one.
 *
 * **Instructors only**, and the asymmetry is deliberate rather than unfinished. An instructor works
 * a handful of programs whose screens are identical, so a switcher trades one click for a
 * sidebar that stays the same height however many years they accumulate. A fellow is in one
 * program at a time and lands on `/dashboard`, which names none — a switcher in the header
 * would greet them every morning with a control pointing at something the screen is not about, and
 * the alternative of guessing one is what the note on `useActiveCourseId` records going wrong.
 * Their own programs are listed instead. See `StudentPrograms`.
 *
 * **It is selected from a course address too.** An instructor inside a course is inside its
 * program, and a switcher that emptied itself there would be blank on the screens where they
 * spend the most time. `programOfCourse` is what fills it in.
 */
function ProgramSwitcher({
  programs,
  selected,
}: {
  programs: { id: string; name: string; term: string; archivedAt: Date | null }[];
  /** The program the address is in, resolved through the course where it names one. */
  selected: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();

  // Nothing to select between and nothing to say, which is where anybody starts before their
  // first program exists.
  if (programs.length === 0) return null;

  /*
    Only a program this switcher can actually label. An id it has no row for would otherwise
    reach `Select.Value`, which falls back to printing the raw value, and the trigger would read
    as a bare uuid.
  */
  const value = programs.some((p) => p.id === selected) ? selected : null;

  /*
    Archived programs last, and labelled, rather than mixed in by date.

    They belong in here — it is how somebody gets back into a finished year — but a switcher is a
    list of places to work, and the ones still running are what it should open on.
  */
  const ordered = [
    ...programs.filter((p) => p.archivedAt == null),
    ...programs.filter((p) => p.archivedAt != null),
  ];

  const label = (p: (typeof programs)[number]) =>
    p.archivedAt != null ? `${p.name} · ${p.term} · Archived` : `${p.name} · ${p.term}`;

  return (
    <Select
      value={value}
      /*
        The same view in the other program, not its front page. Somebody comparing two
        years' attendance asks for the other year's attendance; being dropped at a front page
        means finding the way again on every switch.
      */
      onValueChange={(id) => {
        // Typed as nullable because `value` is: the trigger sits on a placeholder wherever the
        // address names no program, and clearing the selection is not a navigation.
        if (id) router.push(sameViewInProgram(pathname, id));
      }}
      /*
        Without this the trigger renders the *value* — a program id — rather than the name,
        because `Select.Value` has no other way to know what the selected item was labelled.
        Any select whose value is not also its label needs it.
      */
      items={Object.fromEntries(ordered.map((p) => [p.id, label(p)]))}
    >
      <SelectTrigger className="w-full" aria-label="Select program">
        <School className="size-4 text-muted-foreground" />
        <SelectValue placeholder="Choose a program" />
        <ChevronsUpDown className="ml-auto size-3.5 text-muted-foreground" />
      </SelectTrigger>
      {/*
        Under the trigger, not over it. The default positioning puts the *selected* row on top of
        the trigger, so an instructor whose current program is third in the list opens the
        switcher onto a popup whose first two rows are above the top of the window and cannot be
        scrolled to. Anchoring the popup below the trigger starts the list at its first row, which
        is the only arrangement where every program is reachable.
      */}
      <SelectContent alignItemWithTrigger={false} align="start">
        <SelectGroup>
          {/*
            The term as well as the name, because a program runs every year under the same name:
            two rows both reading "Software Engineering Fellowship" are a switcher that cannot be
            used. The term is what tells them apart, so it belongs on the row and on the trigger —
            which is why it is in `items` above too.
          */}
          {ordered.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{p.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {p.archivedAt != null ? `${p.term} · Archived` : p.term}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

/**
 * The course's first letter, where every other row in the sidebar draws its icon. A book beside a
 * name the reader can already see says nothing; the collapsed sidebar is 48 pixels wide and shows
 * the icon alone, and that is where a row has to be recognisable. Two courses in one program whose
 * names begin with the same letter are told apart by the heading of the panel the row opens on
 * hover, which carries the full name.
 *
 * `size-4 shrink-0` is written out rather than inherited. `SidebarMenuButton` sizes its icons with
 * `[&_svg]:size-4 [&_svg]:shrink-0`, and those two rules are the only thing it does to an icon —
 * there is no colour rule and no margin rule for a text element to miss — so naming the same
 * 16-pixel square here lands in the same place a lucide icon does. `shrink-0` is what stops the
 * letter being squeezed once a long course name fills the row.
 *
 * The colour comes by inheritance, so the open course's letter darkens with the rest of its row.
 * `font-semibold` is set here deliberately, to outrank the `data-active:font-medium` the button
 * inherits down: the letter should not change weight when the course is opened.
 *
 * `aria-hidden`, because the letter is the first character of the name announced immediately after
 * it — without it a screen reader reads "F, Fullstack Software Engineering".
 */
function CourseInitial({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center text-sm font-semibold leading-none"
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

/**
 * The program's courses, each opening to its own six views.
 *
 * **A list rather than a picker**, which is the difference between choosing a course and being shown
 * what there is. A select answered "which one am I in" and hid the rest behind a click; an
 * instructor with three courses now reads all three, and the one they are working in shows what it
 * holds. It is the same shape a fellow's own sidebar has, and it is the shape for the same reason:
 * a flat list can say *which* course but has nothing to say which screen inside it.
 *
 * **Only the course being read expands in the list.** Three courses each showing six views is
 * eighteen rows to hold six destinations, and nobody is choosing among all of them at once — they
 * are in one course, looking for one of its parts.
 *
 * **In the collapsed rail every row answers a hover instead**, with that course's six views drawn
 * over the page beside it. The rail is 48 pixels of single letters: the group heading is hidden and
 * the in-list views are hidden with it, so without the panels a collapsed sidebar can name courses
 * and reach nothing inside them. One rule for every row, the open course included, is what makes it
 * predictable — the row under the pointer behaves the same way wherever the pointer came from.
 *
 * **The panel is drawn over the page rather than widening the rail.** `SidebarInset` is the flex
 * sibling of the sidebar's gap element, so a sidebar that grew on hover would re-lay out the main
 * column under it, and a gradebook of fifty columns would reflow every time the pointer crossed the
 * rail. Over the page nothing behind the panel moves at all.
 *
 * **Clicking a course keeps the view.** From course A's gradebook, course B's row goes to *its*
 * gradebook rather than to a front page, which is the one property the picker had that was worth
 * keeping: somebody comparing two courses' triage asks for the other one's triage. `sameViewInCourse`
 * decides, and where the view cannot travel — an assignment's queue belongs to one course — it lands
 * on settings rather than on an id the other course does not have.
 *
 * **Only this program's courses**, which is what keeps the list readable: courses are named for
 * what they teach and every year runs the same ones, so an unscoped list would hold four rows
 * reading "Fullstack Software Engineering" that nothing on the row could tell apart. Reaching another
 * year is the program switcher in the header.
 */
function CourseList({
  courses,
  selected,
  pathname,
}: {
  courses: StudentCourse[];
  selected: string | null;
  pathname: string;
}) {
  const { isMobile, state } = useSidebar();

  /*
    Archived courses last, and labelled. They belong in here — it is how somebody gets back into a
    course that has finished while the rest of the program runs on — but this is a list of
    places to work, and the ones still running are what it should open on.
  */
  const ordered = [
    ...courses.filter((course) => course.archivedAt == null),
    ...courses.filter((course) => course.archivedAt != null),
  ];

  /*
    Hover panels in the collapsed rail on a pointer device, and nowhere else.

    The collapsed rail is where a course is a single letter and nothing else — the group heading is
    gone, and the two rules on `SidebarMenuSub` hide the open course's views along with everybody
    else's. So it is the one state of the sidebar where the six views cannot be read at all, and
    the panel is the whole of the navigation rather than a second copy of it.

    The expanded sidebar needs no panel: it is 16rem of room that already lists the open course's
    views, and the panel would arrive over the top of them.

    On a phone the sidebar is a sheet opened by a tap. There is no hover to open a panel with, so it
    would be markup nothing could reach.
  */
  const panels = !isMobile && state === "collapsed";

  return (
    <SidebarMenu>
      {ordered.map((course) => (
        <CourseRow
          key={course.id}
          course={course}
          open={course.id === selected}
          panels={panels}
          pathname={pathname}
        />
      ))}
    </SidebarMenu>
  );
}

/**
 * One course's row, holding the state its hover panel needs.
 *
 * **The panel is controlled from here rather than left to hover alone, and the keyboard is why.**
 * The panel opens when the row takes focus, but Base UI portals the popup to the document, so
 * tabbing toward its links blurs the trigger and closes the panel before they can be reached — a
 * keyboard user could see the six views and never press one. The row therefore treats the panel
 * the way a menu treats a submenu: ArrowRight — the direction the panel visually sits — opens it
 * and moves focus onto its first link, Escape closes it and hands focus back to the row, and
 * Enter still navigates, exactly as a press does. Hover behaves as it always has; the controlled
 * state only adds the moves the pointer never needed.
 */
function CourseRow({
  course,
  open,
  panels,
  pathname,
}: {
  course: StudentCourse;
  open: boolean;
  panels: boolean;
  pathname: string;
}) {
  const note = courseNote(course);

  const [panelOpen, setPanelOpen] = React.useState(false);
  /** Set by ArrowRight alone: whether the next open should carry focus into the panel. */
  const [focusPanel, setFocusPanel] = React.useState(false);
  const popupRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLAnchorElement | null>(null);

  React.useEffect(() => {
    if (panelOpen && focusPanel) {
      popupRef.current?.querySelector<HTMLAnchorElement>("a")?.focus();
      setFocusPanel(false);
    }
  }, [panelOpen, focusPanel]);

  const link = <Link href={sameViewInCourse(pathname, course.id)} ref={triggerRef} />;

  return (
    <SidebarMenuItem>
      <PreviewCardPrimitive.Root
        open={panels && panelOpen}
        onOpenChange={(next, details) => {
          /*
            A close asked for while the reader stands inside the panel is the trigger blurring
            because focus moved *into* the panel — the one move the keyboard path exists for — so
            it is refused. Escape is the exception: it is the reader asking to leave, from either
            side, and it puts focus back on the row so the rail is not lost.
          */
          if (
            !next &&
            details.reason !== "escape-key" &&
            popupRef.current?.contains(document.activeElement)
          ) {
            return;
          }
          setPanelOpen(next);
          if (!next && details.reason === "escape-key") triggerRef.current?.focus();
        }}
      >
        <SidebarMenuButton
          isActive={open}
          /*
            The tooltip and the panel answer the same hover on the same 32-pixel button, so
            only one of them may be armed. The panel wins wherever it is drawn: its heading
            carries the course name the tooltip would have shown, and then six destinations
            the tooltip could not. Dropping it also takes `SidebarMenuButton`'s
            `TooltipTrigger` wrapper out of the row, leaving the preview card's trigger
            composed straight onto the link.
          */
          tooltip={panels ? undefined : courseLabel(course)}
          // `h-auto` because a noted row is two lines where every other one is one.
          className="h-auto py-1.5"
          aria-keyshortcuts={panels ? "ArrowRight" : undefined}
          onKeyDown={
            panels
              ? (event: React.KeyboardEvent) => {
                  if (event.key === "ArrowRight") {
                    event.preventDefault();
                    setPanelOpen(true);
                    setFocusPanel(true);
                  }
                }
              : undefined
          }
          /*
            The trigger is the link itself rather than the row around it, so that reaching
            the course by keyboard opens the panel the same way pointing at it does. Base UI
            composes the two through `render`, and the press still navigates: a preview card
            is the one popup that never opens on a click.
          */
          render={
            panels ? (
              <PreviewCardPrimitive.Trigger delay={250} closeDelay={200} render={link} />
            ) : (
              link
            )
          }
        >
          <CourseInitial name={course.name} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{course.name}</span>
            {note !== null && (
              <span className="truncate text-xs text-muted-foreground">{note}</span>
            )}
          </span>
        </SidebarMenuButton>

        {panels && <CourseViewPanel course={course} pathname={pathname} popupRef={popupRef} />}
      </PreviewCardPrimitive.Root>

      {open && (
        <SidebarMenuSub>
          {COURSE_VIEWS.map((view) => (
            <SidebarMenuSubItem key={view.segment}>
              <SidebarMenuSubButton
                isActive={isActiveCourseView(pathname, course.id, view.segment)}
                render={<Link href={view.href(course.id)} />}
              >
                <span>{view.title}</span>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
        </SidebarMenuSub>
      )}
    </SidebarMenuItem>
  );
}

/**
 * One course's six views, drawn over the page beside its row.
 *
 * **Portalled to the document rather than positioned inside the row.** Two things in the sidebar
 * would otherwise swallow it. `SidebarContent` scrolls, so it clips anything absolutely positioned
 * that reaches past its edge, and reaching past its edge is the whole point of this. And the rail
 * carries `data-collapsible="icon"`, which is what the two rules on `SidebarMenuSub` and
 * `SidebarMenuSubButton` match to hide the in-list views — a panel inside the rail would be hidden
 * by the very state it exists to serve. In the document it is outside the reach of both.
 *
 * **It names the course.** The panel is anchored to a row but detached from it, and it covers a
 * page that usually belongs to a different course, so the heading is what says whose gradebook the
 * second item is.
 *
 * **The view on display is marked**, on the one panel that can have one: the course the reader is
 * already in. In the collapsed rail this is the only place the sidebar says which of the six views
 * is the screen behind it, so a panel without the mark would list six destinations and leave the
 * reader to work out which one they were standing on. `aria-current` carries it to a screen reader.
 */
function CourseViewPanel({
  course,
  pathname,
  popupRef,
}: {
  course: StudentCourse;
  pathname: string;
  /** So the row can move focus onto the first link, and can tell whether focus stands inside. */
  popupRef: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <PreviewCardPrimitive.Portal>
      <PreviewCardPrimitive.Positioner
        className="isolate z-50 outline-none"
        side="right"
        align="start"
        /*
          Four pixels of gap, kept small deliberately: the pointer has to cross it to reach the
          panel, and every pixel of it is somewhere a slow diagonal can leave both the row and the
          panel and close what it was travelling to. The 200ms `closeDelay` on the trigger covers
          the rest of the trip.
        */
        sideOffset={4}
        alignOffset={-4}
        collisionPadding={12}
      >
        <PreviewCardPrimitive.Popup
          ref={popupRef}
          className="flex max-w-64 min-w-44 origin-(--transform-origin) flex-col rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
        >
          <p className="truncate px-2 py-1 text-xs font-medium text-muted-foreground">
            {courseLabel(course)}
          </p>
          {COURSE_VIEWS.map((view) => {
            const active = isActiveCourseView(pathname, course.id, view.segment);

            return (
              <Link
                key={view.segment}
                href={view.href(course.id)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-7 items-center rounded-md px-2 text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring",
                  active && "bg-accent font-medium text-accent-foreground",
                )}
              >
                {view.title}
              </Link>
            );
          })}
        </PreviewCardPrimitive.Popup>
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

/**
 * The views a program has, in the order they are offered.
 *
 * Fellows leads: the roster an instructor opens to find one fellow by name, and beside it as tabs
 * the Performance, Trends and Coaching readings the cohort meeting is run from. Attendance is
 * second, touched at a fixed time every morning. GCF is third, and **offered only by a program
 * that asks for the GCF**: the results belong to the fellow across the whole program rather than
 * to any one course, and a program without the requirement has nothing to show. The settings are
 * last because they are read at the start of a year and rarely after, and that is where enrolling
 * fellows and placing them in cohorts sit, beside the courses and the instructors.
 *
 * **Fellows is one view with tabs rather than a view per tab**, because both jobs an instructor
 * comes here for begin from the same list of people, and each tab has an address of its own so a
 * link can still name one. Attendance stays apart because taking it is the morning's operation
 * rather than a reading of the fellows.
 */
const PROGRAM_VIEWS = [
  { title: "Fellows", href: fellowsHref, icon: Users, segment: "fellows" },
  { title: "Attendance", href: attendanceHref, icon: CalendarCheck, segment: "attendance" },
  { title: "GCF", href: programGcfHref, icon: Gauge, segment: "gcf" },
  { title: "Settings", href: programSettingsHref, icon: Settings, segment: "settings" },
] as const;

/**
 * The six views a course has, in the order they are offered.
 *
 * They were tabs on one course page until the page had a header, a triage button, a tab bar, and a
 * row of counts competing for the same band of screen. As sidebar items each one is an address,
 * which is what lets the switcher keep the view across a change of course and what lets a link name
 * a screen rather than a page-plus-a-tab nobody can bookmark.
 *
 * Triage leads, because "what is waiting on me" is the question an instructor opens this
 * application to ask. Attendance and the roster are not here at all any more: a fellow arrives at
 * the building once and joins one roster, so both are the program's above.
 */
const COURSE_VIEWS = [
  { title: "Triage", href: triageHref, icon: ListChecks, segment: "triage" },
  { title: "Gradebook", href: gradebookHref, icon: BarChart3, segment: "gradebook" },
  { title: "Coursework", href: curriculumHref, icon: Layers, segment: "curriculum" },
  { title: "Lessons", href: instructorLessonsHref, icon: BookOpen, segment: "lessons" },
  { title: "Teams", href: teamsHref, icon: UsersRound, segment: "teams" },
  { title: "Settings", href: courseSettingsHref, icon: Settings, segment: "settings" },
] as const;

function MainNav({
  role,
  isAdmin,
  courses,
}: {
  role: Role;
  isAdmin: boolean;
  /** A fellow's sidebar *is* this list, so it comes down rather than being fetched twice. */
  courses: StudentCourse[];
}) {
  const pathname = usePathname();
  const activeCourseId = useActiveCourseId();
  const activeProgramId = useActiveProgramId();
  const trpc = useTRPC();
  // Already fetched for the breadcrumb, so this reads the cache: whether a program asks for the GCF.
  const { data: programs } = useSuspenseQuery(trpc.programs.listMine.queryOptions());

  if (role === "student") {
    return (
      <>
        <StudentWork pathname={pathname} />
        <StudentPrograms courses={courses} pathname={pathname} />
        <AdminGroup isAdmin={isAdmin} pathname={pathname} />
      </>
    );
  }

  /*
    Every scoped item points at the program or the course in the address, so navigating never
    changes which one you are in. They used to be a fixed `/instructor` and the *first* course in
    the list, which meant grading one course's queue and then clicking "Course" took you into a
    different one entirely.

    Only from an instructor address, though. `/courses/[courseId]` names a course too, and an
    instructor is sometimes reading one they do not teach — a colleague's course they are enrolled
    in — where every one of these would lead somewhere that refuses them. The switchers are
    unaffected: switching *out* of such a course is exactly what they are for.

    With nothing to scope them to the group is dropped rather than pointed at a guess, which is how
    this went wrong in the first place. "All programs" is always there, and the bare `/instructor`
    still resolves to a real course's triage for anybody who types it.
  */
  const inInstructorArea = pathname.startsWith("/instructor/");
  const navCourseId = inInstructorArea ? activeCourseId : null;
  /*
    The program of the address, from the program id in it or from the course in it. A course
    address names no program, so without the second half the program group would vanish on the
    screens an instructor uses most — and the sidebar would stop offering attendance exactly where
    it is opened every morning.

    `/profile` is the one address outside `/instructor` that keeps the group, from the program the
    Profile link carried there in its query string — see `useActiveProgramId`.
  */
  const navProgramId = inInstructorArea
    ? (activeProgramId ?? programOfCourse(courses, activeCourseId))
    : pathname === "/profile"
      ? activeProgramId
      : null;

  // Only this program's courses, for the reason `CourseSwitcher` records: every year runs
  // the same courses under the same names, so an unscoped list cannot be read.
  const programCourses = navProgramId
    ? courses.filter((course) => course.teaches && course.program.id === navProgramId)
    : [];

  return (
    <>
      {/*
        Its own group, above the two scopes and separated from them. Everything below is scoped to
        one program or one of its courses; this is the way out of all of them, and grouping
        it among them made it read as one more view of the program you were already in.
      */}
      <SidebarGroup>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={pathname === programsHref()}
              tooltip="All programs"
              render={<Link href={programsHref()} />}
            >
              <School />
              <span>All programs</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {/*
            Beside "All programs" rather than inside a program, because a rubric belongs to no
            program: the same four grade every repository assignment of every term, and one
            written for a resume is picked from the same list next year.
          */}
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={pathname.startsWith(rubricsHref())}
              tooltip="Rubrics"
              render={<Link href={rubricsHref()} />}
            >
              <NotebookPen />
              <span>Rubrics</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>

      {navProgramId && (
        <SidebarGroup>
          <SidebarSeparator className="mx-0 mb-2" />
          {/*
            No label. The switcher in the header names the program, and a heading reading
            "Program" over five items that are all this program would be a second, vaguer answer
            to a question already answered.
          */}
          <SidebarMenu>
            {PROGRAM_VIEWS.filter(
              (view) =>
                view.segment !== "gcf" ||
                programs.some((program) => program.id === navProgramId && program.gcfRequired),
            ).map((view) => (
              <SidebarMenuItem key={view.segment}>
                <SidebarMenuButton
                  isActive={isActiveProgramView(pathname, navProgramId, view.segment)}
                  tooltip={view.title}
                  render={<Link href={view.href(navProgramId)} />}
                >
                  <view.icon />
                  <span>{view.title}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
      )}

      {/*
        The program's courses, under a heading rather than behind a control.

        **Drawn whenever a program is known, whether or not a course is**, which is what makes
        it a list and not a picker: an instructor standing on the roster is shown what the year holds
        rather than an empty select. Nothing expands until one of them is open.
      */}
      {navProgramId && programCourses.length > 0 && (
        <SidebarGroup>
          <SidebarSeparator className="mx-0 mb-2" />
          <SidebarGroupLabel>Courses</SidebarGroupLabel>
          <CourseList courses={programCourses} selected={navCourseId} pathname={pathname} />
        </SidebarGroup>
      )}

      <AdminGroup isAdmin={isAdmin} pathname={pathname} />
    </>
  );
}

/** What the sidebar needs from `courses.listMine`. */
type StudentCourse = {
  id: string;
  name: string;
  /** The program the course belongs to, which is what the fellow's own list groups by. */
  program: { id: string; name: string; term: string; archivedAt: Date | null };
  archivedAt: Date | null;
  /** Null until somebody publishes the course, which is how a new one arrives. */
  publishedAt: Date | null;
  enrolledAs: "ACTIVE" | "REMOVED" | null;
  /** Whether the caller instructs the course's program, which scopes the course switcher. */
  teaches: boolean;
  /** The curriculum the course shows, which is whether a fellow's row offers Lessons. */
  curriculumId: string | null;
};

/**
 * The screen that spans a fellow's courses, above the courses themselves.
 *
 * **A group of one, and separated from the list below deliberately.** Everything under a program's
 * heading belongs to one program; this is the view across all of them, and putting it among
 * them would make it read as a course. It is where signing in lands and what the sidebar opens on,
 * because "what is due" is the question a fellow arrives with and no single course can answer it.
 *
 * The Notes screen will be the second item here.
 */
function StudentWork({ pathname }: { pathname: string }) {
  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={pathname === "/dashboard"}
            tooltip="Dashboard"
            render={<Link href="/dashboard" />}
          >
            <LayoutDashboard />
            <span>Dashboard</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}

/**
 * A fellow's programs, each holding its attendance and its courses.
 *
 * Most of their navigation, and every course they are in rather than a link to a list of them. It
 * replaced a single "My courses" item under a heading reading "Student", which spent a row telling
 * a reader who they were and then made reaching a course two clicks: one to a list, one to the
 * course.
 *
 * **Attendance sits beside the program's name rather than under a course**, which is the change the
 * program above the course made visible here. A fellow taking three courses that all meet on a
 * Tuesday used to have three attendance screens and three codes to type; there is one morning, so
 * there is one row. It comes first inside the group for the reason it leads the instructor's group
 * too — it is the one item touched at a fixed time every single morning.
 *
 * The courses beneath it are flat, each linking straight to its coursework. They used to expand to
 * show their screens, which existed only to reach attendance from inside a course; with attendance
 * a sibling of the courses there is nothing left underneath one to offer.
 *
 * **There is no screen listing a fellow's courses and no item pointing at one.** This is that list,
 * on every screen rather than on one of them, so a page whose whole purpose was navigating between
 * courses would be a row leading to a copy of the rows above it — and it was reachable only in the
 * one state this group cannot draw, which made it a screen a fellow saw once and never again.
 *
 * **Archived programs and courses stay, labelled**, exactly as the course itself labels them. A
 * program somebody has finished or been removed from is still theirs to read — that is what
 * removal being a status rather than a deletion is for — and one sitting here unlabelled among the
 * ones they are in would be the sidebar telling them something false.
 */
function StudentPrograms({ courses, pathname }: { courses: StudentCourse[]; pathname: string }) {
  const trpc = useTRPC();

  /*
    How many comments from a coach sit unopened under this fellow's goals, per program, for the
    badge on each Goals row. `useQuery` rather than suspense: the sidebar must never wait on it,
    and a count that arrives a moment late is a count rather than a blank rail.
  */
  const unread = useQuery(trpc.coaching.unreadGoalComments.queryOptions());
  const newComments = (programId: string) =>
    unread.data?.find((row) => row.programId === programId)?.count ?? 0;

  /*
    Grouped by program, current ones first and finished ones after, preserving the order
    `listMine` sent — the same ordering the instructor switchers apply and for the same reason: this
    is a list of places to work, and the ones still running are what it should open on.
  */
  const programs: StudentCourse["program"][] = [];
  const byProgram = new Map<string, StudentCourse[]>();

  for (const course of courses) {
    const existing = byProgram.get(course.program.id);
    if (existing) {
      existing.push(course);
    } else {
      programs.push(course.program);
      byProgram.set(course.program.id, [course]);
    }
  }

  const ordered = [
    ...programs.filter((program) => program.archivedAt == null),
    ...programs.filter((program) => program.archivedAt != null),
  ];

  /*
    Nothing to group, which is where a fellow starts: signed in, on nobody's roster yet. The GCF is
    all this group has left to offer, and the dashboard they are already on is what explains the
    empty sidebar — a row leading to a second screen saying the same thing would be one more place
    to go and nothing more to read.
  */
  if (ordered.length === 0) {
    return (
      <SidebarGroup>
        <StudentGcf pathname={pathname} />
      </SidebarGroup>
    );
  }

  return (
    <>
      {ordered.map((program) => {
        const programCourses = byProgram.get(program.id) ?? [];
        const attendance = myAttendanceHref(program.id);
        const goals = myGoalsHref(program.id);

        return (
          <SidebarGroup key={program.id}>
            {/*
              The term in the heading, because a program runs every year under the same
              name and somebody repeating one would otherwise see two identical headings. Archived
              is said here rather than on every course beneath it: it is a fact about the whole
              program, and repeating it per course would say the same thing four times.
            */}
            <SidebarGroupLabel>
              {program.archivedAt != null
                ? `${program.name} · ${program.term} · Archived`
                : `${program.name} · ${program.term}`}
            </SidebarGroupLabel>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={pathname === attendance}
                  tooltip={`Attendance · ${program.term}`}
                  render={<Link href={attendance} />}
                >
                  <CalendarCheck />
                  <span>Attendance</span>
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={pathname === goals}
                  tooltip={
                    newComments(program.id) > 0
                      ? `Goals · ${program.term} · ${newComments(program.id)} new ${newComments(program.id) === 1 ? "comment" : "comments"}`
                      : `Goals · ${program.term}`
                  }
                  render={<Link href={goals} />}
                >
                  <Target />
                  <span>Goals</span>
                </SidebarMenuButton>
                {newComments(program.id) > 0 && (
                  <SidebarMenuBadge>{newComments(program.id)}</SidebarMenuBadge>
                )}
              </SidebarMenuItem>

              {programCourses.map((course) => {
                const note = courseNote(course);
                const base = `/courses/${course.id}`;
                const lessons = courseLessonsHref(course.id);
                const inLessons = pathname === lessons || pathname.startsWith(`${lessons}/`);

                return (
                  <SidebarMenuItem key={course.id}>
                    <SidebarMenuButton
                      /*
                        Prefix, not equality. A fellow reading one assignment is deeper inside the
                        course and is still inside it — an exact match would leave every row in the
                        sidebar dark and the reader nowhere.
                      */
                      isActive={pathname === base || pathname.startsWith(`${base}/`)}
                      /*
                        The full name, because the label truncates and the collapsed sidebar shows
                        nothing else. The term is not repeated — the heading above carries it.
                      */
                      tooltip={note ? `${course.name} · ${note}` : course.name}
                      // `h-auto` because this row is two lines wherever there is a note to show.
                      className="h-auto py-1.5"
                      render={<Link href={base} />}
                    >
                      <CourseInitial name={course.name} />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{course.name}</span>
                        {note && (
                          <span className="truncate text-xs text-muted-foreground">{note}</span>
                        )}
                      </span>
                    </SidebarMenuButton>
                    {/*
                      Under the course rather than beside it, because the lessons are this
                      course's: another course of the same program may teach another curriculum.
                      Only a course with a curriculum has the row.
                    */}
                    {course.curriculumId && (
                      <SidebarMenuSub>
                        <SidebarMenuSubItem>
                          <SidebarMenuSubButton
                            isActive={inLessons}
                            render={<Link href={lessons} />}
                          >
                            <BookOpen />
                            <span>Lessons</span>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      </SidebarMenuSub>
                    )}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        );
      })}

      <SidebarGroup>
        <StudentGcf pathname={pathname} />
      </SidebarGroup>
    </>
  );
}

/**
 * The GCF, outside every program.
 *
 * **A record that follows a person rather than a program.** CodeSignal has no idea what a
 * program is, a fellow sits the assessment on their own schedule, and somebody who repeats a
 * year should find one history rather than two halves of it. So `/gcf` names no scope at all, and
 * it sits in its own group beneath every program rather than under any one program's heading,
 * which would be claiming a result belonged to that year.
 */
function StudentGcf({ pathname }: { pathname: string }) {
  const trpc = useTRPC();
  const { data: programs } = useSuspenseQuery(trpc.programs.listMine.queryOptions());
  // Offered only to a fellow one of whose programs asks for the GCF; see `GcfRequirement`.
  if (!programs.some((program) => program.enrolledAs !== null && program.gcfRequired)) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={pathname === gcfHref()}
          tooltip="My GCF results"
          render={<Link href={gcfHref()} />}
        >
          <Gauge />
          <span>My GCF</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/**
 * Why a course is in the list but not one somebody is currently in, or null when it is.
 *
 * Removal wins over archiving when both are true, because it is the fact about *this reader*: a
 * program that ended is something everybody in it shares, and having left one is not.
 *
 * **Unpublished is last, and it is the instructor's note.** A course arrives unpublished and stays
 * that way until somebody publishes it, so without this an instructor who has just created one
 * reads a row indistinguishable from a running course while no fellow on the roster can see it at
 * all. It comes after archiving because a course that is both is finished rather than not started,
 * and "Not published" on last year's work would read as a task left undone — the precedence the
 * program's own course list already uses. A fellow never meets this case: `courses.listMine` gives
 * them published courses only.
 */
function courseNote(course: StudentCourse): string | null {
  if (course.enrolledAs === "REMOVED") return "No longer enrolled";
  if (course.archivedAt != null) return "Archived";
  if (course.publishedAt == null) return "Not published";
  return null;
}

/**
 * A course's name with its note, for the two places that have one line to say both.
 *
 * The collapsed rail's tooltip and its hover panel's heading, neither of which has the second line
 * the expanded row puts the note on.
 */
function courseLabel(course: StudentCourse): string {
  const note = courseNote(course);
  return note === null ? course.name : `${course.name} · ${note}`;
}

/**
 * Which sidebar item the current address belongs to, for a program's three views.
 *
 * **Attendance owns the day drill-down beneath it**, so the item stays lit while an instructor
 * corrects an earlier morning rather than going blank on the one screen reached from it.
 *
 * **Fellows owns the records under `/students/[studentId]`** for the same reason: a record is one
 * row of the Fellows screen, and the tabs on it are the screen's tabs, so an instructor reading
 * one fellow after another is still on Fellows.
 */
function isActiveProgramView(pathname: string, programId: string, segment: string): boolean {
  const base = `/instructor/programs/${programId}`;

  if (segment === "fellows" && pathname.startsWith(`${base}/students/`)) return true;

  return pathname === `${base}/${segment}` || pathname.startsWith(`${base}/${segment}/`);
}

/**
 * Which sidebar item the current address belongs to, for a course's six views.
 *
 * Two segments need more than a prefix test. **Curriculum** covers its own list *and* every screen
 * filed under it — one assignment's grading queue, its edit form, the new-assignment form — because
 * those are reached from it and highlighting nothing while you grade would make the sidebar go
 * blank exactly where an instructor spends the most time. **Triage** owns the bare course
 * address, which redirects to it, so the item is lit before the redirect resolves rather than
 * flickering off and on.
 *
 * A fellow's work under `/students/[studentId]` deliberately matches nothing, for the reason the
 * program version above records.
 */
function isActiveCourseView(pathname: string, courseId: string, segment: string): boolean {
  const base = `/instructor/courses/${courseId}`;

  if (segment === "triage" && pathname === base) return true;

  return pathname === `${base}/${segment}` || pathname.startsWith(`${base}/${segment}/`);
}

/**
 * Who may teach at all, which is a different kind of capability from everything above it:
 * those are scoped to a program, and this decides who gets one.
 *
 * Hidden from an instructor, and that is presentation only — `/admin` reads through
 * `adminProcedure`, so an instructor who types the URL is refused by the procedures rather than
 * by this component having declined to draw a link. Offering a link that leads to a refusal is
 * the thing worth avoiding here; the refusal itself is not this file's job.
 */
function AdminGroup({ isAdmin, pathname }: { isAdmin: boolean; pathname: string }) {
  if (!isAdmin) return null;

  return (
    <SidebarGroup>
      <SidebarSeparator className="mx-0 mb-2" />
      <SidebarGroupLabel>Admin</SidebarGroupLabel>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={STAFF_TABS.some((tab) => pathname === staffHref(tab))}
            tooltip="Staff"
            render={<Link href={staffHref()} />}
          >
            <ShieldCheck />
            <span>Staff</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={pathname === competenciesHref()}
            tooltip="Competencies"
            render={<Link href={competenciesHref()} />}
          >
            <ListChecks />
            <span>Competencies</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={pathname === skillsAdminHref()}
            tooltip="Skills"
            render={<Link href={skillsAdminHref()} />}
          >
            <Target />
            <span>Skills</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={pathname.startsWith(coachingFormsHref())}
            tooltip="Coaching forms"
            render={<Link href={coachingFormsHref()} />}
          >
            <ClipboardList />
            <span>Coaching forms</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={pathname === adminLessonsHref()}
            tooltip="Lessons"
            render={<Link href={adminLessonsHref()} />}
          >
            <BookOpen />
            <span>Lessons</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}

function UserMenu({
  person,
  program,
}: {
  person: {
    displayName: string | null;
    email: string | null;
    githubUsername: string | null;
    avatarUrl: string | null;
  };
  /** The program the sidebar has selected, carried to `/profile` so that it stays selected there. */
  program: string | null;
}) {
  const router = useRouter();

  // The screen the reader is on when they open the menu, which is the one useful thing a bug
  // report cannot be expected to name for itself. Read here rather than passed in: this component
  // already sits inside `ShellSidebar`'s Suspense boundary, which is what reading the address
  // requires under Cache Components.
  //
  // The query string matters as much as the path — it is where the gradebook keeps the cohort it
  // is filtered to and the grading queue keeps the submission it has open. `feedbackFormUrl` says
  // which addresses this cannot reach and what the form does about them.
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Signing out clears the Supabase session cookie; the redirect is a fallback for the
  // rare case the proxy has already served this page from cache.
  const signOut = async () => {
    await createClient().auth.signOut();
    router.push("/auth/login");
    router.refresh();
  };

  const name = person.displayName ?? person.email ?? "Your account";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            /*
              Collapsed, this is one 32-pixel square and nothing else — the same shape the brand
              above it and every navigation item take, and the same shape the footer has room
              for. The icon-width sidebar is 3rem with 8 pixels of footer padding on each side,
              which leaves exactly the width of the avatar: the horizontal padding has to go, or
              the square is pushed 6 pixels past the sidebar on both sides and reads as being
              oversized rather than as overflowing.
            */
            className="flex w-full items-center gap-2 rounded-md p-1.5 text-left outline-none transition-colors group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <PersonAvatar
          name={name}
          src={photoSrc(person)}
          square
          className="size-8 shrink-0"
          fallbackClassName="text-xs"
        />
        {/*
          The name, the address and the chevron are all gone when collapsed, for the reason the
          brand's wordmark is: there is no width for them. The chevron in particular has nothing
          to shrink into — it is `shrink-0`, so it does not compress, it simply hangs outside the
          sidebar's right edge.
        */}
        <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
          <p className="truncate text-sm font-medium text-sidebar-foreground">{name}</p>
          <p className="truncate text-xs text-muted-foreground">{person.email}</p>
        </div>
        <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-(--anchor-width) min-w-56" side="top" align="start">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="text-xs font-normal text-muted-foreground">
              {person.githubUsername ? "Signed in as" : "No GitHub account linked"}
            </span>
            {person.githubUsername && (
              <>
                <br />@{person.githubUsername}
              </>
            )}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {/*
          The way to the Profile screen, and the only one. It belongs here rather than in the
          navigation above because everything up there is a place to work — a program, a course, a
          queue — and this is the account those are being worked in. It is also where the name and
          the address already are, two lines up on the trigger, so it is where somebody who wants to
          change one of them looks first.
        */}
        <DropdownMenuGroup>
          <DropdownMenuItem
            render={
              <Link
                href={program ? `/profile?program=${encodeURIComponent(program)}` : "/profile"}
              />
            }
          >
            <UserRound />
            Profile
          </DropdownMenuItem>
          {/*
            Beside Profile rather than in the navigation above, for that item's own reason:
            everything up there is a place to work, and this is neither a place nor work.

            A new tab, which is the whole point of pre-filling the screen — the reader is
            reporting something about the page they are looking at, and sending them away from it
            to describe it would be the one thing this must not do.
          */}
          <DropdownMenuItem
            render={
              <a
                href={feedbackFormUrl({ pathname, search: searchParams.toString() })}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            <MessageSquarePlus />
            Send feedback
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={signOut} variant="destructive">
            <LogOut />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

/**
 * The frame, which reads nothing.
 *
 * The sidebar and the breadcrumb both need the signed-in profile and the caller's
 * courses, and with Cache Components a layout that reads uncached data blocks every page
 * beneath it — the build refuses it outright. So the two data-dependent pieces sit
 * behind their own Suspense boundaries and `children` streams independently of both. A
 * page is never waiting on the chrome around it.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      {/*
        Renders nothing and is here for its effect, in a boundary of its own for the reason the
        three below have theirs: it reads the address, which is uncached, and a layout that reads
        uncached data outside a boundary blocks every page under it — the build refuses it outright.
      */}
      <React.Suspense fallback={null}>
        <RememberPlace />
      </React.Suspense>

      <React.Suspense fallback={<ShellSidebarFallback />}>
        <ShellSidebar />
      </React.Suspense>

      {/*
        `min-w-0`, and it is the whole reason a wide table scrolls rather than the page.

        `SidebarInset` is a flex item of the provider's row, and a flex item's `min-width: auto`
        resolves to its content-based minimum — so the gradebook's fifty columns pushed this
        wider than the viewport, and everything measured against it went with them. The window
        scrolled sideways instead of the table: the header's theme toggle left the screen, the
        search box and the New assignment button were cut off, and the gradebook's sticky
        Student column stuck to a scroll that was not the one moving, so it slid over the
        sidebar. `w-full` does not prevent any of that — it sets the basis and leaves the
        minimum alone.

        With a floor of zero the width is definite at every level below, which is what lets the
        `overflow-x-auto` around each table be the thing that scrolls.
      */}
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80">
          <SidebarTrigger className="-ml-1" />
          {/*
            `data-vertical:self-center` replaces the separator's own `self-stretch`, which with a
            fixed height does not stretch and leaves the line at the top of the header.
          */}
          <Separator orientation="vertical" className="mr-1 h-4 data-vertical:self-center" />
          <React.Suspense fallback={<div className="min-w-0 flex-1" />}>
            <ShellBreadcrumb />
          </React.Suspense>
          <div className="flex items-center gap-2">
            {/*
              In a boundary of its own for the reason the breadcrumb is in one: it reads the address
              and the caller's lists. Nothing is drawn until they arrive, which is the moment the
              sidebar and the breadcrumb appear as well.
            */}
            <React.Suspense fallback={null}>
              <ShellSearch />
            </React.Suspense>
            <ThemeToggle />
          </div>
        </header>
        {/*
          Below the header and above everything else, in its own boundary for the same reason the
          sidebar and breadcrumb are in theirs: it reads the session, and a layout that reads
          uncached data blocks every page beneath it. The fallback is nothing at all — an empty
          strip flashing in on every navigation would be worse than the banner arriving a moment
          after the page, and it renders nothing in the overwhelmingly common case anyway.
        */}
        <React.Suspense fallback={null}>
          <ViewAsBanner />
        </React.Suspense>
        {/*
          `clip` rather than `hidden`. Both stop a wide child widening the page sideways, but
          `hidden` also makes this element a scroll container, and a sticky element sticks to its
          nearest scroll container — so a sticky outline inside a page stuck to `main`, which never
          scrolls, and never moved. `clip` clips without becoming anything's scroll container, so
          sticky children here measure against the viewport, where the page actually scrolls.
        */}
        {/*
          `--outline-chrome` is the height of everything stuck above a page's content: the 3.5rem
          header, and the View-as banner when one shows, whose height `ViewAsBanner` publishes.
          Everything a page sticks reads it, and a layout that sticks a bar of its own — the
          lessons — raises it for its pages.
        */}
        <main className="flex-1 overflow-x-clip [--outline-chrome:calc(3.5rem_+_var(--view-as-banner,0px))]">
          {children}
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}

/**
 * Records the instructor view being read, so that `/instructor` can return to it next time.
 *
 * **In the shell rather than on each screen**, because it has to happen on every one of them and a
 * screen that forgot would quietly lose the reader's place rather than fail. It costs nothing on
 * the screens it does not apply to: `viewPlaceOf` returns null for every fellow-facing address
 * and for the two instructor screens that light no sidebar item, and null writes nothing.
 *
 * **A component rather than a hook called by `AppShell`**, so that reading the address happens
 * inside a Suspense boundary. `AppShell` itself reads nothing, and that is deliberate: with Cache
 * Components a layout that reads uncached data delays every page beneath it.
 *
 * **A cookie written by the browser**, the way `sidebar_state` is in `components/ui/sidebar.tsx`.
 * The alternative was a column on `Profile` and a mutation, which would have made a network request
 * of every navigation to remember something a redirect reads once a day. Not `httpOnly`, because
 * this is what writes it; nothing trusts it, and `/instructor` re-checks the course or program it
 * names against the caller's own list before going there.
 *
 * The trade is that it is remembered per browser. Signing in somewhere new falls back to the guess
 * `/instructor` has always made, which is the right thing for it to do anyway.
 */
function RememberPlace(): null {
  const pathname = usePathname();

  React.useEffect(() => {
    const place = viewPlaceOf(pathname);
    if (!place) return;

    document.cookie = `${LAST_PLACE_COOKIE}=${place.href}; path=/; max-age=${LAST_PLACE_MAX_AGE}; samesite=lax`;
  }, [pathname]);

  return null;
}

/** The sidebar's shape while the profile, the program list and the course list are in flight. */
function ShellSidebarFallback() {
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <ShellBrand />
      </SidebarHeader>
      <SidebarContent />
    </Sidebar>
  );
}

function ShellBrand() {
  return (
    <div className="flex items-center gap-2 px-1.5 py-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
        <GraduationCap className="size-5" />
      </div>
      <div className="min-w-0 group-data-[collapsible=icon]:hidden">
        <p className="truncate text-sm font-semibold leading-tight text-sidebar-foreground">
          Marcy LMS
        </p>
      </div>
    </div>
  );
}

function ShellSidebar() {
  const trpc = useTRPC();
  const { data: profile } = useSuspenseQuery(trpc.me.queryOptions());
  const { data: courses } = useSuspenseQuery(trpc.courses.listMine.queryOptions());
  /*
    Both lists, because the sidebar has two scopes to name and neither payload holds the other's
    facts. `courses.listMine` carries each course's program, which is what resolves the
    program of a course address; it cannot carry one that has no courses yet, and an
    instructor setting one up needs its roster and its settings before it does.
  */
  const { data: programs } = useSuspenseQuery(trpc.programs.listMine.queryOptions());

  // Read from the profile rather than the URL. A student who typed an instructor
  // address would otherwise be shown instructor navigation, and every page behind it
  // would refuse them — which is a worse answer than not offering the link.
  const role: Role =
    profile?.role === "INSTRUCTOR" || profile?.role === "ADMIN" ? "instructor" : "student";

  // Separate from `role` rather than a third value in it, because an admin is an instructor who
  // can also do one more thing. Folding it into `role` would make every `role === "instructor"`
  // check in here silently exclude admins.
  const isAdmin = profile?.role === "ADMIN";

  /*
    Read here as well as in `MainNav`, because the switcher sits in the header and the groups sit
    in the content — two components, one answer. Both are hooks over the pathname, so this costs
    nothing beyond the parse.
  */
  const activeCourseId = useActiveCourseId();
  const activeProgramId = useActiveProgramId();
  const selectedProgram = activeProgramId ?? programOfCourse(courses, activeCourseId);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <ShellBrand />
        {/*
          Instructors only. A student's courses are the sidebar itself, a few rows down, so a
          switcher here would be a second control over the same list.
        */}
        {role === "instructor" && (
          <div className="group-data-[collapsible=icon]:hidden">
            <ProgramSwitcher programs={programs} selected={selectedProgram} />
          </div>
        )}
      </SidebarHeader>
      <SidebarContent>
        <MainNav role={role} isAdmin={isAdmin} courses={courses} />
      </SidebarContent>
      <SidebarFooter>
        <SidebarSeparator className="mx-0" />
        {/* Instructors only, because only an instructor's sidebar has a program selected to keep. */}
        {profile && (
          <UserMenu person={profile} program={role === "instructor" ? selectedProgram : null} />
        )}
      </SidebarFooter>
    </Sidebar>
  );
}

/**
 * The Search button, given what it searches.
 *
 * **Here rather than in `components/site-search.tsx`**, because which program the reader is in is
 * worked out by this file's `useActiveProgramId`, `useActiveCourseId` and `programOfCourse`, and
 * search has to agree with the sidebar about it. The three lists are the ones the sidebar has
 * already fetched, so reading them here makes no request.
 *
 * The sidebar's own lists of views are passed down, so search lists every page the sidebar does.
 */
function ShellSearch() {
  const trpc = useTRPC();
  const { data: profile } = useSuspenseQuery(trpc.me.queryOptions());
  const { data: courses } = useSuspenseQuery(trpc.courses.listMine.queryOptions());
  const { data: programs } = useSuspenseQuery(trpc.programs.listMine.queryOptions());
  const activeCourseId = useActiveCourseId();
  const activeProgramId = useActiveProgramId();

  // The sidebar's rule: the role from the profile, never from the address.
  const role: Role =
    profile?.role === "INSTRUCTOR" || profile?.role === "ADMIN" ? "instructor" : "student";

  const scope = searchScope({
    role,
    programs,
    courses,
    addressProgramId: activeProgramId ?? programOfCourse(courses, activeCourseId),
  });

  return (
    <SiteSearch
      role={role}
      isAdmin={profile?.role === "ADMIN"}
      scope={scope}
      programViews={PROGRAM_VIEWS}
      courseViews={COURSE_VIEWS}
    />
  );
}

function ShellBreadcrumb() {
  const trpc = useTRPC();
  const { data: courses } = useSuspenseQuery(trpc.courses.listMine.queryOptions());
  const { data: programs } = useSuspenseQuery(trpc.programs.listMine.queryOptions());
  const crumbs = useBreadcrumbs(courses, programs);

  const listRef = React.useRef<HTMLOListElement>(null);
  const [hidden, setHidden] = React.useState({ before: false, after: false });

  const measureHidden = React.useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const before = list.scrollLeft > 0;
    // A pixel of slack, because a zoomed page reports fractional widths that never quite meet.
    const after = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
    setHidden((current) =>
      current.before === before && current.after === after ? current : { before, after },
    );
  }, []);

  /*
    The page you are on is the crumb that matters most, so a trail too wide for the header opens
    scrolled to its end, and the earlier crumbs are what you scroll back to. Keyed on the labels
    rather than on `crumbs`, which is a new array every render: keyed on that, every render would
    snap the trail back to the end while somebody was scrolling it. A label that resolves after
    its query loads changes the key too, which is right, because it changes the width.
  */
  const trail = crumbs.map((crumb) => crumb.label).join("\u0000");
  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollLeft = list.scrollWidth;
    measureHidden();
  }, [trail, measureHidden]);

  // Resizing the window changes how much of the trail fits without scrolling it.
  React.useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(measureHidden);
    observer.observe(list);
    return () => observer.disconnect();
  }, [measureHidden]);

  const fade =
    hidden.before || hidden.after
      ? `linear-gradient(to right, ${hidden.before ? "transparent" : "black"}, black 1.5rem, black calc(100% - 1.5rem), ${hidden.after ? "transparent" : "black"})`
      : undefined;

  return (
    <Breadcrumb className="flex min-w-0 flex-1 items-center gap-1.5">
      {/*
        One line that scrolls sideways when the trail is wider than the header, rather than
        wrapping or cutting labels short. The header has a fixed height, so a wrapped second line
        would spill out of it, and a truncated label can hide the one word that tells two courses
        apart. The bar is hidden because it would be drawn across the labels themselves.

        The trail fades out on the side the hidden crumbs are on. With the scrollbar hidden,
        nothing else shows that the trail continues, and a cut-off label would read as the whole
        of it.
      */}
      <BreadcrumbList
        ref={listRef}
        onScroll={measureHidden}
        style={{ maskImage: fade }}
        className="no-scrollbar min-w-0 flex-1 flex-nowrap overflow-x-auto whitespace-nowrap"
      >
        {crumbs.map((crumb, i) => {
          const isLast = i === crumbs.length - 1;
          return (
            <React.Fragment key={`${crumb.label}-${i}`}>
              <BreadcrumbItem>
                {isLast || !crumb.href ? (
                  <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<Link href={crumb.href} />}>{crumb.label}</BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {!isLast && <BreadcrumbSeparator />}
            </React.Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
