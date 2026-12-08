"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import * as React from "react";

import { SearchablePicker } from "@/components/instructor/section-editor";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { fileTree, filesUnder, type FileTreeFolder } from "@/lib/assignments/file-tree";
import { formatDateTime, shortSha } from "@/lib/status";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Which of a repository assignment's files the model reads: the instructions file, and the
 * template files whose changes are graded.
 *
 * Both are chosen from the template's own file list, read once from GitHub when the form names a
 * template, so nothing here is typed as a path. The list leaves out files the grader never sends
 * to the model, such as environment files and dependency folders, because checking one would
 * grade nothing.
 */

export type TemplateFileChoices = {
  /** The template file read as the instructions; empty for none. */
  instructionsPath: string;
  /** The template commit the instructions are read at, or null until the first save records it. */
  instructionsCommitSha: string | null;
  gradedPaths: string[];
  gradesCreatedFiles: boolean;
};

const NO_INSTRUCTIONS = "";

export function TemplateFilesEditor({
  courseId,
  templateRepo,
  value,
  storedInstructions,
  findings,
  onChange,
}: {
  courseId: string;
  templateRepo: string;
  value: TemplateFileChoices;
  /**
   * The template and instructions path the saved assignment holds, or null for a new assignment.
   * A commit is described as recorded only while the form still names both.
   */
  storedInstructions: { templateRepo: string; instructionsPath: string } | null;
  findings: { path: string; message: string; severity: "error" | "warning" }[];
  onChange: (next: TemplateFileChoices) => void;
}) {
  const trpc = useTRPC();
  const repo = templateRepo.trim();
  const files = useQuery(
    trpc.assignments.templateFiles.queryOptions(
      { courseId, templateRepo: repo },
      { enabled: repo !== "", staleTime: 5 * 60_000, retry: false },
    ),
  );

  const paths = React.useMemo(() => files.data?.paths ?? [], [files.data]);
  const tree = React.useMemo(() => fileTree(paths), [paths]);
  const checked = React.useMemo(() => new Set(value.gradedPaths), [value.gradedPaths]);
  /** Checked paths the template no longer holds, kept so earlier repositories are still graded. */
  const gone = React.useMemo(() => {
    if (!files.data) return [];
    const present = new Set(paths);
    return value.gradedPaths.filter((path) => !present.has(path));
  }, [files.data, paths, value.gradedPaths]);

  const setChecked = (targets: string[], on: boolean) => {
    const next = new Set(value.gradedPaths);
    for (const path of targets) {
      if (on) next.add(path);
      else next.delete(path);
    }
    onChange({ ...value, gradedPaths: [...next].sort((a, b) => a.localeCompare(b)) });
  };

  const own = (path: string) => findings.filter((finding) => finding.path === path);

  if (repo === "") {
    return (
      <p className="text-xs text-muted-foreground">
        Name the template repository above to choose its instructions file and the files graded.
      </p>
    );
  }

  const recorded =
    storedInstructions !== null &&
    storedInstructions.templateRepo === repo &&
    storedInstructions.instructionsPath === value.instructionsPath
      ? value.instructionsCommitSha
      : null;
  const latest = files.data?.commitSha ?? null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label>Instructions file</Label>
        <SearchablePicker
          value={value.instructionsPath}
          groups={[
            {
              value: "",
              items: [
                { id: NO_INSTRUCTIONS, name: "None" },
                ...paths.map((path) => ({ id: path, name: path })),
                // The chosen path stays in the list while the template's files are loading and
                // when the template does not hold it, so the trigger always names what is saved.
                ...(value.instructionsPath !== NO_INSTRUCTIONS &&
                !paths.includes(value.instructionsPath)
                  ? [{ id: value.instructionsPath, name: value.instructionsPath }]
                  : []),
              ],
            },
          ]}
          ariaLabel="Instructions file"
          searchLabel="Search the template's files"
          emptyText="No file matches."
          placeholder="None"
          onChange={(path) => onChange({ ...value, instructionsPath: path ?? NO_INSTRUCTIONS })}
        />
        <p className="text-xs text-muted-foreground">
          The model reads this file from the template as the assignment&apos;s instructions. Every
          fellow is graded against the same commit of it, whatever the template gains later.
        </p>
        {value.instructionsPath !== NO_INSTRUCTIONS && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {recorded !== null ? (
              <span>Read at commit {shortSha(recorded)}.</span>
            ) : (
              <span>Saving records the template&apos;s latest commit.</span>
            )}
            {recorded !== null && latest !== null && latest !== recorded && (
              <>
                <span>
                  The template&apos;s latest commit is {shortSha(latest)}
                  {files.data?.committedAt
                    ? `, made ${formatDateTime(new Date(files.data.committedAt))}`
                    : ""}
                  .
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onChange({ ...value, instructionsCommitSha: latest })}
                >
                  Update to the template&apos;s latest commit
                </Button>
              </>
            )}
          </div>
        )}
        {files.data &&
          value.instructionsPath !== NO_INSTRUCTIONS &&
          !paths.includes(value.instructionsPath) && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              The template has no file at {value.instructionsPath}, so the model would be given no
              instructions. Choose another file, or None.
            </p>
          )}
        {own("instructionsPath").map((finding, index) => (
          <p key={index} className="text-xs text-destructive">
            {finding.message}
          </p>
        ))}
      </div>

      <div className="flex flex-col gap-2">
        <Label>Files graded</Label>
        <p className="text-xs text-muted-foreground">
          A checked file is graded when the fellow changes it. Checking a folder checks the files in
          it now; a file added to the template later is checked here by hand.
        </p>

        {files.isPending && <p className="text-xs text-muted-foreground">Reading the template…</p>}
        {files.error && <p className="text-xs text-destructive">{files.error.message}</p>}
        {files.data?.truncated && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            This template is large enough that GitHub did not list every file, so some files are
            missing below.
          </p>
        )}

        {files.data && paths.length > 0 && (
          <div className="max-h-96 overflow-y-auto rounded-lg border border-border bg-card py-1">
            <FolderRows folder={tree} depth={0} checked={checked} onCheck={setChecked} />
          </div>
        )}
        {files.data && paths.length === 0 && (
          <p className="text-xs text-muted-foreground">The template holds no file to grade.</p>
        )}

        {gone.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-medium">No longer in the template</p>
            <p className="text-xs text-muted-foreground">
              These stay checked so that a fellow whose repository was made from the earlier
              template is still graded on them. Uncheck one once no fellow works from it.
            </p>
            {gone.map((path) => (
              <label key={path} className="flex items-center gap-2 text-sm">
                <Checkbox checked onCheckedChange={() => setChecked([path], false)} />
                <span className="font-mono text-xs">{path}</span>
              </label>
            ))}
          </div>
        )}

        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={value.gradesCreatedFiles}
            onCheckedChange={(on) => onChange({ ...value, gradesCreatedFiles: on === true })}
          />
          <span className="flex flex-col">
            <span className="font-medium">Files created by the student</span>
            <span className="text-xs text-muted-foreground">
              Checked, every file the fellow adds is graded. Unchecked, no added file is read.
            </span>
          </span>
        </label>
        {own("gradedPaths").map((finding, index) => (
          <p
            key={index}
            className={
              finding.severity === "error"
                ? "text-xs text-destructive"
                : "text-xs text-amber-700 dark:text-amber-300"
            }
          >
            {finding.message}
          </p>
        ))}
      </div>
    </div>
  );
}

