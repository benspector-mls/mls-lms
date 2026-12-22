import {
  belongsToSection,
  classifySections,
  selectGradedFiles,
  withinTotalBytes,
  partitionForPrompt,
  promptExclusionReason,
  resolveTestEvidence,
  summarizeExclusions,
} from "@/lib/grade/classify";

/**
 * Which sections a pull request contains, and which of its files may be sent.
 *
 * Deterministic code rather than a model judgment, and these cases are why: every failure below
 * is one somebody actually hit, and none of them announced itself. A file the matcher did not
 * recognize looked exactly like work a student never did.
 */

const declared = [{ type: "coding_algorithm" as const }, { type: "short_response" as const }];

describe("classifySections", () => {
  it("classifies a flat src file with a test runner as an algorithm exercise", () => {
    expect(
      classifySections({
        changedPaths: ["src/from-scratch.js"],
        declaredSections: declared,
        hasTestRunner: true,
      }),
    ).toEqual({
      present: ["coding_algorithm"],
      notSubmitted: ["short_response"],
      unexpected: [],
      unclassified: [],
    });
  });

  // A Python assignment's pull request was refused outright: the rule accepted only .js and
  // .ts, so four exercise files classified as nothing while pytest was ready to run them.
  it("classifies flat src Python files with a test runner as an algorithm exercise", () => {
    expect(
      classifySections({
        changedPaths: ["src/from_scratch.py", "src/modify.py", "src/debug.py"],
        declaredSections: [{ type: "coding_algorithm" }],
        hasTestRunner: true,
      }),
    ).toEqual({
      present: ["coding_algorithm"],
      notSubmitted: [],
      unexpected: [],
      unclassified: [],
    });
  });

  it("finds the short response file wherever it sits", () => {
    expect(
      classifySections({
        changedPaths: ["src/short-response.md"],
        declaredSections: declared,
        hasTestRunner: true,
      }),
    ).toEqual({
      present: ["short_response"],
      notSubmitted: ["coding_algorithm"],
      unexpected: [],
      unclassified: [],
    });
  });

  // The writing section is filled from the short response file's call, so it is present exactly
  // when its primary is, and its primary speaks for it when neither is there.
  describe("a declared writing section", () => {
    const split = [
      { type: "short_response" as const },
      { type: "short_response_writing" as const },
    ];

    it("is present with its primary", () => {
      expect(
        classifySections({
          changedPaths: ["short-response.md"],
          declaredSections: split,
          hasTestRunner: false,
        }),
      ).toEqual({
        present: ["short_response", "short_response_writing"],
        notSubmitted: [],
        unexpected: [],
        unclassified: [],
      });
    });

    it("is neither present nor reported as not submitted without its primary", () => {
      expect(
        classifySections({
          changedPaths: ["src/from-scratch.js"],
          declaredSections: [...split, { type: "coding_algorithm" as const }],
          hasTestRunner: true,
        }),
      ).toEqual({
        present: ["coding_algorithm"],
        notSubmitted: ["short_response"],
        unexpected: [],
        unclassified: [],
      });
    });

    it("is never present when declared without its primary", () => {
      expect(
        classifySections({
          changedPaths: ["short-response.md"],
          declaredSections: [{ type: "short_response_writing" as const }],
          hasTestRunner: false,
        }).present,
      ).toEqual([]);
    });
  });

  // A real assignment shipped SHORT_RESPONSE.MD and its section was silently never graded,
  // because the rule wanted a literal hyphen. Which separator an author chose has nothing to do
  // with grading, so every spelling of the same filename matches.
  it.each([
    "SHORT_RESPONSE.MD",
    "short_response.md",
    "Short-Response.md",
    "src/SHORT_RESPONSE.md",
    "shortresponse.md",
    "short response.md",
    "short.response.md",
  ])("recognises %s as a short response", (path) => {
    expect(
      classifySections({ changedPaths: [path], declaredSections: declared, hasTestRunner: true })
        .present,
    ).toEqual(["short_response"]);
  });

  // Not every filename containing both words. A separator is one character or none, so a
  // different word entirely is still a different word.
  it.each(["shortXresponse.md", "short-response-notes.md"])(
    "does not treat %s as the submission file",
    (path) => {
      expect(
        classifySections({ changedPaths: [path], declaredSections: declared, hasTestRunner: true })
          .present,
      ).toEqual([]);
    },
  );

  it("reports both sections of a blended pull request", () => {
    expect(
      classifySections({
        changedPaths: ["src/from-scratch.js", "short-response.md"],
        declaredSections: declared,
        hasTestRunner: true,
      }),
    ).toEqual({
      present: ["coding_algorithm", "short_response"],
      notSubmitted: [],
      unexpected: [],
      unclassified: [],
    });
  });

  it("classifies nested src files as frontend rather than algorithm", () => {
    expect(
      classifySections({
        changedPaths: ["src/components/Card.js"],
        declaredSections: [{ type: "coding_frontend" }],
        hasTestRunner: true,
      }),
    ).toEqual({ present: ["coding_frontend"], notSubmitted: [], unexpected: [], unclassified: [] });
  });

  // A real submission classified as nothing before this was handled: a flat src/*.js file in a
  // frontend assignment with no Jest suite matched no rule at all.
  it("classifies a flat src file without a test runner as frontend rather than nothing", () => {
    expect(
      classifySections({
        changedPaths: ["src/RecipeCollection.js"],
        declaredSections: [{ type: "coding_frontend" }, { type: "short_response" }],
        hasTestRunner: false,
      }),
    ).toEqual({
      present: ["coding_frontend"],
      notSubmitted: ["short_response"],
      unexpected: [],
      unclassified: [],
    });
  });

  // `hasTestRunner` is what makes the distinction, not how deeply the file is nested.
  it("classifies the same flat src file WITH a test runner as an algorithm exercise", () => {
    expect(
      classifySections({
        changedPaths: ["src/RecipeCollection.js"],
        declaredSections: [{ type: "coding_algorithm" }],
        hasTestRunner: true,
      }),
    ).toEqual({
      present: ["coding_algorithm"],
      notSubmitted: [],
      unexpected: [],
      unclassified: [],
    });
  });

  it("reports a section the assignment did not declare as unexpected", () => {
    expect(
      classifySections({
        changedPaths: ["queries.sql"],
        declaredSections: [{ type: "short_response" }],
        hasTestRunner: false,
      }),
    ).toEqual({
      present: [],
      notSubmitted: ["short_response"],
      unexpected: ["coding_sql"],
      unclassified: [],
    });
  });

  // The assignment's runner preset decides which rubric applies, never the student's own
  // package.json. An assignment declaring only coding_algorithm with no runner preset is
  // misconfigured, and the mismatch surfaces as `unexpected` — which routes the whole submission
  // to manual review. Better than silently grading nothing.
  it("surfaces the mismatch when a src file classifies as frontend without a test runner", () => {
    expect(
      classifySections({
        changedPaths: ["src/main.js"],
        declaredSections: [{ type: "coding_algorithm" }],
        hasTestRunner: false,
      }),
    ).toEqual({
      present: [],
      notSubmitted: ["coding_algorithm"],
      unexpected: ["coding_frontend"],
      unclassified: [],
    });
  });

  it("takes test and config churn to imply no section", () => {
    expect(
      classifySections({
        changedPaths: ["tests/a.spec.js", "package.json", "scores/scores.json", "README.md"],
        declaredSections: declared,
        hasTestRunner: true,
      }),
    ).toEqual({
      present: [],
      notSubmitted: ["coding_algorithm", "short_response"],
      unexpected: [],
      unclassified: [],
    });
  });

  // The general form of the SHORT_RESPONSE.MD mistake. A file the matcher does not recognize
  // leaves the section in notSubmitted, which reads exactly like a student who skipped the work.
  // Naming the leftovers is what distinguishes the two, so any future filename an assignment
  // invents surfaces as a filename problem.
  it("names a changed file that matched no rule rather than dropping it", () => {
    expect(
      classifySections({
        changedPaths: ["SHORT-ANSWERS.md", "notes.txt"],
        declaredSections: [{ type: "short_response" }],
        hasTestRunner: false,
      }),
    ).toEqual({
      present: [],
      notSubmitted: ["short_response"],
      unexpected: [],
      unclassified: ["SHORT-ANSWERS.md", "notes.txt"],
    });
  });

  // Files that are never student work stay out of it, or every submission would list its own
  // package.json as a mystery.
  it("does not report ignorable churn as unclassified", () => {
    expect(
      classifySections({
        changedPaths: ["package.json", "README.md", "tests/a.spec.js"],
        declaredSections: [{ type: "short_response" }],
        hasTestRunner: true,
      }).unclassified,
    ).toEqual([]);
  });
});

