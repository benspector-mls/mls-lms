/**
 * Regrades submissions that already have a review and prints each earlier score beside the new
 * one, section by section, so a change to the grader or to a rubric's guidance can be read
 * before it ships.
 *
 *   npm run compare:grading                 # lists the submissions it would regrade
 *   npm run compare:grading -- --apply      # regrades them, which calls the model and costs money
 *   npm run compare:grading -- --apply --limit 4
 *
 * **Development only.** Each regrade writes a new draft on the submission, waiting for approval
 * beside the review it is compared with, so an instructor can open both. There is no
 * deployment form of this script, because a draft written there would appear in instructors'
 * grading queues.
 *
 * A submission is compared when the model grades its assignment and its latest review that is
 * not discarded or failed is approved or waiting. Submissions are taken in turn from each rubric,
 * so a small limit still covers every rubric that has one. A section is matched by its key, or
 * by its label where the keys differ, and an earlier review written before keys is compared by
 * total alone.
 */
import { config as loadEnv } from "dotenv";

import { declaredUnits, normalizedLabel } from "../lib/assignments/spec";

loadEnv({ path: ".env.local", quiet: true });
loadEnv({ quiet: true });

type Section = {
  sectionKey: string | null;
  label: string | null;
  scoreEarned: number | null;
  editedScoreEarned: number | null;
  scorePossible: number | null;
};

const scoreOf = (section: Section) => section.editedScoreEarned ?? section.scoreEarned;
const totalOf = (sections: Section[]) =>
  sections.reduce((sum, section) => sum + (scoreOf(section) ?? 0), 0);
const shown = (score: number | null) => (score === null ? "none" : String(score));

async function main() {
  const apply = process.argv.includes("--apply");
  const limitAt = process.argv.indexOf("--limit");
  const limit = limitAt === -1 ? 10 : Number(process.argv[limitAt + 1]);
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit takes a whole number.");

  const { db } = await import("../lib/prisma");
  const { generateReportFor } = await import("../lib/grade/generate");

  const sectionFields = {
    sectionKey: true,
    label: true,
    scoreEarned: true,
    editedScoreEarned: true,
    scorePossible: true,
  } as const;

  const submissions = await db.submission.findMany({
    where: {
      teamSubmissionId: null,
      assignment: { rubricId: { not: null } },
      gradingDrafts: { some: { status: { in: ["APPROVED", "READY", "NEEDS_MANUAL_REVIEW"] } } },
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      assignment: {
        select: {
          title: true,
          kind: true,
          scoredSections: true,
          rubric: { select: { name: true, currentVersion: { select: { number: true } } } },
        },
      },
      gradingDrafts: {
        where: { status: { in: ["APPROVED", "READY", "NEEDS_MANUAL_REVIEW"] } },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, status: true, sections: { select: sectionFields } },
      },
    },
  });

  // In turn from each rubric, so every rubric with a reviewed submission is covered first.
  const byRubric = new Map<string, typeof submissions>();
  for (const submission of submissions) {
    const modelGraded = declaredUnits(submission.assignment.scoredSections).some(
      (unit) => unit.grading === "ai",
    );
    if (!modelGraded) continue;
    const name = submission.assignment.rubric?.name ?? "";
    byRubric.set(name, [...(byRubric.get(name) ?? []), submission]);
  }
  const chosen: typeof submissions = [];
  for (let turn = 0; chosen.length < limit; turn += 1) {
    const taken = [...byRubric.values()].flatMap((group) => (group[turn] ? [group[turn]] : []));
    if (taken.length === 0) break;
    chosen.push(...taken.slice(0, limit - chosen.length));
  }

  console.log(
    `${chosen.length} submission(s) across ${byRubric.size} rubric(s): ` +
      [...byRubric].map(([name, group]) => `${name} (${group.length})`).join(", "),
  );
  console.log("");

  let moved = 0;
  for (const submission of chosen) {
    const reference = submission.gradingDrafts[0]!;
    const rubric = submission.assignment.rubric;
    const where =
      `${submission.assignment.title} › submission ${submission.id.slice(0, 8)} ` +
      `(${submission.assignment.kind}, ${rubric?.name} v${rubric?.currentVersion?.number})`;

    if (!apply) {
      console.log(
        `${where}: would regrade against its ${reference.status} review, ` +
          `total ${totalOf(reference.sections)}`,
      );
      continue;
    }

    let fresh;
    try {
      fresh = await generateReportFor(submission.id);
    } catch (err) {
      console.log(`${where}: REFUSED. ${err instanceof Error ? err.message : String(err)}`);
      console.log("");
      continue;
    }
    if (fresh.status !== "READY") {
      console.log(`${where}: ${fresh.status}. ${fresh.errorDetail ?? ""}`);
      console.log("");
      continue;
    }

    const sections = await db.gradingDraftSection.findMany({
      where: { gradingDraftId: fresh.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: sectionFields,
    });
    const before = totalOf(reference.sections);
    const after = totalOf(sections);
    const difference = Math.abs(after - before);
    if (difference > 1) moved += 1;

    console.log(`${where}`);
    console.log(
      `  total: ${before} (${reference.status}) -> ${after}` +
        `${difference > 1 ? "   <-- moved by more than one point, read this one" : ""}`,
    );
    const earlier = new Map(
      reference.sections.flatMap((section) =>
        section.sectionKey ? [[section.sectionKey, section] as const] : [],
      ),
    );
    if (earlier.size === 0) {
      console.log("  The earlier review has no section keys, so only the totals are compared.");
    }
    for (const section of sections) {
      // By key, and by label where the earlier review's keys are not the assignment's, which
      // happens when the assignment's sections were declared again after that review was written.
      const was =
        (section.sectionKey ? earlier.get(section.sectionKey) : undefined) ??
        reference.sections.find(
          (candidate) =>
            candidate.label !== null &&
            section.label !== null &&
            normalizedLabel(candidate.label) === normalizedLabel(section.label),
        );
      const mark = was && scoreOf(was) !== scoreOf(section) ? "  *" : "";
      console.log(
        `  ${section.label ?? section.sectionKey}: ` +
          `${was ? shown(scoreOf(was)) : "none"} -> ${shown(scoreOf(section))} ` +
          `of ${section.scorePossible}${mark}`,
      );
    }
    if (fresh.errorDetail)
      console.log(`  notice: ${fresh.errorDetail.replace(/\n/g, "\n          ")}`);
    console.log(`  new draft ${fresh.id}, confidence ${fresh.confidence}`);
    console.log("");
  }

  if (apply) {
    console.log(`${moved} submission(s) moved by more than one point.`);
  } else if (chosen.length > 0) {
    console.log("\nRun again with --apply to regrade these. Each one calls the model.");
  }
  await db.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
