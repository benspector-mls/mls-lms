import "server-only";

import type { GradingAssets } from "./assets";
import type { NormalizedResults } from "../sandbox/parsers";

/**
 * Building the two halves of the prompt.
 *
 * The split is not cosmetic. Prompt caching is a prefix match, so the system half
 * must be byte-for-byte identical for every submission of a given section type and
 * the submission-specific half must come entirely after it. A student's name or a
 * timestamp spliced into the system half would invalidate the cache on every
 * request, and the failure is silent — you would simply pay full price forever.
 *
 * Everything that varies per submission goes in `buildUserPrompt`. Nothing that
 * varies goes in `buildSystemPrompt`. That is the whole rule.
 */

/**
 * Rules the pipeline imposes on top of the rule set's, because they are about this
 * pipeline rather than about grading. They stay in code: the review screen reads the shape
 * they ask for, so an edit to them is an edit to the application.
 *
 * The test-results rules are the important ones, and they are asymmetric on purpose.
 * Results are a fact the model may not contradict, and one rubric input among
 * several — not the score. A student who returns hardcoded values to satisfy the
 * assertions passes every test and has demonstrated nothing, so withholding points
 * from passing code is exactly the judgment the model is here to make.
 */
const PIPELINE_RULES = `
## How your output is used

Your response is a **draft for an instructor to review**, not something a student
sees directly. It is validated automatically before anyone reads it, and specific
mistakes send it back for manual review. Those checks are described below so you can
avoid them.

## Test results, where they are provided

Test results in the submission section below were produced by running the
instructor's own test suite against the student's code, in an isolated sandbox. The
student's copy of the tests was discarded and replaced with the instructor's before
the suite ran, so these results cannot have been influenced by anything the student
did to their own test files.

Three rules follow, and the third is the one that matters most:

1. **Never contradict them.** Do not describe a test as passing when the results
   record it as failing, or the reverse.
2. **List every test you make a claim about** in the \`testClaims\` field, using the
   test's name exactly as it appears in the results. This is checked mechanically
   against the run. If you do not mention a test, leave it out.
3. **Passing every test does not earn full marks.** The rubric treats test outcomes
   as one criterion among several. Code that passes by returning hardcoded values, by
   an approach that is correct but wildly inefficient, or with poor naming, should
   lose points elsewhere — and you are the only thing that can detect that, because a
   test run cannot. Withholding points from code that passes every
   test is correct and expected when the code warrants it. What you may not do is
   award full marks while tests are failing.

Where no test results are provided, the section has none — that is ordinary for short
response and frontend work, not a gap to apologise for. Grade against the rubric and
the answer key.

## Arithmetic

The sections you are asked to score are listed below by key, each with what it is worth.
Return exactly one entry in \`sections\` per key — no key left out, no key invented, no
key twice — and give no section more than its points. The round's score is the sum of
your sections, added up by the application. All of this is verified.

**Band scores are whole numbers. Checklist scores may be halved.** The two scales work
differently and the rule follows from that.

A rubric *band* — the 0 to 3 scales for Technical Score and Writing Quality — is a fixed
set of descriptions. A 1.5 corresponds to none of them, so it is not a score anyone can
explain to a student. When work falls between two bands, choose the one it fits better
and say so in \`instructorNotes\`, naming both bands and your reason. An instructor can
act on that; they cannot act on a number that hides the judgment inside an average.

A *checklist* item is different. Items routinely ask for two things at once — a handler
written and a listener wired, a method implemented and its edge case guarded — and half
credit for one of the two is the honest score. Use halves where an item has parts and
the student completed some of them. Say which part is missing in the item's
\`feedbackMarkdown\`.

## Confidence

Set \`confidence\` to \`"low"\` when you genuinely could not assess something: a file
you needed was absent, the code was unreadable, or the rubric does not cover what the
student submitted. A low-confidence draft is routed to an instructor rather than
discarded, so it costs nothing to be honest. Do not use it to hedge an ordinary
judgment call.

## Flags and notes for the instructor

These two fields go to the instructor reviewing your draft. Neither is shown to the
student, and neither is part of the report.

\`flags\` is a fixed vocabulary of codes recording **why a student lost points**. Each
one corresponds to a bullet in a rubric score band. Raise a flag only where you
actually deducted, list every one that applies, and leave the array empty for a
section that earned full marks. Do not invent codes and do not write sentences here.

Against the Writing Quality bands:

| Flag | Deducted for |
| --- | --- |
| \`MECHANICAL\` | Spelling and grammar errors |
| \`CLARITY\` | Ideas hard to follow — vague, contradictory, or needlessly complex |
| \`MARKDOWN\` | Markdown that does not render, or is not used where it would help |
| \`STRUCTURE\` | Unclear structure, poor flow, missing transitions |

Against the Technical Score bands:

| Flag | Deducted for |
| --- | --- |
| \`INCOMPLETE\` | Parts of the question left unanswered |
| \`UNDERSTANDING\` | Gaps, inaccuracies, or misunderstanding of the concept |
| \`TERMINOLOGY\` | Technical terminology missing or misused |

Writing Quality flags apply only to a section that carries a writing score. Where a
single deduction has two causes — an answer both incomplete and vaguely worded —
raise both.

**Never write flag text into \`summaryMarkdown\` or any \`feedbackMarkdown\`.** No
"FLAG: MECHANICAL" line anywhere, for any of these codes. The report is posted to the student
once an instructor approves it, and a flag that survives into the posted text is an
internal note delivered to the student by accident. Setting the \`flags\` array is what
raises it — the instructor sees it in the review interface, and it reaches nobody else.

You may still tell the student, in the report's own voice, that their writing needs
proofreading or that an answer missed part of the question. That is feedback. A code
is a label for staff.

\`instructorNotes\` is for prose. Use it for anything an instructor should know that
does not belong in the student's report: a file you expected and did not receive, a
point value that does not divide evenly into the checklist you were given, a rubric
criterion that does not fit what the student built, an assumption you had to make to
produce a score. Be specific and be brief — one or two sentences each. Leave it empty
when you have nothing to raise.

A note here does not by itself send the draft to an instructor. If you could not
assess the work, set \`confidence\` to \`"low"\` as well.

## Resubmissions

When the submission below contains a heading "## Previous review", the student has
already received a report on an earlier version of this work and has read it, and yours
is the next report in that series. Four rules apply, and none of them applies where that
heading is absent.

1. **Open with what changed.** The summary's first beat, what the student showed, is
   one short paragraph — three sentences at most — saying what the student changed since
   the previous review, what that fixed, and what that review asked for that is still
   missing. Do not give this paragraph a heading of its own.
2. **Grade the whole work as it stands.** The score describes the work in the submission
   section, not the size of the improvement. A student who fixed everything earns what the
   fixed work earns, and a student who changed nothing earns what they earned before.
3. **An item the changes did not touch keeps its previous score.** The previous review
   was approved by an instructor and read by the student, so moving the score on work
   that has not changed needs a reason an instructor can check. Where you believe the
   earlier score was wrong, change it and say so in \`instructorNotes\`, naming the item,
   the old score, and the reason. Reading the same work differently is not a reason on
   its own.
4. **Do not re-explain a problem the student has fixed.** Acknowledge the fix in a clause
   or a single line under the item, not a paragraph; the explanation was already given.
   Spend the words on what is still wrong and on anything new the changes introduced.

The previous review is context for you. Do not grade it, and do not quote it back at
length.

## Do not include a "Recommended Resources" section

The curriculum link index this would need does not exist yet, and invented
documentation URLs are worse than no links at all. Omit the section entirely.
`.trim();

