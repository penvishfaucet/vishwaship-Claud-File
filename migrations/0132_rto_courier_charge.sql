-- RTO charges, automatic (owner 2026-12-22): what the courier partner really took for the return, line by line, next to
-- what the customer paid. courier_lines = [{id, at, prePaise, gstPaise, text}] (− = given back). Existing rows are not changed.
ALTER TABLE "rto_charges" ADD COLUMN IF NOT EXISTS "courier_pre_paise" bigint;--> statement-breakpoint
ALTER TABLE "rto_charges" ADD COLUMN IF NOT EXISTS "courier_gst_paise" bigint;--> statement-breakpoint
ALTER TABLE "rto_charges" ADD COLUMN IF NOT EXISTS "courier_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rto_charges" ADD COLUMN IF NOT EXISTS "courier_lines" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "rto_charges" ADD COLUMN IF NOT EXISTS "hold_reason" text;
