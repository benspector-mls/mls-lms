import "server-only";

import { parseDriveDocUrl } from "../drive/embed";
import { checkAnswerKeyDir } from "../grade/assets";
import {
  getConfiguredInstallationId,
  installationIdForOwner,
  isGithubAppConfigured,
} from "../github/app-client";
import { getRepo } from "../github/repos";
import {
  exportPrivateDocMarkdown,
  exportPublicDoc,
  exportPublicText,
  GoogleDocError,
  isServiceAccountConfigured,
  serviceAccount,
} from "../google/docs";
import { NO_RULE_SET_MESSAGE } from "../rubrics/versions";
import type { db as Db } from "../prisma";
import {
  assignmentSpecSchema,
  isAiGraded,
  assignmentPointValue,
  repositorySource,
  requiresRepository,
  withDerivedFields,
  type AiSectionSpec,
  type AssignmentSpec,
} from "./spec";

/**
 * Validating an assignment against the real sources, before it can be saved.
 *
 * One function, called by the form as fields change *and* by `create` and `update` before
 * they write. That is the point of it being here rather than inside a procedure: a check
 * the form performs and the write does not is decoration, and a check the write performs
 * and the form does not is a refusal an instructor meets only after filling everything in.
 *
 * Why validate at all, when the schema already describes the shape: an assignment's
 * `sections` array decides which rubric applies, which answer keys are loaded, and which
 * tests count as evidence. A mistyped answer key path or a module from another course does not
 * throw at grading time — it produces a confident wrong grade, or a manual-review reason
 * whose cause is not obvious hours later. Every field below has something real to check
 * against, which is what makes refusing to save cheaper than discovering it afterwards.
 */

export type FindingSeverity = "error" | "warning";

export type ValidationFinding = {
  /** Dotted path into the submitted draft, so the form can put the message on the field. */
  path: string;
  message: string;
  /**
   * `error` blocks saving. `warning` does not, and is for the things that are legitimately
   * true of a saved assignment: a missing answer key means grading proceeds without a
   * reference solution, which is worse but not useless, and an assignment the curriculum
   * no longer holds a directory for has been renamed upstream rather than broken.
   */
  severity: FindingSeverity;
};

export type ValidationResult = {
  findings: ValidationFinding[];
  /** The point total the sections imply, so the form can show it without computing it. */
  pointValue: number | null;
  /** Present only when the draft parsed; `create` writes from this rather than from input. */
  spec: AssignmentSpec | null;
};

export type DraftInput = {
  courseId: string;
  /** Set when editing, so the repository-name collision check can ignore this row. */
  assignmentId?: string;
  /**
   * Set when copying: the original assignment's template link. A copy keeps the original's link,
   * so its template's sharing is not checked again. See `checkTemplateDoc`.
   */
  copiedTemplateDriveUrl?: string | null;
  draft: unknown;
};

export function hasErrors(findings: readonly ValidationFinding[]): boolean {
  return findings.some((finding) => finding.severity === "error");
}

