-- Undo 0104: seller name + box sizes on the order card off for every account.
DELETE FROM "feature_overrides" WHERE "module" = 'order_card_seller_boxes';