/**
 * The stable half. Identical for every submission graded against one rubric, provided the
 * rubric and the rule set have not changed — which is why their versions are recorded on
 * every draft section.
 *
 * The guidance sits where the hardcoded per-type scoring rules used to: it is the same text,
 * now a column of the rubric's version rather than a literal keyed by section type.
 */
export function buildSystemPrompt(params: { assets: GradingAssets }): string {
  return [
    "# Grading a student assignment",
    "",
    "You are grading one section of a student's submission for The Marcy Lab School's",
    "software engineering programme. Follow the rules below exactly: they are the same",
    "rules the instructors use by hand, and your output has to be consistent with",
    "reports a student may have received previously.",
    "",
    "---",
    "",
    "# Tone and formatting rules",
    "",
    params.assets.agentRules,
    "",
    "---",
    "",
    "# The rubric for this section",
    "",
    params.assets.rubricSection,
    "",
    "---",
    "",
    params.assets.guidance,
    "",
    "---",
    "",
    "# How your report is assembled",
    "",
    "You do not write the report as one document. You return its parts, and the",
    "application assembles them into the comment the student reads. It writes the title",
    "with the total, the `---` rule after the summary, and one bold line per section carrying",
    "that section's label and score. Never write a",
    "title, a heading, a label or a score into any field: the application adds every one",
    "of them, and a score you wrote would appear twice.",
    "",
    "- `summaryMarkdown` is the opening the student reads before the first scored section:",
    "  the three beats the tone rules describe (what they showed, the one thing to focus",
    "  on, why it is within reach) and the closing line that points down.",
    "- Each entry in `sections` scores one of the sections listed in the submission, by",
    "  its `key`. `feedbackMarkdown` is what the student reads beneath that section's",
    "  line, as bullets, and is empty when there is nothing to say. `modelReasoning` is",
    "  why you gave the score, written for the instructor reviewing your draft — it is",
    "  shown beside the feedback and never posted.",
    "",
    ...(params.assets.sampleReport
      ? [
          "The sample below is a finished report, showing what these parts become once",
          "assembled. Match its tone, its ordering and its level of detail: one bold line per",
          "graded section, with notes beneath the specific section they concern rather than",
          "collected at the end. Its title, headings, bold lines and scores are written by the application,",
          "not by you.",
          "",
          params.assets.sampleReport,
        ]
      : [
          "Write notes beneath the specific section they concern rather than collected at the",
          "end.",
        ]),
    "",
    "---",
    "",
    PIPELINE_RULES,
  ].join("\n");
}

