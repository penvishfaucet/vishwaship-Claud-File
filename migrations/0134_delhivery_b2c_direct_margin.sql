-- Owner 2026-12-24: Delhivery B2C Direct (own Delhivery account) at a 20% margin; it was 10% and never used. Editable in Admin → Pricing.
UPDATE "provider_accounts" SET "label" = 'Delhivery B2C Direct' WHERE "adapter" = 'delhivery_b2c' AND "label" = 'Delhivery Direct B2C';--> statement-breakpoint
-- Every replaced % is kept in the Audit Log.
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_dl' || substr(md5(random()::text || r."id"), 1, 18), 'system', 'pricing.default_replaced', 'markup_rule', r."id",
  jsonb_build_object('provider', r."provider", 'oldBps', r."bps", 'oldVersion', r."version", 'newBps', 2000)
FROM "markup_rules" r WHERE r."org_id" IS NULL AND r."cleared_at" IS NULL AND r."provider" IN ('delhivery_b2c', 'delhivery_b2c:B2C');--> statement-breakpoint
UPDATE "markup_rules" SET "cleared_at" = now() WHERE "org_id" IS NULL AND "cleared_at" IS NULL AND "provider" IN ('delhivery_b2c', 'delhivery_b2c:B2C');--> statement-breakpoint
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_dlvb2c_' || substr(md5(random()::text), 1, 6), 'delhivery_b2c', NULL, 2000,
  coalesce((SELECT max(m."version") FROM "markup_rules" m WHERE m."provider" = 'delhivery_b2c' AND m."org_id" IS NULL), 0) + 1, now(), 'system:owner-2026-12-24';--> statement-breakpoint
-- Accounts on a price list hold a copy of its margins: they follow the list to 20%. A % the owner set by hand for one
-- account (different from its list) stays, and so do accounts on no list.
UPDATE "markup_rules" m SET "cleared_at" = now()
FROM "org_settings" s, "price_lists" l
WHERE m."org_id" = s."org_id" AND m."provider" = 'delhivery_b2c' AND m."cleared_at" IS NULL
  AND s."key" = 'price_list' AND l."id" = s."value"->>'id' AND NOT l."is_default"
  AND m."bps" = coalesce((l."margins"->>'delhivery_b2c')::int, (l."margins"->>'*')::int);--> statement-breakpoint
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dlvb2c_' || substr(md5(random()::text || s."org_id"), 1, 18), 'delhivery_b2c', s."org_id", 2000,
  coalesce((SELECT max(m."version") FROM "markup_rules" m WHERE m."provider" = 'delhivery_b2c' AND m."org_id" = s."org_id"), 0) + 1, now(), 'price_list:' || (s."value"->>'id')
FROM "org_settings" s
WHERE s."key" = 'price_list' AND s."value"->>'id' IN (SELECT "id" FROM "price_lists" WHERE NOT "is_default")
  AND EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" = s."org_id" AND m."provider" = 'velocity' AND m."cleared_at" IS NULL)
  AND NOT EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" = s."org_id" AND m."provider" IN ('delhivery_b2c', 'delhivery_b2c:B2C') AND m."cleared_at" IS NULL);--> statement-breakpoint
UPDATE "price_lists" SET "margins" = "margins" || '{"delhivery_b2c": 2000}'::jsonb;
