-- AlterTable
ALTER TABLE "assignments" ADD COLUMN     "rubric_id" UUID,
ADD COLUMN     "instructions_path" TEXT,
ADD COLUMN     "instructions_commit_sha" TEXT,
ADD COLUMN     "graded_paths" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "grades_created_files" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "scored_sections" JSONB;

-- CreateIndex
CREATE INDEX "assignments_rubric_id_idx" ON "assignments"("rubric_id");

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_rubric_id_fkey" FOREIGN KEY ("rubric_id") REFERENCES "rubrics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
