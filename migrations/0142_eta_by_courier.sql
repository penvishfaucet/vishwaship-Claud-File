-- Estimated delivery date: true = the courier gave it, false = our own estimate (tracking says which).
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "eta_by_courier" boolean DEFAULT false NOT NULL;