/**
 * A Project Documents section grades what the fellow wrote under the `docs/` folder at the
 * repository root, of any file type, other than a README and the short response file.
 */
describe("Project Documents", () => {
  it("finds documents under docs/ on an assignment that declares the section", () => {
    expect(
      classifySections({
        changedPaths: ["docs/DESIGN.md", "docs/diagrams/flow.mmd"],
        declaredSections: [{ type: "project_documents" }],
        hasTestRunner: false,
      }),
    ).toEqual({
      present: ["project_documents"],
      notSubmitted: [],
      unexpected: [],
      unclassified: [],
    });
  });

  // A design document saved at the root instead of under docs/ is not graded, and is named as
  // unrecognized so the instructor can tell a misplaced file from a missing one.
  it("names a design document outside docs/ rather than grading it", () => {
    expect(
      classifySections({
        changedPaths: ["DESIGN.md"],
        declaredSections: [{ type: "project_documents" }],
        hasTestRunner: false,
      }),
    ).toEqual({
      present: [],
      notSubmitted: ["project_documents"],
      unexpected: [],
      unclassified: ["DESIGN.md"],
    });
  });

  it("reports a design document beside code as two sections", () => {
    expect(
      classifySections({
        changedPaths: ["docs/DESIGN.md", "src/from-scratch.js"],
        declaredSections: [{ type: "project_documents" }, { type: "coding_algorithm" }],
        hasTestRunner: true,
      }).present,
    ).toEqual(["project_documents", "coding_algorithm"]);
  });

  // On an assignment that never declared the section, files under docs/ stay unclassified, as
  // they always were, instead of being reported as a section the assignment does not have.
  it("leaves docs/ unclassified on an assignment that does not declare the section", () => {
    expect(
      classifySections({
        changedPaths: ["src/from-scratch.js", "docs/NOTES.md"],
        declaredSections: [{ type: "coding_algorithm" }],
        hasTestRunner: true,
      }),
    ).toEqual({
      present: ["coding_algorithm"],
      notSubmitted: [],
      unexpected: [],
      unclassified: ["docs/NOTES.md"],
    });
  });

  it("keeps a short response file under docs/ in its own section", () => {
    expect(
      classifySections({
        changedPaths: ["docs/short-response.md", "docs/DESIGN.md"],
        declaredSections: [{ type: "short_response" }, { type: "project_documents" }],
        hasTestRunner: false,
      }).present,
    ).toEqual(["short_response", "project_documents"]);
    expect(belongsToSection("docs/DESIGN.md", "short_response")).toBe(false);
    expect(belongsToSection("docs/short-response.md", "project_documents")).toBe(false);
  });

  it.each([
    "docs/DESIGN.md",
    "docs/notes.txt",
    "docs/design.markdown",
    "docs/diagrams/flow.mmd",
    "docs/requirements.txt",
  ])("sends %s", (path) => {
    expect(belongsToSection(path, "project_documents")).toBe(true);
  });

  it.each([
    "DESIGN.md",
    "README.md",
    "docs/README.md",
    "src/components/docs/Guide.md",
    "src/app.js",
    "tests/fixtures/expected.txt",
  ])("does not send %s", (path) => {
    expect(belongsToSection(path, "project_documents")).toBe(false);
  });
});

