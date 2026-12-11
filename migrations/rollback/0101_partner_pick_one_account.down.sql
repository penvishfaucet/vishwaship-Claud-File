-- Undo 0101: the most-profitable-partner pick off for every account.
DELETE FROM "pricing_settings" WHERE "key" = 'partner_pick';
