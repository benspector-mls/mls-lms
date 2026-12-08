import { fileTree, filesUnder } from "@/lib/assignments/file-tree";

/**
 * Grouping a template's flat file list into the folders the assignment form draws. Checking a
 * folder checks `filesUnder` it, so a file missing from that list would be silently left
 * ungraded.
 */
describe("fileTree", () => {
  const tree = fileTree([
    "src/utils/math.js",
    "README.md",
    "src/index.js",
    "docs/DESIGN.md",
    "src/utils/text.js",
  ]);

  it("puts root files at the root and folders in name order", () => {
    expect(tree.files.map((file) => file.path)).toEqual(["README.md"]);
    expect(tree.folders.map((folder) => folder.path)).toEqual(["docs", "src"]);
  });

  it("nests a folder inside its parent, with its path from the root", () => {
    const src = tree.folders.find((folder) => folder.name === "src")!;
    expect(src.files.map((file) => file.name)).toEqual(["index.js"]);
    expect(src.folders.map((folder) => [folder.name, folder.path])).toEqual([
      ["utils", "src/utils"],
    ]);
  });

  it("lists every file under a folder at any depth", () => {
    const src = tree.folders.find((folder) => folder.name === "src")!;
    expect(filesUnder(src).sort()).toEqual([
      "src/index.js",
      "src/utils/math.js",
      "src/utils/text.js",
    ]);
    expect(filesUnder(tree)).toHaveLength(5);
  });

  it("is an empty root for no files", () => {
    expect(fileTree([])).toEqual({ name: "", path: "", folders: [], files: [] });
  });
});
