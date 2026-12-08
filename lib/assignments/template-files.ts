import "server-only";

import { installationIdForOwner } from "../github/app-client";
import { readRepoSnapshot } from "../github/files";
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
