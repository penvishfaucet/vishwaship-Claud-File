-- Support boxes (owner 2026-12-31): the box of each ticket and who chose it (rule | ai | staff).
-- Two optional columns and an index; older tickets get their box from the app. Rollback: rollback/0151_support_boxes.down.sql
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "box" text;
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "box_by" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tickets_box_status" ON "tickets" ("box", "status");
--> statement-breakpoint
-- Tickets from the form now also show in the chat inbox, which counts unread messages: what is already there is not new
UPDATE "tickets" SET "staff_read_at" = "updated_at" WHERE "category" <> 'chat' AND "staff_read_at" IS NULL;
