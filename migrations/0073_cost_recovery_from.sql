-- Courier cost recovery (owner 2026-12-05): when a courier raises its charge again after a weight discrepancy was
-- debited (Shipmozo 18 → 21.5 → 30.51 kg on VSMWW48ZOX), the client is debited the difference automatically — but only
-- for shipments booked from this moment on. Older shipments wait for the owner's approval in Admin → Weight Disputes.
INSERT INTO "pricing_settings" ("key", "value") VALUES ('cost_recovery_from', to_jsonb(now())) ON CONFLICT ("key") DO NOTHING;