export async function validateAssignmentDraft(
  db: typeof Db,
  input: DraftInput,
): Promise<ValidationResult> {
  const findings: ValidationFinding[] = [];
  const error = (path: string, message: string) =>
    findings.push({ path, message, severity: "error" });
  const warn = (path: string, message: string) =>
    findings.push({ path, message, severity: "warning" });

  // ---- Shape first. Nothing below can run against a draft that is not a spec. ----
  //
  // Derived fields are filled in before parsing, not after: `evidence` follows from the
  // section type and the runner, so a draft that omits it is complete rather than wrong.
  const parsed = assignmentSpecSchema.safeParse(withDerivedFields(input.draft));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.join(".") || "(root)";
      const keys = (issue as { keys?: string[] }).keys;
      error(keys?.length ? `${path}.${keys[0]}` : path, issue.message);
    }
    return { findings, pointValue: null, spec: null };
  }

  const spec = parsed.data;
  const pointValue = assignmentPointValue(spec);

  // ---- The course, and whether the module belongs to it ----
  //
  // The course's `slug` is read here because it prefixes every repository this assignment
  // which the name-length check below needs.
  const course = await db.course.findUnique({
    where: { id: input.courseId },
    // The program's discipline, for the skill check, and its rule set, for the refusal below: an
    // AI section in a program with none would save and then fail at the first Generate.
    select: { id: true, slug: true, program: { select: { discipline: true, ruleSetId: true } } },
  });

  if (!course) {
    error("courseId", "That course does not exist.");
    return { findings, pointValue, spec };
  }

  /*
    A unit of a *different* course is the failure this catches, and it is the reason the check
    reads the row rather than trusting the id. The foreign key guarantees the unit exists;
    nothing at the database level says it belongs to the course the assignment is being created
    in, so without this an instructor could file an assignment under another cohort's module and
    it would appear in neither course's list.
  */
  const assignedModule = await db.courseUnit.findUnique({
    where: { id: spec.courseUnitId },
    select: { id: true, courseId: true, name: true },
  });

  if (!assignedModule) {
    error("courseUnitId", "That unit does not exist. Create it before adding assignments to it.");
  } else if (assignedModule.courseId !== input.courseId) {
    error("courseUnitId", "That unit belongs to a different course.");
  }

  /*
    The team set, if this is team work.

    The same failure as the unit above, and caught the same way: the composite foreign key on
    `(teamSetId, courseId)` already makes another cohort's set unrepresentable, but a constraint
    error reaching an instructor is not something they can act on. This is the sentence.

    Whether a set has any teams is checked too, and it is a warning rather than an error: a set
    with no teams is a real state — one is created and filled in two acts — and refusing to save
    an assignment because the teams have not been made yet would order the work for the
    instructor. The form says what would happen, and `publish` validates again.
  */
  if (spec.teamSetId) {
    const teamSet = await db.teamSet.findUnique({
      where: { id: spec.teamSetId },
      select: { id: true, courseId: true, name: true, _count: { select: { teams: true } } },
    });

    if (!teamSet) {
      error("teamSetId", "That team set does not exist. Make one on the roster first.");
    } else if (teamSet.courseId !== input.courseId) {
      error("teamSetId", "That team set belongs to a different course.");
    } else if (teamSet._count.teams === 0) {
      warn(
        "teamSetId",
        `"${teamSet.name}" has no teams in it yet, so nobody would be able to accept this. ` +
          `Add teams to it on the roster.`,
      );
    }
  }

  // ---- Names must not collide with another assignment in the same course ----
  if (spec.assignmentRepoName) {
    const collision = await db.assignment.findFirst({
      where: {
        courseId: input.courseId,
        assignmentRepoName: spec.assignmentRepoName,
        ...(input.assignmentId ? { id: { not: input.assignmentId } } : {}),
      },
      select: { id: true, title: true },
    });
    if (collision) {
      error(
        "assignmentRepoName",
        `"${collision.title}" in this course already generates repositories named ` +
          `${spec.assignmentRepoName}-{github login}. Two assignments cannot share that.`,
      );
    }

    /*
      Whether the generated name leaves room for a GitHub login.

      A repository is `{course slug}-{assignmentRepoName}-{github login}`. GitHub allows 100
      characters in a repository name and 39 in a login, so the slug and the assignment name have
      to fit inside 59 between them or some student's Accept fails — at the moment they press it,
      which is both the worst place to find out and the hardest to attribute.

      **Not reachable with this curriculum, and left in deliberately.** The longest assignment
      name in the program is 28 characters (`swe-checkpoint-summative-1-4`) and `MAX_COURSE_SLUG`
      is 24, so the worst case available today is 52 — leaving 46 for a login where 39 is the
      most GitHub permits. It would take an assignment named 36 characters or more, paired with a
      long slug, to trip. Which is to say this is insurance against a curriculum that grows
      longer names rather than something an instructor will meet.

      A warning rather than an error, because the threshold depends on who enrols: 59 is the point
      past which *some* login fails, not the point where the name is wrong. And here rather than
      in the slug's own rules, because only this knows both halves.
    */
    const prefixed = `${course.slug}-${spec.assignmentRepoName}`;
    const longestLogin = 100 - prefixed.length - 1;
    if (longestLogin < 39) {
      warn(
        "assignmentRepoName",
        `Repositories will be named ${prefixed}-{github login}, which leaves ` +
          `${longestLogin} characters for the login. GitHub allows 39, so a student with a ` +
          `longer username than that would be refused. Shorten this name, or the cohort's ` +
          `short name.`,
      );
    }
  }

  // ---- Rubrics: the row has to exist, have text, and have a rule set to follow ----
  // Built with a loop rather than filter+map so `isAiGraded` narrows the type on its own,
  // without a cast asserting what the guard already proves.
  const aiSections: { section: AiSectionSpec; index: number }[] = [];
  spec.sections.forEach((section, index) => {
    if (isAiGraded(section)) aiSections.push({ section, index });
  });

  if (aiSections.length > 0) {
    const rubrics = await db.rubric.findMany({
      where: { id: { in: aiSections.map((entry) => entry.section.rubricId) } },
      select: { id: true, name: true, currentVersionId: true, ruleSetId: true },
    });
    const rubricById = new Map(rubrics.map((rubric) => [rubric.id, rubric]));

    for (const { section, index } of aiSections) {
      const rubric = rubricById.get(section.rubricId);

      if (!rubric) {
        error(`sections.${index}.rubricId`, "That rubric does not exist.");
        continue;
      }
      if (rubric.currentVersionId === null) {
        error(
          `sections.${index}.rubricId`,
          `${rubric.name} has no text yet, so nothing can be graded against it.`,
        );
      }
      /*
        The rule set the report would follow: the rubric's own, else the program's. Refused here
        with the same sentence the review screen uses, so an instructor meets it while authoring
        rather than at the first Generate, and knows whose decision it is.
      */
      if (rubric.ruleSetId === null && course.program.ruleSetId === null) {
        error(`sections.${index}.rubricId`, NO_RULE_SET_MESSAGE);
      }
    }
  }

  // ---- Skills: every "Skill Assessed" has to be in this program's taxonomy ----
  //
  // The taxonomy is the one for the course's program's discipline. A skill from the other
  // discipline's taxonomy is refused like a deleted one, because the Skills tabs read one
  // taxonomy per program and a section tagged outside it would count toward nothing.
  const skillIds = spec.sections.flatMap((section) => (section.skillId ? [section.skillId] : []));
  if (skillIds.length > 0) {
    const skills = await db.skill.findMany({
      where: { id: { in: skillIds }, taxonomy: { discipline: course.program.discipline } },
      select: { id: true },
    });
    const known = new Set(skills.map((skill) => skill.id));
    spec.sections.forEach((section, index) => {
      if (section.skillId && !known.has(section.skillId)) {
        // An admin deleted it since the form was opened; the picker shows the current list.
        error(`sections.${index}.skillId`, "That skill is not in this program's taxonomy.");
      }
    });
  }

  /*
    The two documents a non-repository assignment may name, each checked by reading it the way
    grading will. Both are errors rather than warnings, and for different reasons: an exemplar
    that is not public would make the model grade against nothing while the instructor believed
    otherwise, and an answer key the service account cannot open is the sharing step every
    instructor has to learn — the message names the address to share with. A Drive assignment's
    template is checked the same way when its link is new, because the Tutor reads it with no
    credential.
  */
  if (spec.kind === "GOOGLE_DRIVE" || spec.kind === "SELF_DIRECTED") {
    await Promise.all([
      checkExemplarDoc(spec.exemplarDocUrl, error),
      checkAnswerKeyDoc(spec.answerKeyDocUrl, error),
      spec.kind === "GOOGLE_DRIVE"
        ? checkTemplateDoc(db, input, spec.templateDriveUrl, error)
        : undefined,
    ]);
  }

  // ---- The two repositories an assignment names ----
  if (requiresRepository(spec.kind)) {
    let source;
    try {
      source = repositorySource(spec);
    } catch (err) {
      error("templateRepo", err instanceof Error ? err.message : String(err));
      source = null;
    }

    if (!isGithubAppConfigured()) {
      warn("templateRepo", "The GitHub App is not configured here, so it was not checked.");
    } else if (source) {
      // Both at once. They are separate organizations, separate installations, and separate
      // round trips, and an instructor filling in a form should not wait for one to finish
      // before the other starts.
      await Promise.all([
        checkTemplate(source.templateRepo, error),
        checkAnswerKeyRepo(spec.answerKeyRepo, error),
      ]);
    }
  }

  /*
    The answer key directory, checked against the repository the assignment names.

    A warning rather than an error, for the same reason a missing answer key always was: an
    assignment whose folder is empty or gone still grades, with the model reading the code
    against the rubric alone. It is worse and it is not nothing, and an instructor should see
    it on this screen rather than discover it in a report weeks later.

    Skipped when the repository itself could not be read — a second message about the same
    unreachable repository is noise.
  */
  if (aiSections.length > 0 && spec.answerKeyRepo && spec.answerKeyDir !== null) {
    try {
      const checked = await checkAnswerKeyDir(spec.answerKeyRepo, spec.answerKeyDir);
      if (!checked.ok) warn("answerKeyDir", checked.reason ?? "Could not be read.");
      else if (checked.set.excluded.length > 0) {
        // Said out loud, because "everything in the folder" is only trustworthy if the
        // exceptions are visible. A skipped archive is fine; a skipped answer key is not.
        warn(
          "answerKeyDir",
          `${checked.set.paths.length} reference file(s) will be used. Skipped: ` +
            `${checked.set.excluded.map((entry) => `${entry.path} (${entry.reason})`).join(", ")}.`,
        );
      }
    } catch (err) {
      warn(
        "answerKeyDir",
        `Could not check the answer keys: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return { findings, pointValue, spec };
}

type Report = (path: string, message: string) => void;

/** A public Google Doc has to be readable with no credential, which is what "public" means here. */
async function checkExemplarDoc(url: string | null, error: Report): Promise<void> {
  if (!url) return;
  const ref = parseDriveDocUrl(url);
  if (!ref || ref.kind !== "DOC") {
    error("exemplarDocUrl", "Paste the link of a Google Doc.");
    return;
  }
  try {
    await exportPublicDoc(ref);
  } catch (err) {
    error(
      "exemplarDocUrl",
      err instanceof GoogleDocError
        ? err.message
        : `Could not read the exemplar: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * A Drive template that is a Doc or a Slides deck has to be readable with no credential, because
 * the Tutor reads it that way to answer a fellow's questions about the assignment. A template
 * shared only within the school can still be copied by fellows, but the Tutor would be told
 * nothing about it, and nobody would be told that. A Sheet is not checked, because the Tutor does
 * not read one.
 *
 * **Checked only when the link is new to the assignment**: on creating one, and on editing one
 * whose link differs from the saved row's. A copy keeps its original's link and is not checked.
 * Without this, an assignment saved before the check existed, with a template shared only within
 * the school, could not have its due date moved or be copied into a new course until somebody
 * changed the template's sharing.
 */
async function checkTemplateDoc(
  db: typeof Db,
  input: DraftInput,
  url: string,
  error: Report,
): Promise<void> {
  let previousUrl: string | null = null;
  if (input.copiedTemplateDriveUrl !== undefined) {
    previousUrl = input.copiedTemplateDriveUrl;
  } else if (input.assignmentId) {
    const saved = await db.assignment.findUnique({
      where: { id: input.assignmentId },
      select: { templateDriveUrl: true },
    });
    previousUrl = saved?.templateDriveUrl ?? null;
  }
  if (url === previousUrl) return;

  const ref = parseDriveDocUrl(url);
  if (!ref || (ref.kind !== "DOC" && ref.kind !== "SLIDES")) return;
  try {
    await exportPublicText({ kind: ref.kind, fileId: ref.fileId });
  } catch (err) {
    error(
      "templateDriveUrl",
      err instanceof GoogleDocError
        ? err.message
        : `Could not read the template: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * A private Google Doc has to be shared with the service account, and this is where an
 * instructor learns that: saving is refused until the account can open it.
 */
async function checkAnswerKeyDoc(url: string | null, error: Report): Promise<void> {
  if (!url) return;
  const ref = parseDriveDocUrl(url);
  if (!ref || ref.kind !== "DOC") {
    error("answerKeyDocUrl", "Paste the link of a Google Doc.");
    return;
  }
  if (!isServiceAccountConfigured()) {
    error(
      "answerKeyDocUrl",
      "GOOGLE_SERVICE_ACCOUNT_KEY is not set on this deployment, so a private answer key " +
        "cannot be read. Set it, or leave this empty.",
    );
    return;
  }
  try {
    await exportPrivateDocMarkdown(ref.fileId);
  } catch (err) {
    error(
      "answerKeyDocUrl",
      err instanceof GoogleDocError
        ? err.message
        : `Could not read the answer key as ${serviceAccount()?.email ?? "the service account"}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * The template has to be readable by the installation that will generate from it, and it has
 * to be a template repository.
 *
 * Errors rather than warnings, because both fail at the moment a student presses Accept
 * rather than at grading time — and the student is the one who finds out.
 *
 * **Read through the configured installation specifically**, which is the one
 * `generateRepoFromTemplate` uses. Probing with any installation that happens to be able to
 * see the repository would answer a different question than the one that matters, and would
 * pass an assignment whose Accept then fails.
 *
 * **Being private is not a failure.** A private template in an organization this
 * deployment's installation covers generates perfectly well, which is how every assignment
 * in the sandbox organization works. What being public buys is reach: a public template can
 * be named wherever it lives, because an installation token reads any public repository.
 * That distinction belongs in the message on a failed read rather than in a rule that
 * refuses a working arrangement.
 *
 * The template flag is checked because `generate` refuses a repository that is not one, with
 * a message about the API rather than about the assignment. An ordinary repository is an easy
 * mistake to make: it looks right, it reads right, and it can be cloned — it just cannot be
 * generated from.
 */
async function checkTemplate(templateRepo: string, error: Report): Promise<void> {
  const [owner, repo] = templateRepo.split("/");
  const found = await getRepo(getConfiguredInstallationId(), { owner, repo });

  if (!found) {
    error(
      "templateRepo",
      `${templateRepo} cannot be read, so nothing can be generated from it. Check the ` +
        `name. If it is private, it has to be in an organization this deployment's GitHub ` +
        `App installation covers — a public template can be anywhere.`,
    );
    return;
  }

  if (!found.is_template) {
    error(
      "templateRepo",
      `${templateRepo} exists but is not a template repository, so nothing can be ` +
        `generated from it. Turn on "Template repository" in its settings, or name one ` +
        `that already is.`,
    );
  }
}

/**
 * The answer-key repository has to exist and be readable by an installation.
 *
 * **Two failures that must not be reported as one.** GitHub answers 404 both for a
 * repository that does not exist and for a private one in an organization the App was never
 * installed on, because from an unauthorized caller's position those are the same thing.
 * They are not the same thing to the person reading the message: the first is a typo they
 * fix in seconds, and the second is an installation nobody can perform from this form. Told
 * apart by asking whether the App is installed on the owner at all, which is a question the
 * App can answer about itself.
 */
async function checkAnswerKeyRepo(answerKeyRepo: string | null, error: Report): Promise<void> {
  if (!answerKeyRepo) return;
  const [owner, repo] = answerKeyRepo.split("/");

  const installationId = await installationIdForOwner(owner);
  if (installationId === null) {
    error(
      "answerKeyRepo",
      `The GitHub App is not installed on ${owner}, so nothing there can be read — ` +
        `including a private repository. Install it on that organization, then try again. ` +
        `If ${owner} is not where the answer keys live, correct the name.`,
    );
    return;
  }

  const found = await getRepo(installationId, { owner, repo });
  if (!found) {
    error(
      "answerKeyRepo",
      `${owner} has no repository called ${repo} that this App can see. Check the name — ` +
        `the App is installed on ${owner}, so a repository that exists there would be ` +
        `readable unless it was excluded from the installation.`,
    );
    return;
  }

  if (!found.private) {
    // A warning would be the wrong severity. Reference solutions in a public repository are
    // available to every student in the program, which is not a configuration detail.
    error(
      "answerKeyRepo",
      `${answerKeyRepo} is public, so its reference solutions can be read by anyone — ` +
        `including the students being graded against them. Make it private.`,
    );
  }
}
