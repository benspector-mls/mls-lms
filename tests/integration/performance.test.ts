/**
 * The roster's Performance tab: which of each fellow's figures fall under a bar, read through the
 * procedure.
 *
 * Run with `npm run test:integration`.
 *
 * The rule itself is `tests/lib/programs/performance.test.ts`, which runs on every save. What this
 * adds is that the procedure feeds the rule the right figures from real rows, combined here by
 * `standingAcross` the way the screen combines them when every course is shown: that past-due work
 * counts, that closed mornings count, that work and mornings outside the chosen dates count in the
 * whole term and not in the dates, that a test student is not measured, that the cohort picker
 * narrows the list, and that a fellow with full attendance who has been late three mornings
 * running is not meeting the bar. It also covers saving a program's bars, which every figure reads.
 */
import { DEFAULT_BARS } from "@/lib/programs/bars";
import { standingAcross } from "@/lib/programs/performance";
import { dateColumnFor } from "@/lib/school-time";
import { createCallerFactory } from "@/trpc/init";
import { appRouter } from "@/trpc/routers/_app";

import { makeAccount, makeAssignment, makeSubmission, makeWorld, type World } from "./fixtures";
import { withRollback } from "./transaction";

const factory = createCallerFactory(appRouter);

/** A number no real deployment will reach, and different from the test-student suite's. */
const FAKE_NUMBER = 999_002;

/** Five closed mornings, early in September, well behind any clock this suite runs against. */
const DAYS = ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04", "2026-09-07"];

/**
 * The dates every figure is counted over. The procedure defaults them to the fourteen days ending
 * today, which would leave every morning and due date above outside them, so the test names dates
 * that hold them rather than dating the fixtures from today's clock.
 */
const WINDOW = { from: "2026-09-01", to: "2026-09-11" };

