-- QuickPost B2C scan times are Indian time marked as UTC, so they were stored 5 h 30 min late (partly in the future), which
-- would hold back the next real scans. Shift the stored scans to the real time and rewrite the dedupe key in the app's form
-- (shipment:status:raw:ISO time). A unique temporary key first, so no step can trip the unique index and stop the release.
UPDATE "shipment_events" e SET
  "occurred_at" = e."occurred_at" - interval '5 hours 30 minutes',
  "dedupe_key" = 'qp-fix:' || e."id"
FROM "shipments" s
WHERE s."id" = e."shipment_id" AND s."provider" = 'quickpost' AND e."source" = 'poll';
--> statement-breakpoint
UPDATE "shipment_events" e SET
  "dedupe_key" = e."shipment_id" || ':' || e."status" || ':' || coalesce(e."raw_status", 'undefined') || ':' || to_char(e."occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
WHERE e."dedupe_key" LIKE 'qp-fix:%'
  AND NOT EXISTS (
    SELECT 1 FROM "shipment_events" o
    WHERE o."dedupe_key" = e."shipment_id" || ':' || e."status" || ':' || coalesce(e."raw_status", 'undefined') || ':' || to_char(e."occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
--> statement-breakpoint
UPDATE "shipments" s SET
  "last_event_at" = (SELECT max(e."occurred_at") FROM "shipment_events" e WHERE e."shipment_id" = s."id"),
  "delivered_at" = CASE WHEN s."delivered_at" IS NULL THEN NULL ELSE coalesce((SELECT min(e."occurred_at") FROM "shipment_events" e WHERE e."shipment_id" = s."id" AND e."status" = s."status" AND e."source" = 'poll'), s."delivered_at") END,
  "last_sync_at" = NULL
WHERE s."provider" = 'quickpost' AND EXISTS (SELECT 1 FROM "shipment_events" e WHERE e."shipment_id" = s."id" AND e."source" = 'poll');
