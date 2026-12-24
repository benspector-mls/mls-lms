import { notFound } from "next/navigation";
import { Suspense } from "react";

import { StudentIdentity } from "@/components/instructor/program-student";
import { RecordTabs } from "@/components/instructor/record-tabs";
import { findSkill, StudentSkill } from "@/components/instructor/student-skill";
import { PageFallback } from "@/components/list-states";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * One skill or sub-skill on a fellow's record: its four figures, the graded, missing and pending
 * assignments behind them, and its sub-skills. Opened from a name on the record's Skills tab, and
 * from a sub-skill on another skill's page.
 *
 * **Read from the same `programs.studentSkills` payload as the tab**, picking out one skill,
 * so the page and the tab cannot disagree about the same figure. The payload is one fellow's, so
 * reading every skill to show one costs little.
 *
 * `cacheComponents` is enabled, so `params` is passed down rather than awaited here.
 */
export default function ProgramStudentSkillPage({
  params,
}: {
  params: Promise<{ programId: string; studentId: string; skillId: string }>;
}) {
  return (
    <Suspense fallback={<PageFallback rows={8} width="4xl" />}>
      <StudentSkillTab params={params} />
    </Suspense>
  );
}

async function StudentSkillTab({
  params,
}: {
  params: Promise<{ programId: string; studentId: string; skillId: string }>;
}) {
  const { programId, studentId, skillId } = await params;
  const queryClient = getQueryClient();
  const [data, fellows, skills] = await Promise.all([
    queryClient.fetchQuery(trpc.programs.student.queryOptions({ programId, studentId })),
    queryClient.fetchQuery(trpc.enrollments.listForProgram.queryOptions({ programId })),
    queryClient.fetchQuery(trpc.programs.studentSkills.queryOptions({ programId, studentId })),
  ]);

  const place = findSkill(skills.groups, skillId);
  if (place === null) notFound();
  const hasSubSkills =
    place.parent === null && "subSkills" in place.skill ? place.skill.subSkills.length > 0 : false;

  return (
    <RecordTabs
      programId={programId}
      studentId={studentId}
      header={<StudentIdentity data={data} fellows={fellows} />}
      active="skills"
      sections={[
        { id: "skill", label: place.skill.name },
        { id: "assignments", label: "Assignments" },
        ...(hasSubSkills ? [{ id: "sub-skills", label: "Sub-skills" }] : []),
      ]}
    >
      <StudentSkill skills={skills} place={place} programId={programId} studentId={studentId} />
    </RecordTabs>
  );
}
