-- Speed (owner 2026-12-17): lookups that had no index read the whole table each time, slower with every new order.
-- Indexes only: no table, column or row is changed. Rollback: rollback/0116_speed_indexes.down.sql
CREATE INDEX IF NOT EXISTS "shipments_order_created" ON "shipments" ("order_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipments_status_created" ON "shipments" ("status", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipments_quote" ON "shipments" ("quote_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipment_events_shipment_at" ON "shipment_events" ("shipment_id", "occurred_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "packages_order" ON "packages" ("order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_created" ON "orders" ("created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "warehouses_org" ON "warehouses" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_org" ON "users" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_user" ON "sessions" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_orders_org_status" ON "store_orders" ("org_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_orders_shipping_order" ON "store_orders" ("shipping_order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_products_org" ON "store_products" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_product_variants_org" ON "store_product_variants" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "in_app_alerts_org_created" ON "in_app_alerts" ("org_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "weight_disputes_org_status" ON "weight_disputes" ("org_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cod_confirmations_org" ON "cod_confirmations" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kyc_documents_org" ON "kyc_documents" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ndr_cases_org_status" ON "ndr_cases" ("org_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ndr_cases_shipment" ON "ndr_cases" ("shipment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "whatsapp_messages_order" ON "whatsapp_messages" ("order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_entries_ref" ON "ledger_entries" ("ref_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_target" ON "audit_log" ("target_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_due" ON "jobs" ("run_at") WHERE "status" = 'queued';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_running" ON "jobs" ("run_at") WHERE "status" = 'running';
