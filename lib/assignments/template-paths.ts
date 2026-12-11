/**
 * Which of a template's paths each suggestion reads. Pure, so it can be tested without GitHub:
 * `template-files.ts` lists the template and fetches the paths these functions choose.
 */

const MARKDOWN_FILE = /\.(md|markdown)$/i;
const TEST_FOLDER = /(^|\/)(tests?|__tests__)\//;

const CODE_FILE = /\.(py|js|mjs|cjs|ts|jsx|tsx|html|css|sql)$/i;
const SOURCE_FOLDER = /^src\//;

/** The instructions file first, when the template holds it, then every other Markdown file outside the test folders. */
export function documentPaths(paths: string[], instructionsPath: string | null): string[] {
  const others = paths.filter(
    (path) => MARKDOWN_FILE.test(path) && !TEST_FOLDER.test(path) && path !== instructionsPath,
  );
  const first =
    instructionsPath !== null && paths.includes(instructionsPath) ? [instructionsPath] : [];
  return [...first, ...others];
}

/** Which of a template's paths are its documents, its test files and its starter code. */
export function skillMaterialPaths(
  paths: string[],
  instructionsPath: string | null,
): { documents: string[]; tests: string[]; sources: string[] } {
  const code = paths.filter((path) => CODE_FILE.test(path));
  return {
    documents: documentPaths(paths, instructionsPath),
    tests: code.filter((path) => TEST_FOLDER.test(path)),
    sources: code.filter((path) => SOURCE_FOLDER.test(path) && !TEST_FOLDER.test(path)),
  };
}