describe("reading a roster for the Performance tab", () => {
  const tx = withRollback();

  let world: World;
  let cohortId: string;
  const ids = { clean: "", missing: "", lateLately: "", newcomer: "", test: "" };

  const asInstructor = () =>
    factory({ db: tx(), user: { id: world.instructorId }, viewingAs: null } as never);

  beforeAll(async () => {
    world = await makeWorld(tx(), { students: 5 });
    const [clean, missing, lateLately, newcomer, test] = world.students;
    ids.clean = clean!.studentId;
    ids.missing = missing!.studentId;
    ids.lateLately = lateLately!.studentId;
    ids.newcomer = newcomer!.studentId;
    ids.test = test!.studentId;

    await tx().profile.update({
      where: { id: ids.test },
      data: { testStudentNumber: FAKE_NUMBER },
    });

    /*
      Joined in January, except the newcomer, who joined today. Attendance does not read when a
      fellow enrolled, so the newcomer's mornings are excused below, which is how an instructor
      handles a late joiner. The enrollment dates still matter to the work columns.
    */
    for (const enrollment of [clean!, missing!, lateLately!, test!]) {
      await tx().enrollment.update({
        where: { id: enrollment.id },
        data: { createdAt: new Date("2026-01-05T12:00:00Z") },
      });
    }

    const cohort = await tx().cohort.create({
      data: { programId: world.programId, name: "Integration Performance Cohort" },
      select: { id: true },
    });
    cohortId = cohort.id;
    await tx().enrollment.update({ where: { id: clean!.id }, data: { cohortId } });

    /*
      Four assignments, all past due. Everybody but the missing fellow and the newcomer hands each
      one in on time. One of the clean fellow's is graded, as complete, so the completion figure has
      something to count and the one graded item is read as green. One of the late fellow's is
      graded as incomplete. The rest wait on a grade and are left out of it.
    */
    for (const index of [0, 1, 2, 3]) {
      const assignment = await makeAssignment(tx(), {
        courseId: world.courseId,
        courseUnitId: world.unitId,
        dueAt: new Date("2026-09-10T23:00:00Z"),
      });
      for (const studentId of [ids.clean, ids.lateLately, ids.test]) {
        await makeSubmission(tx(), {
          assignmentId: assignment.id,
          studentId,
          submittedAt: new Date("2026-09-09T12:00:00Z"),
          graded:
            index !== 0
              ? undefined
              : studentId === ids.clean
                ? { score: 9, possible: 10, isComplete: true }
                : studentId === ids.lateLately
                  ? { score: 2, possible: 10, isComplete: false }
                  : undefined,
        });
      }
    }

    /*
      Five mornings. The clean and missing fellows are present at all five. The fellow who has
      slipped is present at the first two and late at the last three, which keeps their rate at
      100 percent — late counts as attending — and trips the lateness clause of the drift rule.
    */
    for (const [index, day] of DAYS.entries()) {
      const session = await tx().attendanceSession.create({
        data: {
          programId: world.programId,
          date: dateColumnFor(day),
          startedAt: new Date(`${day}T13:00:00Z`),
          endsAt: new Date(`${day}T23:00:00Z`),
          endedAt: new Date(`${day}T23:00:00Z`),
          lateAfterMinutes: 5,
          codeSecret: "a".repeat(64),
        },
        select: { id: true },
      });

      const statuses = [
        [clean!.id, "PRESENT"],
        [missing!.id, "PRESENT"],
        [lateLately!.id, index < 2 ? "PRESENT" : "LATE"],
        [newcomer!.id, "EXCUSED"],
        [test!.id, "PRESENT"],
      ] as const;

      for (const [enrollmentId, status] of statuses) {
        await tx().attendanceRecord.create({
          data: {
            sessionId: session.id,
            programId: world.programId,
            enrollmentId,
            status,
            source: "INSTRUCTOR",
          },
        });
      }
    }
  });

  const read = async (cohort = "all") =>
    (await asInstructor().programs.performance({ programId: world.programId, cohort, ...WINDOW }))
      .fellows;
  /**
   * One fellow, with their standing across every course, as the screen computes it with no course
   * filter chosen. The procedure sends per-course readings; `standingAcross` is what combines them.
   */
  const fellow = async (studentId: string) => {
    const data = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
      ...WINDOW,
    });
    const row = data.fellows.find((candidate) => candidate.student.id === studentId);
    return (
      row && {
        ...row,
        bars: data.bars,
        standing: standingAcross(row.attendance, data.courses, row.courses, data.bars),
      }
    );
  };

  it("a fellow on time and here every morning meets the bar", async () => {
    const row = await fellow(ids.clean);
    expect(row?.standing.bands).not.toContain("red");
    expect(row?.standing.dates.onTime).toEqual({ onTime: 4, submitted: 4, due: 4 });
    expect(row?.attendance.dates).toMatchObject({ missed: 0, missedOf: 5, late: 0 });
  });

  it("starts the whole term at the first session or deadline", async () => {
    const { termStart } = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
    });
    expect(termStart).toBe(DAYS[0]);
  });

  /*
    Dates that end before the deadlines and hold only the first three mornings: the work and the
    other two mornings are in the whole term and not in the dates.
  */
  it("counts work and mornings outside the dates in the whole term only", async () => {
    const data = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
      from: "2026-09-01",
      to: "2026-09-03",
    });
    const row = data.fellows.find((candidate) => candidate.student.id === ids.clean)!;
    expect(row.courses[world.courseId]?.dates.onTime).toEqual({ onTime: 0, submitted: 0, due: 0 });
    expect(row.courses[world.courseId]?.term.onTime).toEqual({ onTime: 4, submitted: 4, due: 4 });
    expect(row.attendance.dates).toMatchObject({ missedOf: 3 });
    expect(row.attendance.term).toMatchObject({ missedOf: 5 });
  });

  it("the grid draws a band for the course that has released work", async () => {
    const { courses } = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
    });
    expect(courses).toEqual([
      expect.objectContaining({
        id: world.courseId,
        hasWork: true,
        hasChecks: false,
        archived: false,
      }),
    ]);
  });

  it("says whether the program is over, which decides the default courses", async () => {
    const { programArchived } = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
    });
    expect(programArchived).toBe(false);
  });

  it("and a completion column for the one kind of unit with released work", async () => {
    const { courses } = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
    });
    expect(courses[0]?.categories).toEqual(["MODULE"]);
  });

  it("each fellow carries that course's on-time count", async () => {
    const row = await fellow(ids.missing);
    expect(row?.courses[world.courseId]?.dates.onTime).toEqual({
      onTime: 0,
      submitted: 0,
      due: 4,
    });
  });

  it("completion counts graded work only, and leaves out work waiting on a grade", async () => {
    const row = await fellow(ids.clean);
    expect(row?.standing.dates.completion.MODULE).toEqual({ complete: 1, possible: 1 });
  });

  it("counts one item graded incomplete, and reads it as under the bar", async () => {
    const row = await fellow(ids.lateLately);
    expect(row?.standing.dates.completion.MODULE).toEqual({ complete: 0, possible: 1 });
    const completionOnly = standingAcross(
      row!.attendance,
      [{ id: world.courseId }],
      row!.courses,
      row!.bars,
      new Set(["completion"] as const),
    );
    expect(completionOnly.bands).toContain("red");
  });

  it("each fellow carries that course's completion, by kind of unit", async () => {
    const row = await fellow(ids.clean);
    expect(row?.courses[world.courseId]?.dates.completion).toEqual({
      MODULE: { complete: 1, possible: 1 },
    });
  });

  it("and the attendance the grid prints", async () => {
    const row = await fellow(ids.lateLately);
    expect(row?.attendance.dates).toMatchObject({ late: 3, lateOf: 5, excused: 0 });
  });

  it("a fellow who never handed in the work is not meeting the bar", async () => {
    const row = await fellow(ids.missing);
    expect(row?.standing.bands).toContain("red");
    expect(row?.standing.dates.onTime).toEqual({ onTime: 0, submitted: 0, due: 4 });
  });

  it("a fellow late three mornings running is not meeting the bar, at full attendance", async () => {
    const row = await fellow(ids.lateLately);
    expect(row?.attendance.dates).toMatchObject({ missed: 0, late: 3, lateOf: 5 });
    expect(row?.standing.bands).toContain("red");
  });

  /*
    Missing work counts against the whole roster, however recently somebody joined, so a fellow
    whose every morning was excused, and so has none counted, is read by the four assignments
    they have not handed in.
  */
  it("a fellow with no mornings counted in the dates is read by their work", async () => {
    const row = await fellow(ids.newcomer);
    expect(row?.attendance.dates.missedOf).toBe(0);
    expect(row?.attendance.dates.excused).toBe(5);
    expect(row?.standing.bands).toContain("red");
  });

  it("a test student is not measured", async () => {
    expect(await fellow(ids.test)).toBeUndefined();
  });

  it("a cohort narrows the list to its fellows", async () => {
    const rows = await read(cohortId);
    expect(rows.map((row) => row.student.id)).toEqual([ids.clean]);
  });

  it("no cohort narrows it to the fellows nobody has placed", async () => {
    const rows = await read("unassigned");
    expect(rows.map((row) => row.student.id).sort()).toEqual(
      [ids.missing, ids.lateLately, ids.newcomer].sort(),
    );
  });

  /*
    This program's last session is September 7 and its last deadline September 10, both behind
    any clock this suite runs against, so it is over.
  */
  it("opens a program that is over on its whole term, ending at its last deadline", async () => {
    const data = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
    });
    expect(data.defaultPreset).toBe("term");
    expect(data.lastDay).toBe("2026-09-10");
    expect(data.window).toEqual({ from: DAYS[0], to: "2026-09-10" });
  });

  it("counts a remembered preset back from the program's last day", async () => {
    const { window } = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
      preset: "week",
    });
    expect(window).toEqual({ from: "2026-09-04", to: "2026-09-10" });
  });

  it("reads dates in the address before a remembered preset", async () => {
    const { window } = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
      preset: "week",
      from: "2026-09-02",
      to: "2026-09-08",
    });
    expect(window).toEqual({ from: "2026-09-02", to: "2026-09-08" });
  });

  it("never reaches past the program's last day, whatever the address asks", async () => {
    const { window } = await asInstructor().programs.performance({
      programId: world.programId,
      cohort: "all",
      from: "2026-09-05",
      to: "2026-11-30",
    });
    expect(window).toEqual({ from: "2026-09-05", to: "2026-09-10" });
  });

  it("an instructor of another program is refused", async () => {
    const strangerId = await makeAccount(tx(), { role: "INSTRUCTOR" });
    const stranger = factory({ db: tx(), user: { id: strangerId }, viewingAs: null } as never);
    await expect(
      stranger.programs.performance({ programId: world.programId, cohort: "all" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  /*
    Last, because saving changes the program every test above reads. A program that has never been
    saved reads every figure's default.
  */
  describe("the program's bars", () => {
    const strict = {
      attendance: 80,
      arrivals: 70,
      deadlines: 90,
      submitted: 85,
      completion: { MODULE: 60, PROJECT: 100, ASSESSMENT: 95 },
      gcf: { required: true, proctored: 400, mock: 650, minimum: 3 },
    };

    it("reads the defaults before any are saved", async () => {
      const data = await asInstructor().programs.performance({
        programId: world.programId,
        cohort: "all",
        ...WINDOW,
      });
      expect(data.bars).toEqual(DEFAULT_BARS);
    });

    it("an instructor saves them, and the tab and the settings read them back", async () => {
      const saved = await asInstructor().programs.setBars({
        programId: world.programId,
        bars: strict,
      });
      expect(saved.bars).toEqual(strict);
      const data = await asInstructor().programs.performance({
        programId: world.programId,
        cohort: "all",
        ...WINDOW,
      });
      expect(data.bars).toEqual(strict);
      const settings = await asInstructor().programs.settings({ programId: world.programId });
      expect(settings.bars).toEqual(strict);
    });

    // A figure a later release stops measuring stays in the program as a record of what it measured.
    it("keeps a stored key that saving no longer names", async () => {
      await tx().program.update({
        where: { id: world.programId },
        data: { performanceBars: { ...strict, retiredFigure: 50 } },
      });
      await asInstructor().programs.setBars({ programId: world.programId, bars: strict });
      const program = await tx().program.findUniqueOrThrow({
        where: { id: world.programId },
        select: { performanceBars: true },
      });
      expect(program.performanceBars).toMatchObject({ retiredFigure: 50, attendance: 80 });
    });

    it("refuses a bar outside 1 to 100", async () => {
      for (const attendance of [0, 101]) {
        await expect(
          asInstructor().programs.setBars({
            programId: world.programId,
            bars: { ...strict, attendance },
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }
    });

    it("an instructor of another program cannot change them", async () => {
      const strangerId = await makeAccount(tx(), { role: "INSTRUCTOR" });
      const stranger = factory({ db: tx(), user: { id: strangerId }, viewingAs: null } as never);
      await expect(
        stranger.programs.setBars({ programId: world.programId, bars: strict }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });
});
