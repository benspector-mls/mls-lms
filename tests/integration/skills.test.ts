/**
 * Skills: who may write the taxonomies, and what the Skills tabs read from real rows.
 *
 * Run with `npm run test:integration`.
 *
 * The arithmetic is `tests/lib/skills.test.ts`, which runs on every save. What this adds is that
 * the procedures feed it the right rows: the latest approved round of each submission and not an
 * earlier one, a section counting under the skill its assignment names and an untagged one under
 * nothing, a test student left out, the cohort picker narrowing the roster, and the taxonomy read
 * for the program's discipline.
 *
 * The seeded skills are the migration's rows, read by canonical id within the Software
 * Engineering taxonomy, because that is what every database holds.
 */
import { createCallerFactory } from "@/trpc/init";
import { appRouter } from "@/trpc/routers/_app";

import { makeAccount, makeAssignment, makeSubmission, makeWorld, type World } from "./fixtures";
import { withRollback, type Tx } from "./transaction";

const factory = createCallerFactory(appRouter);
const createCaller = (tx: Tx, userId: string) =>
  factory({ db: tx, user: { id: userId }, viewingAs: null } as never);

/** A number no real deployment will reach, and different from the other suites'. */
const FAKE_NUMBER = 999_004;

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return "accepted";
  } catch (err) {
    const code = (err as { code?: string })?.code;
    return typeof code === "string" ? code : (err as Error).name;
  }
}

/** The seeded Software Engineering skills the fixtures tag, by canonical id. */
async function seededSkills(tx: Tx, canonicalIds: string[]): Promise<Map<string, string>> {
  const rows = await tx.skill.findMany({
    where: {
      canonicalId: { in: canonicalIds },
      taxonomy: { discipline: "SOFTWARE_ENGINEERING" },
    },
    select: { id: true, canonicalId: true },
  });
  return new Map(rows.map((row) => [row.canonicalId, row.id]));
}

/** An approved hand-graded draft on a submission, with the given sections, approved at the given instant. */
async function approve(
  tx: Tx,
  params: {
    submissionId: string;
    approvedById: string;
    approvedAt: Date;
    sections: {
      sectionType: string;
      /** What the section was graded as evidence of, as the round stores it: one skill. */
      skillId?: string;
      /** The same, for a section graded as evidence of several. */
      skillIds?: string[];
      scoreEarned: number;
      scorePossible: number;
      editedScoreEarned?: number;
    }[];
  },
) {
  return tx.gradingDraft.create({
    data: {
      submissionId: params.submissionId,
      status: "APPROVED",
      approvedAt: params.approvedAt,
      approvedById: params.approvedById,
      sections: {
        create: params.sections.map((section) => ({
          sectionKey: section.sectionType.toLowerCase().replace(/_/g, "-"),
          sectionType: section.sectionType,
          skillIds: section.skillIds ?? (section.skillId ? [section.skillId] : []),
          rubricItems: [],
          summaryMarkdown: null,
          reportMarkdown: "Graded by hand.",
          scoreEarned: section.scoreEarned,
          scorePossible: section.scorePossible,
          editedScoreEarned: section.editedScoreEarned ?? null,
          flags: [],
        })),
      },
    },
    select: { id: true },
  });
}

