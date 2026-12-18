-- Undo the Simple CRM fresh start: each lead gets back the step, salesman and follow-up saved on its timeline
-- (only leads not changed since, i.e. still Ready to Assign). Linked accounts stay linked (they are the same person).
UPDATE "crm_leads" l SET
    "stage" = a."meta"->>'stage', "status" = CASE a."meta"->>'stage' WHEN 'potential' THEN 'contacted' WHEN 'recharge_pending' THEN 'signed_up' ELSE a."meta"->>'stage' END,
    "assigned_to" = a."meta"->>'assignedTo', "assigned_at" = (a."meta"->>'assignedAt')::timestamptz, "next_follow_up_at" = (a."meta"->>'nextFollowUpAt')::timestamptz,
    "next_action" = a."meta"->>'nextAction', "next_note" = a."meta"->>'nextNote', "cadence_start_at" = (a."meta"->>'cadenceStartAt')::timestamptz,
    "cadence_next" = a."meta"->>'cadenceNext', "cadence_next_at" = (a."meta"->>'cadenceNextAt')::timestamptz, "sla_due_at" = (a."meta"->>'slaDueAt')::timestamptz, "updated_at" = now()
  FROM "crm_activities" a
  WHERE a."id" = 'act_fresh_' || l."id" AND l."stage" = 'new' AND l."assigned_to" IS NULL;
