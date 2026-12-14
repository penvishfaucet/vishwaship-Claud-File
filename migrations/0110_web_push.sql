-- Mobile app (owner 2026-12-14): browser / installed-app push notifications (Web Push). One row per phone or browser
-- that turned notifications on. Additive only. Rollback: migrations/rollback/0110_web_push.down.sql
CREATE TABLE IF NOT EXISTS "web_push_subscriptions" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "org_id" text,
  "kind" text DEFAULT 'customer' NOT NULL,
  "session_id" text,
  "endpoint" text NOT NULL,
  "p256dh" text NOT NULL,
  "auth" text NOT NULL,
  "user_agent" text,
  "last_ok_at" timestamp with time zone,
  "fail_count" integer DEFAULT 0 NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "web_push_subscriptions_endpoint" ON "web_push_subscriptions" ("endpoint");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "web_push_subscriptions_org" ON "web_push_subscriptions" ("org_id");
