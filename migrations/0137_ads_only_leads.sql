-- Sales360 shows only people who came from an ad, and customers with an account (owner 2026-12-24). Nothing is deleted:
-- a plain WhatsApp chat keeps its row and its messages (WhatsApp chats page), it is only not listed as a lead.
-- in_leads = came from an ad, or staff added / assigned the person by hand. Shown = in_leads OR org_id is not null.
-- Rollback: migrations/rollback/0137_ads_only_leads.down.sql
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "in_leads" boolean DEFAULT true NOT NULL;--> statement-breakpoint
UPDATE "crm_leads" l SET "in_leads" = false WHERE NOT (
  (l."source" = 'meta_form' AND l."meta_is_organic" IS NOT TRUE)
  OR (l."created_by" IS NOT NULL AND l."created_by" NOT LIKE 'system:%')
  OR l."campaign_id" IS NOT NULL
  OR coalesce(l."campaign", '') LIKE 'Meta ad%'
  OR l."answers" @> '[{"q":"Came from"}]'::jsonb
  OR EXISTS (SELECT 1 FROM "crm_activities" a WHERE a."lead_id" = l."id" AND (
    a."meta" ? 'metaLeadId' OR coalesce(a."meta"->>'fbclid', '') <> '' OR a."meta"->>'page' IN ('start', 'b2b-whatsapp')
    OR (a."meta"->>'adReferral' = 'true' AND a."body" LIKE '%Came from meta ad%'))));
--> statement-breakpoint
-- A lead whose call was saved but not picked up stayed in "First call pending" (step New). It has been called, so it needs another call.
UPDATE "crm_leads" SET "stage" = 'follow_up', "status" = 'follow_up', "stage_changed_at" = now(), "updated_at" = now()
  WHERE "stage" = 'new' AND "org_id" IS NULL AND "assigned_to" IS NOT NULL AND "call_attempts" > 0 AND "last_call_at" > coalesce("stage_changed_at", "created_at");