export type SubmissionContext = {
  /**
   * Who the report is written to: one student, or every member of a team.
   *
   * A list rather than a single handle, because a team's report is addressed to all of them and
   * goes to all of them. One entry is individual work and reads exactly as it did before, so
   * existing reports stay comparable.
   *
   * **Handles only, and no display names.** The report is posted as a pull request comment and
   * rendered on every member's own page, so a legal name written into model-generated prose is
   * published — a new class of mistake for no benefit. An entry with no handle is somebody the
   * model is told about without being able to name.
   */
  addressees: { githubUsername: string | null }[];
  /** The team's name, for the one line that says who this is for. Null for individual work. */
  teamName: string | null;
  assignmentTitle: string;
  /**
   * The sections this call scores, as the assignment declares them, in order.
   *
   * Listed by key with what each is worth, because without the maximums the model derives a
   * scale from the rubric and the number of questions it can see, and reasonable readings
   * disagree — one run scored a 13-test assignment out of 40 while the assignment record said
   * 12. A checkpoint's short response and coding sections are scored against different rubrics
   * in separate calls, so a call sees only its own sections. `generate-report.ts` refuses to
   * call a section with no point value rather than passing one through to here.
   */
  sections: PromptSection[];
  /**
   * The assignment's instructions file as the template holds it, which carries the verbatim
   * checklists. Null when the assignment names none or it could not be read.
   */
  instructions: string | null;
  /** Path and contents of each graded file the pull request changed. */
  studentFiles: { path: string; content: string }[];
  /** Verified results, or null when this section has no test evidence. */
  testResults: NormalizedResults | null;
  /** Protected paths changed in the pull request, if any. */
  tamperedPaths: { path: string; kind: string }[];
  /** The branch the pull request was opened from, for the submission process note. */
  headBranch: string | null;
  /** Pull requests the student merged into `main` before review, for the same note. */
  mergedPullRequests: number;
  /**
   * The review of this section the student last received, or null on a first submission and on
   * a regeneration at the commit that review already described.
   *
   * Without it, a resubmission is graded by a model that does not know a first report exists: it
   * re-explains problems the student already fixed, can move the score on work nobody touched,
   * and cannot say which of the earlier requests are still open.
   */
  previousReview: PreviousReview | null;
};

