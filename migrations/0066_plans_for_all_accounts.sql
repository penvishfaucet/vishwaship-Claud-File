-- Owner 2026-12-03 (third message): every account chooses Bronze / Silver / Gold per shipment — the old "Standard"
-- accounts move onto the plans (any staff activation is kept); Gold: first 10 shipments, then recharges of ₹5,000.
-- Old values are kept in the Audit Log.
INSERT INTO "audit_log" ("id", "actor_kind", "action", "org_id", "target_type", "target_id", "details")
SELECT 'aud_pa' || substr(md5(random()::text || "org_id"), 1, 18), 'system', 'plan.mode', "org_id", 'org', "org_id", jsonb_build_object('from', 'standard', 'to', 'plans', 'old', "value")
FROM "org_settings" WHERE "key" = 'plan' AND ("value"->>'mode' = 'standard' OR ("value"->>'mode' IS NULL AND "value"->>'plan' = 'standard'));--> statement-breakpoint
UPDATE "org_settings"
SET "value" = jsonb_build_object('mode', 'plans', 'activated', coalesce("value"->'activated', '{}'::jsonb), 'by', 'system', 'at', now()), "updated_at" = now()
WHERE "key" = 'plan' AND ("value"->>'mode' = 'standard' OR ("value"->>'mode' IS NULL AND "value"->>'plan' = 'standard'));--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_pg' || substr(md5(random()::text), 1, 18), 'system', 'plan.gold_min_5000', 'setting', 'customer_plans', jsonb_build_object('oldGold', "value"->'rules'->'gold')
FROM "pricing_settings" WHERE "key" = 'customer_plans';--> statement-breakpoint
UPDATE "pricing_settings"
SET "value" = jsonb_set("value", '{rules,gold}', '{"trialShipments": 10, "minRechargePaise": 500000}'::jsonb, true), "version" = "version" + 1, "updated_at" = now()
WHERE "key" = 'customer_plans' AND "value" ? 'rules';
