"use client";

import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Pencil, Plus, Trash2, Upload } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { SkillCsvImportDialog } from "@/components/admin/skill-csv-import-dialog";
import { CodeSpans } from "@/components/code-spans";
import { CsvDownload } from "@/components/csv-download";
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useServerMutation } from "@/hooks/use-server-mutation";
import { skillsCsv } from "@/lib/skills/csv";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";
import type { RouterOutputs } from "@/trpc/types";

type Taxonomies = RouterOutputs["skills"]["all"];
type Taxonomy = Taxonomies[number];
type Group = Taxonomy["groups"][number];
type SubSkill = Group["skills"][number]["subSkills"][number];

/**
 * Writing the skills taxonomies: one tab per discipline, and under it the groups with their
 * skills, and each skill's sub-skills beneath it.
 *
 * **Editing this changes no grade.** A section of an assignment names its skills by id, and the
 * Skills tabs read a fellow's figures from approved rounds at request time, so renaming a skill
 * renames it on every tab at once and nothing else moves. Moving a skill to another parent or
 * group moves the figures it adds to, for the same reason, and the dialog says which. The two
 * things that could lose data are refused by the procedures and not offered here: a skill that an
 * assignment's section names cannot be deleted until the section is re-tagged, and a group is
 * deleted only once it is empty.
 *
 * **The canonical id is the skill's name in the taxonomy document**, `reading-a-traceback` for
 * Reading a Traceback. It is unique within a taxonomy, and the form fills it in from the name
 * until it is typed over.
 */
