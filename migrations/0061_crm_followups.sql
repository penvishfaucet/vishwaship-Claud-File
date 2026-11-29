-- CRM follow-up system (owner 2026-11-29): every call is counted (Call 1, 2, 3 …) with a fixed retry plan, and every
-- lead gets a priority (hot / warm / cold) from what it told us, so the "Aaj ka kaam" screen shows whom to call first.
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "call_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "last_call_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "connected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "priority" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
UPDATE "crm_leads" l SET "call_attempts" = c.n, "last_call_at" = c.last FROM (
  SELECT lead_id, count(*)::int AS n, max(created_at) AS last FROM crm_activities WHERE kind = 'call' GROUP BY lead_id
) c WHERE c.lead_id = l.id;
