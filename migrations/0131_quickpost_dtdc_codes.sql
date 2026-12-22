-- DTDC scans through QuickPost come as short codes; they were stored as "booked". Give the stored ones their real status
-- (key kept in the app's form shipment:status:raw:time) and take the delivery time from the delivery scan.
UPDATE "shipment_events" e SET
  "status" = CASE e."raw_status" WHEN 'DLV' THEN 'delivered' WHEN 'OUTDLV' THEN 'out_for_delivery' WHEN 'FDMA' THEN 'at_delivery_center' WHEN 'CDIN' THEN 'in_transit' WHEN 'CDOUT' THEN 'in_transit' WHEN 'IBMN' THEN 'in_transit' WHEN 'OBMN' THEN 'in_transit' WHEN 'INSCAN' THEN 'in_transit' WHEN 'PCUP' THEN 'picked_up' WHEN 'PCAW' THEN 'pickup_pending' WHEN 'PCRA' THEN 'pickup_pending' WHEN 'PCSC' THEN 'pickup_pending' WHEN 'SPL' THEN 'pickup_pending' END,
  "dedupe_key" = e."shipment_id" || ':' || (CASE e."raw_status" WHEN 'DLV' THEN 'delivered' WHEN 'OUTDLV' THEN 'out_for_delivery' WHEN 'FDMA' THEN 'at_delivery_center' WHEN 'CDIN' THEN 'in_transit' WHEN 'CDOUT' THEN 'in_transit' WHEN 'IBMN' THEN 'in_transit' WHEN 'OBMN' THEN 'in_transit' WHEN 'INSCAN' THEN 'in_transit' WHEN 'PCUP' THEN 'picked_up' WHEN 'PCAW' THEN 'pickup_pending' WHEN 'PCRA' THEN 'pickup_pending' WHEN 'PCSC' THEN 'pickup_pending' WHEN 'SPL' THEN 'pickup_pending' END) || ':' || e."raw_status" || ':' || to_char(e."occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM "shipments" s
WHERE s."id" = e."shipment_id" AND s."provider" = 'quickpost' AND e."source" = 'poll' AND e."status" = 'booked' AND e."raw_status" IN ('DLV', 'OUTDLV', 'FDMA', 'CDIN', 'CDOUT', 'IBMN', 'OBMN', 'INSCAN', 'PCUP', 'PCAW', 'PCRA', 'PCSC', 'SPL')
  AND NOT EXISTS (SELECT 1 FROM "shipment_events" o WHERE o."id" <> e."id" AND o."shipment_id" = e."shipment_id" AND o."raw_status" = e."raw_status" AND o."occurred_at" = e."occurred_at");
--> statement-breakpoint
UPDATE "shipments" s SET "delivered_at" = (SELECT min(e."occurred_at") FROM "shipment_events" e WHERE e."shipment_id" = s."id" AND e."status" = 'delivered' AND e."source" = 'poll')
WHERE s."provider" = 'quickpost' AND s."status" = 'delivered' AND EXISTS (SELECT 1 FROM "shipment_events" e WHERE e."shipment_id" = s."id" AND e."status" = 'delivered' AND e."source" = 'poll');
