import {
  addressBlock,
  buildDocumentUserPrompt,
  buildSystemPrompt,
  buildUserPrompt,
} from "@/lib/grade/prompts";
import type { DocumentContext } from "@/lib/grade/prompts";
import type { GradingAssets } from "@/lib/grade/assets";
import type { PreviousReview, SubmissionContext } from "@/lib/grade/prompts";

/**
 * Who a report is written to.
 *
 * Two things are held here. The wording, because a report addressed to one member of a team
 * credits work to somebody the report is not about — and the model has not been shown who wrote
 * what, so any attribution is a guess. And **the cache boundary**, which is the more expensive of
 * the two to get wrong: anything per-submission that drifts into the system half gives every team
 * its own prompt prefix, so every request becomes a cache write and nothing in the application
 * reports it.
 */

const assets: GradingAssets = {
  agentRules: "AGENT RULES",
  rubricSection: "RUBRIC",
  guidance: "GUIDANCE",
  sampleReport: "SAMPLE",
  rubricVersionId: "00000000-0000-0000-0000-000000000001",
  ruleSetVersionId: "00000000-0000-0000-0000-000000000002",
  answerKeys: [],
  excludedAnswerKeys: [],
  answerKeyCommitSha: null,
};

const context = (over: Partial<SubmissionContext> = {}): SubmissionContext => ({
  addressees: [{ githubUsername: "ada" }],
  teamName: null,
  assignmentTitle: "Recursion",
  sections: [
    { key: "q1", label: "Question 1: fib", heading: null, pointValue: 7, skills: [], tests: null },
    {
      key: "q2",
      label: "Question 2: sum",
      heading: null,
      pointValue: 3,
      skills: ["Python Programming"],
      tests: ["test_sum"],
    },
  ],
  instructions: null,
  studentFiles: [],
  testResults: null,
  tamperedPaths: [],
  headBranch: "draft",
  mergedPullRequests: 0,
  previousReview: null,
  ...over,
});

const block = (over: Partial<SubmissionContext> = {}) => addressBlock(context(over)).join("\n");

describe("addressBlock, for one student", () => {
  it("names their handle", () => {
    expect(block()).toBe("Address the student as @ada.");
  });

  it("says so plainly when there is no handle to name", () => {
    const text = block({ addressees: [{ githubUsername: null }] });
    expect(text).toContain("no GitHub username on record");
    expect(text).not.toContain("@");
  });

  it("is unchanged from what it was, so existing reports stay comparable", () => {
    // The individual wording is deliberately byte-for-byte what it always was. A team's report is
    // new; one student's is not, and a changed instruction would make this term's reports
    // incomparable with last term's for no reason.
    expect(block()).toBe("Address the student as @ada.");
  });
});

describe("addressBlock, for a team", () => {
  const three = {
    addressees: [
      { githubUsername: "ada" },
      { githubUsername: "grace" },
      { githubUsername: "katherine" },
    ],
  };

  it("names every member", () => {
    expect(block(three)).toContain("@ada, @grace and @katherine");
  });

  it("says the report goes to all of them", () => {
    expect(block(three)).toContain("every one of them receives this report");
  });

  it("asks for the second person plural rather than a singular addressee", () => {
    const text = block(three);
    expect(text).toContain("second person plural");
    expect(text).not.toContain("Address the student as @");
  });

  it("forbids attributing any part of the work to a member", () => {
    // The model has not been shown who wrote what. Commit authorship is a git config field and
    // pair programming on one machine is ordinary, so any attribution is a guess presented as
    // fact — about somebody who will read it.
    const text = block(three);
    expect(text).toContain("Do not attribute");
    expect(text).toContain("do not guess from commit history");
  });

  it("forbids rubric items naming a member", () => {
    /*
      Load-bearing rather than tidy. `rubricItems[].criterion` is free text, so a model told
      "three students" invents a row per member — and those rows still sum, so the arithmetic
      cross-check passes them and a per-member breakdown reaches the students under one shared
      score.
    */
    expect(block(three)).toContain("do not add rubric items naming a member");
  });

  it("handles a member with no handle without inventing one", () => {
    const text = block({
      addressees: [{ githubUsername: "ada" }, { githubUsername: null }],
    });
    expect(text).toContain("@ada");
    expect(text).not.toMatch(/@(null|undefined)/);
    expect(text).toContain("Not every member has a GitHub handle on record");
  });

  it("says how many there are when none of them has a handle", () => {
    const text = block({
      addressees: [{ githubUsername: null }, { githubUsername: null }],
    });
    expect(text).toContain("2 students share one repository");
    expect(text).not.toContain("@");
  });

  it("names the team when there is one", () => {
    expect(block({ ...three, teamName: "Team 3" })).toContain('working as "Team 3"');
  });

  it("reads as individual work for a team of one", () => {
    // A cohort with an odd headcount produces one-member teams routinely, and "do not single
    // anybody out" is nonsense addressed to one person.
    expect(block({ addressees: [{ githubUsername: "ada" }], teamName: "Team 4" })).toBe(
      "Address the student as @ada.",
    );
  });
});

