import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { inTransaction, type Tx } from "@/lib/prisma";
import {
  CANONICAL_ID_MAX,
  CANONICAL_ID_PATTERN,
  DEFINITION_MAX,
  IMPORT_ROWS_MAX,
  planSkillImport,
  SKILL_NAME_MAX,
} from "@/lib/skills/csv";

import { adminProcedure, createTRPCRouter } from "../init";

/**
 * The skills taxonomies: one per discipline, each a list of groups holding skills.
 *
 * **Admins write all three levels, and nobody else reads them here.** Instructors read a
 * taxonomy through `assignments.authoringContext`, which hands them their program's discipline's
 * groups and skills for the section editor's picker, and the Skills tabs read it through
 * `programs.skills`. A taxonomy itself is never added or removed from a screen: there is one per
 * discipline and the migration seeded both.
 *
 * **Deleting changes no grade.** A skill is named by id inside `assignments.sections`, and the
 * Skills tabs read a fellow's figures from the approved rounds at request time, so renaming a
 * skill renames it everywhere at once. A skill that any assignment's section names is refused
 * deletion, naming how many, because deleting it would silently drop those sections from the
 * tabs; the instructor re-tags the sections first. A group is deleted only when it is empty, as a
 * competency group is.
 */

const name = z.string().trim().min(1, "A name is needed.").max(200);
const definition = z.string().trim().max(2000);
const canonicalId = z
  .string()
  .trim()
  .min(1, "A canonical id is needed.")
  .max(CANONICAL_ID_MAX)
  .regex(
    CANONICAL_ID_PATTERN,
    "Lowercase letters, digits and hyphens only, like reading-a-traceback.",
  );

const skillSelect = {
  id: true,
  groupId: true,
  parentSkillId: true,
  canonicalId: true,
  name: true,
  definition: true,
} as const;

const nextPosition = (last: { position: number } | null) => (last === null ? 0 : last.position + 1);

