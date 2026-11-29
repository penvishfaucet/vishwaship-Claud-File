-- Franchise "act for customer" (owner 2026-11-29): a customer session opened by a franchise user is tagged
-- impersonator_kind = 'franchise' (admin "Login as customer" stays 'staff'), so KYC, bank, courier keys and
-- webhooks stay closed to the franchise and the audit log names the franchise.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "impersonator_kind" text;