describe("the cache boundary", () => {
  /*
    The most valuable case here, because its failure is silent and permanent. `buildSystemPrompt`
    is the one cacheable prefix; anything per-submission inside it gives every team its own prefix,
    so every request is a cache write at 1.25× and nothing on any screen says so. The four token
    counters in `generate-report.ts` would show it, if somebody looked.
  */
  const system = buildSystemPrompt({ assets });

  it("holds no handle, no team name, and no count of members", () => {
    // `@ada` rather than `ada`: a handle in these prompts is always written with the `@`, which is
    // what makes it a handle rather than a word — "unreadable" contains the other spelling.
    expect(system).not.toContain("@ada");
    expect(system).not.toContain("Team 3");
    expect(system).not.toContain("team work");
  });

  it("is byte-identical for a team and for one student", () => {
    // The property, stated directly: whatever the submission is, the prefix is the same string,
    // so both share one cache entry.
    expect(buildSystemPrompt({ assets })).toBe(system);
  });

  it("omits the sample block for a rubric with none, and still says where notes are written", () => {
    const without = buildSystemPrompt({ assets: { ...assets, sampleReport: null } });
    expect(without).not.toContain("The sample below");
    expect(without).not.toContain("SAMPLE");
    expect(without).toContain("beneath the specific section they concern");
    expect(without).toContain("# How your report is assembled");
  });

  it("holds the resubmission rules for every submission, so they never vary the prefix", () => {
    expect(system).toContain("## Resubmissions");
    expect(system).not.toContain("Review 1");
  });

  it("puts the previous review in the user half, under its own heading", () => {
    const user = buildUserPrompt({ assets, context: context({ previousReview: review() }) });
    // After the sections to score, so it is plainly past the cacheable prefix.
    expect(user.indexOf("## Previous review")).toBeGreaterThan(user.indexOf("Score these"));
  });

  it("puts the whole address block in the user half instead", () => {
    const user = buildUserPrompt({
      assets,
      context: context({
        addressees: [{ githubUsername: "ada" }, { githubUsername: "grace" }],
        teamName: "Team 3",
      }),
    });

    expect(user).toContain("@ada");
    expect(user).toContain('working as "Team 3"');
    // Before the sections to score, so the prefix boundary is visibly unchanged.
    expect(user.indexOf("@ada")).toBeLessThan(user.indexOf("Score these"));
  });
});

const review = (over: Partial<PreviousReview> = {}): PreviousReview => ({
  number: 1,
  headSha: "a1b2c3d4e5f6",
  reportMarkdown: "# Short Response Score Report\n\n## Question 1: 2/3\n\n- Name the base case.",
  scoreEarned: 7,
  scorePossible: 10,
  changes: [{ path: "short-response.md", kind: "modified", patch: "@@ -1,1 +1,1 @@\n-old\n+new" }],
  ...over,
});

/**
 * What a resubmission's prompt tells the model about the review the student already has.
 *
 * Without this block the model writing a second report does not know a first exists: it
 * re-explains what the student fixed and can move the score on work nobody touched.
 */
describe("the previous review block", () => {
  const user = (over: Partial<PreviousReview> = {}) =>
    buildUserPrompt({ assets, context: context({ previousReview: review(over) }) });

  it("is absent for a first submission", () => {
    expect(buildUserPrompt({ assets, context: context() })).not.toContain("## Previous review");
  });

  it("names the round as the student saw it and the commit it described", () => {
    const text = user();
    expect(text).toContain("already received Review 1 of this work");
    expect(text).toContain("written against commit a1b2c3d");
  });

  it("reproduces the previous report and its score", () => {
    const text = user();
    expect(text).toContain("it scored 7 out of 10");
    expect(text).toContain("- Name the base case.");
  });

  it("sits after the student's files and before the test results", () => {
    const text = user();
    expect(text.indexOf("## The student's submission")).toBeLessThan(
      text.indexOf("## Previous review"),
    );
    expect(text.indexOf("## Previous review")).toBeLessThan(
      text.indexOf("## Verified test results"),
    );
  });

  it("includes each changed file's diff", () => {
    const text = user();
    expect(text).toContain("#### short-response.md (modified)");
    expect(text).toContain("+new");
  });

  it("fences the previous report so a code fence inside it cannot close the quote", () => {
    const text = user({ reportMarkdown: "Use this:\n\n```js\nreturn n;\n```\n\nThen test it." });
    expect(text).toContain("````markdown\nUse this:");
    expect(text).toContain("Then test it.\n````");
  });

  it("says the student changed nothing rather than omitting the diff", () => {
    expect(user({ changes: [] })).toContain("has changed none of this section's files");
  });

  it("says so when there was no earlier commit to compare against", () => {
    const text = user({ headSha: null, changes: null });
    expect(text).toContain("written before this pull request existed");
    expect(text).not.toContain("written against commit");
  });

  it("says so when the changes could not be fetched", () => {
    expect(user({ changes: null })).toContain(
      "The changes since commit a1b2c3d could not be fetched",
    );
  });

  it("truncates a long patch rather than sending all of it", () => {
    const patch = `@@ -1,1 +1,1 @@\n+${"x".repeat(40_000)}`;
    const text = user({ changes: [{ path: "short-response.md", kind: "modified", patch }] });
    expect(text).toContain("truncated at 30000 characters");
    expect(text).not.toContain("x".repeat(31_000));
  });
});

