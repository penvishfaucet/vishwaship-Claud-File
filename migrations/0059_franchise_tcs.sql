-- Franchise billing model payouts, deducted like Amazon / Meesho deduct from their sellers (owner 2026-11-29):
-- GST TCS (CGST Act s.52) 0.5% and income-tax TDS (s.194-O) 0.1% (5% without PAN) on the franchise's sales value
-- collected through Vishwaship. supply_paise = the franchise's taxable sale on that shipment (its invoice value before GST).
ALTER TABLE "franchise_commissions" ADD COLUMN IF NOT EXISTS "supply_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "franchise_payouts" ADD COLUMN IF NOT EXISTS "supply_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "franchise_payouts" ADD COLUMN IF NOT EXISTS "tds_194o_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "franchise_payouts" ADD COLUMN IF NOT EXISTS "tcs_paise" bigint DEFAULT 0 NOT NULL;