/**
 * Detecting a section and deciding which files to send when grading it were two separate copies
 * of the same patterns, and they drifted: SHORT_RESPONSE.MD classified as a short response while
 * the file-selection copy still demanded a hyphen and filtered it out. The section was graded
 * 0/15 for being empty with the work sitting right there.
 */
describe("what is detected is also what is sent", () => {
  it.each(["SHORT_RESPONSE.MD", "short_response.md", "src/short-response.md"])(
    "%s is both detected and sent",
    (path) => {
      expect(
        classifySections({
          changedPaths: [path],
          declaredSections: [{ type: "short_response" }],
          hasTestRunner: false,
        }).present,
      ).toEqual(["short_response"]);
      expect(belongsToSection(path, "short_response")).toBe(true);
    },
  );

  // Fellows edit these by accident. Admitting them would present a LICENSE change to a
  // resubmission's report as a change to the answers.
  it.each(["LICENSE", "README.md", "src/notes.md"])("%s is not short response content", (path) => {
    expect(belongsToSection(path, "short_response")).toBe(false);
  });

  // And never sent as frontend as well, or the same answers would be graded twice against two
  // different rubrics.
  it.each(["SHORT_RESPONSE.MD", "short_response.md", "src/short-response.md"])(
    "%s is not also frontend content",
    (path) => {
      expect(belongsToSection(path, "coding_frontend")).toBe(false);
    },
  );
});

/**
 * What may reach the model.
 *
 * The student's files come from the pull request's own diff, so a path is only here because the
 * student committed it. Some of them must never be sent, and the disclosure case is the one with
 * no way back: a committed `.env` sent to a third party is in that third party's logs
 * permanently.
 */
