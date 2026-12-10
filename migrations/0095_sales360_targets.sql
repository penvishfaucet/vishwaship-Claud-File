-- Sales360 phase 5: monthly sales targets per person (user_id) or the team default (user_id null). Additive only.
-- Rollback: migrations/rollback/0095_sales360_targets.down.sql
CREATE TABLE IF NOT EXISTS "sales_targets" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text,
  "month" text NOT NULL,
  "calls_per_day" integer NOT NULL DEFAULT 0,
  "qualified" integer NOT NULL DEFAULT 0,
  "conversions" integer NOT NULL DEFAULT 0,
  "recharge_paise" bigint NOT NULL DEFAULT 0,
  "set_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_targets_month" ON "sales_targets" ("month");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sales_targets_month_user" ON "sales_targets" ("month", coalesce("user_id", ''));
