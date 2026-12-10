-- Sales360 phase 3: WhatsApp STOP opt-out on a lead and the log of automated sends (one row per lead per rule, so a
-- rule never sends twice). Additive only. Rollback: migrations/rollback/0093_sales360_automation.down.sql
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "wa_opt_out_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_automation_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "lead_id" text NOT NULL,
  "rule_id" text NOT NULL,
  "template" text,
  "status" text NOT NULL DEFAULT 'sent',
  "attempts" integer NOT NULL DEFAULT 1,
  "message" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_automation_runs_lead_rule" ON "crm_automation_runs" ("lead_id", "rule_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_automation_runs_at" ON "crm_automation_runs" ("created_at");