describe("promptExclusionReason", () => {
  it.each([
    [".env", "environment file"],
    [".env.local", "environment file"],
    ["config/.env.production", "environment file"],
    // A decision rather than a side effect of the pattern. The curriculum commits sixteen of
    // these, none is student work, and it is where a student who has not understood the
    // distinction pastes real credentials.
    ["server/.env.template", "environment file"],
    ["server/private.pem", "credential file"],
    ["node_modules/lodash/index.js", "dependency tree"],
    ["src/madlib-challenge/node_modules/prompt-sync/index.js", "dependency tree"],
    ["package-lock.json", "lockfile"],
    ["dist/bundle.js", "build output"],
    ["src/app.min.js", "build output"],
    ["coverage/lcov-report/index.html", "coverage output"],
    ["npm-debug.log", "log file"],
    [".DS_Store", "editor or system file"],
    ["__pycache__/solution.pyc", "compiled artifact"],
  ])("withholds %s as a %s", (path, reason) => {
    expect(promptExclusionReason(path)).toBe(reason);
  });

  // The list has to be narrow enough that ordinary work passes through it, and these are the
  // paths every real submission is made of. A false positive here is a section graded against a
  // prompt with the student's work missing from it.
  it.each([
    "src/from-scratch.js",
    "src/debug.js",
    "short-response.md",
    "src/components/Card.jsx",
    "server/index.js",
    "queries.sql",
    "index.html",
    "styles/main.css",
    "src/utils/environment.js",
    "src/build-tree.js",
    "src/outline.ts",
    "src/distance.js",
    "solution.py",
  ])("treats %s as ordinary student work", (path) => {
    expect(promptExclusionReason(path)).toBeNull();
  });

  // The two names that make the "never a deliverable" test earn its keep. A template in this
  // curriculum gitignores `server/` because students build the backend from scratch, and
  // `src/build-tree.js` sits one substring away from a build directory — so the filter matches
  // directories as directories rather than anywhere a word appears.
  it("sends a deliberately gitignored deliverable rather than filtering it", () => {
    expect(promptExclusionReason("server/index.js")).toBeNull();
    expect(promptExclusionReason("server/routes/events.js")).toBeNull();
  });
});

describe("partitionForPrompt", () => {
  it("keeps the work and names what it withheld", () => {
    expect(
      partitionForPrompt([
        "src/from-scratch.js",
        ".env",
        "node_modules/a/index.js",
        "short-response.md",
      ]),
    ).toEqual({
      included: ["src/from-scratch.js", "short-response.md"],
      excluded: [
        { path: ".env", reason: "environment file" },
        { path: "node_modules/a/index.js", reason: "dependency tree" },
      ],
    });
  });
});

describe("summarizeExclusions", () => {
  it("records nothing when nothing was withheld", () => {
    expect(summarizeExclusions([])).toBeNull();
  });

  // Counts and a few examples rather than the raw list: a committed dependency tree is thousands
  // of paths, and writing all of them into modelMetadata would make the column unreadable to
  // store a fact two numbers convey.
  it("summarizes by reason", () => {
    expect(
      summarizeExclusions([
        { path: ".env", reason: "environment file" },
        { path: "node_modules/a/index.js", reason: "dependency tree" },
        { path: "node_modules/b/index.js", reason: "dependency tree" },
      ]),
    ).toEqual({
      count: 3,
      byReason: { "environment file": 1, "dependency tree": 2 },
      examples: [".env", "node_modules/a/index.js", "node_modules/b/index.js"],
    });
  });
});

/**
 * Three outcomes, not two.
 *
 * An assignment with no suite and an assignment whose tests never ran must not look alike: the
 * first is working as intended and the second was graded without a constraint it should have had.
 */
describe("resolveTestEvidence", () => {
  const someTests = [
    { suite: "From Scratch Tests", name: "loop5to10 works", status: "passed" as const },
    { suite: "Debug Tests", name: "brokenNested works", status: "failed" as const },
  ];

  it("expects no tests for an assignment with no test runner", () => {
    expect(resolveTestEvidence(false, someTests).kind).toBe("not-expected");
  });

  it("calls a runner with no run at all a fault", () => {
    expect(resolveTestEvidence(true, []).kind).toBe("run-missing");
  });

  it("returns the whole run when the assignment has a runner and a run", () => {
    expect(resolveTestEvidence(true, someTests)).toEqual({
      kind: "results",
      results: { total: 2, passed: 1, failed: 1, skipped: 0, tests: someTests },
    });
  });
});

