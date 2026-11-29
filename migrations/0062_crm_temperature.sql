-- CRM (owner 2026-11-29): each lead is Hot / Potential / Cold (set by staff, else from the volume it gave), and we
-- remember when it was first messaged, so the list can show New / Not connected / Connected.
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "temperature" text;--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "first_messaged_at" timestamp with time zone;--> statement-breakpoint
UPDATE "crm_leads" l SET "first_messaged_at" = a.first FROM (
  SELECT lead_id, min(created_at) AS first FROM crm_activities WHERE kind IN ('whatsapp', 'wa_out') GROUP BY lead_id
) a WHERE a.lead_id = l.id AND l."first_messaged_at" IS NULL;--> statement-breakpoint
UPDATE "crm_leads" SET "priority" = CASE
  WHEN coalesce("volume", '') ~* '1000\+|200\s*[-–]\s*1000|200\+|50 se zyada carton|10\s*[-–]\s*50 carton' OR (coalesce("volume", '') ~* 'parcel' AND coalesce("volume", '') ~* '50\s*[-–]\s*200') THEN 3
  WHEN coalesce("volume", '') ~* '50\s*[-–]\s*200|1\s*[-–]\s*10 carton' OR (coalesce("volume", '') ~* 'parcel' AND coalesce("volume", '') ~* '10\s*[-–]\s*50') THEN 2
  WHEN coalesce("volume", '') ~* 'just starting' THEN 0
  ELSE 1 END;
