-- Sales360 lead assignment + contact plan (owner 2026-12-14). Every new lead is assigned to a salesman first; then
-- 5 WhatsApp messages and 5 calls (Msg 1 → Call 1 → Msg 2 …) are counted on the lead, with the next step and when it
-- is due kept here for "My tasks". Additive only. Rollback: migrations/rollback/0107_lead_cadence.down.sql
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "cadence_start_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "wa_steps" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "cadence_next" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "cadence_next_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_leads_cadence_idx" ON "crm_leads" ("assigned_to", "cadence_next_at");
--> statement-breakpoint
-- assigned leads still being worked from the last 14 days join the plan from their assignment time; a WhatsApp
-- already sent counts as Message 1 (cadence_next is filled in by the app)
UPDATE "crm_leads" SET "cadence_start_at" = coalesce("assigned_at", "created_at"), "wa_steps" = CASE WHEN "first_messaged_at" IS NOT NULL THEN 1 ELSE 0 END
  WHERE "assigned_to" IS NOT NULL AND "stage" IN ('new', 'potential', 'follow_up') AND "created_at" > now() - interval '14 days' AND "cadence_start_at" IS NULL;
--> statement-breakpoint
-- owner: assignment stays manual until he switches the automatic rules on
UPDATE "pricing_settings" SET "value" = jsonb_set("value", '{assignMode}', '"manual"'), "updated_at" = now() WHERE "key" = 'sales360_settings';
