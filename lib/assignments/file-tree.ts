/**
 * A flat list of file paths as nested folders, which is how the assignment form draws a
 * template's files for an instructor to check.
 *
 * Pure, and shared by nothing on the server: the list arrives sorted from `readTemplateFiles`,
 * and this only groups it.
 */
export type FileTreeFile = { name: string; path: string };

export type FileTreeFolder = {
  /** The folder's own name, empty for the root. */
  name: string;
  /** The folder's path from the root, empty for the root. */
  path: string;
  folders: FileTreeFolder[];
  files: FileTreeFile[];
};

/** The paths grouped into folders, folders and files each in name order. */
export function fileTree(paths: readonly string[]): FileTreeFolder {
  const root: FileTreeFolder = { name: "", path: "", folders: [], files: [] };

  for (const path of [...paths].sort((a, b) => a.localeCompare(b))) {
    const segments = path.split("/");
    const name = segments.pop()!;
    let folder = root;
    for (const segment of segments) {
      let child = folder.folders.find((candidate) => candidate.name === segment);
      if (!child) {
        child = {
          name: segment,
          path: folder.path === "" ? segment : `${folder.path}/${segment}`,
          folders: [],
          files: [],
        };
        folder.folders.push(child);
      }
      folder = child;
    }
    folder.files.push({ name, path });
  }

  return root;
}

/** Every file path inside a folder, at any depth. */
export function filesUnder(folder: FileTreeFolder): string[] {
  return [
    ...folder.folders.flatMap((child) => filesUnder(child)),
    ...folder.files.map((file) => file.path),
  ];
}