/** One section as the prompt lists it: what to call it, what it is worth, and what it scores. */
export type PromptSection = {
  key: string;
  label: string;
  /** The heading it sits under in the README or the rubric, or null. */
  heading: string | null;
  pointValue: number;
  /** The skills it is tagged with, by name; empty when the assignment names none. */
  skills: string[];
  /** The names of the tests that count toward this section alone, or null when none are named. */
  tests: string[] | null;
};

export type PreviousReview = {
  /** The round's number as the student sees it on their Feedback tab: 1 for "Review 1". */
  number: number;
  /** The commit that round graded; null for a round written before the pull request existed. */
  headSha: string | null;
  /** What the student was sent: the instructor's edit where there is one, else the model's. */
  reportMarkdown: string | null;
  scoreEarned: number | null;
  scorePossible: number | null;
  /**
   * This section's files changed since `headSha`, or null when there was no commit to compare
   * from or GitHub could not compare the two.
   */
  changes: { path: string; kind: string; patch: string | null }[] | null;
};

/** Truncated per file. A minified bundle would otherwise dominate the prompt. */
const MAX_FILE_CHARS = 30_000;

function truncate(content: string): string {
  return content.length > MAX_FILE_CHARS
    ? `${content.slice(0, MAX_FILE_CHARS)}\n… truncated at ${MAX_FILE_CHARS} characters`
    : content;
}

function fence(path: string, content: string): string {
  const shown = truncate(content);
  const marker = safeFence(shown);
  return [`### ${path}`, "", marker, shown, marker, ""].join("\n");
}

/**
 * A code fence that the content cannot close: one backtick longer than the longest run of
 * backticks inside it, and never shorter than three.
 *
 * A previous report routinely contains code fences of its own, and so does a diff of a markdown
 * file. Wrapped in three backticks, the first one inside would close the wrapper and leave the
 * rest to read as part of this prompt rather than as quoted material.
 */
function safeFence(content: string): string {
  const longestRun = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longestRun + 1));
}

/** The "Previous review" block of a resubmission's prompt, as lines. */
function previousReviewBlock(review: PreviousReview): string[] {
  const name = `Review ${review.number}`;
  const commit = review.headSha ? `, written against commit ${review.headSha.slice(0, 7)}` : "";
  const score =
    review.scoreEarned !== null && review.scorePossible !== null
      ? `, and it scored ${review.scoreEarned} out of ${review.scorePossible}`
      : "";

  const lines = [
    "---",
    "",
    "## Previous review",
    "",
    `This is a resubmission. The student has already received ${name} of this work${commit}` +
      `${score}. It is reproduced below exactly as the student read it, followed by the changes ` +
      `they have made to these sections' files since then. The rules for grading a ` +
      `resubmission are in your instructions.`,
    "",
    `### ${name}, as the student read it`,
    "",
  ];

  const report = review.reportMarkdown?.trim();
  if (report) {
    const outer = safeFence(report);
    lines.push(`${outer}markdown`, report, outer, "");
  } else {
    lines.push(`${name} gave this section a score and no written feedback.`, "");
  }

  lines.push(`### What changed since ${name}`, "");

  if (review.changes === null) {
    lines.push(
      review.headSha
        ? `The changes since commit ${review.headSha.slice(0, 7)} could not be fetched. Judge ` +
            `what changed by reading the previous review against the files above.`
        : `${name} was written before this pull request existed, so there is no earlier commit ` +
            `to compare against. Judge what changed by reading the previous review against the ` +
            `files above.`,
      "",
    );
    return lines;
  }

  if (review.changes.length === 0) {
    lines.push(
      `The student has changed none of this section's files since ${name}. The work above is ` +
        `what ${name} described.`,
      "",
    );
    return lines;
  }

  lines.push(
    "Each file below is a unified diff: lines beginning with `+` were added and lines " +
      "beginning with `-` were removed.",
    "",
  );
  for (const change of review.changes) {
    const label = `${change.path} (${change.kind})`;
    if (change.kind === "removed") {
      lines.push(`#### ${label}`, "", "The student deleted this file.", "");
    } else if (change.patch === null) {
      lines.push(
        `#### ${label}`,
        "",
        "GitHub sent no diff for this file: it is binary, too large, or renamed without a " +
          "change to its contents. Its current contents, where it has any, are in the files above.",
        "",
      );
    } else {
      const patch = truncate(change.patch);
      const outer = safeFence(patch);
      lines.push(`#### ${label}`, "", `${outer}diff`, patch, outer, "");
    }
  }

  return lines;
}