describe("what the Skills tabs read", () => {
  const tx = withRollback();

  let world: World;
  let cohortId: string;
  const ids = { fellow: "", other: "", test: "" };
  const skillIds = { reflection: "", writing: "", python: "" };
  let reflectionId = "";

  const asInstructor = () => createCaller(tx(), world.instructorId);

  beforeAll(async () => {
    world = await makeWorld(tx(), { students: 3 });
    const [fellow, other, test] = world.students;
    ids.fellow = fellow!.studentId;
    ids.other = other!.studentId;
    ids.test = test!.studentId;
    await tx().profile.update({
      where: { id: ids.test },
      data: { testStudentNumber: FAKE_NUMBER },
    });

    const cohort = await tx().cohort.create({
      data: { programId: world.programId, name: "Integration Skills Cohort" },
      select: { id: true },
    });
    cohortId = cohort.id;
    await tx().enrollment.update({ where: { id: fellow!.id }, data: { cohortId } });

    const seeded = await seededSkills(tx(), [
      "self-reflection",
      "technical-writing",
      "python-programming",
    ]);
    skillIds.reflection = seeded.get("self-reflection")!;
    skillIds.writing = seeded.get("technical-writing")!;
    skillIds.python = seeded.get("python-programming")!;

    // A hand-graded reflection: two tagged sections and one that is evidence of nothing.
    const reflection = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Reflection",
      pointValue: 20,
      dueAt: new Date("2026-09-10T23:00:00Z"),
      sections: [
        {
          grading: "manual",
          key: "reflection",
          label: "Reflection",
          pointValue: 10,
          skillIds: [skillIds.reflection],
        },
        {
          grading: "manual",
          key: "writing",
          label: "Writing",
          pointValue: 5,
          skillIds: [skillIds.writing],
        },
        { grading: "manual", key: "effort", label: "Effort", pointValue: 5 },
      ],
    });
    reflectionId = reflection.id;
    // A hand-graded exercise approved twice: the earlier round must not be read.
    const exercise = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Exercise",
      pointValue: 3,
      dueAt: new Date("2026-09-14T23:00:00Z"),
      sections: [
        {
          grading: "manual",
          key: "is-even",
          label: "is_even",
          pointValue: 3,
          skillIds: [skillIds.python],
        },
      ],
    });

    for (const studentId of [ids.fellow, ids.other, ids.test]) {
      const submission = await makeSubmission(tx(), {
        assignmentId: reflection.id,
        studentId,
        status: "GRADED",
      });
      await approve(tx(), {
        submissionId: submission.id,
        approvedById: world.instructorId,
        approvedAt: new Date("2026-09-11T12:00:00Z"),
        sections: [
          {
            sectionType: "Reflection",
            skillId: skillIds.reflection,
            scoreEarned: 0,
            scorePossible: 10,
            editedScoreEarned: 8,
          },
          { sectionType: "Writing", skillId: skillIds.writing, scoreEarned: 4, scorePossible: 5 },
          { sectionType: "Effort", scoreEarned: 5, scorePossible: 5 },
        ],
      });
    }

    const exerciseSubmission = await makeSubmission(tx(), {
      assignmentId: exercise.id,
      studentId: ids.fellow,
      status: "GRADED",
    });
    await approve(tx(), {
      submissionId: exerciseSubmission.id,
      approvedById: world.instructorId,
      approvedAt: new Date("2026-09-15T12:00:00Z"),
      sections: [
        { sectionType: "is_even", skillId: skillIds.python, scoreEarned: 1, scorePossible: 3 },
      ],
    });
    await approve(tx(), {
      submissionId: exerciseSubmission.id,
      approvedById: world.instructorId,
      approvedAt: new Date("2026-09-18T12:00:00Z"),
      sections: [
        { sectionType: "is_even", skillId: skillIds.python, scoreEarned: 3, scorePossible: 3 },
      ],
    });
  });

  it("counts each section under the skill its assignment names, the edited score, and the latest round", async () => {
    const data = await asInstructor().programs.skills({
      programId: world.programId,
      cohort: "all",
    });
    const fellow = data.fellows.find((row) => row.student.id === ids.fellow)!;

    // The instructor's edited score, not the zero the draft was opened with.
    expect(fellow.figures[skillIds.reflection]).toMatchObject({
      earned: 8,
      possible: 10,
      sections: 1,
    });
    expect(fellow.figures[skillIds.writing]).toMatchObject({ earned: 4, possible: 5, sections: 1 });
    // The second round, not the first.
    expect(fellow.figures[skillIds.python]).toMatchObject({ earned: 3, possible: 3, sections: 1 });
    // The untagged section is nowhere.
    const counted = Object.values(fellow.figures).reduce((sum, figure) => sum + figure.sections, 0);
    expect(counted).toBe(3);
  });

  it("reads the program's discipline's taxonomy, groups in order", async () => {
    const data = await asInstructor().programs.skills({
      programId: world.programId,
      cohort: "all",
    });
    expect(data.groups[0]!.name).toBe("Technical Reasoning");
    expect(data.groups.map((group) => group.name)).toContain("Leadership and Development");
    const all = data.groups.flatMap((group) => group.skills);
    expect(all.some((skill) => skill.id === skillIds.python)).toBe(true);
    // The other discipline's taxonomy is not here, even where a name repeats.
    expect(all.every((skill) => skill.canonicalId !== "data-mining")).toBe(true);
  });

  it("leaves a test student out and honors the cohort picker", async () => {
    const all = await asInstructor().programs.skills({ programId: world.programId, cohort: "all" });
    expect(all.fellows.map((row) => row.student.id).sort()).toEqual([ids.fellow, ids.other].sort());

    const narrowed = await asInstructor().programs.skills({
      programId: world.programId,
      cohort: cohortId,
    });
    expect(narrowed.fellows.map((row) => row.student.id)).toEqual([ids.fellow]);
  });

  it("gives one fellow the same figures and a history in due-date order", async () => {
    const data = await asInstructor().programs.studentSkills({
      programId: world.programId,
      studentId: ids.fellow,
    });
    expect(data.figures[skillIds.reflection]).toMatchObject({ earned: 8, possible: 10 });
    expect(data.history.map((line) => [line.assignmentTitle, line.skillId, line.earned])).toEqual([
      ["Integration Reflection", skillIds.reflection, 8],
      ["Integration Reflection", skillIds.writing, 4],
      ["Integration Exercise", skillIds.python, 3],
    ]);
  });

  it("refuses a fellow who is not on the roster", async () => {
    expect(
      await refusal(() =>
        asInstructor().programs.studentSkills({
          programId: world.programId,
          studentId: world.instructorId,
        }),
      ),
    ).toBe("NOT_FOUND");
  });
  /*
    The section scores page: every fellow's score in every section of one assignment. A review
    waiting to be released is read in place of the released one and marked as a draft, and a
    fellow outside the selected cohort is left out.
  */
  it("reads one assignment's scores by section, a waiting draft before the released review", async () => {
    const read = (cohort: string) =>
      asInstructor().submissions.sectionScores({ assignmentId: reflectionId, cohort });

    const released = await read("all");
    expect(released.sections.map((section) => [section.key, section.pointValue])).toEqual([
      ["reflection", 10],
      ["writing", 5],
      ["effort", 5],
    ]);
    const rowOf = (data: typeof released, studentId: string) =>
      data.fellows.find((row) => row.student.id === studentId)!;
    // The instructor's edited score, not the zero the draft was opened with.
    expect(rowOf(released, ids.fellow)).toMatchObject({
      state: "released",
      scores: { reflection: 8, writing: 4, effort: 5 },
    });

    const submission = await tx().submission.findFirstOrThrow({
      where: { assignmentId: reflectionId, studentId: ids.other },
      select: { id: true },
    });
    const waiting = await tx().gradingDraft.create({
      data: {
        submissionId: submission.id,
        status: "READY",
        sections: {
          create: [
            {
              sectionKey: "reflection",
              sectionType: "manual",
              rubricItems: [],
              reportMarkdown: "Graded by hand.",
              scoreEarned: 3,
              scorePossible: 10,
              flags: [],
            },
            {
              // A section the assignment no longer declares is not a column.
              sectionKey: "gone",
              sectionType: "manual",
              rubricItems: [],
              reportMarkdown: "Graded by hand.",
              scoreEarned: 1,
              scorePossible: 1,
              flags: [],
            },
          ],
        },
      },
      select: { id: true },
    });
    const withDraft = await read("all");
    expect(rowOf(withDraft, ids.other)).toMatchObject({
      submissionId: submission.id,
      state: "draft",
      scores: { reflection: 3 },
    });
    expect(rowOf(withDraft, ids.other).scores).not.toHaveProperty("gone");
    expect(rowOf(withDraft, ids.fellow).state).toBe("released");

    const narrowed = await read(cohortId);
    expect(narrowed.fellows.map((row) => row.student.id)).toEqual([ids.fellow]);

    // A round opened with every score empty does not hide the released scores.
    const fellowSubmission = await tx().submission.findFirstOrThrow({
      where: { assignmentId: reflectionId, studentId: ids.fellow },
      select: { id: true },
    });
    const blank = await tx().gradingDraft.create({
      data: {
        submissionId: fellowSubmission.id,
        status: "READY",
        sections: {
          create: [
            {
              sectionKey: "reflection",
              sectionType: "manual",
              rubricItems: [],
              reportMarkdown: null,
              scoreEarned: null,
              scorePossible: 10,
              flags: [],
            },
          ],
        },
      },
      select: { id: true },
    });
    expect(rowOf(await read("all"), ids.fellow)).toMatchObject({
      state: "released",
      scores: { reflection: 8, writing: 4, effort: 5 },
    });

    // A draft opened before the released review, and never marked superseded, is not read.
    const stale = await tx().gradingDraft.create({
      data: {
        submissionId: fellowSubmission.id,
        status: "READY",
        createdAt: new Date("2020-01-01T00:00:00Z"),
        sections: {
          create: [
            {
              sectionKey: "reflection",
              sectionType: "manual",
              rubricItems: [],
              reportMarkdown: "Graded by hand.",
              scoreEarned: 2,
              scorePossible: 10,
              flags: [],
            },
          ],
        },
      },
      select: { id: true },
    });
    expect(rowOf(await read("all"), ids.fellow)).toMatchObject({
      state: "released",
      scores: { reflection: 8, writing: 4, effort: 5 },
    });

    // Removed so that the tests below read the fixture as it was.
    await tx().gradingDraft.deleteMany({
      where: { id: { in: [waiting.id, blank.id, stale.id] } },
    });
  });

  /*
    A round section's skill is what its score was evidence of when it was graded, and re-tagging
    the declaration asks whether that reading should follow. The impact names each changed
    section with how many graded sections carry its key, and the save carries the answer.
  */
  it("re-tagging a section reports its graded rounds, and rewrites them only when asked", async () => {
    const loaded = (await asInstructor().assignments.getDraft({
      assignmentId: reflectionId,
    })) as Record<string, unknown>;
    const retagged = (loaded.scoredSections as Record<string, unknown>[]).map((section) =>
      section.label === "Reflection" ? { ...section, skillIds: [skillIds.python] } : section,
    );
    const draft = {
      kind: loaded.kind,
      title: loaded.title,
      courseUnitId: loaded.courseUnitId,
      answerKeyRepo: loaded.answerKeyRepo,
      answerKeyDir: loaded.answerKeyDir,
      completionThreshold: loaded.completionThreshold,
      dueAt: loaded.dueAt,
      templateRepo: loaded.templateRepo,
      assignmentRepoName: loaded.assignmentRepoName,
      githubOrg: loaded.githubOrg,
      templateRef: loaded.templateRef,
      runnerPreset: loaded.runnerPreset,
      runnerConfig: loaded.runnerConfig,
      templateDriveUrl: loaded.templateDriveUrl,
      studentMayMarkDone: loaded.studentMayMarkDone,
      handInMethods: loaded.handInMethods,
      acceptedFileTypes: loaded.acceptedFileTypes,
      submissionInstructions: loaded.submissionInstructions,
      rubricId: loaded.rubricId,
      sections: retagged,
    };

    const impact = await asInstructor().assignments.retagImpact({
      assignmentId: reflectionId,
      sections: retagged,
    });
    expect(impact).toHaveLength(1);
    expect(impact[0]).toMatchObject({ label: "Reflection" });
    expect(impact[0]!.gradedSections).toBeGreaterThan(0);
    const graded = impact[0]!.gradedSections;
    const underPython = () =>
      tx().gradingDraftSection.count({
        where: {
          sectionKey: "reflection",
          skillIds: { equals: [skillIds.python] },
          gradingDraft: { submission: { assignmentId: reflectionId } },
        },
      });

    // Kept as graded: the declaration changes, the rounds do not.
    await asInstructor().assignments.update({
      assignmentId: reflectionId,
      draft,
      retagRounds: false,
    });
    expect(await underPython()).toBe(0);

    // Applied: every round section under the key follows the new tag, and so do the figures.
    const again = await asInstructor().assignments.retagImpact({
      assignmentId: reflectionId,
      sections: retagged,
    });
    expect(again).toEqual([]);
    const back = retagged.map((section) =>
      section.label === "Reflection" ? { ...section, skillIds: [skillIds.reflection] } : section,
    );
    await asInstructor().assignments.update({
      assignmentId: reflectionId,
      draft: { ...draft, sections: back },
      retagRounds: true,
    });
    expect(
      await tx().gradingDraftSection.count({
        where: {
          sectionKey: "reflection",
          skillIds: { equals: [skillIds.reflection] },
          gradingDraft: { submission: { assignmentId: reflectionId } },
        },
      }),
    ).toBe(graded);
  });

  it("retires a removed section that a review scored, restores it, and renames its reviews", async () => {
    const load = async () =>
      (await asInstructor().assignments.getDraft({ assignmentId: reflectionId })) as Record<
        string,
        unknown
      > & { scoredSections: Record<string, unknown>[] };
    const save = async (loaded: Record<string, unknown>, sections: Record<string, unknown>[]) =>
      asInstructor().assignments.update({
        assignmentId: reflectionId,
        draft: {
          kind: loaded.kind,
          title: loaded.title,
          courseUnitId: loaded.courseUnitId,
          answerKeyRepo: loaded.answerKeyRepo,
          answerKeyDir: loaded.answerKeyDir,
          completionThreshold: loaded.completionThreshold,
          dueAt: loaded.dueAt,
          templateRepo: loaded.templateRepo,
          assignmentRepoName: loaded.assignmentRepoName,
          githubOrg: loaded.githubOrg,
          templateRef: loaded.templateRef,
          runnerPreset: loaded.runnerPreset,
          runnerConfig: loaded.runnerConfig,
          templateDriveUrl: loaded.templateDriveUrl,
          studentMayMarkDone: loaded.studentMayMarkDone,
          handInMethods: loaded.handInMethods,
          acceptedFileTypes: loaded.acceptedFileTypes,
          submissionInstructions: loaded.submissionInstructions,
          rubricId: loaded.rubricId,
          sections,
        },
      });
    const labelsOf = async (key: string) => [
      ...new Set(
        (
          await tx().gradingDraftSection.findMany({
            where: {
              sectionKey: key,
              gradingDraft: { submission: { assignmentId: reflectionId } },
            },
            select: { label: true },
          })
        ).map((section) => section.label),
      ),
    ];

    const before = await load();
    expect(before.reviewedSubmissionsBySection).toMatchObject({ effort: 3, writing: 3 });

    // Effort is left out and Writing is renamed. A section nobody graded is added.
    const kept = before.scoredSections
      .filter((section) => section.key !== "effort")
      .map((section) =>
        section.key === "writing" ? { ...section, label: "Writing Quality" } : section,
      );
    await save(before, [
      ...kept,
      { grading: "manual", key: "extra", label: "Extra", pointValue: 2 },
    ]);

    const retired = await load();
    expect(retired.scoredSections.find((section) => section.key === "effort")).toMatchObject({
      label: "Effort",
      retired: true,
    });
    // Fifteen from the two kept sections and two from the new one; the retired five are out.
    expect(retired.pointValue).toBe(17);
    expect(await labelsOf("writing")).toEqual(["Writing Quality"]);
    // Not renamed, so its reviews keep what they held, which in this fixture is no copy.
    expect(await labelsOf("effort")).toEqual([null]);

    // Left out again, the retired section stays retired. The ungraded one is deleted outright.
    const active = retired.scoredSections.filter((section) => section.retired !== true);
    await save(
      retired,
      active.filter((section) => section.key !== "extra"),
    );
    const afterRemoval = await load();
    expect(afterRemoval.scoredSections.map((section) => section.key)).toEqual([
      "reflection",
      "writing",
      "effort",
    ]);
    expect(afterRemoval.scoredSections.at(-1)).toMatchObject({ retired: true });

    // Restored under a new name: it is graded again, and its earlier reviews take the name.
    await save(afterRemoval, [
      ...afterRemoval.scoredSections.filter((section) => section.retired !== true),
      { grading: "manual", key: "effort", label: "Effort and Care", pointValue: 5 },
    ]);
    const restored = await load();
    expect(restored.scoredSections.some((section) => section.retired === true)).toBe(false);
    expect(restored.pointValue).toBe(20);
    expect(await labelsOf("effort")).toEqual(["Effort and Care"]);

    // A review waiting for approval retires the section it scored; a superseded one does not.
    await save(restored, [
      ...restored.scoredSections,
      { grading: "manual", key: "waiting", label: "Waiting", pointValue: 1 },
      { grading: "manual", key: "replaced", label: "Replaced", pointValue: 1 },
    ]);
    const submission = await tx().submission.findFirstOrThrow({
      where: { assignmentId: reflectionId },
      select: { id: true },
    });
    for (const [status, sectionKey] of [
      ["READY", "waiting"],
      ["SUPERSEDED", "replaced"],
    ] as const) {
      await tx().gradingDraft.create({
        data: {
          submissionId: submission.id,
          status,
          sections: {
            create: [
              {
                sectionKey,
                sectionType: sectionKey,
                rubricItems: [],
                reportMarkdown: "Graded by hand.",
                scoreEarned: 1,
                scorePossible: 1,
                flags: [],
              },
            ],
          },
        },
      });
    }
    const withBoth = await load();
    expect(withBoth.reviewedSubmissionsBySection).toMatchObject({ waiting: 1 });
    expect(withBoth.reviewedSubmissionsBySection).not.toHaveProperty("replaced");
    await save(
      withBoth,
      withBoth.scoredSections.filter(
        (section) => section.key !== "waiting" && section.key !== "replaced",
      ),
    );
    const afterWaiting = await load();
    expect(afterWaiting.scoredSections.find((section) => section.key === "waiting")).toMatchObject({
      retired: true,
    });
    expect(afterWaiting.scoredSections.some((section) => section.key === "replaced")).toBe(false);
  });

  /*
    A section tagged with two sub-skills of Python Programming adds its score to each sub-skill,
    and once to Python Programming and once to the Implementation group. Adding the two
    sub-skills' figures together would count the section twice.
  */
  it("counts a section tagged with two sub-skills once toward their skill and its group", async () => {
    const subs = await seededSkills(tx(), ["writing-a-guard-clause", "writing-an-accumulator"]);
    const guard = subs.get("writing-a-guard-clause")!;
    const accumulator = subs.get("writing-an-accumulator")!;
    const tags = [guard, accumulator];

    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Sub-skills",
      pointValue: 3,
      dueAt: new Date("2026-09-21T23:00:00Z"),
      sections: [
        { grading: "manual", key: "total", label: "total", pointValue: 3, skillIds: tags },
      ],
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: ids.other,
      status: "GRADED",
    });
    await approve(tx(), {
      submissionId: submission.id,
      approvedById: world.instructorId,
      approvedAt: new Date("2026-09-22T12:00:00Z"),
      sections: [{ sectionType: "total", skillIds: tags, scoreEarned: 2, scorePossible: 3 }],
    });

    const data = await asInstructor().programs.studentSkills({
      programId: world.programId,
      studentId: ids.other,
    });
    const group = data.groups.find((candidate) =>
      candidate.skills.some((skill) => skill.id === skillIds.python),
    )!;
    const python = group.skills.find((skill) => skill.id === skillIds.python)!;
    expect(python.subSkills.map((sub) => sub.id)).toEqual(expect.arrayContaining(tags));

    const once = { earned: 2, possible: 3, sections: 1 };
    expect(data.figures[guard]).toMatchObject(once);
    expect(data.figures[accumulator]).toMatchObject(once);
    expect(data.figures[skillIds.python]).toMatchObject(once);
    expect(data.groupFigures[group.id]).toMatchObject(once);
    expect(
      data.history
        .filter((line) => line.assignmentTitle === "Integration Sub-skills")
        .map((line) => line.skillId)
        .sort(),
    ).toEqual([guard, accumulator, skillIds.python].sort());
  });

  /*
    A graded section stores only the sub-skill's own id, and the tabs work out its parent and group
    when they are read. So moving the sub-skill under a skill in another group moves its past score
    from Python Programming and Implementation to the new skill and group, and moving it back
    restores the figures exactly.
  */
  it("moves a sub-skill's past scores to its new parent and group, and back again", async () => {
    const admin = createCaller(tx(), await makeAccount(tx(), { role: "ADMIN" }));
    const swe = (await admin.skills.all()).find((taxonomy) =>
      taxonomy.groups.some((group) => group.skills.some((skill) => skill.id === skillIds.python)),
    )!;
    const home = swe.groups.find((group) =>
      group.skills.some((skill) => skill.id === skillIds.python),
    )!;
    const away = swe.groups.find((group) => group.id !== home.id && group.skills.length > 0)!;
    const target = away.skills[0]!;

    const text = { canonicalId: "integration-mover", name: "Integration Mover", definition: "" };
    const mover = await admin.skills.addSkill({
      groupId: home.id,
      parentSkillId: skillIds.python,
      ...text,
    });
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Mover",
      pointValue: 3,
      dueAt: new Date("2026-09-23T23:00:00Z"),
      sections: [
        { grading: "manual", key: "total", label: "total", pointValue: 3, skillIds: [mover.id] },
      ],
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: ids.other,
      status: "GRADED",
    });
    await approve(tx(), {
      submissionId: submission.id,
      approvedById: world.instructorId,
      approvedAt: new Date("2026-09-24T12:00:00Z"),
      sections: [{ sectionType: "total", skillIds: [mover.id], scoreEarned: 2, scorePossible: 3 }],
    });

    const counts = async () => {
      const data = await asInstructor().programs.studentSkills({
        programId: world.programId,
        studentId: ids.other,
      });
      return {
        python: data.figures[skillIds.python]?.sections ?? 0,
        target: data.figures[target.id]?.sections ?? 0,
        home: data.groupFigures[home.id]?.sections ?? 0,
        away: data.groupFigures[away.id]?.sections ?? 0,
        mover: data.figures[mover.id]?.sections ?? 0,
      };
    };

    const before = await counts();
    await admin.skills.saveSkill({
      skillId: mover.id,
      ...text,
      groupId: away.id,
      parentSkillId: target.id,
    });
    expect(await counts()).toEqual({
      python: before.python - 1,
      target: before.target + 1,
      home: before.home - 1,
      away: before.away + 1,
      mover: before.mover,
    });

    await admin.skills.saveSkill({
      skillId: mover.id,
      ...text,
      groupId: home.id,
      parentSkillId: skillIds.python,
    });
    expect(await counts()).toEqual(before);
  });

  it("counts missing and waiting work toward each skill, apart from the graded figures", async () => {
    // A skill no other test here tags, so the counts below are this test's alone.
    const debugging = (await seededSkills(tx(), ["methodical-debugging"])).get(
      "methodical-debugging",
    )!;
    // Handed in by one fellow and not graded, never started by the other. Only the tagged section
    // that is still graded counts: the retired one and the untagged one count toward nothing.
    const project = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Missing Work",
      pointValue: 9,
      dueAt: new Date("2026-10-01T23:00:00Z"),
      sections: [
        {
          grading: "manual",
          key: "loops",
          label: "Loops",
          pointValue: 4,
          skillIds: [debugging],
        },
        {
          grading: "manual",
          key: "old",
          label: "Old part",
          pointValue: 2,
          skillIds: [debugging],
          retired: true,
        },
        { grading: "manual", key: "tidy", label: "Tidy", pointValue: 3 },
      ],
    });
    await makeSubmission(tx(), {
      assignmentId: project.id,
      studentId: ids.other,
      status: "SUBMITTED",
    });

    // Past the class deadline, but the other fellow's extension runs into next year.
    const lab = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Extended Lab",
      pointValue: 2,
      dueAt: new Date("2026-10-08T23:00:00Z"),
      sections: [
        {
          grading: "manual",
          key: "lab",
          label: "Lab",
          pointValue: 2,
          skillIds: [debugging],
        },
      ],
    });
    const extended = await makeSubmission(tx(), {
      assignmentId: lab.id,
      studentId: ids.other,
      status: "ACCEPTED",
      submittedAt: null,
    });
    await tx().submission.update({
      where: { id: extended.id },
      data: {
        extendedDueAt: new Date("2099-01-01T00:00:00Z"),
        extensionGrantedById: world.instructorId,
        extensionGrantedAt: new Date("2026-10-01T12:00:00Z"),
      },
    });

    const data = await asInstructor().programs.skills({
      programId: world.programId,
      cohort: "all",
    });
    const fellow = data.fellows.find((row) => row.student.id === ids.fellow)!;
    const other = data.fellows.find((row) => row.student.id === ids.other)!;

    // The fellow never started the project or the lab: both are missing.
    expect(fellow.outstanding[debugging]).toEqual({
      missing: 2,
      missingPossible: 6,
      waiting: 0,
      waitingPossible: 0,
      extended: 0,
      extendedPossible: 0,
    });
    // The other fellow handed in the project, and has the lab extended past today.
    expect(other.outstanding[debugging]).toEqual({
      missing: 0,
      missingPossible: 0,
      waiting: 1,
      waitingPossible: 4,
      extended: 1,
      extendedPossible: 2,
    });
    // Nothing outstanding enters a graded figure.
    expect(fellow.figures[debugging]).toMatchObject({ earned: 0, possible: 0, sections: 0 });

    // The record's skill page names the same work by assignment: both missing for the fellow, and
    // the handed-in project pending for the other fellow, whose extended lab is left out.
    const linesFor = async (studentId: string) =>
      (
        await asInstructor().programs.studentSkills({ programId: world.programId, studentId })
      ).outstanding.filter((line) => line.skillId === debugging);
    expect(
      (await linesFor(ids.fellow)).map((line) => [
        line.assignmentTitle,
        line.state,
        line.possible,
        line.submissionId,
      ]),
    ).toEqual([
      ["Integration Missing Work", "missing", 4, null],
      ["Integration Extended Lab", "missing", 2, null],
    ]);
    const theirs = await linesFor(ids.other);
    expect(theirs.map((line) => [line.assignmentTitle, line.state, line.possible])).toEqual([
      ["Integration Missing Work", "waiting", 4],
    ]);
    expect(theirs[0]!.submissionId).not.toBeNull();
  });

  /*
    Handed-in work with no new grade reads as pending on the record's skill page, before the class
    deadline as well as after, while the Fellows grid still leaves early work out. A graded
    submission handed in again keeps its released score and says a new one is on its way.
  */
  it("marks early hand-ins and resubmissions as pending on the record", async () => {
    // A skill no other test here tags, so the lines below are this test's alone.
    const edges = (await seededSkills(tx(), ["edge-case-reasoning"])).get("edge-case-reasoning")!;
    const sections = [
      {
        grading: "manual" as const,
        key: "edges",
        label: "Edges",
        pointValue: 3,
        skillIds: [edges],
      },
    ];

    const upcoming = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Early Hand-in",
      pointValue: 3,
      dueAt: new Date("2099-01-01T00:00:00Z"),
      sections,
    });
    await makeSubmission(tx(), {
      assignmentId: upcoming.id,
      studentId: ids.other,
      status: "SUBMITTED",
    });

    const revised = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Resubmitted",
      pointValue: 3,
      dueAt: new Date("2026-10-15T23:00:00Z"),
      sections,
    });
    const resubmission = await makeSubmission(tx(), {
      assignmentId: revised.id,
      studentId: ids.other,
      status: "GRADED",
    });
    await approve(tx(), {
      submissionId: resubmission.id,
      approvedById: world.instructorId,
      approvedAt: new Date("2026-10-16T12:00:00Z"),
      sections: [{ sectionType: "edges", skillIds: [edges], scoreEarned: 1, scorePossible: 3 }],
    });
    await tx().submission.update({
      where: { id: resubmission.id },
      data: { status: "RESUBMITTED" },
    });

    const record = await asInstructor().programs.studentSkills({
      programId: world.programId,
      studentId: ids.other,
    });
    expect(
      record.outstanding
        .filter((line) => line.skillId === edges)
        .map((line) => [line.assignmentTitle, line.state]),
    ).toEqual([["Integration Early Hand-in", "waiting"]]);
    expect(
      record.history
        .filter((line) => line.skillId === edges)
        .map((line) => [line.assignmentTitle, line.earned, line.regradePending]),
    ).toEqual([["Integration Resubmitted", 1, true]]);

    const grid = await asInstructor().programs.skills({
      programId: world.programId,
      cohort: "all",
    });
    const row = grid.fellows.find((fellow) => fellow.student.id === ids.other)!;
    expect(row.outstanding[edges]).toBeUndefined();
  });

  /*
    The skill's page under Fellows → Skills: a column per section the skill is tagged on, each
    fellow's scores in them or the assignment's state, and a Total that is the grid's figure.
  */
  it("reads one skill's sections for every fellow, with the grid's figure as the Total", async () => {
    // A skill no other test here tags, so the columns below are this test's alone.
    const testing = (await seededSkills(tx(), ["testing-strategy"])).get("testing-strategy")!;
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Breakdown",
      pointValue: 6,
      dueAt: new Date("2026-10-20T23:00:00Z"),
      sections: [
        { grading: "manual", key: "first", label: "First", pointValue: 4, skillIds: [testing] },
        { grading: "manual", key: "second", label: "Second", pointValue: 2, skillIds: [testing] },
        { grading: "manual", key: "other", label: "Other", pointValue: 3 },
      ],
    });
    const submission = await makeSubmission(tx(), {
      assignmentId: assignment.id,
      studentId: ids.other,
      status: "GRADED",
    });
    await approve(tx(), {
      submissionId: submission.id,
      approvedById: world.instructorId,
      approvedAt: new Date("2026-10-21T12:00:00Z"),
      sections: [
        { sectionType: "first", skillId: testing, scoreEarned: 3, scorePossible: 4 },
        { sectionType: "second", skillId: testing, scoreEarned: 2, scorePossible: 2 },
        { sectionType: "other", scoreEarned: 1, scorePossible: 3 },
      ],
    });

    const data = (await asInstructor().programs.skillBreakdown({
      programId: world.programId,
      cohort: "all",
      skillId: testing,
    }))!;
    expect(data.skill).toMatchObject({ id: testing, parent: null });
    const column = data.assignments.find((candidate) => candidate.id === assignment.id)!;
    expect(
      column.sections.map((section) => [section.key, section.label, section.possible]),
    ).toEqual([
      ["first", "First", 4],
      ["second", "Second", 2],
    ]);

    const rowOf = (studentId: string) =>
      data.fellows.find((fellow) => fellow.student.id === studentId)!;
    expect(rowOf(ids.other).cells[assignment.id]).toEqual({
      state: "graded",
      submissionId: submission.id,
      scores: { first: 3, second: 2 },
    });
    expect(rowOf(ids.fellow).cells[assignment.id]).toMatchObject({ state: "missing" });

    // The Total is the fellow's cell on the Skills grid.
    const grid = await asInstructor().programs.skills({
      programId: world.programId,
      cohort: "all",
    });
    const gridRow = grid.fellows.find((fellow) => fellow.student.id === ids.other)!;
    expect(rowOf(ids.other).figure).toEqual(gridRow.figures[testing]);
    expect(rowOf(ids.fellow).outstanding).toEqual(
      grid.fellows.find((fellow) => fellow.student.id === ids.fellow)!.outstanding[testing],
    );

    expect(
      await asInstructor().programs.skillBreakdown({
        programId: world.programId,
        cohort: "all",
        skillId: world.instructorId,
      }),
    ).toBeNull();
  });
});

