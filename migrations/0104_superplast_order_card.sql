-- Owner 2026-12-11: order card shows the seller (pickup warehouse) name and each box's size in cm
-- (module "order_card_seller_boxes"), ON for ONE account only: Super Plast (runs a courier business).
-- Only when exactly one account matches is it switched on; the candidates are written to the Audit Log either way,
-- so a wrong/missing match can be fixed in Admin → Customers → (customer) → Features.
-- Rollback: migrations/rollback/0104_superplast_order_card.down.sql
INSERT INTO "feature_overrides" ("id", "org_id", "module", "enabled", "updated_by")
SELECT 'fo_spcard_' || substr(md5(random()::text), 1, 16), min(o."id"), 'order_card_seller_boxes', true, 'system'
FROM "orgs" o WHERE o."business_name" ~* 'super\s*-?\s*pla+st'
HAVING count(*) = 1
ON CONFLICT ("org_id", "module") DO UPDATE SET "enabled" = true, "updated_at" = now();
--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_sp' || substr(md5(random()::text), 1, 18), 'system', 'features.override', 'module', 'order_card_seller_boxes',
  jsonb_build_object(
    'matches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o."id", 'name', o."business_name")) FROM "orgs" o WHERE o."business_name" ~* 'super\s*-?\s*pla+st'), '[]'::jsonb),
    'reason', 'owner 2026-12-11: seller name + box sizes on order card for Super Plast only (on only when exactly one account matches)');
