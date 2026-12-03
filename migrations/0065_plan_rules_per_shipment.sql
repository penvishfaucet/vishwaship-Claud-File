-- Owner 2026-12-03 (second message): the plan is chosen per shipment. Gold: first 10 Gold shipments, then one
-- recharge of ₹10,000; Silver: first 30 Silver shipments, then ₹5,000; Bronze: no condition. If Admin already saved
-- the plans, only these conditions change (the margins stay as saved). The old value is kept in the Audit Log.
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_pr' || substr(md5(random()::text), 1, 18), 'system', 'plan.rules_per_shipment', 'setting', 'customer_plans', jsonb_build_object('oldRules', "value"->'rules')
FROM "pricing_settings" WHERE "key" = 'customer_plans';--> statement-breakpoint
UPDATE "pricing_settings"
SET "value" = jsonb_set("value", '{rules}', '{"gold": {"trialShipments": 10, "minRechargePaise": 1000000}, "silver": {"trialShipments": 30, "minRechargePaise": 500000}, "bronze": {"trialShipments": 0, "minRechargePaise": 0}}'::jsonb),
    "version" = "version" + 1, "updated_at" = now()
WHERE "key" = 'customer_plans';
