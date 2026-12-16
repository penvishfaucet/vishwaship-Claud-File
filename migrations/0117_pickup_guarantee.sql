-- Pickup Guarantee + "Call me" (owner 2026-12-17). Additive only. Rollback: rollback/0117_pickup_guarantee.down.sql
CREATE TABLE IF NOT EXISTS "pickup_guarantees" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL,
  "order_id" text NOT NULL,
  "shipment_id" text NOT NULL,
  "status" text DEFAULT 'watch' NOT NULL,
  "attempt" integer DEFAULT 1 NOT NULL,
  "backup_quote_id" text,
  "backup_name" text,
  "backup_max_paise" bigint,
  "approved_by" text,
  "approved_at" timestamp with time zone,
  "asks" integer DEFAULT 0 NOT NULL,
  "asked_at" timestamp with time zone,
  "answer" text,
  "answered_at" timestamp with time zone,
  "switching_at" timestamp with time zone,
  "new_shipment_id" text,
  "note" text,
  "team_alerted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pickup_guarantees_shipment" ON "pickup_guarantees" ("shipment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pickup_guarantees_org" ON "pickup_guarantees" ("org_id","status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "callback_requests" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL,
  "user_id" text,
  "name" text NOT NULL,
  "mobile" text NOT NULL,
  "topic" text NOT NULL,
  "note" text,
  "order_id" text,
  "status" text DEFAULT 'open' NOT NULL,
  "due_at" timestamp with time zone NOT NULL,
  "tries" integer DEFAULT 0 NOT NULL,
  "late_alerted_at" timestamp with time zone,
  "result" text,
  "done_by" text,
  "done_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "callback_requests_one_open" ON "callback_requests" ("org_id") WHERE "status" = 'open';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "callback_requests_due" ON "callback_requests" ("status","due_at");
--> statement-breakpoint
-- ON for two accounts only (owner): Penvish Bath Fitting and Ganga Super Collection. A name must match exactly one account.
INSERT INTO "feature_overrides" ("id", "org_id", "module", "enabled", "updated_by")
SELECT 'fo_pg_' || substr(md5(random()::text || m."key" || w."org_id"), 1, 20), w."org_id", m."key", true, 'system'
FROM (
  SELECT min("id") AS "org_id" FROM "orgs" WHERE "business_name" ~* '^\s*penvish\s+bath\s+fittings?\s*$' HAVING count(*) = 1
  UNION ALL
  SELECT min("id") FROM "orgs" WHERE "business_name" ~* '^\s*ganga\s+super\s+collections?\s*$' HAVING count(*) = 1
) w CROSS JOIN (VALUES ('pickup_guarantee'), ('call_me')) AS m("key")
ON CONFLICT ("org_id", "module") DO UPDATE SET "enabled" = true, "updated_at" = now();
--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_pg' || substr(md5(random()::text), 1, 18), 'system', 'features.override', 'module', 'pickup_guarantee',
  jsonb_build_object('matches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o."id", 'name', o."business_name")) FROM "orgs" o
    WHERE o."business_name" ~* '(penvish\s+bath|ganga\s+super)'), '[]'::jsonb),
    'reason', 'owner 2026-12-17: Pickup Guarantee and Call me on for Penvish Bath Fitting and Ganga Super Collection first');
