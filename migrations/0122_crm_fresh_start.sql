-- Simple CRM fresh start (owner 2026-12-18): every lead that contacted us but has no customer account and is still open
-- goes back to "Ready to Assign" (no salesman, step New), to be given out again. Calls, notes and the whole timeline are
-- kept; the old step, salesman and follow-up are written on each lead's timeline (meta.fresh) for the rollback.
-- Closed leads (Not interested / Junk) and every lead with an account are not changed.
-- Rollback: migrations/rollback/0122_crm_fresh_start.down.sql
--
-- 1) an open lead whose mobile belongs to a customer account (signed up later) is linked first, so it is not reset
UPDATE "crm_leads" l SET "org_id" = u."org_id", "updated_at" = now()
  FROM "users" u
  WHERE l."org_id" IS NULL AND u."kind" = 'customer' AND u."org_id" IS NOT NULL AND l."stage" <> 'closed'
    AND length(regexp_replace(coalesce(l."mobile", ''), '\D', '', 'g')) >= 10
    AND right(regexp_replace(coalesce(u."mobile", ''), '\D', '', 'g'), 10) = right(regexp_replace(l."mobile", '\D', '', 'g'), 10)
    AND NOT EXISTS (SELECT 1 FROM "crm_leads" x WHERE x."org_id" = u."org_id");
--> statement-breakpoint
INSERT INTO "crm_activities" ("id", "lead_id", "kind", "body", "meta", "by_user_id", "created_at")
  SELECT 'act_fresh_' || l."id", l."id", 'status',
    'Fresh start (owner): back to Ready to Assign. Was: ' || CASE l."stage" WHEN 'new' THEN 'New Leads' WHEN 'potential' THEN 'Potential' WHEN 'follow_up' THEN 'Follow-up'
      WHEN 'interested' THEN 'Interested' WHEN 'recharge_pending' THEN 'Recharge Pending' ELSE l."stage" END
      || CASE WHEN l."assigned_to" IS NOT NULL THEN ', ' || coalesce((SELECT u."name" FROM "users" u WHERE u."id" = l."assigned_to"), 'salesman') ELSE ', no salesman' END,
    jsonb_build_object('fresh', true, 'stage', l."stage", 'assignedTo', l."assigned_to", 'assignedAt', l."assigned_at", 'nextFollowUpAt', l."next_follow_up_at",
      'nextAction', l."next_action", 'nextNote', l."next_note", 'cadenceStartAt', l."cadence_start_at", 'cadenceNext', l."cadence_next", 'cadenceNextAt', l."cadence_next_at", 'slaDueAt', l."sla_due_at"),
    NULL, now()
  FROM "crm_leads" l
  WHERE l."org_id" IS NULL AND l."stage" IN ('new', 'potential', 'follow_up', 'interested', 'recharge_pending')
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "crm_lead_assignments" ("id", "lead_id", "from_user_id", "to_user_id", "by_user_id", "mode", "reason", "created_at")
  SELECT 'cla_fresh_' || l."id", l."id", l."assigned_to", NULL, NULL, 'manual', 'Fresh start: back to Ready to Assign (owner 2026-12-18)', now()
  FROM "crm_leads" l
  WHERE l."org_id" IS NULL AND l."stage" IN ('new', 'potential', 'follow_up', 'interested', 'recharge_pending') AND l."assigned_to" IS NOT NULL
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
UPDATE "crm_leads" SET
    "stage" = 'new', "status" = 'new', "stage_changed_at" = now(), "assigned_to" = NULL, "assigned_at" = NULL,
    "next_follow_up_at" = NULL, "next_action" = NULL, "next_note" = NULL, "review_at" = NULL, "na_streak" = 0, "fu_first_due_at" = NULL, "fu_reschedules" = 0,
    "cadence_start_at" = NULL, "cadence_next" = NULL, "cadence_next_at" = NULL, "sla_due_at" = NULL, "sla_escalated_at" = NULL, "life_hold" = NULL, "updated_at" = now()
  WHERE "org_id" IS NULL AND "stage" IN ('new', 'potential', 'follow_up', 'interested', 'recharge_pending');
