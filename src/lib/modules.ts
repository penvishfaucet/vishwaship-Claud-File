/**
 * Feature modules that Admin can switch on/off globally, per plan, or per customer.
 * `default` = enabled when no plan/override says otherwise.
 * `needsPlan` = only available through an active subscription plan (or an explicit customer override).
 */
export const MODULES = [
  { key: "warehouses", label: "Warehouses & pickup addresses", default: true, needsPlan: false },
  { key: "reports", label: "Reports & downloads", default: true, needsPlan: false },
  { key: "tracking", label: "Shipment tracking", default: true, needsPlan: false },
  { key: "branded_tracking", label: "Branded tracking page", default: true, needsPlan: false },
  { key: "bulk_upload", label: "Bulk order upload", default: true, needsPlan: false },
  { key: "store_channels", label: "Store channels (Shopify / WooCommerce)", default: true, needsPlan: false },
  { key: "api_integration", label: "API integration", default: true, needsPlan: false },
  { key: "whatsapp_notifications", label: "WhatsApp notifications", default: false, needsPlan: true },
  { key: "early_cod", label: "Early COD remittance (turn on only for approved accounts)", default: false, needsPlan: true },
  { key: "auto_assign", label: "Courier auto-assign rules", default: true, needsPlan: false },
  { key: "oms", label: "OMS connections", default: true, needsPlan: false },
  { key: "edd_widget", label: "EDD widget", default: true, needsPlan: false },
  { key: "online_store", label: "Online Store (website builder)", default: true, needsPlan: false },
  // AK Superfast Courier Service only (courier business): seller name + carton sizes on every order card. Turn on per customer, never globally.
  // Owner 2026-12-13: a wallet below zero blocks new bookings; ON for one trusted account = it may keep booking on credit.
  { key: "negative_wallet_credit", label: "Credit: keep booking while the wallet is negative (owner approval only)", default: false, needsPlan: true },
  { key: "order_card_seller_boxes", label: "Order card: seller (warehouse) name + box sizes in cm (AK Superfast only)", default: false, needsPlan: true },
  // Owner 2026-12-17: tried on Penvish Bath Fitting and Ganga Super Collection first (src/server/pickup-guarantee.ts, callbacks.ts).
  { key: "pickup_guarantee", label: "Pickup Guarantee: courier did not come → backup courier", default: false, needsPlan: true },
  { key: "call_me", label: "Call me: our team calls within 2 working hours", default: false, needsPlan: true },
  // Owner 2026-12-17: the owner's own account (Penvish Bath Fitting) only. It shows every price list's rates, so never switch it on for a customer.
  { key: "rate_plan_picker", label: "Rate Calculator: choose a plan (Gold, Gold Plus, Enterprise…) — own account only", default: false, needsPlan: true },
  // Owner 2026-12-17: separate system (src/server/same-day), tried on Penvish Bath Fitting first. Hidden, not locked, for everyone else.
  { key: "same_day_porter", label: "Same Day Delivery within the city via Porter", default: false, needsPlan: true },
  // Owner 2026-12-27: a chosen account may recharge any amount, online and Manual UPI (no ₹500 and no plan minimum).
  { key: "any_amount_recharge", label: "Wallet recharge of any amount (no ₹500 minimum)", default: false, needsPlan: true },
  // Owner 2026-12-26: chosen accounts add their own margin; every rate shows it, the breakup is hidden until opened, and they make their own receipts.
  { key: "franchise_lite", label: "Franchise Lite: own margin on every rate, hidden price breakup, own receipts", default: false, needsPlan: true },
  // Owner 2026-12-29: the account's own CRM (src/server/client-crm), tried on Penvish Bath Fitting and Ganga Super Collection first; for every customer since 2026-12-30.
  { key: "client_crm", label: "Own CRM: leads, calling, sales staff, Meta lead forms and WhatsApp", default: true, needsPlan: false },
] as const;

export type ModuleKey = (typeof MODULES)[number]["key"];

/** Notification events a plan can include. */
export const NOTIFICATION_EVENTS = [
  { key: "whatsapp:out_for_delivery", label: "WhatsApp — Out for Delivery", module: "whatsapp_notifications" },
  { key: "whatsapp:cod_confirmation", label: "WhatsApp — COD Confirmation (Confirm / Cancel)", module: "whatsapp_notifications" },
  { key: "whatsapp:ndr_confirmation", label: "WhatsApp — Failed delivery (NDR): Deliver again / Return", module: "whatsapp_notifications" },
  { key: "whatsapp:order_placed", label: "WhatsApp — Order placed", module: "whatsapp_notifications" },
  { key: "whatsapp:pickup_pending", label: "WhatsApp — Pickup scheduled", module: "whatsapp_notifications" },
  { key: "whatsapp:picked_up", label: "WhatsApp — Picked up", module: "whatsapp_notifications" },
  { key: "whatsapp:in_transit", label: "WhatsApp — In transit", module: "whatsapp_notifications" },
  { key: "whatsapp:delivered", label: "WhatsApp — Delivered", module: "whatsapp_notifications" },
  { key: "whatsapp:cancelled", label: "WhatsApp — Order cancelled", module: "whatsapp_notifications" },
  { key: "whatsapp:review_request", label: "WhatsApp — Review request after delivery", module: "whatsapp_notifications" },
  { key: "whatsapp:cart_recovery", label: "WhatsApp — Abandoned cart recovery (marketing)", module: "whatsapp_notifications" },
  { key: "whatsapp:store_promo", label: "WhatsApp — Weekly offers to Online Store buyers (marketing)", module: "whatsapp_notifications" },
  { key: "whatsapp:store_order_accepted", label: "WhatsApp — Online Store: order confirmed", module: "whatsapp_notifications" },
  { key: "whatsapp:store_order_cancelled", label: "WhatsApp — Online Store: order cancelled", module: "whatsapp_notifications" },
  { key: "whatsapp:store_order_dispatched", label: "WhatsApp — Online Store: order dispatched", module: "whatsapp_notifications" },
] as const;

export type NotificationEventKey = (typeof NOTIFICATION_EVENTS)[number]["key"];

export const moduleLabel = (k: string) => MODULES.find((m) => m.key === k)?.label ?? k;
