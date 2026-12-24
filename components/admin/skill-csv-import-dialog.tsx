"use client";

import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Upload } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useServerMutation } from "@/hooks/use-server-mutation";
import {
  planSkillImport,
  readSkillsCsv,
  type SkillImportPlan,
  type SkillImportProblem,
  type SkillImportRow,
  type TaxonomyForCsv,
} from "@/lib/skills/csv";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/** What each column holds, as the instructions list them. */
const COLUMNS: { name: string; holds: string }[] = [
  {
    name: "Group",
    holds:
      "The group the skill sits in, such as Implementation. A group this taxonomy does not have yet is added.",
  },
  { name: "Name", holds: "The skill's name, such as Reading a Traceback." },
  {
    name: "Canonical id",
    holds:
      "The skill's id: lowercase letters, digits and hyphens, such as reading-a-traceback. Each id appears once in the file.",
  },
  {
    name: "Parent canonical id",
    holds:
      "Blank for a skill. For a sub-skill, the canonical id of its skill, which must be in the same group.",
  },
  {
    name: "Definition",
    holds: "What a fellow can do when they have the skill. The cell may be left blank.",
  },
];

const EXAMPLE: string[][] = [
  ["Implementation", "Python Programming", "python-programming", "", "Writes working Python."],
  [
    "Implementation",
    "Writing a Guard Clause",
    "writing-a-guard-clause",
    "python-programming",
    "Returns early when input is invalid.",
  ],
  [
    "Technical Reasoning",
    "Reading a Traceback",
    "reading-a-traceback",
    "",
    "Finds the failing line from an error.",
  ],
];

/**
 * Importing a CSV of skills into one taxonomy: the instructions for the file, then a preview of
 * what the import will change, then the import.
 *
 * **The file is read in the browser**, as the GCF import's is, and only its rows are sent. The
 * preview comes from `planSkillImport` run on the taxonomy already on screen, and the procedure
 * runs the same function again on the taxonomy it reads, so the preview shows what the server
 * will do unless somebody edits the taxonomy in between. In that case the server's own check
 * decides.
 *
 * A row whose canonical id is already in the taxonomy changes that skill, which can move scores
 * that fellows have already been given. So the preview lists every skill a row changes, and
 * every move, before the Import button is pressed.
 */
export function SkillCsvImportDialog({
  taxonomy,
  open,
  onOpenChange,
}: {
  taxonomy: TaxonomyForCsv & { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import skills into {taxonomy.name}</DialogTitle>
          <DialogDescription>
            Each row of the file is one skill or sub-skill. The file is read in your browser.
          </DialogDescription>
        </DialogHeader>
        {/* A component of its own so that the chosen file is forgotten each time the dialog closes. */}
        <ImportForm taxonomy={taxonomy} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function ImportForm({
  taxonomy,
  onDone,
}: {
  taxonomy: TaxonomyForCsv & { id: string };
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const [fileName, setFileName] = React.useState<string | null>(null);
  const [rows, setRows] = React.useState<SkillImportRow[]>([]);
  const [readProblems, setReadProblems] = React.useState<SkillImportProblem[]>([]);

  const commit = useMutation(
    trpc.skills.importCsv.mutationOptions(
      settled({
        onSuccess: (result) => {
          const parts = [
            result.groupsAdded > 0 &&
              `${result.groupsAdded === 1 ? "1 group" : `${result.groupsAdded} groups`} added`,
            result.added > 0 &&
              `${result.added === 1 ? "1 skill" : `${result.added} skills`} added`,
            result.changed > 0 &&
              `${result.changed === 1 ? "1 skill" : `${result.changed} skills`} changed`,
          ].filter(Boolean);
          toast.success(parts.length > 0 ? `${parts.join(", ")}.` : "Nothing needed changing.");
          onDone();
        },
      }),
    ),
  );

  async function readFile(file: File) {
    const reading = readSkillsCsv(await file.text());
    setFileName(file.name);
    setRows(reading.rows);
    setReadProblems(reading.problems);
  }

  const { problems, plan } = React.useMemo(
    () =>
      fileName === null
        ? { problems: [], plan: null }
        : readProblems.length > 0
          ? { problems: readProblems, plan: null }
          : planSkillImport(taxonomy, rows),
    [fileName, readProblems, rows, taxonomy],
  );

  const writes =
    plan === null ? 0 : plan.newGroups.length + plan.added.length + plan.changed.length;

  return (
    // `min-w-0` because the dialog lays out its content in a grid, and without it the example
    // table's widest row sets the column's width and pushes everything past the dialog's edge.
    <div className="flex min-w-0 flex-col gap-4">
      <Instructions />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="skills-csv-file">CSV file</Label>
        <input
          id="skills-csv-file"
          type="file"
          accept=".csv,text/csv"
          className="text-sm file:mr-3 file:rounded-md file:border file:border-border file:bg-muted file:px-3 file:py-1.5 file:text-sm file:font-medium"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void readFile(file);
            // Cleared so that choosing the same file again, once it is fixed, reads it again.
            event.target.value = "";
          }}
        />
        {fileName !== null && (
          <p className="text-xs text-muted-foreground">
            {fileName}: {rows.length === 1 ? "1 row" : `${rows.length} rows`}
          </p>
        )}
      </div>

      {problems.length > 0 && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>
            {problems.length === 1 ? "1 problem" : `${problems.length} problems`} to fix before
            importing
          </AlertTitle>
          <AlertDescription>
            <ul className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
              {problems.map((entry, index) => (
                <li key={`${entry.row}-${index}`}>
                  Row {entry.row}: {entry.reason}
                </li>
              ))}
            </ul>
            Nothing is imported until every row can be.
          </AlertDescription>
        </Alert>
      )}

      {plan !== null && <Preview plan={plan} />}

      {commit.error && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>The import was refused</AlertTitle>
          <AlertDescription>{commit.error.message}</AlertDescription>
        </Alert>
      )}

      <DialogFooter>
        <DialogClose render={<Button variant="outline">Cancel</Button>} />
        <Button
          type="button"
          disabled={plan === null || writes === 0 || commit.isPending}
          onClick={() => commit.mutate({ taxonomyId: taxonomy.id, rows })}
        >
          {commit.isPending ? (
            <Loader2 data-icon="inline-start" className="animate-spin" />
          ) : (
            <Upload data-icon="inline-start" />
          )}
          Import
        </Button>
      </DialogFooter>
    </div>
  );
}