/**
 * The sections this call scores, as the lines that list them.
 *
 * Exported so the list can be read in a test without building a whole prompt. The total is
 * stated as well as the parts, because a model told the parts alone has been seen to derive a
 * total of its own and scale the parts to fit it.
 */
export function sectionsBlock(sections: PromptSection[]): string[] {
  const total = sections.reduce((sum, section) => sum + section.pointValue, 0);
  const lines = [
    `**Score these ${sections.length === 1 ? "section" : `${sections.length} sections`}, ` +
      `worth ${total} points in total.** Return one entry in \`sections\` per key below, ` +
      `exactly once, with \`scoreEarned\` between 0 and the section's points. The label and ` +
      `the points are written by the application, so do not repeat them. Other sections of ` +
      `this assignment are graded separately and are not your concern.`,
    "",
  ];
  for (const section of sections) {
    const parts = [`${section.pointValue} point${section.pointValue === 1 ? "" : "s"}`];
    if (section.skills.length > 0) parts.push(`skills: ${section.skills.join(", ")}`);
    if (section.tests && section.tests.length > 0) {
      parts.push(`tests: ${section.tests.map((name) => `"${name}"`).join(", ")}`);
    }
    const where = section.heading ? `${section.heading} › ` : "";
    lines.push(`- \`${section.key}\` — ${where}${section.label} (${parts.join("; ")})`);
  }
  return lines;
}

/**
 * Who the report is written to, as the sentences that say so.
 *
 * **In the user half, never the system half.** `buildSystemPrompt` is the one cacheable prefix,
 * and putting team-ness in it would give every section type two prefixes; putting a member list in
 * it would give every *team* its own, so every request would be a cache write. A team assignment
 * is five to eight submissions — far too few to warm a prefix of its own inside the cache's
 * lifetime — where team and individual work sharing one prefix costs nothing.
 *
 * Exported so it can be tested without building a whole prompt, which is what makes the
 * cache-safety check above possible to state as an assertion.
 *
 * A team of one collapses to the individual wording. A cohort with an odd headcount produces
 * one-member teams routinely, and "do not single anybody out" is nonsense addressed to one person.
 */
export function addressBlock(
  context: Pick<SubmissionContext, "addressees" | "teamName">,
): string[] {
  const handles = context.addressees
    .map((addressee) => addressee.githubUsername)
    .filter((handle): handle is string => Boolean(handle));

  if (context.addressees.length <= 1) {
    const handle = handles[0];
    return [
      handle
        ? `Address the student as @${handle}.`
        : `The student has no GitHub username on record — address them as "you" without a handle.`,
    ];
  }

  const named =
    handles.length > 1
      ? `${handles
          .slice(0, -1)
          .map((handle) => `@${handle}`)
          .join(", ")} and @${handles[handles.length - 1]}`
      : handles.length === 1
        ? `@${handles[0]}`
        : "";

  const lines: string[] = [];

  lines.push(
    named
      ? `This is team work. ${named} share one repository and one submission, and every one of ` +
          `them receives this report.`
      : `This is team work. ${context.addressees.length} students share one repository and one ` +
          `submission, and every one of them receives this report.`,
  );
  lines.push(
    `Address them together: "you" is the team and "your code" is the team's code. Write in the ` +
      `second person plural.`,
  );
  /*
    The instruction that stops the report guessing. Commit authorship is a git config field, pair
    programming on one machine is ordinary here, and nothing in this prompt shows who wrote what —
    so a report crediting or blaming a member is an accusation built on nothing.
  */
  lines.push(
    `Do not attribute any part of the work to a particular member, and do not guess from commit ` +
      `history — you have not been shown who wrote what, and a report that credits or blames the ` +
      `wrong person is worse than one that names nobody.`,
  );
  /*
    This sentence is what stops a per-member breakdown reaching the feedback. A model told
    "four students" has been seen to invent a score per member. The sections list fixes what is
    scored, so an invented member row is now a key the cross-check names; the prose is the
    other place such a breakdown could appear, and this is what keeps it out.
  */
  lines.push(
    `One score for the submission. It is recorded as the same grade for every member, so do not ` +
      `produce per-member scores and do not add rubric items naming a member.`,
  );

  if (handles.length < context.addressees.length) {
    lines.push(
      `Not every member has a GitHub handle on record. The handles above are the ones there are — ` +
        `address the team as a whole rather than naming who is missing.`,
    );
  }

  if (context.teamName) {
    lines.push(`They are working as "${context.teamName}".`);
  }

  return lines;
}

