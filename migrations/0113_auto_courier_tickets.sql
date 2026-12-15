-- Customer ticket -> courier partner -> customer, automatic (owner 2026-12-16): files travel with the partner mails,
-- and the partner's own ticket number is kept on the complaint (also for complaints raised in a partner's panel).
-- Additive only. Rollback: rollback/0113_auto_courier_tickets.down.sql
ALTER TABLE "support_agent_messages" ADD COLUMN IF NOT EXISTS "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "partner_escalations" ADD COLUMN IF NOT EXISTS "partner_ref" text;