export const skillsRouter = createTRPCRouter({
  /**
   * Every taxonomy with its groups, their skills, and each skill's sub-skills, in order: the
   * authoring screen's read.
   */
  all: adminProcedure.query(({ ctx }) =>
    ctx.db.skillTaxonomy.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        discipline: true,
        name: true,
        groups: {
          orderBy: { position: "asc" },
          select: {
            id: true,
            name: true,
            skills: {
              where: { parentSkillId: null },
              orderBy: { position: "asc" },
              select: {
                ...skillSelect,
                subSkills: { orderBy: { position: "asc" }, select: skillSelect },
              },
            },
          },
        },
      },
    }),
  ),

  /** Adds a group at the end of a taxonomy. */
  addGroup: adminProcedure
    .input(z.object({ taxonomyId: z.string().uuid(), name }))
    .mutation(async ({ ctx, input }) => {
      const taxonomy = await ctx.db.skillTaxonomy.findUnique({
        where: { id: input.taxonomyId },
        select: { id: true },
      });
      if (!taxonomy) {
        throw new TRPCError({ code: "NOT_FOUND", message: "That taxonomy does not exist." });
      }
      await refuseDuplicateGroup(ctx.db, input.taxonomyId, input.name, null);
      return ctx.db.skillGroup.create({
        data: {
          taxonomyId: input.taxonomyId,
          name: input.name,
          position: nextPosition(
            await ctx.db.skillGroup.findFirst({
              where: { taxonomyId: input.taxonomyId },
              orderBy: { position: "desc" },
              select: { position: true },
            }),
          ),
        },
        select: { id: true, name: true },
      });
    }),

  renameGroup: adminProcedure
    .input(z.object({ groupId: z.string().uuid(), name }))
    .mutation(async ({ ctx, input }) => {
      const group = await ctx.db.skillGroup.findUnique({
        where: { id: input.groupId },
        select: { id: true, taxonomyId: true },
      });
      if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "That group does not exist." });
      await refuseDuplicateGroup(ctx.db, group.taxonomyId, input.name, group.id);
      return ctx.db.skillGroup.update({
        where: { id: group.id },
        data: { name: input.name },
        select: { id: true, name: true },
      });
    }),

  /** Deletes an empty group. One with skills is refused, naming the count. */
  removeGroup: adminProcedure
    .input(z.object({ groupId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const group = await ctx.db.skillGroup.findUnique({
        where: { id: input.groupId },
        select: { id: true, name: true, _count: { select: { skills: true } } },
      });
      if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "That group does not exist." });
      if (group._count.skills > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            `${group.name} still holds ${group._count.skills === 1 ? "1 skill" : `${group._count.skills} skills`}. ` +
            `Delete or move them first.`,
        });
      }
      await ctx.db.skillGroup.delete({ where: { id: group.id } });
      return { id: group.id };
    }),

  /**
   * Adds a skill at the end of a group, or a sub-skill at the end of a skill's sub-skills when
   * `parentSkillId` names that skill. Its taxonomy is the group's.
   *
   * A sub-skill's parent has to sit directly in the same group. A sub-skill cannot hold
   * sub-skills, because the Skills tabs read two levels under a group and no more.
   */
  addSkill: adminProcedure
    .input(
      z.object({
        groupId: z.string().uuid(),
        parentSkillId: z.string().uuid().optional(),
        canonicalId,
        name,
        definition,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const group = await ctx.db.skillGroup.findUnique({
        where: { id: input.groupId },
        select: { id: true, taxonomyId: true },
      });
      if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "That group does not exist." });
      const parentSkillId = input.parentSkillId ?? null;
      if (parentSkillId !== null) {
        const parent = await ctx.db.skill.findUnique({
          where: { id: parentSkillId },
          select: { groupId: true, parentSkillId: true },
        });
        if (!parent || parent.groupId !== group.id) {
          throw new TRPCError({ code: "NOT_FOUND", message: "That skill is not in this group." });
        }
        if (parent.parentSkillId !== null) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "A sub-skill cannot hold sub-skills of its own.",
          });
        }
      }
      await refuseDuplicateSkill(ctx.db, group.taxonomyId, input.canonicalId, null);
      return ctx.db.skill.create({
        data: {
          taxonomyId: group.taxonomyId,
          groupId: group.id,
          parentSkillId,
          canonicalId: input.canonicalId,
          name: input.name,
          definition: input.definition,
          position: nextPosition(
            await ctx.db.skill.findFirst({
              where: { groupId: group.id, parentSkillId },
              orderBy: { position: "desc" },
              select: { position: true },
            }),
          ),
        },
        select: skillSelect,
      });
    }),

  /**
   * Changes what a skill is called, its canonical id, its definition, and where it sits: its
   * group, and the skill it is a sub-skill of. `groupId` and `parentSkillId` left out keep the
   * skill where it is.
   *
   * **A move carries the skill's past scores with it.** A graded section stores only the ids of
   * the skills it names, and the Skills tabs work out which parent and group a score counts toward
   * from the taxonomy as it stands when the tab is read. So nothing stored is rewritten, the old
   * parent and group stop counting the skill's scores, the new ones start, and moving it back
   * restores the old figures exactly. A skill moved to another group takes its sub-skills with
   * it, because a sub-skill sits in its parent's group.
   *
   * The placement rules are the ones `addSkill` applies, plus two of a move's own: a skill cannot
   * sit under itself, and a skill holding sub-skills cannot become a sub-skill, because the Skills
   * tabs read one level of sub-skills and no deeper. A moved skill goes to the end of its new list.
   */
  saveSkill: adminProcedure
    .input(
      z.object({
        skillId: z.string().uuid(),
        canonicalId,
        name,
        definition,
        groupId: z.string().uuid().optional(),
        parentSkillId: z.string().uuid().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const skill = await ctx.db.skill.findUnique({
        where: { id: input.skillId },
        select: {
          id: true,
          name: true,
          taxonomyId: true,
          groupId: true,
          parentSkillId: true,
          _count: { select: { subSkills: true } },
        },
      });
      if (!skill) throw new TRPCError({ code: "NOT_FOUND", message: "That skill does not exist." });
      await refuseDuplicateSkill(ctx.db, skill.taxonomyId, input.canonicalId, skill.id);

      const text = { canonicalId: input.canonicalId, name: input.name, definition: input.definition };
      const groupId = input.groupId ?? skill.groupId;
      const parentSkillId =
        input.parentSkillId === undefined ? skill.parentSkillId : input.parentSkillId;
      if (groupId === skill.groupId && parentSkillId === skill.parentSkillId) {
        return ctx.db.skill.update({ where: { id: skill.id }, data: text, select: skillSelect });
      }

      if (groupId !== skill.groupId) {
        const group = await ctx.db.skillGroup.findUnique({
          where: { id: groupId },
          select: { taxonomyId: true },
        });
        if (!group || group.taxonomyId !== skill.taxonomyId) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "That group is not in this skill's taxonomy.",
          });
        }
      }
      if (parentSkillId !== null) {
        if (parentSkillId === skill.id) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "A skill cannot sit under itself." });
        }
        if (skill._count.subSkills > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              `${skill.name} holds ${skill._count.subSkills === 1 ? "1 sub-skill" : `${skill._count.subSkills} sub-skills`}, ` +
              "and a sub-skill cannot hold sub-skills of its own. Move or delete them first.",
          });
        }
        const parent = await ctx.db.skill.findUnique({
          where: { id: parentSkillId },
          select: { groupId: true, parentSkillId: true },
        });
        if (!parent || parent.groupId !== groupId) {
          throw new TRPCError({ code: "NOT_FOUND", message: "That skill is not in this group." });
        }
        if (parent.parentSkillId !== null) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "A sub-skill cannot hold sub-skills of its own.",
          });
        }
      }

      const position = nextPosition(
        await ctx.db.skill.findFirst({
          where: { groupId, parentSkillId },
          orderBy: { position: "desc" },
          select: { position: true },
        }),
      );
      // One transaction, so a failure cannot leave sub-skills in a different group from their skill.
      return inTransaction(ctx.db, async (tx) => {
        if (groupId !== skill.groupId) {
          await tx.skill.updateMany({ where: { parentSkillId: skill.id }, data: { groupId } });
        }
        return tx.skill.update({
          where: { id: skill.id },
          data: { ...text, groupId, parentSkillId, position },
          select: skillSelect,
        });
      });
    }),

  /**
   * Deletes a skill no assignment's section names. A skill that holds sub-skills is refused until
   * they are deleted.
   *
   * The sections that name a skill are JSON entries in `assignments.scored_sections`, so the check
   * is a containment query over that column: an assignment whose array holds an entry whose
   * `skillIds` list holds this id. One that does is refused with the count, because deleting the skill would drop
   * those sections from every fellow's figures without anybody having decided to.
   */
  removeSkill: adminProcedure
    .input(z.object({ skillId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const skill = await ctx.db.skill.findUnique({
        where: { id: input.skillId },
        select: { id: true, name: true, _count: { select: { subSkills: true } } },
      });
      if (!skill) throw new TRPCError({ code: "NOT_FOUND", message: "That skill does not exist." });
      if (skill._count.subSkills > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            `${skill.name} holds ${skill._count.subSkills === 1 ? "1 sub-skill" : `${skill._count.subSkills} sub-skills`}. ` +
            "Delete them before deleting it.",
        });
      }
      const tagged = await ctx.db.assignment.count({
        where: { scoredSections: { array_contains: [{ skillIds: [skill.id] }] } },
      });
      if (tagged > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            `${tagged === 1 ? "1 assignment has a section" : `${tagged} assignments have sections`} ` +
            `tagged ${skill.name}. Re-tag them before deleting it.`,
        });
      }
      const graded = await ctx.db.gradingDraftSection.count({
        where: { skillIds: { has: skill.id } },
      });
      if (graded > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            `${graded === 1 ? "1 graded section was" : `${graded} graded sections were`} scored ` +
            `as evidence of ${skill.name}. It cannot be deleted while they stand.`,
        });
      }
      await ctx.db.skill.delete({ where: { id: skill.id } });
      return { id: skill.id };
    }),

  /**
   * Imports a CSV's rows into one taxonomy, all of them or none: the Import CSV dialog's write.
   *
   * The browser reads the file and sends its rows, and this procedure checks them again from the
   * start. `planSkillImport` decides what happens to each row against the taxonomy as read inside
   * the transaction: a new canonical id adds a skill at the end of its group or parent, in file
   * order; a canonical id already in the taxonomy changes that skill to match its row; a group
   * the taxonomy lacks is added at the end. Nothing is deleted. A skill moved to another group
   * takes the sub-skills the file leaves out with it, as `saveSkill` does, and a moved skill goes
   * to the end of its new list.
   *
   * Groups and new skills are each written with one statement, top-level skills before
   * sub-skills so that a new sub-skill's new parent has an id. Changed skills are one statement
   * each, and an unchanged row writes nothing, so importing back a file that was just downloaded
   * does no work.
   */
  importCsv: adminProcedure
    .input(
      z.object({
        taxonomyId: z.string().uuid(),
        rows: z
          .array(
            z.object({
              row: z.number().int().min(2),
              group: z.string().max(SKILL_NAME_MAX * 2),
              name: z.string().max(SKILL_NAME_MAX * 2),
              canonicalId: z.string().max(CANONICAL_ID_MAX * 2),
              parentCanonicalId: z.string().max(CANONICAL_ID_MAX * 2),
              definition: z.string().max(DEFINITION_MAX * 2),
            }),
          )
          .min(1)
          .max(IMPORT_ROWS_MAX),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const rows = input.rows.map((row) => ({
        row: row.row,
        group: row.group.trim(),
        name: row.name.trim(),
        canonicalId: row.canonicalId.trim(),
        parentCanonicalId: row.parentCanonicalId.trim(),
        definition: row.definition.trim(),
      }));

      return inTransaction(ctx.db, async (tx) => {
        const taxonomy = await tx.skillTaxonomy.findUnique({
          where: { id: input.taxonomyId },
          select: {
            id: true,
            groups: {
              orderBy: { position: "asc" },
              select: {
                id: true,
                name: true,
                position: true,
                skills: {
                  where: { parentSkillId: null },
                  orderBy: { position: "asc" },
                  select: {
                    ...skillSelect,
                    position: true,
                    subSkills: {
                      orderBy: { position: "asc" },
                      select: { ...skillSelect, position: true },
                    },
                  },
                },
              },
            },
          },
        });
        if (!taxonomy) {
          throw new TRPCError({ code: "NOT_FOUND", message: "That taxonomy does not exist." });
        }

        const { problems, plan } = planSkillImport(taxonomy, rows);
        if (plan === null) {
          const shown = problems
            .slice(0, 3)
            .map((entry) => `Row ${entry.row}: ${entry.reason}`)
            .join(" ");
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              problems.length > 3 ? `${shown} And ${problems.length - 3} more problems.` : shown,
          });
        }

        // Ids by group name and by canonical id, filled in as rows are written.
        const groupIds = new Map(taxonomy.groups.map((group) => [group.name, group.id]));
        const skillIds = new Map<string, string>();
        const before = new Map<string, { groupId: string; parentSkillId: string | null }>();
        /*
          The next free position in each list. A skill's list is its group, and a sub-skill's is
          its parent, since a sub-skill moves with its parent when the parent changes group.
        */
        const nextFree = new Map<string, number>();
        const listKey = (groupId: string, parentSkillId: string | null) =>
          parentSkillId ?? `group:${groupId}`;
        const take = (groupId: string, parentSkillId: string | null) => {
          const key = listKey(groupId, parentSkillId);
          const position = nextFree.get(key) ?? 0;
          nextFree.set(key, position + 1);
          return position;
        };
        const occupy = (groupId: string, parentSkillId: string | null, position: number) => {
          const key = listKey(groupId, parentSkillId);
          nextFree.set(key, Math.max(nextFree.get(key) ?? 0, position + 1));
        };
        for (const group of taxonomy.groups) {
          for (const skill of group.skills) {
            skillIds.set(skill.canonicalId, skill.id);
            before.set(skill.id, { groupId: group.id, parentSkillId: null });
            occupy(group.id, null, skill.position);
            for (const sub of skill.subSkills) {
              skillIds.set(sub.canonicalId, sub.id);
              before.set(sub.id, { groupId: group.id, parentSkillId: skill.id });
              occupy(group.id, skill.id, sub.position);
            }
          }
        }

        if (plan.newGroups.length > 0) {
          const lastGroup = taxonomy.groups[taxonomy.groups.length - 1];
          const firstPosition = lastGroup === undefined ? 0 : lastGroup.position + 1;
          const created = await tx.skillGroup.createManyAndReturn({
            data: plan.newGroups.map((groupName, index) => ({
              taxonomyId: taxonomy.id,
              name: groupName,
              position: firstPosition + index,
            })),
            select: { id: true, name: true },
          });
          for (const group of created) groupIds.set(group.name, group.id);
        }

        const changedByRow = new Map(plan.changed.map((change) => [change.row.row, change]));
        const addedRows = new Set(plan.added.map((row) => row.row));

        // Top-level skills first, so that every parent has an id before its sub-skills are written.
        for (const topLevel of [true, false]) {
          const toCreate = plan.added.filter((row) => (row.parentCanonicalId === "") === topLevel);
          if (toCreate.length > 0) {
            const created = await tx.skill.createManyAndReturn({
              data: toCreate.map((row) => {
                const groupId = groupIds.get(row.group)!;
                const parentSkillId = topLevel ? null : skillIds.get(row.parentCanonicalId)!;
                return {
                  taxonomyId: taxonomy.id,
                  groupId,
                  parentSkillId,
                  canonicalId: row.canonicalId,
                  name: row.name,
                  definition: row.definition,
                  position: take(groupId, parentSkillId),
                };
              }),
              select: { id: true, canonicalId: true },
            });
            for (const skill of created) skillIds.set(skill.canonicalId, skill.id);
          }

          for (const row of rows) {
            if ((row.parentCanonicalId === "") !== topLevel || addedRows.has(row.row)) continue;
            const change = changedByRow.get(row.row);
            if (!change) continue;

            const groupId = groupIds.get(row.group)!;
            const parentSkillId = topLevel ? null : skillIds.get(row.parentCanonicalId)!;
            const was = before.get(change.skillId)!;
            const moved = topLevel
              ? was.groupId !== groupId || was.parentSkillId !== null
              : was.parentSkillId !== parentSkillId;

            if (topLevel && was.groupId !== groupId) {
              await tx.skill.updateMany({
                where: { parentSkillId: change.skillId },
                data: { groupId },
              });
            }
            await tx.skill.update({
              where: { id: change.skillId },
              data: {
                name: row.name,
                definition: row.definition,
                groupId,
                parentSkillId,
                ...(moved ? { position: take(groupId, parentSkillId) } : {}),
              },
              select: { id: true },
            });
          }
        }

        return {
          groupsAdded: plan.newGroups.length,
          added: plan.added.length,
          changed: plan.changed.length,
        };
      });
    }),
});

/**
 * Checked before writing rather than caught as a unique violation afterwards, because a failed
 * statement aborts the surrounding Postgres transaction wherever there is one, and the integration
 * suites run every procedure inside one.
 */
async function refuseDuplicateGroup(
  db: Tx,
  taxonomyId: string,
  groupName: string,
  exceptId: string | null,
): Promise<void> {
  const existing = await db.skillGroup.findUnique({
    where: { taxonomyId_name: { taxonomyId, name: groupName } },
    select: { id: true },
  });
  if (existing && existing.id !== exceptId) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `This taxonomy already has a group called "${groupName}".`,
    });
  }
}

async function refuseDuplicateSkill(
  db: Tx,
  taxonomyId: string,
  id: string,
  exceptId: string | null,
): Promise<void> {
  const existing = await db.skill.findUnique({
    where: { taxonomyId_canonicalId: { taxonomyId, canonicalId: id } },
    select: { id: true },
  });
  if (existing && existing.id !== exceptId) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `This taxonomy already has a skill with the id "${id}".`,
    });
  }
}