function Instructions() {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-4 text-sm">
      <p>
        The first row names the columns, in any order. Download CSV gives this taxonomy&apos;s
        skills in this shape, so the simplest way to change many skills at once is to download the
        file, edit it in a spreadsheet, and import it here.
      </p>

      <dl className="grid gap-x-4 gap-y-1.5 sm:grid-cols-[auto_1fr]">
        {COLUMNS.map((column) => (
          <React.Fragment key={column.name}>
            <dt className="font-mono text-xs font-medium sm:pt-0.5">{column.name}</dt>
            <dd className="text-muted-foreground">{column.holds}</dd>
          </React.Fragment>
        ))}
      </dl>

      <div className="flex flex-col gap-1">
        <p className="text-xs font-medium">Example</p>
        <div className="overflow-x-auto rounded-md border border-border bg-background">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border text-left">
                {COLUMNS.map((column) => (
                  <th key={column.name} className="px-2 py-1 align-bottom font-medium">
                    {column.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {EXAMPLE.map((row) => (
                <tr key={row[2]} className="border-b border-border last:border-b-0">
                  {row.map((cell, index) => (
                    // Canonical ids stay on one line, since a hyphenated id broken across two lines
                    // reads as two ids.
                    <td
                      key={index}
                      className={cn(
                        "px-2 py-1 align-top",
                        (index === 2 || index === 3) && "font-mono whitespace-nowrap",
                      )}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>A row with a new canonical id adds a skill at the end of its group or parent.</li>
        <li>
          A row with a canonical id already in this taxonomy changes that skill to match the row,
          including moving it to another group or parent.
        </li>
        <li>Skills that are not in the file stay as they are. Importing never deletes a skill.</li>
      </ul>
    </section>
  );
}

/** What the import will do, read before the Import button is pressed. */
function Preview({ plan }: { plan: SkillImportPlan }) {
  const summary = [
    plan.newGroups.length > 0 &&
      `adds ${plan.newGroups.length === 1 ? "1 group" : `${plan.newGroups.length} groups`} (${plan.newGroups.join(", ")})`,
    plan.added.length > 0 &&
      `adds ${plan.added.length === 1 ? "1 skill" : `${plan.added.length} skills`}`,
    plan.changed.length > 0 &&
      `changes ${plan.changed.length === 1 ? "1 skill" : `${plan.changed.length} skills`}`,
  ].filter(Boolean);

  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm">
        {summary.length === 0 ? (
          "Every row already matches this taxonomy, so there is nothing to import."
        ) : (
          <>
            This import {summary.join(", ")}.
            {plan.unchanged > 0 &&
              ` ${plan.unchanged === 1 ? "1 row matches its skill" : `${plan.unchanged} rows match their skills`} already.`}
          </>
        )}
      </p>

      {plan.moveNotices.length > 0 && (
        <Alert>
          <AlertTriangle />
          <AlertTitle>Some skills move to another group or parent</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-0.5">
              {plan.moveNotices.map((notice) => (
                <li key={notice}>{notice}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {plan.changed.length > 0 && (
        <details className="rounded-lg border border-border px-3 py-2 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            Skills this import changes
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {plan.changed.map((change) => (
              <li key={change.skillId} className="text-xs">
                <span className="font-medium">{change.row.name}</span>{" "}
                <span className="font-mono text-muted-foreground">{change.row.canonicalId}</span>
                {": "}
                {change.fields.join(", ")}
              </li>
            ))}
          </ul>
        </details>
      )}

      {plan.added.length > 0 && (
        <details className="rounded-lg border border-border px-3 py-2 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            Skills this import adds
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {plan.added.map((row) => (
              <li key={row.canonicalId} className="text-xs">
                <span className="font-medium">{row.name}</span>{" "}
                <span className="font-mono text-muted-foreground">{row.canonicalId}</span>
                {" in "}
                {row.group}
                {row.parentCanonicalId !== "" && `, under ${row.parentCanonicalId}`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
