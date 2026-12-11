-- Courier partner wallets: bill-based (postpaid) partners such as Delhivery B2B (owner 2026-12-12). For them the
-- "balance" is minus what Vishwaship owes: bills not yet paid plus bookings since; paying a bill is recorded as a payment.
-- Rollback: migrations/rollback/0103_partner_wallet_postpaid.down.sql
ALTER TABLE "partner_wallets" ADD COLUMN IF NOT EXISTS "billing" text DEFAULT 'wallet' NOT NULL;
