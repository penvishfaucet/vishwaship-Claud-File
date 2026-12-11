-- Owner 2026-12-11: Velocity's default margin is 18% NET on Velocity's own courier cost (freight, fuel, COD and every
-- charge Velocity bills), and the 10% safety uplift on Velocity is removed in code (src/server/pricing/engine.ts).
-- Courier cost ₹100 → customer ₹118 + GST on the website calculator, portal calculator, booking and rate list PDFs.
-- Replaces the saved Velocity provider default (15%); still editable in Admin → Pricing. Clients' own % are untouched.
-- The replaced value is kept in the Audit Log. Rollback: migrations/rollback/0098_velocity_net_18.down.sql
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_vl' || substr(md5(random()::text || r."id"), 1, 18), 'system', 'pricing.default_replaced', 'markup_rule', r."id",
  jsonb_build_object('provider', r."provider", 'oldBps', r."bps", 'oldVersion', r."version", 'newBps', 1800, 'reason', 'owner 2026-12-11: Velocity 18% net, no safety uplift')
FROM "markup_rules" r
WHERE r."org_id" IS NULL AND r."cleared_at" IS NULL AND r."provider" IN ('velocity', 'velocity:B2C');
--> statement-breakpoint
UPDATE "markup_rules" SET "cleared_at" = now()
WHERE "org_id" IS NULL AND "cleared_at" IS NULL AND "provider" IN ('velocity', 'velocity:B2C');
--> statement-breakpoint
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_velocity_B2C_' || substr(md5(random()::text), 1, 6), 'velocity:B2C', NULL, 1800,
  coalesce((SELECT max(m."version") FROM "markup_rules" m WHERE m."provider" = 'velocity:B2C' AND m."org_id" IS NULL), 0) + 1, now(), 'system:owner-2026-12-11';
