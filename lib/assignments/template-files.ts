import "server-only";

import { installationIdForOwner } from "../github/app-client";
import { fetchRepoFile, readRepoSnapshot } from "../github/files";
import { promptExclusionReason } from "../grade/classify";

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

const MARKDOWN_FILE = /\.(md|markdown)$/i;
const TEST_FOLDER = /(^|\/)(tests?|__tests__)\//;

/**
 * The documents "Suggest sections" reads: the instructions file first, when one is chosen and
 * the template holds it, then every other Markdown file outside the test folders, each with
 * its text at the default branch's latest commit. A file GitHub will not return, or one over
 * the fetch size limit, is named in `unread`.
 */
export async function readTemplateDocuments(
  templateRepo: string,
  instructionsPath: string | null,
): Promise<{ documents: { path: string; content: string }[]; unread: string[] }> {
  const template = await readTemplateFiles(templateRepo);
  const [owner, repo] = templateRepo.split("/") as [string, string];
  const installationId = await installationIdForOwner(owner);
  if (installationId === null) throw new Error(`${templateRepo} cannot be read.`);

  const others = template.paths.filter(
    (path) => MARKDOWN_FILE.test(path) && !TEST_FOLDER.test(path) && path !== instructionsPath,
  );
  const first =
    instructionsPath !== null && template.paths.includes(instructionsPath)
      ? [instructionsPath]
      : [];
  const wanted = [...first, ...others];
  const read = wanted.slice(0, MAX_DOCUMENTS);

  const contents = await Promise.all(
    read.map((path) =>
      fetchRepoFile(installationId, { owner, repo, ref: template.commitSha, path }),
    ),
  );
  const documents: { path: string; content: string }[] = [];
  const unread = wanted.slice(MAX_DOCUMENTS);
  read.forEach((path, index) => {
    const content = contents[index];
    if (content === null || content === undefined) unread.push(path);
    else documents.push({ path, content });
  });
  return { documents, unread };
}