/**
 * The varying half. Everything here changes per submission, which is why it comes
 * after the cache breakpoint rather than before it.
 */
export function buildUserPrompt(params: {
  assets: GradingAssets;
  context: SubmissionContext;
}): string {
  const { assets, context } = params;
  const parts: string[] = [];

  parts.push(`# Submission: ${context.assignmentTitle}`);
  parts.push("");
  parts.push(...addressBlock(context));
  parts.push("");

  parts.push(...sectionsBlock(context.sections));
  parts.push("");

  // The process note is a rule from agent-rules.md: work that did not come from a
  // `draft` branch gets a kind reminder at the end of the report's summary.
  if (context.headBranch && context.headBranch !== "draft") {
    parts.push(
      `This submission's pull request comes from a branch named \`${context.headBranch}\` ` +
        `rather than \`draft\`. Put a short note about this in \`submissionProcessNote\`, ` +
        `reminding them to use a \`draft\` branch and a pull request next time. Do not ` +
        `deduct points for it.`,
    );
    parts.push("");
  }

  // Merging hides earlier work from a pull request's own diff, so the student is reminded once,
  // in the same note, that the pull request stays open until the feedback arrives.
  if (context.mergedPullRequests > 0) {
    const count =
      context.mergedPullRequests === 1
        ? "1 pull request"
        : `${context.mergedPullRequests} pull requests`;
    parts.push(
      `This student merged ${count} into \`main\` before the work was reviewed. The expected ` +
        `workflow is one pull request from \`draft\` into \`main\` that stays open, unmerged, ` +
        `until feedback is released. Put a short note about this in \`submissionProcessNote\`, ` +
        `saying how many pull requests were merged and what to do next time. All of their work ` +
        `was still read and graded, so do not deduct points for it. If you are also writing a ` +
        `note about the branch name, write both as one note.`,
    );
    parts.push("");
  }

  if (context.instructions) {
    parts.push("---");
    parts.push("");
    parts.push("## The assignment instructions");
    parts.push("");
    parts.push("Copy any checklist items from here verbatim.");
    parts.push("");
    parts.push(context.instructions);
    parts.push("");
  }

  if (assets.answerKeys.length > 0) {
    parts.push("---");
    parts.push("");
    parts.push("## Reference solution");
    parts.push("");
    parts.push(
      "For your reference only. **Never quote it, describe it, or reveal its contents " +
        "to the student** — a student's report must not hand them the answer. A correct " +
        "solution that differs from this one is still correct. The one exception: for a " +
        "question whose logic already works and whose score is settled, you may show a " +
        "simpler version to teach a cleaner form, and say in one sentence what makes it " +
        "simpler. Never show one for a question the student still has to fix.",
    );
    parts.push("");
    for (const key of assets.answerKeys) {
      parts.push(fence(key.path, key.content));
    }
  }

  if (assets.answerKeys.length === 0) {
    parts.push(
      `Note: no reference solutions were available for this assignment. Grade against the ` +
        `rubric and the assignment instructions, and set \`confidence\` to \`"low"\` if their ` +
        `absence prevented you from assessing correctness.`,
    );
    parts.push("");
  }

  parts.push("---");
  parts.push("");
  parts.push("## The student's submission");
  parts.push("");
  if (context.studentFiles.length === 0) {
    parts.push("The pull request changed no files relevant to this section.");
    parts.push("");
  } else {
    for (const file of context.studentFiles) {
      parts.push(fence(file.path, file.content));
    }
  }

  // After the files, so the changes sit beside the work they describe, and before the test
  // results, which describe the work as it stands rather than what changed.
  if (context.previousReview) {
    parts.push(...previousReviewBlock(context.previousReview));
  }

  parts.push("---");
  parts.push("");
  parts.push("## Verified test results");
  parts.push("");

  if (context.testResults === null) {
    parts.push(
      "This section has no automated tests. Grade against the rubric and the assignment " +
        `instructions${assets.answerKeys.length > 0 ? ", and the reference solution" : ""}. ` +
        "Leave `testClaims` empty.",
    );
  } else {
    const r = context.testResults;
    parts.push(
      `${r.passed} of ${r.total} passed, ${r.failed} failed, ${r.skipped} skipped. ` +
        `These are facts. Use the exact test names below in \`testClaims\`.`,
    );
    parts.push("");
    for (const test of r.tests) {
      const suite = test.suite ? `${test.suite} › ` : "";
      parts.push(`- **${test.status.toUpperCase()}** — ${suite}${test.name}`);
      if (test.failureMessage) {
        parts.push("");
        parts.push("  ```");
        parts.push(
          test.failureMessage
            .split("\n")
            .slice(0, 12)
            .map((line) => `  ${line}`)
            .join("\n"),
        );
        parts.push("  ```");
      }
    }
    parts.push("");
    parts.push(
      "Remember that passing every test does not by itself earn full marks. Read the " +
        "code for hardcoded return values, needless inefficiency, and style problems.",
    );
  }
  parts.push("");

  if (context.tamperedPaths.length > 0) {
    parts.push("---");
    parts.push("");
    parts.push("## Grading files were changed in this pull request");
    parts.push("");
    parts.push(
      `This pull request modified ${context.tamperedPaths.length} file(s) that ` +
        `hold grading infrastructure: ` +
        `${context.tamperedPaths.map((p) => `\`${p.path}\` (${p.kind})`).join(", ")}. ` +
        `The instructor's versions were restored before the suite ran, so the results ` +
        `above are unaffected.`,
    );
    parts.push("");
    parts.push(
      "Do not accuse anybody of anything and do not deduct points for it. An " +
        "instructor reviews this separately and will decide what it means — somebody " +
        "may have been experimenting, or may have edited a test by accident. Grade the " +
        "work as submitted and say nothing about it in the report.",
    );
    parts.push("");
  }

  parts.push("---");
  parts.push("");
  parts.push("Produce the report now.");

  return parts.join("\n");
}

