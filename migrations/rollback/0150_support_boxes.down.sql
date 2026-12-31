DROP INDEX IF EXISTS "tickets_box_status";
ALTER TABLE "tickets" DROP COLUMN IF EXISTS "box_by";
ALTER TABLE "tickets" DROP COLUMN IF EXISTS "box";