/*
  The record's bar: one fellow's figure against the class. A world of its own, because the class
  needs at least five compared fellows, and adding their graded work to the suite above would
  change every figure it counts.
*/
describe("where a fellow's record places them in the class", () => {
  const tx = withRollback();

  let world: World;
  let reflection = "";
  const fellows: string[] = [];
  let test = "";

  const asInstructor = () => createCaller(tx(), world.instructorId);

  beforeAll(async () => {
    world = await makeWorld(tx(), { students: 7 });
    fellows.push(...world.students.slice(0, 6).map((student) => student.studentId));
    test = world.students[6]!.studentId;
    await tx().profile.update({
      where: { id: test },
      data: { testStudentNumber: FAKE_NUMBER + 1 },
    });
    // A cohort narrows the grid, but the record has no picker: its class is the whole roster.
    const cohort = await tx().cohort.create({
      data: { programId: world.programId, name: "Integration Standing Cohort" },
      select: { id: true },
    });
    await tx().enrollment.update({
      where: { id: world.students[0]!.id },
      data: { cohortId: cohort.id },
    });

    reflection = (await seededSkills(tx(), ["self-reflection"])).get("self-reflection")!;
    const questions = ["Q1", "Q2", "Q3"];
    const assignment = await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Standing Reflection",
      pointValue: 30,
      dueAt: new Date("2026-09-10T23:00:00Z"),
      sections: questions.map((question) => ({
        grading: "manual",
        key: question.toLowerCase(),
        label: question,
        pointValue: 10,
        skillIds: [reflection],
      })),
    });

    // Six fellows at 100%, 80%, 80%, 80%, 80% and 50%; the test student at 0%.
    const perQuestion = [10, 8, 8, 8, 8, 5, 0];
    for (const [index, studentId] of [...fellows, test].entries()) {
      const submission = await makeSubmission(tx(), {
        assignmentId: assignment.id,
        studentId,
        status: "GRADED",
      });
      await approve(tx(), {
        submissionId: submission.id,
        approvedById: world.instructorId,
        approvedAt: new Date("2026-09-11T12:00:00Z"),
        sections: questions.map((question) => ({
          sectionType: question,
          skillId: reflection,
          scoreEarned: perQuestion[index]!,
          scorePossible: 10,
        })),
      });
    }
  });

  it("compares a fellow with every real fellow on the roster, whatever their cohort", async () => {
    const data = await asInstructor().programs.studentSkills({
      programId: world.programId,
      studentId: fellows[5]!,
    });
    const standing = data.standings[reflection]!;
    expect(standing.reading).toEqual({ value: 0.5, excluded: null });
    // The median of the six, with the spread raised to its 5-point floor; the test student's 0%
    // is not among them.
    expect(standing.spread).toMatchObject({ fellows: 6, compared: true });
    expect(standing.spread!.center).toBeCloseTo(0.8);
    expect(standing.spread!.spread).toBeCloseTo(0.05);

    // The group's figure is read the same way, from the same sections.
    const group = data.groups.find((candidate) =>
      candidate.skills.some((skill) => skill.id === reflection),
    )!;
    expect(data.groupStandings[group.id]!.spread).toMatchObject({ fellows: 6, compared: true });
  });

  it("places a fellow outside the class against it without counting them in it", async () => {
    const data = await asInstructor().programs.studentSkills({
      programId: world.programId,
      studentId: test,
    });
    const standing = data.standings[reflection]!;
    expect(standing.reading).toEqual({ value: 0, excluded: null });
    expect(standing.spread).toMatchObject({ fellows: 6, compared: true });
  });

  it("reads a skill with nothing graded as no figure and no class", async () => {
    const data = await asInstructor().programs.studentSkills({
      programId: world.programId,
      studentId: fellows[0]!,
    });
    const untouched = Object.entries(data.standings).find(([id]) => id !== reflection)!;
    expect(untouched[1]).toEqual({ reading: { value: null, excluded: "" }, spread: null });
  });
});