// =============================================================================================
// A document rather than a diff
// =============================================================================================

/**
 * What the prompt for a submission with no repository is built from.
 *
 * The counterpart of `SubmissionContext` for work handed in as links and files. There is no
 * README, no test run, no changed-file list and no branch: the instructions are the assignment's
 * own, the work is whatever was handed in, and the references are two documents rather than a
 * folder of solutions.
 */
export type DocumentContext = {
  addressees: { githubUsername: string | null }[];
  teamName: string | null;
  assignmentTitle: string;
  /** The sections the model scores, as the assignment declares them, in order. */
  sections: PromptSection[];
  /** The assignment's own instructions to the fellow, as markdown, or null when it has none. */
  instructions: string | null;
  /**
   * A public document showing the standard expected, or null. Told to the model as an example
   * rather than as the answer, because most non-technical work asks for the fellow's own
   * thinking and an exemplar that became the key would mark every other approach down.
   */
  exemplar: string | null;
  /** The private answer key, or null. Told to the model as `buildUserPrompt` tells it. */
  answerKey: string | null;
  /** What the fellow handed in, in the order they attached it. */
  parts: { label: string; kind: "text" | "pdf" | "image"; text?: string }[];
  /** Files the model was handed but not read, each with why, so the report can say so. */
  refused: { label: string; reason: string }[];
  previousReview: PreviousReview | null;
};

