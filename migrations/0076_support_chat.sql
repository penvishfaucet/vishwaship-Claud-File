-- WhatsApp-style Support Chat (owner 2026-12-06): a chat is a ticket (category "chat") opened from an AWB in the portal.
-- Read markers give both sides unread counts and the blue ✓✓; chat_topic is the quick reply the customer picked.
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "customer_read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "staff_read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "chat_topic" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ticket_messages_ticket_created" ON "ticket_messages" ("ticket_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tickets_category_updated" ON "tickets" ("category", "updated_at");
