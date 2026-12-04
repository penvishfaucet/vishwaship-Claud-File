-- Owner 2026-12-04: four plans — Bronze, Silver, Gold, Platinum. The old "Gold" (the owner's margins) is renamed
-- Platinum; a new Gold sits between Silver and Platinum (Platinum + 5 points; first 20 shipments, then ₹5,000).
-- Saved margins and rules, staff activations and the plan on past quotes (it counts each plan's trial) move from
-- "gold" to "platinum". Old values are kept in the Audit Log.
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_p4' || substr(md5(random()::text), 1, 18), 'system', 'plan.four_plans', 'setting', 'customer_plans', jsonb_build_object('old', "value")
FROM "pricing_settings" WHERE "key" = 'customer_plans' AND "value" ? 'gold' AND NOT "value" ? 'platinum';--> statement-breakpoint
UPDATE "pricing_settings"
SET "value" = ("value" - 'gold') || jsonb_build_object(
      'platinum', "value"->'gold',
      'goldAddBps', 500,
      'rules', (coalesce("value"->'rules', '{}'::jsonb) - 'gold') || jsonb_build_object(
        'platinum', coalesce("value"->'rules'->'gold', '{"trialShipments": 10, "minRechargePaise": 500000}'::jsonb),
        'gold', '{"trialShipments": 20, "minRechargePaise": 500000}'::jsonb)),
    "version" = "version" + 1, "updated_at" = now()
WHERE "key" = 'customer_plans' AND "value" ? 'gold' AND NOT "value" ? 'platinum';--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "org_id", "target_type", "target_id", "details")
SELECT 'aud_p5' || substr(md5(random()::text || "org_id"), 1, 18), 'system', 'plan.gold_to_platinum', "org_id", 'org', "org_id", jsonb_build_object('old', "value")
FROM "org_settings" WHERE "key" = 'plan' AND (("value"->'activated') ? 'gold' OR "value"->>'plan' = 'gold');--> statement-breakpoint
UPDATE "org_settings"
SET "value" = jsonb_set("value", '{activated}', (("value"->'activated') - 'gold') || jsonb_build_object('platinum', "value"->'activated'->'gold')), "updated_at" = now()
WHERE "key" = 'plan' AND jsonb_typeof("value"->'activated') = 'object' AND ("value"->'activated') ? 'gold';--> statement-breakpoint
UPDATE "org_settings"
SET "value" = jsonb_set("value", '{plan}', '"platinum"'), "updated_at" = now()
WHERE "key" = 'plan' AND "value"->>'plan' = 'gold';--> statement-breakpoint
UPDATE "quotes" SET "priced" = jsonb_set("priced", '{plan}', '"platinum"') WHERE "priced"->>'plan' = 'gold';--> statement-breakpoint
UPDATE "org_settings" SET "value" = '{}'::jsonb, "updated_at" = now() WHERE "key" = 'price_list_cache';