/**
 * The varying half of a document's prompt.
 *
 * Follows `buildUserPrompt` block for block where the blocks mean the same thing — the address,
 * the point value, the reference solution's wording — so a report on a reflection reads like a
 * report on a repository and the resubmission rules apply unchanged. Where it differs is what a
 * document has that a diff does not: an exemplar, attachments named by label, and nothing to say
 * about tests beyond that there are none.
 */
export function buildDocumentUserPrompt(params: { context: DocumentContext }): string {
  const { context } = params;
  const parts: string[] = [];

  parts.push(`# Submission: ${context.assignmentTitle}`);
  parts.push("");
  parts.push(...addressBlock(context));
  parts.push("");

  parts.push(...sectionsBlock(context.sections));
  parts.push("");

  if (context.instructions) {
    parts.push("---");
    parts.push("");
    parts.push("## The assignment instructions");
    parts.push("");
    parts.push(context.instructions);
    parts.push("");
  }

  if (context.answerKey) {
    parts.push("---");
    parts.push("");
    parts.push("## Reference solution");
    parts.push("");
    parts.push(
      "For your reference only. **Never quote it, describe it, or reveal its contents " +
        "to the student** — a student's report must not hand them the answer. A correct " +
        "answer that differs from this one is still correct.",
    );
    parts.push("");
    parts.push(fence("answer-key.md", context.answerKey));
  }

  if (context.exemplar) {
    parts.push("---");
    parts.push("");
    parts.push("## Exemplar");
    parts.push("");
    parts.push(
      "An example of work that meets the standard, which the student may also have read. It " +
        "shows the standard expected, **not the only acceptable answer**: a different approach " +
        "that meets the rubric is still correct, and a submission is never marked down for " +
        "differing from it. Do not compare the student's work to it point by point in the report.",
    );
    parts.push("");
    parts.push(fence("exemplar.md", context.exemplar));
  }

  if (!context.answerKey && !context.exemplar) {
    parts.push(
      `Note: no reference solution or exemplar was available for this assignment. Grade ` +
        `against the rubric and the assignment instructions, and set \`confidence\` to ` +
        `\`"low"\` if their absence prevented you from assessing the work.`,
    );
    parts.push("");
  }

  parts.push("---");
  parts.push("");
  parts.push("## The student's submission");
  parts.push("");
  const attached = context.parts.filter((part) => part.kind !== "text");
  if (attached.length > 0) {
    parts.push(
      `${attached.length === 1 ? "One file is" : `${attached.length} files are`} attached to ` +
        `this message, before this text, in this order: ` +
        `${attached.map((part) => `\`${part.label}\``).join(", ")}. Read ${attached.length === 1 ? "it" : "them"} as the student's work.`,
    );
    parts.push("");
  }
  for (const part of context.parts) {
    if (part.kind === "text") parts.push(fence(part.label, part.text ?? ""));
  }
  if (context.parts.length === 0) {
    parts.push("Nothing readable was handed in.");
    parts.push("");
  }
  if (context.refused.length > 0) {
    parts.push(
      `Not shown to you, because the application could not read ${context.refused.length === 1 ? "it" : "them"}: ` +
        `${context.refused.map((item) => `\`${item.label}\` (${item.reason})`).join(", ")}. ` +
        `If the work you were shown is incomplete without ${context.refused.length === 1 ? "it" : "them"}, set \`confidence\` to \`"low"\` and say so in \`instructorNotes\`.`,
    );
    parts.push("");
  }

  if (context.previousReview) {
    parts.push(...previousReviewBlock(context.previousReview));
  }

  parts.push("---");
  parts.push("");
  parts.push("## Verified test results");
  parts.push("");
  parts.push(
    "This work has no automated tests. Grade against the rubric and the assignment " +
      "instructions. Leave `testClaims` empty.",
  );
  parts.push("");

  parts.push("---");
  parts.push("");
  parts.push("Produce the report now.");

  return parts.join("\n");
}
