import "server-only";

import { installationIdForOwner } from "../github/app-client";
import { fetchRepoFile, readRepoSnapshot } from "../github/files";
import { promptExclusionReason } from "../grade/classify";
import { skillMaterialPaths } from "./template-paths";

/**
 * The template's files as the assignment form lists them: every file at the default branch's
 * latest commit that the model may be sent, with that commit.
 *
 * A path the prompt exclusions refuse — an environment file, a dependency folder, a lockfile,
 * build output — is left out, because checking it would grade nothing: the grader withholds such
 * a file whatever the assignment says.
 */
export type TemplateFiles = {
  /** The default branch's latest commit, which "Update to the template's latest commit" records. */
  commitSha: string;
  /** When that commit was made, as GitHub reports it, or null when it gives no date. */
  committedAt: string | null;
  paths: string[];
  /** True when GitHub cut the list short, which it does for a very large repository. */
  truncated: boolean;
};

export async function readTemplateFiles(templateRepo: string): Promise<TemplateFiles> {
  const [owner, repo] = templateRepo.split("/");
  if (!owner || !repo) throw new Error(`"${templateRepo}" is not owner/repo.`);

  const installationId = await installationIdForOwner(owner);
  if (installationId === null) {
    throw new Error(
      `The GitHub App is not installed on ${owner}, so ${templateRepo} cannot be read.`,
    );
  }

  const snapshot = await readRepoSnapshot(installationId, { owner, repo, before: null });
  return {
    commitSha: snapshot.commitSha,
    committedAt: snapshot.commits[0]?.date || null,
    paths: snapshot.files
      .map((file) => file.path)
      .filter((path) => promptExclusionReason(path) === null)
      .sort((a, b) => a.localeCompare(b)),
    truncated: snapshot.truncated,
  };
}

/** The most documents read for one suggestion; a template with more is trimmed to the first. */
const MAX_DOCUMENTS = 12;

/** The text of each path at one commit, in the order given. A file GitHub will not return is named in `unread`. */
async function fetchPaths(
  templateRepo: string,
  commitSha: string,
  paths: string[],
): Promise<{ files: { path: string; content: string }[]; unread: string[] }> {
  const [owner, repo] = templateRepo.split("/") as [string, string];
  const installationId = await installationIdForOwner(owner);
  if (installationId === null) throw new Error(`${templateRepo} cannot be read.`);

  const contents = await Promise.all(
    paths.map((path) => fetchRepoFile(installationId, { owner, repo, ref: commitSha, path })),
  );
  const files: { path: string; content: string }[] = [];
  const unread: string[] = [];
  paths.forEach((path, index) => {
    const content = contents[index];
    if (content === null || content === undefined) unread.push(path);
    else files.push({ path, content });
  });
  return { files, unread };
}

/** The most test files and the most starter files read for one suggestion. */
const MAX_TEST_FILES = 12;
const MAX_SOURCE_FILES = 20;

/**
 * What "Suggest structure" and "Suggest skills" read from a template, in the order it matters
 * to the question "what does each section ask a fellow to do":
 *
 * 1. `documents`: the instructions file and the other Markdown files, which say what each
 *    question asks for.
 * 2. `tests`: the code files in the test folders, which show what is checked.
 * 3. `sources`: the code files under `src/`, the starter code. For a question that asks a fellow
 *    to change or repair code, this is the code being changed.
 *
 * One listing of the template and one request per file, all at the default branch's latest
 * commit. The answer key is not read: it lives in another repository, and a solution shows one
 * way of answering, where the question says what every answer must do.
 */
export async function readTemplateForSkills(
  templateRepo: string,
  instructionsPath: string | null,
): Promise<{
  documents: { path: string; content: string }[];
  tests: { path: string; content: string }[];
  sources: { path: string; content: string }[];
  unread: string[];
  /** Every path the template holds that the model may be sent, for choosing Files graded from. */
  paths: string[];
}> {
  const template = await readTemplateFiles(templateRepo);
  const wanted = skillMaterialPaths(template.paths, instructionsPath);
  const taken = {
    documents: wanted.documents.slice(0, MAX_DOCUMENTS),
    tests: wanted.tests.slice(0, MAX_TEST_FILES),
    sources: wanted.sources.slice(0, MAX_SOURCE_FILES),
  };
  const [documents, tests, sources] = await Promise.all([
    fetchPaths(templateRepo, template.commitSha, taken.documents),
    fetchPaths(templateRepo, template.commitSha, taken.tests),
    fetchPaths(templateRepo, template.commitSha, taken.sources),
  ]);
  return {
    paths: template.paths,
    documents: documents.files,
    tests: tests.files,
    sources: sources.files,
    unread: [
      ...documents.unread,
      ...tests.unread,
      ...sources.unread,
      ...wanted.documents.slice(MAX_DOCUMENTS),
      ...wanted.tests.slice(MAX_TEST_FILES),
      ...wanted.sources.slice(MAX_SOURCE_FILES),
    ],
  };
}