describe("selectGradedFiles", () => {
  const select = (
    changes: Parameters<typeof selectGradedFiles>[0]["changes"],
    gradesCreatedFiles = false,
  ) =>
    selectGradedFiles({
      changes,
      gradedPaths: ["src/from-scratch.js", "src/modify.js", "docs/DESIGN.md"],
      gradesCreatedFiles,
    });

  it("grades a checked file the pull request modified and no other modified file", () => {
    const selection = select([
      { path: "src/from-scratch.js", kind: "modified" },
      { path: "tests/from-scratch.test.js", kind: "modified" },
    ]);
    expect(selection.graded).toEqual(["src/from-scratch.js"]);
    expect(selection.notGraded).toEqual(["tests/from-scratch.test.js"]);
  });

  it("grades a renamed file under the path it had in the template", () => {
    const selection = select(
      [{ path: "src/changed.js", kind: "renamed", previousPath: "src/modify.js" }],
      false,
    );
    expect(selection.graded).toEqual(["src/changed.js"]);
  });

  it("does not count a renamed file as one the fellow created", () => {
    const selection = select(
      [{ path: "src/helpers.js", kind: "renamed", previousPath: "src/playground.js" }],
      true,
    );
    expect(selection.graded).toEqual([]);
    expect(selection.notGraded).toEqual(["src/helpers.js"]);
  });

  it("grades an added file only when the assignment grades created files", () => {
    const changes = [{ path: "src/extra.js", kind: "added" as const }];
    expect(select(changes, false).graded).toEqual([]);
    expect(select(changes, true).graded).toEqual(["src/extra.js"]);
  });

  it("grades an added file whose own path is checked", () => {
    expect(select([{ path: "docs/DESIGN.md", kind: "added" }]).graded).toEqual(["docs/DESIGN.md"]);
  });

  it("lists checked files before created ones", () => {
    const selection = select(
      [
        { path: "a-new-file.js", kind: "added" },
        { path: "src/modify.js", kind: "modified" },
      ],
      true,
    );
    expect(selection.graded).toEqual(["src/modify.js", "a-new-file.js"]);
  });

  it("names a checked file the pull request deleted and reads nothing for it", () => {
    const selection = select([
      { path: "src/modify.js", kind: "removed" },
      { path: "notes.txt", kind: "removed" },
    ]);
    expect(selection.graded).toEqual([]);
    expect(selection.removed).toEqual(["src/modify.js"]);
    expect(selection.notGraded).toEqual(["notes.txt"]);
  });

  it("holds back an excluded file whether it is checked or created", () => {
    const selection = selectGradedFiles({
      changes: [
        { path: ".env", kind: "modified" },
        { path: "node_modules/left-pad/index.js", kind: "added" },
      ],
      gradedPaths: [".env"],
      gradesCreatedFiles: true,
    });
    expect(selection.graded).toEqual([]);
    expect(selection.excluded.map((entry) => entry.path)).toEqual([
      ".env",
      "node_modules/left-pad/index.js",
    ]);
  });
});

describe("withinTotalBytes", () => {
  it("skips a file that does not fit and still takes a smaller one after it", () => {
    const files = [
      { path: "a.js", content: "a".repeat(60) },
      { path: "b.js", content: "b".repeat(60) },
      { path: "c.js", content: "c".repeat(30) },
    ];
    const { kept, omitted } = withinTotalBytes(files, 100);
    expect(kept.map((file) => file.path)).toEqual(["a.js", "c.js"]);
    expect(omitted).toEqual(["b.js"]);
  });

  it("measures bytes, so a character of several bytes counts as several", () => {
    expect(withinTotalBytes([{ path: "a.md", content: "é".repeat(60) }], 100).omitted).toEqual([
      "a.md",
    ]);
  });
});

describe("docs/ files on an assignment with no Project Documents section", () => {
  it.each(["coding_algorithm", "coding_frontend", "coding_sql"] as const)(
    "sends docs/DESIGN.md to %s when asked to",
    (sectionType) => {
      expect(belongsToSection("docs/DESIGN.md", sectionType, true)).toBe(true);
      expect(belongsToSection("docs/DESIGN.md", sectionType)).toBe(false);
    },
  );

  it("still keeps a README and the short response file out of a coding section", () => {
    expect(belongsToSection("docs/README.md", "coding_algorithm", true)).toBe(false);
    expect(belongsToSection("docs/short-response.md", "coding_algorithm", true)).toBe(false);
  });

  it("does not send docs/ files to a short response section", () => {
    expect(belongsToSection("docs/DESIGN.md", "short_response", true)).toBe(false);
  });
});
