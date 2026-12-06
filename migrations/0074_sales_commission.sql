-- Sales team commission (owner 2026-12-06): CRM leads are given to salesmen; when a lead becomes a customer the salesman
-- earns a share of Vishwaship's profit on that customer's delivered shipments (and an optional one-time bonus), for a
-- set number of months. The commission is a cost in Profit & Loss. Salesmen see their own numbers and ask for payouts.
ALTER TABLE "orgs" ADD COLUMN IF NOT EXISTS "sales_user_id" text;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN IF NOT EXISTS "sales_from" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orgs_sales_user" ON "orgs" USING btree ("sales_user_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sales_reps" (
	"user_id" text PRIMARY KEY NOT NULL,
	"share_bps" integer,
	"bonus_paise" bigint,
	"months" integer,
	"auto_assign" boolean DEFAULT true NOT NULL,
	"upi_id" text,
	"account_name" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sales_commissions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"org_id" text NOT NULL,
	"shipment_id" text,
	"kind" text NOT NULL,
	"basis_paise" bigint DEFAULT 0 NOT NULL,
	"bps" integer DEFAULT 0 NOT NULL,
	"amount_paise" bigint NOT NULL,
	"status" text DEFAULT 'earned' NOT NULL,
	"void_reason" text,
	"earned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sales_commissions_shipment" ON "sales_commissions" USING btree ("shipment_id") WHERE "shipment_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sales_commissions_bonus" ON "sales_commissions" USING btree ("org_id") WHERE "kind" = 'bonus';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_commissions_user" ON "sales_commissions" USING btree ("user_id","earned_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_commissions_org" ON "sales_commissions" USING btree ("org_id","earned_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sales_payouts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"upi_id" text,
	"account_name" text,
	"utr" text,
	"note" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_payouts_user" ON "sales_payouts" USING btree ("user_id","requested_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "business_expenses" (
	"id" text PRIMARY KEY NOT NULL,
	"category" text NOT NULL,
	"spent_on" timestamp with time zone NOT NULL,
	"amount_paise" bigint NOT NULL,
	"gst_paise" bigint DEFAULT 0 NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_expenses_spent" ON "business_expenses" USING btree ("spent_on");
