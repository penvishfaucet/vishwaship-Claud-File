-- Shipmozo track-order times are UTC, but were stored as IST (5 h 30 min early), so scans looked older than our own
-- "pickup scheduled" line and the shipment status stopped moving. Shift the stored Shipmozo scans to the real time,
-- give the courier scan codes their real status (PICKEDUP_* = picked up, IN/OUTSCANNED_* = in transit / at the
-- destination branch), and keep the dedupe key in the form the app writes (shipment:status:raw:ISO time).
-- Keys go through a unique temporary value first so no step can trip the unique index and stop the release.
UPDATE "shipment_events" e SET
  "occurred_at" = n.at,
  "status" = n.st,
  "dedupe_key" = 'smz-fix:' || e."id"
FROM (
  SELECT x."id", x."occurred_at" + interval '5 hours 30 minutes' AS at,
    CASE
      WHEN x."status" <> 'booked' THEN x."status"
      WHEN x."raw_status" ~* 'picked[ _-]?up' THEN 'picked_up'
      WHEN x."raw_status" ~* 'destination[ _-]?(hub|branch|cent(er|re))' THEN 'at_delivery_center'
      WHEN x."raw_status" ~* '(in|out)[ _-]?scanned|interim|origin[ _-]?branch' THEN 'in_transit'
      ELSE x."status"
    END AS st
  FROM "shipment_events" x JOIN "shipments" s ON s."id" = x."shipment_id"
  WHERE s."provider" = 'shipmozo' AND x."source" = 'poll'
) n
WHERE e."id" = n."id";
--> statement-breakpoint
UPDATE "shipment_events" e SET
  "dedupe_key" = e."shipment_id" || ':' || e."status" || ':' || coalesce(e."raw_status", 'undefined') || ':' || to_char(e."occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
WHERE e."dedupe_key" LIKE 'smz-fix:%'
  AND NOT EXISTS (
    SELECT 1 FROM "shipment_events" o
    WHERE o."dedupe_key" = e."shipment_id" || ':' || e."status" || ':' || coalesce(e."raw_status", 'undefined') || ':' || to_char(e."occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
--> statement-breakpoint
UPDATE "shipments" s SET
  "last_event_at" = (SELECT max(e."occurred_at") FROM "shipment_events" e WHERE e."shipment_id" = s."id"),
  "delivered_at" = CASE WHEN s."delivered_at" IS NULL THEN NULL ELSE s."delivered_at" + interval '5 hours 30 minutes' END,
  "last_sync_at" = NULL
WHERE s."provider" = 'shipmozo' AND EXISTS (SELECT 1 FROM "shipment_events" e WHERE e."shipment_id" = s."id" AND e."source" = 'poll');