export function SkillTaxonomyAdmin({ taxonomies }: { taxonomies: Taxonomies }) {
  if (taxonomies.length === 0) {
    return (
      <p className="rounded-lg border border-border px-4 py-8 text-center text-sm text-muted-foreground">
        No taxonomy has been seeded.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-lg border border-border bg-muted/30 p-4">
        <p className="text-sm">
          One taxonomy per fellowship. Every section of an assignment is tagged with skills from its
          program&apos;s taxonomy, and the Skills tabs add up the tagged sections. Renaming a skill
          changes no grade. A skill that an assignment names cannot be deleted until the assignment
          is re-tagged.
        </p>
      </div>

      <Tabs defaultValue={taxonomies[0]!.id}>
        <TabsList>
          {taxonomies.map((taxonomy) => (
            <TabsTrigger key={taxonomy.id} value={taxonomy.id}>
              {taxonomy.name}
            </TabsTrigger>
          ))}
        </TabsList>
        {taxonomies.map((taxonomy) => (
          <TabsContent key={taxonomy.id} value={taxonomy.id}>
            <TaxonomyPanel taxonomy={taxonomy} />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

function TaxonomyPanel({ taxonomy }: { taxonomy: Taxonomy }) {
  const [adding, setAdding] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const held = taxonomy.groups.reduce((sum, group) => sum + group.skills.length, 0);

  return (
    <div className="flex flex-col gap-3 pt-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {taxonomy.groups.length === 1 ? "1 group" : `${taxonomy.groups.length} groups`} ·{" "}
          {held === 1 ? "1 skill" : `${held} skills`}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <CsvDownload
            csv={() => skillsCsv(taxonomy)}
            filename={`${slugOf(taxonomy.name)}-skills`}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setImporting(true)}
            data-icon="inline-start"
          >
            <Upload aria-hidden />
            Import CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAdding(true)}
            data-icon="inline-start"
          >
            <Plus aria-hidden />
            Add a group
          </Button>
        </div>
      </div>

      {taxonomy.groups.length > 0 && (
        <ul className="flex flex-col gap-3">
          {taxonomy.groups.map((group) => (
            <GroupCard key={group.id} group={group} groups={taxonomy.groups} />
          ))}
        </ul>
      )}

      <AddGroupDialog taxonomyId={taxonomy.id} open={adding} onOpenChange={setAdding} />
      <SkillCsvImportDialog taxonomy={taxonomy} open={importing} onOpenChange={setImporting} />
    </div>
  );
}

/**
 * One group: its name with the controls that act on it, and its skills beneath. Skills and
 * sub-skills are added from the group's own line, through one dialog that asks which skill, if
 * any, a new one sits under.
 */
function GroupCard({ group, groups }: { group: Group; groups: Group[] }) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const [open, setOpen] = React.useState(true);
  const [renaming, setRenaming] = React.useState(false);
  const [adding, setAdding] = React.useState(false);

  const remove = useMutation(
    trpc.skills.removeGroup.mutationOptions(
      settled({ onSuccess: () => toast.success(`Removed ${group.name}.`) }),
    ),
  );

  const held = group.skills.length;
  const showSkills = open && held > 0;

  return (
    <li className="flex flex-col overflow-clip rounded-lg border border-border">
      {/*
        Stuck under the shell's header while the group is being read, with the current skill's
        heading stuck beneath it, so an admin far down Python Programming's sub-skills still sees
        "Implementation" and "Python Programming". One line of a fixed height, because the
        skill heading's offset is that height. The background is opaque so rows passing behind
        are covered. `--outline-chrome` is the height of everything the shell sticks above a page.
        The line itself is square and the card clips it to the card's rounded corners, so once it
        is stuck mid-card it has no rounded corners for the page behind to show through.
        `overflow-clip` rather than `overflow-hidden`, because hidden makes the card a scrolling
        box of its own and the line would stick inside the card rather than to the screen.
      */}
      <div
        className={cn(
          "sticky top-(--outline-chrome) z-2 flex h-12 items-center gap-2 bg-muted px-4",
          showSkills && "border-b border-border",
        )}
      >
        {renaming ? (
          <RenameGroupForm group={group} onDone={() => setRenaming(false)} />
        ) : (
          <>
            <button
              type="button"
              onClick={() => setOpen((current) => !current)}
              aria-expanded={open}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              {open ? (
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="truncate text-sm font-medium">{group.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {held === 1 ? "1 skill" : `${held} skills`}
              </span>
            </button>

            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setAdding(true)}
              data-icon="inline-start"
            >
              <Plus aria-hidden />
              Add a skill
            </Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => setRenaming(true)}>
              Rename
            </Button>

            {/*
              Only offered on an empty group. The procedure refuses a full one and names the count,
              but a control that is there and always fails teaches an admin to distrust the screen.
            */}
            {held === 0 && (
              <DeleteButton
                name={group.name}
                pending={remove.isPending}
                onConfirm={() => remove.mutate({ groupId: group.id })}
              />
            )}
          </>
        )}
      </div>

      {showSkills && (
        <div className="p-4">
          <ul className="flex flex-col gap-3">
            {group.skills.map((skill) => (
              <SkillCard key={skill.id} group={group} groups={groups} skill={skill} />
            ))}
          </ul>
        </div>
      )}

      <SkillDialog
        open={adding}
        onOpenChange={setAdding}
        group={group}
        groups={groups}
        skill={null}
        parentSkillId={null}
        subSkillCount={0}
      />
    </li>
  );
}

/**
 * One skill: its line with the icons that change or delete it, its definition, and its
 * sub-skills beneath as cards of their own.
 */
function SkillCard({
  group,
  groups,
  skill,
}: {
  group: Group;
  groups: Group[];
  skill: Group["skills"][number];
}) {
  // Closed at first: Python Programming alone holds about forty sub-skills, and a group opened to
  // its skills should show the skills rather than one skill's whole list.
  const [open, setOpen] = React.useState(false);
  const held = skill.subSkills.length;

  return (
    <li className="flex flex-col overflow-clip rounded-md border border-blue-200 bg-blue-100 dark:border-blue-900 dark:bg-blue-950">
      {/*
        The skill's line sticks beneath its group's heading until the next skill's pushes it away.
        A sub-skill's does not: it is a few lines tall, and three stuck headings would leave little
        of the screen for the list. The definition stays in the page, since a stuck definition
        would cover the sub-skills it introduces. The line's background is opaque, so the
        sub-skills scrolling behind it are covered, and square, clipped to the card's corners as the
        group's line is.
      */}
      <SkillLine
        group={group}
        groups={groups}
        skill={skill}
        parentSkillId={null}
        subSkillCount={held}
        expand={held > 0 ? { open, onToggle: () => setOpen((current) => !current) } : undefined}
        className="sticky top-[calc(var(--outline-chrome)+3rem)] z-1 bg-blue-100 px-3 pt-2 pb-1 dark:bg-blue-950"
      />

      <div className="flex flex-col gap-3 px-3 pb-3">
        {skill.definition !== "" && <Definition text={skill.definition} />}

        {open && held > 0 && (
          <ul className="flex flex-col gap-2 pl-4">
            {skill.subSkills.map((sub) => (
              <li
                key={sub.id}
                className="flex flex-col gap-1 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-900 dark:bg-background"
              >
                <SkillLine
                  group={group}
                  groups={groups}
                  skill={sub}
                  parentSkillId={skill.id}
                  subSkillCount={0}
                />
                {sub.definition !== "" && <Definition text={sub.definition} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

/** A skill's or sub-skill's name and canonical id, with the pencil and trash icons. */
function SkillLine({
  group,
  groups,
  skill,
  parentSkillId,
  subSkillCount,
  expand,
  className,
}: {
  group: Group;
  groups: Group[];
  skill: SubSkill;
  /** The skill a sub-skill sits under; null for a skill. */
  parentSkillId: string | null;
  subSkillCount: number;
  /** On a skill that holds sub-skills: whether they are shown, and the press that shows or hides them. */
  expand?: { open: boolean; onToggle: () => void };
  className?: string;
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const [editing, setEditing] = React.useState(false);

  const remove = useMutation(
    trpc.skills.removeSkill.mutationOptions(
      settled({ onSuccess: () => toast.success(`Removed ${skill.name}.`) }),
    ),
  );

  return (
    <div className={cn("flex items-center gap-1", className)}>
      {expand && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-expanded={expand.open}
          aria-label={`${expand.open ? "Hide" : "Show"} the sub-skills of ${skill.name}`}
          className="-ml-1.5 size-7 shrink-0 text-muted-foreground"
          onClick={expand.onToggle}
        >
          {expand.open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        </Button>
      )}
      <span className="min-w-0 flex-1 truncate text-sm">
        <span className="font-medium">{skill.name}</span>
        <span className="ml-2 font-mono text-xs text-muted-foreground">{skill.canonicalId}</span>
        {expand && (
          <span className="ml-2 text-xs text-muted-foreground">
            {subSkillCount === 1 ? "1 sub-skill" : `${subSkillCount} sub-skills`}
          </span>
        )}
      </span>

      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Edit ${skill.name}`}
        className="size-7 shrink-0 text-muted-foreground"
        onClick={() => setEditing(true)}
      >
        <Pencil className="size-3.5" aria-hidden />
      </Button>
      {/* Only offered on a skill with no sub-skills, as a group's delete is on an empty group. */}
      {subSkillCount === 0 && (
        <DeleteButton
          name={skill.name}
          pending={remove.isPending}
          onConfirm={() => remove.mutate({ skillId: skill.id })}
        />
      )}

      <SkillDialog
        open={editing}
        onOpenChange={setEditing}
        group={group}
        groups={groups}
        skill={skill}
        parentSkillId={parentSkillId}
        subSkillCount={subSkillCount}
      />
    </div>
  );
}

function Definition({ text }: { text: string }) {
  return (
    <p className="text-sm text-foreground/80">
      <CodeSpans text={text} />
    </p>
  );
}

/** The trash icon on a group, skill or sub-skill, which asks before it deletes. */
function DeleteButton({
  name,
  pending,
  onConfirm,
}: {
  name: string;
  pending: boolean;
  onConfirm: () => void;
}) {
  const [open, setOpen] = React.useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Delete ${name}`}
        className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-3.5" aria-hidden />
      </Button>

      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {name}?</DialogTitle>
          <DialogDescription>Adding it back means entering it again.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline">Cancel</Button>} />
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() => {
              onConfirm();
              setOpen(false);
            }}
          >
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Renaming a group in place, in its own line, with Save and Cancel to the right of the name. */
function RenameGroupForm({ group, onDone }: { group: Group; onDone: () => void }) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const [name, setName] = React.useState(group.name);

  const rename = useMutation(
    trpc.skills.renameGroup.mutationOptions(
      settled({
        onSuccess: () => {
          toast.success("Group renamed.");
          onDone();
        },
      }),
    ),
  );

  return (
    <form
      className="flex min-w-0 flex-1 items-center gap-2"
      onKeyDown={(event) => {
        if (event.key === "Escape") onDone();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = name.trim();
        if (trimmed === "") return;
        rename.mutate({ groupId: group.id, name: trimmed });
      }}
    >
      <Input
        autoFocus
        value={name}
        aria-label="Group name"
        onChange={(event) => setName(event.target.value)}
        className="h-8 w-full min-w-0 bg-background sm:w-72"
      />
      <Button type="submit" size="sm" disabled={name.trim() === "" || rename.isPending}>
        Save
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onDone}>
        Cancel
      </Button>
    </form>
  );
}

/** Adding a group at the end of a taxonomy, in a dialog over the page. */
function AddGroupDialog({
  taxonomyId,
  open,
  onOpenChange,
}: {
  taxonomyId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a group</DialogTitle>
        </DialogHeader>
        {/* Its own component so the name starts empty each time the dialog opens. */}
        <AddGroupForm taxonomyId={taxonomyId} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function AddGroupForm({ taxonomyId, onDone }: { taxonomyId: string; onDone: () => void }) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const [name, setName] = React.useState("");

  const add = useMutation(
    trpc.skills.addGroup.mutationOptions(
      settled({
        onSuccess: () => {
          toast.success("Group added.");
          onDone();
        },
      }),
    ),
  );

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = name.trim();
        if (trimmed === "") return;
        add.mutate({ taxonomyId, name: trimmed });
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium">
        Name
        <Input
          autoFocus
          value={name}
          placeholder="Technical Reasoning"
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <DialogFooter>
        <DialogClose render={<Button variant="outline">Cancel</Button>} />
        <Button type="submit" disabled={name.trim() === "" || add.isPending}>
          Add group
        </Button>
      </DialogFooter>
    </form>
  );
}

/** `Reading a Traceback` becomes `reading-a-traceback`: the form's first guess at a canonical id. */
function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The Parent skill choice that puts a skill directly in its group. */
const NO_PARENT = "none";

/**
 * Adding a skill or a sub-skill to a group, or changing either, in a dialog over the page.
 *
 * Parent skill offers the chosen group's skills, and not their sub-skills, because a sub-skill
 * holds no sub-skills of its own. An existing skill can also be given another group, and a skill
 * that holds sub-skills keeps no parent.
 */
function SkillDialog({
  open,
  onOpenChange,
  group,
  groups,
  skill,
  parentSkillId,
  subSkillCount,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: Group;
  /** Every group of the taxonomy, which an existing skill can be moved to. */
  groups: Group[];
  /** The skill being changed; null when adding one. */
  skill: SubSkill | null;
  /** The skill a sub-skill being changed sits under; null for a skill, and when adding. */
  parentSkillId: string | null;
  subSkillCount: number;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {skill === null ? `Add a skill to ${group.name}` : `Edit ${skill.name}`}
          </DialogTitle>
        </DialogHeader>
        {/*
          A component of its own so that its fields start from the skill each time the dialog
          opens: the dialog's content leaves the page when it closes, and the form's state goes
          with it.
        */}
        <SkillForm
          group={group}
          groups={groups}
          skill={skill}
          parentSkillId={parentSkillId}
          subSkillCount={subSkillCount}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/** "Python Programming", "Python Programming and Implementation", "A, B and C". */
function listed(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function SkillForm({
  group,
  groups,
  skill,
  parentSkillId,
  subSkillCount,
  onDone,
}: {
  group: Group;
  groups: Group[];
  skill: SubSkill | null;
  parentSkillId: string | null;
  subSkillCount: number;
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const [name, setName] = React.useState(skill?.name ?? "");
  const [canonicalId, setCanonicalId] = React.useState(skill?.canonicalId ?? "");
  // Until the id is typed over, it follows the name; after that the name leaves it alone.
  const [idTyped, setIdTyped] = React.useState(skill !== null);
  const [definition, setDefinition] = React.useState(skill?.definition ?? "");
  const [groupId, setGroupId] = React.useState(group.id);
  const [parent, setParent] = React.useState(parentSkillId ?? NO_PARENT);

  const add = useMutation(
    trpc.skills.addSkill.mutationOptions(
      settled({
        onSuccess: () => {
          toast.success(parent === NO_PARENT ? "Skill added." : "Sub-skill added.");
          onDone();
        },
      }),
    ),
  );
  const save = useMutation(
    trpc.skills.saveSkill.mutationOptions(
      settled({
        onSuccess: () => {
          toast.success("Skill saved.");
          onDone();
        },
      }),
    ),
  );
  const pending = add.isPending || save.isPending;
  const complete = name.trim() !== "" && canonicalId.trim() !== "";

  const chosenGroup = groups.find((candidate) => candidate.id === groupId) ?? group;
  const groupItems: Record<string, string> = {};
  for (const candidate of groups) groupItems[candidate.id] = candidate.name;
  const parentItems: Record<string, string> = { [NO_PARENT]: "None" };
  for (const candidate of chosenGroup.skills) {
    if (candidate.id !== skill?.id) parentItems[candidate.id] = candidate.name;
  }

  /*
    What a move changes. A score counts toward the skill's parent and its group as well as the
    skill, worked out when the Skills tabs are read, so a moved skill's past scores stop counting
    toward what it leaves and start counting toward what it joins.
  */
  const towards = (inGroup: Group, parentId: string): { id: string; name: string }[] => {
    const parentSkill = inGroup.skills.find((candidate) => candidate.id === parentId);
    return parentSkill ? [parentSkill, inGroup] : [inGroup];
  };
  const before = towards(group, parentSkillId ?? NO_PARENT);
  const after = towards(chosenGroup, parent);
  const leaves = before
    .filter((entry) => !after.some((other) => other.id === entry.id))
    .map((entry) => entry.name);
  const joins = after
    .filter((entry) => !before.some((other) => other.id === entry.id))
    .map((entry) => entry.name);
  const whose = subSkillCount > 0 ? `${skill?.name} and its sub-skills` : skill?.name;
  const notice =
    skill === null || (leaves.length === 0 && joins.length === 0)
      ? null
      : leaves.length === 0
        ? `Scores already given for ${whose} will also count toward ${listed(joins)}.`
        : joins.length === 0
          ? `Scores already given for ${whose} will stop counting toward ${listed(leaves)}.`
          : `Scores already given for ${whose} will count toward ${listed(joins)} instead of ${listed(leaves)}.`;

  const groupLabelId = `skill-group-${skill?.id ?? group.id}`;
  const parentLabelId = `parent-skill-${skill?.id ?? group.id}`;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!complete) return;
        const fields = {
          name: name.trim(),
          canonicalId: canonicalId.trim(),
          definition: definition.trim(),
        };
        const parentSkill = parent === NO_PARENT ? null : parent;
        if (skill !== null) {
          save.mutate({ skillId: skill.id, ...fields, groupId, parentSkillId: parentSkill });
        } else {
          add.mutate({
            groupId: group.id,
            ...(parentSkill === null ? {} : { parentSkillId: parentSkill }),
            ...fields,
          });
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs font-medium">
          Name
          <Input
            autoFocus
            value={name}
            placeholder="Reading a Traceback"
            onChange={(event) => {
              setName(event.target.value);
              if (!idTyped) setCanonicalId(slugOf(event.target.value));
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium">
          Canonical id
          <Input
            value={canonicalId}
            placeholder="reading-a-traceback"
            className="font-mono"
            onChange={(event) => {
              setIdTyped(true);
              setCanonicalId(event.target.value);
            }}
          />
        </label>
      </div>

      <div className={cn("grid gap-3", skill !== null && "sm:grid-cols-2")}>
        {skill !== null && (
          <div className="flex flex-col gap-1 text-xs font-medium">
            <span id={groupLabelId}>Group</span>
            <Select
              value={groupId}
              onValueChange={(value) => {
                if (value === null) return;
                setGroupId(value);
                // The parent has to be in the group, so another group starts with none, and
                // returning to the skill's own group restores the parent it has now.
                if (value !== groupId) {
                  setParent(value === group.id ? (parentSkillId ?? NO_PARENT) : NO_PARENT);
                }
              }}
              items={groupItems}
            >
              <SelectTrigger className="w-full" aria-labelledby={groupLabelId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(groupItems).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="flex flex-col gap-1 text-xs font-medium">
          <span id={parentLabelId}>Parent skill</span>
          <Select
            value={parent}
            onValueChange={(value) => setParent(value ?? NO_PARENT)}
            items={parentItems}
            disabled={subSkillCount > 0}
          >
            <SelectTrigger className="w-full" aria-labelledby={parentLabelId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(parentItems).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {subSkillCount > 0 && (
        <p className="text-xs text-muted-foreground">
          {skill?.name} holds {subSkillCount === 1 ? "1 sub-skill" : `${subSkillCount} sub-skills`},
          so it cannot become a sub-skill. Moving it to another group takes them with it.
        </p>
      )}

      {notice !== null && (
        <p className="rounded-md border border-border bg-muted/50 px-3 py-2 text-xs">{notice}</p>
      )}

      <label className="flex flex-col gap-1 text-xs font-medium">
        Definition
        <Textarea
          value={definition}
          rows={3}
          placeholder="What a fellow can do when they have this skill, in one or two sentences."
          onChange={(event) => setDefinition(event.target.value)}
        />
      </label>

      <DialogFooter>
        <DialogClose render={<Button variant="outline">Cancel</Button>} />
        <Button type="submit" disabled={!complete || pending}>
          {skill !== null ? "Save" : parent === NO_PARENT ? "Add skill" : "Add sub-skill"}
        </Button>
      </DialogFooter>
    </form>
  );
}
