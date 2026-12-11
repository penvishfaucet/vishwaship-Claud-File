-- Owner 2026-12-11 (later the same day): Velocity goes back to exactly what ran before 0098 — its rate + 10% safety
-- uplift (code: PROVIDER_BASE_UPLIFT_BPS), then the 15% default margin: ₹100 → ₹110 → ₹126.50 + GST. Velocity is
-- promoted by showing it first instead. Replaces 0098's 18% row; the replaced value is kept in the Audit Log.
-- Rollback: migrations/rollback/0100_velocity_restore_15.down.sql
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_vr' || substr(md5(random()::text || r."id"), 1, 18), 'system', 'pricing.default_replaced', 'markup_rule', r."id",
  jsonb_build_object('provider', r."provider", 'oldBps', r."bps", 'oldVersion', r."version", 'newBps', 1500, 'reason', 'owner 2026-12-11: Velocity back to +10% uplift and 15%')
FROM "markup_rules" r
WHERE r."org_id" IS NULL AND r."cleared_at" IS NULL AND r."provider" IN ('velocity', 'velocity:B2C');
--> statement-breakpoint
UPDATE "markup_rules" SET "cleared_at" = now()
WHERE "org_id" IS NULL AND "cleared_at" IS NULL AND "provider" IN ('velocity', 'velocity:B2C');
--> statement-breakpoint
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_velocity_B2C_' || substr(md5(random()::text), 1, 6), 'velocity:B2C', NULL, 1500,
  coalesce((SELECT max(m."version") FROM "markup_rules" m WHERE m."provider" = 'velocity:B2C' AND m."org_id" IS NULL), 0) + 1, now(), 'system:owner-2026-12-11-restore';
--> statement-breakpoint
-- The "Current default" price list, if Admin → Pricing was opened while 18% ran: holds the restored 15%.
UPDATE "price_lists" SET "margins" = jsonb_set("margins", '{velocity}', '1500'::jsonb), "version" = "version" + 1, "updated_at" = now()
WHERE "created_by" = 'system' AND "archived_at" IS NULL AND ("margins"->>'velocity')::int = 1800;
--> statement-breakpoint
-- Accounts pinned from that list (only if "Make default" was pressed meanwhile): their Velocity copy back to 15%.
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk' || substr(md5(random()::text || r."id"), 1, 22), 'velocity', r."org_id", 1500, r."version" + 1, now(), r."created_by"
FROM "markup_rules" r JOIN "price_lists" p ON r."created_by" = 'price_list:' || p."id"
WHERE p."created_by" = 'system' AND r."provider" = 'velocity' AND r."bps" = 1800 AND r."cleared_at" IS NULL;
--> statement-breakpoint
UPDATE "markup_rules" r SET "cleared_at" = now()
FROM "price_lists" p
WHERE r."created_by" = 'price_list:' || p."id" AND p."created_by" = 'system' AND r."provider" = 'velocity' AND r."bps" = 1800 AND r."cleared_at" IS NULL;