describe("who may write the taxonomies", () => {
  const tx = withRollback();

  let world: World;
  let adminId: string;
  let taxonomyId: string;

  beforeAll(async () => {
    world = await makeWorld(tx());
    adminId = await makeAccount(tx(), { role: "ADMIN" });
    const taxonomy = await tx().skillTaxonomy.findUniqueOrThrow({
      where: { discipline: "SOFTWARE_ENGINEERING" },
      select: { id: true },
    });
    taxonomyId = taxonomy.id;
  });

  it("an instructor is refused every write, and the read", async () => {
    const instructor = createCaller(tx(), world.instructorId);
    expect(await refusal(() => instructor.skills.all())).toBe("FORBIDDEN");
    expect(await refusal(() => instructor.skills.addGroup({ taxonomyId, name: "No" }))).toBe(
      "FORBIDDEN",
    );
  });

  it("an admin adds a group at the end, renames it, fills it, and empties it before deleting it", async () => {
    const admin = createCaller(tx(), adminId);
    const swe = () => admin.skills.all().then((all) => all.find((t) => t.id === taxonomyId)!);

    const before = await swe();
    const group = await admin.skills.addGroup({ taxonomyId, name: "Integration Group" });
    const after = await swe();
    expect(after.groups.length).toBe(before.groups.length + 1);
    expect(after.groups[after.groups.length - 1]!.id).toBe(group.id);

    await admin.skills.renameGroup({ groupId: group.id, name: "Integration Group Renamed" });
    expect((await swe()).groups.find((g) => g.id === group.id)!.name).toBe(
      "Integration Group Renamed",
    );

    const skill = await admin.skills.addSkill({
      groupId: group.id,
      canonicalId: "integration-debugging",
      name: "Integration Debugging",
      definition: "Finding the cause.",
    });
    expect((await swe()).groups.find((g) => g.id === group.id)!.skills).toEqual([
      expect.objectContaining({ id: skill.id, canonicalId: "integration-debugging" }),
    ]);

    await admin.skills.saveSkill({
      skillId: skill.id,
      canonicalId: "integration-debugging-code",
      name: "Integration Debugging Code",
      definition: "",
    });
    const saved = (await swe()).groups.find((g) => g.id === group.id)!.skills[0]!;
    expect(saved).toMatchObject({
      name: "Integration Debugging Code",
      canonicalId: "integration-debugging-code",
      definition: "",
    });

    // Full, so refused; then emptied, so allowed.
    expect(await refusal(() => admin.skills.removeGroup({ groupId: group.id }))).toBe(
      "PRECONDITION_FAILED",
    );
    await admin.skills.removeSkill({ skillId: skill.id });
    await admin.skills.removeGroup({ groupId: group.id });
    expect((await swe()).groups.some((g) => g.id === group.id)).toBe(false);
  });

  it("refuses a canonical id already in the taxonomy, and a malformed one", async () => {
    const admin = createCaller(tx(), adminId);
    const group = (await admin.skills.all()).find((t) => t.id === taxonomyId)!.groups[0]!;
    expect(
      await refusal(() =>
        admin.skills.addSkill({
          groupId: group.id,
          canonicalId: "python-programming",
          name: "Python again",
          definition: "",
        }),
      ),
    ).toBe("CONFLICT");
    expect(
      await refusal(() =>
        admin.skills.addSkill({
          groupId: group.id,
          canonicalId: "Python Programming",
          name: "Python again",
          definition: "",
        }),
      ),
    ).toBe("BAD_REQUEST");
  });

  it("an admin adds a sub-skill under a skill, one level deep, and deletes it before its skill", async () => {
    const admin = createCaller(tx(), adminId);
    const group = (await admin.skills.all()).find((t) => t.id === taxonomyId)!.groups[0]!;
    const skill = await admin.skills.addSkill({
      groupId: group.id,
      canonicalId: "integration-parent",
      name: "Integration Parent",
      definition: "",
    });
    const sub = await admin.skills.addSkill({
      groupId: group.id,
      parentSkillId: skill.id,
      canonicalId: "integration-child",
      name: "Integration Child",
      definition: "",
    });

    // Listed under its skill and not beside it.
    const listed = (await admin.skills.all())
      .find((t) => t.id === taxonomyId)!
      .groups.find((g) => g.id === group.id)!.skills;
    expect(listed.some((entry) => entry.id === sub.id)).toBe(false);
    expect(listed.find((entry) => entry.id === skill.id)!.subSkills).toEqual([
      expect.objectContaining({ id: sub.id, canonicalId: "integration-child" }),
    ]);

    // A sub-skill holds no sub-skills, and a parent has to sit in the group named.
    const under = (parentSkillId: string, groupId: string) =>
      refusal(() =>
        admin.skills.addSkill({
          groupId,
          parentSkillId,
          canonicalId: "integration-grandchild",
          name: "Integration Grandchild",
          definition: "",
        }),
      );
    expect(await under(sub.id, group.id)).toBe("BAD_REQUEST");
    const otherGroup = (await admin.skills.all()).find((t) => t.id === taxonomyId)!.groups[1]!;
    expect(await under(skill.id, otherGroup.id)).toBe("NOT_FOUND");

    expect(await refusal(() => admin.skills.removeSkill({ skillId: skill.id }))).toBe(
      "PRECONDITION_FAILED",
    );
    await admin.skills.removeSkill({ skillId: sub.id });
    await admin.skills.removeSkill({ skillId: skill.id });
  });

  it("an admin moves a skill to another group with its sub-skills, within the placement rules", async () => {
    const admin = createCaller(tx(), adminId);
    const all = await admin.skills.all();
    const group = all.find((t) => t.id === taxonomyId)!.groups[0]!;
    const destination = await admin.skills.addGroup({
      taxonomyId,
      name: "Integration Destination",
    });

    const add = (canonicalId: string, parentSkillId?: string) =>
      admin.skills.addSkill({
        groupId: group.id,
        ...(parentSkillId ? { parentSkillId } : {}),
        canonicalId,
        name: canonicalId,
        definition: "",
      });
    const parent = await add("integration-move-parent");
    const child = await add("integration-move-child", parent.id);
    const sibling = await add("integration-move-sibling", parent.id);
    const loose = await add("integration-move-loose");

    const move = (
      skill: { id: string; canonicalId: string },
      groupId: string,
      parentSkillId: string | null,
    ) =>
      admin.skills.saveSkill({
        skillId: skill.id,
        canonicalId: skill.canonicalId,
        name: skill.canonicalId,
        definition: "",
        groupId,
        parentSkillId,
      });

    // A skill holding sub-skills cannot become one, nothing sits under itself or under a
    // sub-skill, and a parent has to be in the group named.
    expect(await refusal(() => move(parent, group.id, loose.id))).toBe("BAD_REQUEST");
    expect(await refusal(() => move(loose, group.id, loose.id))).toBe("BAD_REQUEST");
    expect(await refusal(() => move(child, group.id, sibling.id))).toBe("BAD_REQUEST");
    expect(await refusal(() => move(child, destination.id, parent.id))).toBe("NOT_FOUND");

    // A group of another taxonomy is not somewhere this skill can go.
    const elsewhere = all.find((t) => t.id !== taxonomyId)!;
    const foreign =
      elsewhere.groups[0] ??
      (await admin.skills.addGroup({ taxonomyId: elsewhere.id, name: "Integration Foreign" }));
    expect(await refusal(() => move(loose, foreign.id, null))).toBe("NOT_FOUND");

    // A sub-skill becomes a skill, and another skill becomes a sub-skill at the end of its list.
    await move(sibling, group.id, null);
    await move(loose, group.id, parent.id);
    let skills = (await admin.skills.all())
      .find((t) => t.id === taxonomyId)!
      .groups.find((g) => g.id === group.id)!.skills;
    expect(skills.some((skill) => skill.id === sibling.id)).toBe(true);
    expect(skills.find((skill) => skill.id === parent.id)!.subSkills.map((s) => s.id)).toEqual([
      child.id,
      loose.id,
    ]);

    // Moving the parent to another group takes its sub-skills along.
    await move(parent, destination.id, null);
    const groups = (await admin.skills.all()).find((t) => t.id === taxonomyId)!.groups;
    skills = groups.find((g) => g.id === destination.id)!.skills;
    expect(skills.map((skill) => skill.id)).toEqual([parent.id]);
    expect(skills[0]!.subSkills.map((s) => s.id)).toEqual([child.id, loose.id]);
    const moved = await tx().skill.findMany({
      where: { id: { in: [child.id, loose.id] } },
      select: { groupId: true },
    });
    expect(moved.every((row) => row.groupId === destination.id)).toBe(true);
  });

  // Deleting it would drop every section tagged with it from the tabs without anybody deciding to.
  it("imports a CSV's rows: adds groups and skills, changes existing ones, writes nothing on a problem", async () => {
    const admin = createCaller(tx(), adminId);
    const swe = () => admin.skills.all().then((all) => all.find((t) => t.id === taxonomyId)!);
    const row = (
      at: number,
      fields: { group: string; name: string; canonicalId: string; parentCanonicalId?: string },
    ) => ({ row: at, parentCanonicalId: "", definition: "", ...fields });

    const first = await admin.skills.importCsv({
      taxonomyId,
      rows: [
        row(2, { group: "Import Group", name: "Import Parent", canonicalId: "import-parent" }),
        row(3, {
          group: "Import Group",
          name: "Import Child",
          canonicalId: "import-child",
          parentCanonicalId: "import-parent",
        }),
      ],
    });
    expect(first).toEqual({ groupsAdded: 1, added: 2, changed: 0 });
    const imported = (await swe()).groups.find((g) => g.name === "Import Group")!;
    expect(imported.skills).toEqual([
      expect.objectContaining({
        canonicalId: "import-parent",
        subSkills: [expect.objectContaining({ canonicalId: "import-child" })],
      }),
    ]);

    // Moving the parent to another group takes the child the file leaves out with it.
    const target = (await swe()).groups[0]!;
    const second = await admin.skills.importCsv({
      taxonomyId,
      rows: [
        row(2, { group: target.name, name: "Import Parent Renamed", canonicalId: "import-parent" }),
      ],
    });
    expect(second).toEqual({ groupsAdded: 0, added: 0, changed: 1 });
    const moved = (await swe()).groups.find((g) => g.id === target.id)!.skills.at(-1)!;
    expect(moved).toMatchObject({ name: "Import Parent Renamed", groupId: target.id });
    expect(moved.subSkills).toEqual([expect.objectContaining({ groupId: target.id })]);

    // A row that breaks a rule refuses the whole file, so the valid row beside it is not written.
    const before = await swe();
    expect(
      await refusal(() =>
        admin.skills.importCsv({
          taxonomyId,
          rows: [
            row(2, { group: target.name, name: "Never Written", canonicalId: "never-written" }),
            row(3, {
              group: "Import Group",
              name: "Wrong Group",
              canonicalId: "wrong-group",
              parentCanonicalId: "import-parent",
            }),
          ],
        }),
      ),
    ).toBe("BAD_REQUEST");
    expect(await swe()).toEqual(before);

    const instructor = createCaller(tx(), world.instructorId);
    expect(
      await refusal(() =>
        instructor.skills.importCsv({
          taxonomyId,
          rows: [row(2, { group: "No", name: "No", canonicalId: "no" })],
        }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("refuses to delete a skill an assignment's section names", async () => {
    const admin = createCaller(tx(), adminId);
    const seeded = await seededSkills(tx(), ["reading-a-traceback"]);
    const skillId = seeded.get("reading-a-traceback")!;
    await makeAssignment(tx(), {
      courseId: world.courseId,
      courseUnitId: world.unitId,
      title: "Integration Tagged",
      pointValue: 3,
      sections: [
        {
          grading: "manual",
          key: "traceback",
          label: "Traceback",
          pointValue: 3,
          skillIds: [skillId],
        },
      ],
    });
    expect(await refusal(() => admin.skills.removeSkill({ skillId }))).toBe("PRECONDITION_FAILED");
  });
});
