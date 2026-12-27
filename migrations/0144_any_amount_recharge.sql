-- Owner 2026-12-27: one customer account may recharge any amount (module "any_amount_recharge"). The login email is
-- matched by its md5 so that the address is not in the code; switched on only when exactly one account matches.
-- Seen and changed in Admin → Customers → (customer) → Features.
INSERT INTO "feature_overrides" ("id", "org_id", "module", "enabled", "updated_by")
SELECT 'fo_anyrc_' || substr(md5(random()::text), 1, 16), min(u."org_id"), 'any_amount_recharge', true, 'system'
FROM "users" u WHERE u."kind" = 'customer' AND u."org_id" IS NOT NULL AND md5(lower(trim(u."email"))) = 'f2e0fbfaebd3a0a0a0ed3c767d5456a8'
HAVING count(DISTINCT u."org_id") = 1
ON CONFLICT ("org_id", "module") DO UPDATE SET "enabled" = true, "updated_at" = now();
--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_arc' || substr(md5(random()::text), 1, 17), 'system', 'features.override', 'module', 'any_amount_recharge',
  jsonb_build_object('matches', (SELECT count(DISTINCT u."org_id") FROM "users" u WHERE u."kind" = 'customer' AND md5(lower(trim(u."email"))) = 'f2e0fbfaebd3a0a0a0ed3c767d5456a8'),
    'reason', 'owner 2026-12-27: recharge of any amount for one account');