/** A folder's own folders, then its files, each folder opening to show what is inside it. */
function FolderRows({
  folder,
  depth,
  checked,
  onCheck,
}: {
  folder: FileTreeFolder;
  depth: number;
  checked: ReadonlySet<string>;
  onCheck: (paths: string[], on: boolean) => void;
}) {
  return (
    <>
      {folder.folders.map((child) => (
        <FolderRow
          key={child.path}
          folder={child}
          depth={depth}
          checked={checked}
          onCheck={onCheck}
        />
      ))}
      {folder.files.map((file) => (
        <label
          key={file.path}
          className="flex items-center gap-2 py-1 pr-3 text-sm"
          style={{ paddingLeft: `${depth * 1.25 + 2.25}rem` }}
        >
          <Checkbox
            checked={checked.has(file.path)}
            onCheckedChange={(on) => onCheck([file.path], on === true)}
          />
          <span className="min-w-0 truncate font-mono text-xs">{file.name}</span>
        </label>
      ))}
    </>
  );
}

function FolderRow({
  folder,
  depth,
  checked,
  onCheck,
}: {
  folder: FileTreeFolder;
  depth: number;
  checked: ReadonlySet<string>;
  onCheck: (paths: string[], on: boolean) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const inside = React.useMemo(() => filesUnder(folder), [folder]);
  const count = inside.filter((path) => checked.has(path)).length;
  const all = count === inside.length;

  return (
    <>
      <div
        className="flex items-center gap-2 py-1 pr-3 text-sm"
        style={{ paddingLeft: `${depth * 1.25 + 0.5}rem` }}
      >
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={`${open ? "Close" : "Open"} the folder ${folder.path}`}
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted"
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        <Checkbox
          checked={all}
          indeterminate={count > 0 && !all}
          onCheckedChange={(on) => onCheck(inside, on === true)}
          aria-label={`Every file in ${folder.path}`}
        />
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="min-w-0 truncate text-left font-mono text-xs"
        >
          {folder.name}/
        </button>
        <span
          className={cn("shrink-0 text-xs text-muted-foreground", count > 0 && "text-foreground")}
        >
          {count} of {inside.length}
        </span>
      </div>
      {open && <FolderRows folder={folder} depth={depth + 1} checked={checked} onCheck={onCheck} />}
    </>
  );
}