/**
 * The prompt for work handed in as a document rather than a diff.
 *
 * What is held: the exemplar is told to the model as a standard and not as the answer, the
 * attachments are named so the text and the files are one thing, and the test section says
 * there are no tests rather than pointing at a reference solution that may not exist.
 */
const documentContext = (over: Partial<DocumentContext> = {}): DocumentContext => ({
  addressees: [{ githubUsername: "ada" }],
  teamName: null,
  assignmentTitle: "Reflection",
  sections: [
    {
      key: "document",
      label: "Total Score",
      heading: null,
      pointValue: 10,
      skills: [],
      tests: null,
    },
  ],
  instructions: "Write 300 words.",
  exemplar: null,
  answerKey: null,
  parts: [
    { label: "https://docs.google.com/document/d/x/edit", kind: "text", text: "My reflection." },
  ],
  refused: [],
  previousReview: null,
  ...over,
});

describe("buildDocumentUserPrompt", () => {
  it("lists the declared sections by key with their points", () => {
    const text = buildDocumentUserPrompt({ context: documentContext() });
    expect(text).toContain("worth 10 points in total");
    expect(text).toContain("- `document` — Total Score (10 points)");
  });

  it("names the exemplar as the standard, not the only acceptable answer", () => {
    const text = buildDocumentUserPrompt({ context: documentContext({ exemplar: "An example." }) });
    expect(text).toContain("## Exemplar");
    expect(text).toContain("not the only acceptable answer");
    expect(text).toContain("An example.");
  });

  it("tells the model the answer key is never to be revealed", () => {
    const text = buildDocumentUserPrompt({ context: documentContext({ answerKey: "The key." }) });
    expect(text).toContain("## Reference solution");
    expect(text).toContain("Never quote it");
  });

  it("says when there is no reference at all, and asks for low confidence if it mattered", () => {
    const text = buildDocumentUserPrompt({ context: documentContext() });
    expect(text).toContain("no reference solution or exemplar was available");
    expect(text).not.toContain("## Exemplar");
  });

  it("lists attached files by label, in order, before the text parts", () => {
    const text = buildDocumentUserPrompt({
      context: documentContext({
        parts: [
          { label: "deck.pdf", kind: "pdf" },
          { label: "shot.png", kind: "image" },
          { label: "notes.md", kind: "text", text: "Notes." },
        ],
      }),
    });
    expect(text).toContain("2 files are attached to this message");
    expect(text).toContain("`deck.pdf`, `shot.png`");
    expect(text).toContain("### notes.md");
  });

  it("names what the model was not shown", () => {
    const text = buildDocumentUserPrompt({
      context: documentContext({ refused: [{ label: "essay.docx", reason: "a Word document" }] }),
    });
    expect(text).toContain("`essay.docx` (a Word document)");
  });

  it("says there are no tests without pointing at a reference solution", () => {
    const text = buildDocumentUserPrompt({ context: documentContext() });
    expect(text).toContain("This work has no automated tests");
    expect(text).not.toContain("and the reference solution");
  });

  it("carries the previous review for a resubmission", () => {
    const text = buildDocumentUserPrompt({
      context: documentContext({ previousReview: review({ headSha: null, changes: null }) }),
    });
    expect(text).toContain("## Previous review");
    expect(text).toContain("written before this pull request existed");
  });
});

describe("the submission process note, for merged pull requests", () => {
  const user = (over: Partial<SubmissionContext> = {}) =>
    buildUserPrompt({ assets, context: context(over) });

  it("says nothing when the student merged no pull request", () => {
    expect(user()).not.toContain("before the work was reviewed");
  });

  it("asks for a note that names how many pull requests were merged", () => {
    const text = user({ mergedPullRequests: 4 });
    expect(text).toContain("merged 4 pull requests into `main` before the work was reviewed");
    expect(text).toContain("submissionProcessNote");
    expect(text).toContain("do not deduct points");
  });

  it("writes one pull request in the singular", () => {
    expect(user({ mergedPullRequests: 1 })).toContain("merged 1 pull request into `main`");
  });
});
