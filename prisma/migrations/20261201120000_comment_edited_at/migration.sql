-- AlterTable
ALTER TABLE "goal_comments" ADD COLUMN     "edited_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "submission_comments" ADD COLUMN     "edited_at" TIMESTAMPTZ(6);

