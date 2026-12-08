-- Buyer WhatsApp updates on for every account (owner 2026-12-08: order placed, picked up, out for delivery and
-- delivered go to every buyer, Online Store and manual bookings alike). Accounts that had them switched off, and
-- WhatsApp master switches that were off, are switched on once; an account can still switch them off again.
UPDATE "notification_settings" SET "enabled" = true, "updated_at" = now()
WHERE "channel" = 'whatsapp' AND "event" IN ('*', 'order_placed', 'picked_up', 'out_for_delivery', 'delivered') AND "enabled" = false;
