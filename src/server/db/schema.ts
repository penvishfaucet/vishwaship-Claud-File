/**
 * Vishwaship schema. Money = bigint paise (mode "number"; safe up to ~9e13 rupees).
 * Percentages = integer basis points. Weights = integer grams. Dimensions = integer millimetres.
 * Every tenant-owned table carries org_id; queries go through tenant-scoped helpers.
 */
import { sql } from "drizzle-orm";
import {
  customType,
  bigint, boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () => text("id").primaryKey();
const ts = (n: string) => timestamp(n, { withTimezone: true });
const created = () => ts("created_at").notNull().default(sql`now()`);
const paise = (n: string) => bigint(n, { mode: "number" });

// ---------- identity ----------
export const staffRole = pgEnum("staff_role", ["owner", "operations", "finance", "support", "readonly", "sales", "ca", "manager", "marketing", "hr"]);
export const kycStatus = pgEnum("kyc_status", ["not_started", "pending", "approved", "changes_requested", "rejected"]);

export const orgs = pgTable("orgs", {
  id: id(),
  /** Merchant ID: 6 digits, given once by the database, never edited (migration 0128). Shown to the customer; staff search with it. */
  merchantId: text("merchant_id").notNull().default(sql`(100000 + (nextval('merchant_no') * 387973) % 900000)::text`),
  name: text("name").notNull(),
  businessName: text("business_name").notNull(),
  gstin: text("gstin"),
  /** Legal name as registered for GST (printed as "Bill to" on Vishwaship tax invoices); null = business name. Migration 0105. */
  gstLegalName: text("gst_legal_name"),
  expectedMonthlyVolume: text("expected_monthly_volume"),
  /** Parcels per day, as told at sign-up / on /welcome/ (one of DAILY_PARCELS). */
  dailyParcels: text("daily_parcels"),
  status: text("status").notNull().default("active"), // active | suspended
  kycStatus: kycStatus("kyc_status").notNull().default("not_started"),
  bankAccountMasked: text("bank_account_masked"),
  bankIfsc: text("bank_ifsc"),
  /** Complete Your Profile: { line1, line2, city, state, pincode }. */
  address: jsonb("address"),
  profileCompletedAt: ts("profile_completed_at"),
  /** Franchise this customer belongs to (signed up via its referral link, or linked by an admin). */
  franchiseId: text("franchise_id"),
  franchiseLinkedAt: ts("franchise_linked_at"),
  /** referral | admin */
  franchiseLinkSource: text("franchise_link_source"),
  /** Franchise campaign the customer signed up from (tracked link ?c=), migration 0057. */
  franchiseCampaignId: text("franchise_campaign_id"),
  /** Salesman (staff user) who converted this customer from a CRM lead, and since when (migration 0074). */
  salesUserId: text("sales_user_id"),
  salesFrom: ts("sales_from"),
  createdAt: created(),
}, (t) => [uniqueIndex("orgs_merchant_id").on(t.merchantId), index("orgs_franchise").on(t.franchiseId), index("orgs_sales_user").on(t.salesUserId)]);

export const users = pgTable("users", {
  id: id(),
  kind: text("kind").notNull(), // customer | staff | franchise
  orgId: text("org_id").references(() => orgs.id), // null for staff
  name: text("name").notNull(),
  email: text("email"),
  mobile: text("mobile"),
  emailVerifiedAt: ts("email_verified_at"),
  mobileVerifiedAt: ts("mobile_verified_at"),
  /** Google account id (OpenID "sub") once Continue with Google is linked. */
  googleSub: text("google_sub"),
  passwordHash: text("password_hash"),
  mustResetPassword: boolean("must_reset_password").notNull().default(false),
  /** Staff password rules (migration 0136): last change and the hashes of earlier passwords. */
  passwordChangedAt: ts("password_changed_at"),
  passwordHistory: jsonb("password_history").notNull().default([]),
  staffRole: staffRole("staff_role"),
  /** More roles of the same person (migration 0140): what they may open is all roles together. */
  extraRoles: jsonb("extra_roles").$type<string[]>().notNull().default([]),
  mfaSecretEnc: text("mfa_secret_enc"),
  mfaEnabled: boolean("mfa_enabled").notNull().default(false),
  active: boolean("active").notNull().default(true),
  /** Per-user UI preferences (e.g. Orders table columns). Never security-relevant. */
  prefs: jsonb("prefs").notNull().default({}),
  createdAt: created(),
}, (t) => [
  uniqueIndex("users_email_kind").on(t.kind, t.email),
  uniqueIndex("users_mobile_kind").on(t.kind, t.mobile),
  uniqueIndex("users_google_sub").on(t.googleSub),
]);

export const sessions = pgTable("sessions", {
  id: id(), // sha256 of the cookie token
  userId: text("user_id").notNull().references(() => users.id),
  createdAt: created(),
  expiresAt: ts("expires_at").notNull(),
  revokedAt: ts("revoked_at"),
  mfaPassed: boolean("mfa_passed").notNull().default(false),
  impersonatorId: text("impersonator_id"), // staff user id when an admin uses "Login as customer"
  /** staff | franchise: who opened this customer session for the customer (migration 0055; null = staff for old rows). */
  impersonatorKind: text("impersonator_kind"),
  ip: text("ip"),
  userAgent: text("user_agent"),
});

export const oneTimeTokens = pgTable("one_time_tokens", {
  id: id(), // sha256 of token
  userId: text("user_id").notNull().references(() => users.id),
  purpose: text("purpose").notNull(), // password_setup | password_reset | email_verify | staff_invite
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: created(),
});

export const otpChallenges = pgTable("otp_challenges", {
  id: id(),
  target: text("target").notNull(), // mobile or email
  purpose: text("purpose").notNull(), // login | pickup_mobile | signup
  codeHash: text("code_hash").notNull(),
  attempts: integer("attempts").notNull().default(0),
  expiresAt: ts("expires_at").notNull(),
  verifiedAt: ts("verified_at"),
  createdAt: created(),
});

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  windowStart: ts("window_start").notNull(),
});

export const auditLog = pgTable("audit_log", {
  id: id(),
  actorUserId: text("actor_user_id"),
  actorKind: text("actor_kind").notNull(), // staff | customer | system | api_key
  orgId: text("org_id"),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  details: jsonb("details"),
  /** Internal portal (migration 0083): state before / after the change, and the reason given for an override. */
  before: jsonb("before"),
  after: jsonb("after"),
  reason: text("reason"),
  createdAt: created(),
}, (t) => [index("audit_org_created").on(t.orgId, t.createdAt)]);

// ---------- KYC ----------
export const kycDocuments = pgTable("kyc_documents", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  docType: text("doc_type").notNull(), // aadhaar | pan | cancelled_cheque | gst_certificate
  storageKey: text("storage_key").notNull(), // private object key, never a public URL
  mime: text("mime").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  maskedNumber: text("masked_number"),
  status: kycStatus("status").notNull().default("pending"),
  reviewerId: text("reviewer_id"),
  reviewReason: text("review_reason"),
  reviewedAt: ts("reviewed_at"),
  createdAt: created(),
});

// ---------- warehouses ----------
export const warehouses = pgTable("warehouses", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  label: text("label").notNull(),
  contactName: text("contact_name").notNull(),
  mobile: text("mobile").notNull(),
  mobileVerifiedAt: ts("mobile_verified_at"),
  line1: text("line1").notNull(),
  line2: text("line2"),
  pincode: text("pincode").notNull(),
  city: text("city").notNull(),
  state: text("state").notNull(),
  email: text("email"),
  code: text("code"), // short human ID shown in lists (e.g. W1001)
  active: boolean("active").notNull().default(true),
  isDefault: boolean("is_default").notNull().default(false),
  createdBy: text("created_by"),
  deactivatedAt: ts("deactivated_at"),
  updatedAt: ts("updated_at"),
  createdAt: created(),
});

/** Courier-side registration is tracked separately from Vishwaship activation. */
export const warehouseProviderSync = pgTable("warehouse_provider_sync", {
  id: id(),
  warehouseId: text("warehouse_id").notNull().references(() => warehouses.id),
  providerAccountId: text("provider_account_id").notNull(),
  providerWarehouseRef: text("provider_warehouse_ref"),
  status: text("status").notNull(), // pending | registered | failed
  lastError: text("last_error"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("wps_wh_acct").on(t.warehouseId, t.providerAccountId)]);

// ---------- providers ----------
export const providerAccounts = pgTable("provider_accounts", {
  id: id(),
  adapter: text("adapter").notNull(), // shipmozo | delhivery_b2c | delhivery_b2b | shiprocket | razorpay | wati | resend | smtp | sms | generic_http
  category: text("category").notNull(), // shipping | payments | messaging | email
  label: text("label").notNull(),
  mode: text("mode").notNull().default("test"), // test | live
  status: text("status").notNull().default("disabled"), // enabled (Active) | disabled (setup / verification) | paused (no new quotes or bookings; tracking continues) | archived
  priority: integer("priority").notNull().default(100),
  configPublic: jsonb("config_public").notNull().default({}), // non-secret settings
  secretsEnc: text("secrets_enc"), // AES-GCM blob; write-only from the UI
  secretsHint: jsonb("secrets_hint"), // masked hints, e.g. {"publicKey":"pk_…9f2a"}
  capabilities: jsonb("capabilities").notNull().default({}), // capability -> verification state
  lastTestAt: ts("last_test_at"),
  lastTestOk: boolean("last_test_ok"),
  lastTestMessage: text("last_test_message"),
  lastSuccessAt: ts("last_success_at"),
  createdAt: created(),
});

// ---------- pricing ----------
export const markupRules = pgTable("markup_rules", {
  id: id(),
  provider: text("provider").notNull(), // "shipmozo"
  orgId: text("org_id"), // null = global default
  bps: integer("bps").notNull(),
  version: integer("version").notNull(),
  effectiveFrom: ts("effective_from").notNull(),
  clearedAt: ts("cleared_at"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("markup_provider_org").on(t.provider, t.orgId)]);

export const pricingSettings = pgTable("pricing_settings", {
  key: text("key").primaryKey(), // gst_bps | b2b_threshold_grams | component_rules
  value: jsonb("value").notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

/**
 * Owner-named price lists (Admin → Pricing → Price lists, owner 2026-12-11): a margin % per courier-partner key
 * (CLIENT_MARGIN_PROVIDERS keys + "*" = all others). The default list's margins are the provider defaults in
 * markup_rules; activating a list on an account copies it into that account's own margins (src/server/pricing/price-lists.ts).
 */
export const priceLists = pgTable("price_lists", {
  id: id(),
  name: text("name").notNull(),
  margins: jsonb("margins").notNull(), // { "*": 1000, "velocity": 1800, ... } in bps
  isDefault: boolean("is_default").notNull().default(false),
  /** zone (zone-wise rates) | flat (all-India Flat rate plan, owner 2026-12-13). Migration 0106. */
  kind: text("kind").notNull().default("zone"),
  version: integer("version").notNull().default(1),
  createdBy: text("created_by"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
  archivedAt: ts("archived_at"),
});

/** Public indicative zone rate card (marketing). Never used for booking prices. */
export const publicRateCard = pgTable("public_rate_card", {
  id: id(),
  zone: text("zone").notNull(),
  description: text("description").notNull(),
  firstSlabGrams: integer("first_slab_grams").notNull(),
  firstSlabPaise: paise("first_slab_paise").notNull(),
  additionalSlabGrams: integer("additional_slab_grams").notNull(),
  additionalSlabPaise: paise("additional_slab_paise").notNull(),
  sort: integer("sort").notNull().default(0),
});

export const quotes = pgTable("quotes", {
  id: id(),
  orgId: text("org_id"), // null for public quotes
  providerAccountId: text("provider_account_id"),
  provider: text("provider").notNull(),
  carrierCode: text("carrier_code").notNull(),
  serviceName: text("service_name").notNull(),
  mode: text("mode").notNull(),
  request: jsonb("request").notNull(),
  priced: jsonb("priced").notNull(), // full PricedQuote snapshot incl. cost, markup rule + version
  totalPaise: paise("total_paise").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: created(),
});

// ---------- orders & shipments ----------
export const orders = pgTable("orders", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  orderNumber: text("order_number").notNull(),
  source: text("source").notNull().default("manual"), // manual | bulk | api | shopify | woocommerce | cscart | amazon | flipkart | meesho | custom | online_store
  externalStoreId: text("external_store_id"),
  externalOrderId: text("external_order_id"),
  status: text("status").notNull().default("draft"),
  // draft | ready | cod_hold | booking | booked | cancelled | booking_failed | needs_reconcile
  mode: text("mode").notNull(), // B2C | B2B
  direction: text("direction").notNull().default("forward"), // forward | reverse
  paymentType: text("payment_type").notNull(), // prepaid | cod
  codAmountPaise: paise("cod_amount_paise").notNull().default(0), // buyer collection, never marked up
  declaredValuePaise: paise("declared_value_paise").notNull(),
  warehouseId: text("warehouse_id").references(() => warehouses.id),
  /** Copy of the pickup address at order time, so later warehouse edits never change history. */
  pickupSnapshot: jsonb("pickup_snapshot"),
  consignee: jsonb("consignee").notNull(), // name, mobile, address, pincode, city, state
  products: jsonb("products").notNull().default([]),
  invoiceNumber: text("invoice_number"),
  ewayBill: text("eway_bill"),
  buyerGstin: text("buyer_gstin"),
  /** Create Order extras: referenceId, orderDate, altMobile, billing, shippingChargesPaise, packageType, rovType, invoice totals. */
  meta: jsonb("meta").notNull().default({}),
  /** Hidden from active Orders tabs (Archive tab). Never deletes anything. */
  archivedAt: ts("archived_at"),
  createdAt: created(),
}, (t) => [
  uniqueIndex("orders_org_number").on(t.orgId, t.orderNumber),
  uniqueIndex("orders_store_ext").on(t.orgId, t.externalStoreId, t.externalOrderId),
  index("orders_org_created").on(t.orgId, t.createdAt),
]);

export const packages = pgTable("packages", {
  id: id(),
  orderId: text("order_id").notNull().references(() => orders.id),
  count: integer("count").notNull(),
  lengthMm: integer("length_mm").notNull(),
  breadthMm: integer("breadth_mm").notNull(),
  heightMm: integer("height_mm").notNull(),
  actualWeightGrams: integer("actual_weight_grams").notNull(), // per box
});

export const shipments = pgTable("shipments", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  orderId: text("order_id").notNull().references(() => orders.id),
  providerAccountId: text("provider_account_id").notNull(),
  provider: text("provider").notNull(),
  carrierCode: text("carrier_code").notNull(),
  carrierName: text("carrier_name").notNull(),
  serviceName: text("service_name").notNull(),
  providerOrderRef: text("provider_order_ref"),
  awb: text("awb"), // only ever set from a provider response
  /** Unguessable reference for public/branded tracking links (never the AWB). */
  publicRef: text("public_ref").unique(),
  lrNumber: text("lr_number"),
  pieceIds: jsonb("piece_ids"),
  bookingStatus: text("booking_status").notNull(), // pending | confirmed | failed | ambiguous | cancelled
  pickupStatus: text("pickup_status").notNull().default("not_scheduled"),
  labelStatus: text("label_status").notNull().default("not_generated"),
  status: text("status").notNull().default("booked"), // normalized tracking status
  quoteId: text("quote_id").notNull(),
  /** Franchise the customer belonged to when this was booked (set by a DB trigger on insert, migration 0060). */
  franchiseId: text("franchise_id"),
  sellPaise: paise("sell_paise").notNull(),
  /** Franchise Lite: the account's own margin when this was booked (GST included). Shown to the account only, never charged by us. Migration 0141. */
  liteMarginPaise: paise("lite_margin_paise").notNull().default(0),
  costPaise: paise("cost_paise").notNull(),
  /** Carrier-confirmed pre-tax charge (when the carrier reports it) and the check against the quoted cost: ok / higher / resolved. */
  carrierChargePaise: paise("carrier_charge_paise"),
  chargeCheck: text("charge_check"),
  reservationId: text("reservation_id"),
  /** sender (Prepaid/COD) | receiver (FOD: freight collected from the receiver at delivery) */
  freightPayer: text("freight_payer").notNull().default("sender"),
  /** FOD: freight the courier collects from the receiver (paise), as shown before booking. */
  receiverFreightPaise: paise("receiver_freight_paise").notNull().default(0),
  fodStatus: text("fod_status"), // pending_collection | collected | settled | disputed
  pickupRef: text("pickup_ref"),
  pickupRequestId: text("pickup_request_id"),
  pickupAgentName: text("pickup_agent_name"),
  pickupAgentPhone: text("pickup_agent_phone"),
  pickupDate: ts("pickup_date"),
  chargeableWeightGrams: integer("chargeable_weight_grams").notNull(),
  carrierWeightGrams: integer("carrier_weight_grams"),
  etaDate: ts("eta_date"),
  /** true = the courier gave etaDate; false = our own estimate. */
  etaByCourier: boolean("eta_by_courier").notNull().default(false),
  lastEventAt: ts("last_event_at"),
  /** Latest carrier scan location (separate from the delivery address). */
  lastLocation: text("last_location"),
  deliveredAt: ts("delivered_at"),
  /** Tracking sync health: last successful pull/push, last error, consecutive failures. */
  lastSyncAt: ts("last_sync_at"),
  lastSyncError: text("last_sync_error"),
  syncFailures: integer("sync_failures").notNull().default(0),
  createdAt: created(),
}, (t) => [
  uniqueIndex("shipments_awb").on(t.provider, t.awb),
  index("shipments_provider_ref").on(t.providerOrderRef),
  index("shipments_lr").on(t.lrNumber),
  index("shipments_org_status").on(t.orgId, t.status),
]);

/**
 * Past shipments from the courier partners' own records (API pull or panel export), for the risk ratio at booking:
 * delivery PIN, courier, outcome (delivered | rto | lost | cancelled | open), COD, buyer mobile as sha256 (never the
 * number). Rows whose AWB is also in shipments are ignored there (counted once).
 */
export const partnerShipments = pgTable("partner_shipments", {
  id: id(),
  provider: text("provider").notNull(),
  awb: text("awb").notNull(),
  pincode: text("pincode").notNull(),
  mobileHash: text("mobile_hash"),
  cod: boolean("cod").notNull().default(false),
  carrierKey: text("carrier_key").notNull(),
  carrierName: text("carrier_name").notNull(),
  outcome: text("outcome").notNull(),
  picked: boolean("picked").notNull().default(false),
  bookedAt: ts("booked_at"),
  source: text("source").notNull(), // api | file
  importedAt: ts("imported_at").notNull().default(sql`now()`),
}, (t) => [
  uniqueIndex("partner_shipments_awb").on(t.provider, t.awb),
  index("partner_shipments_pin").on(t.pincode),
  index("partner_shipments_mobile").on(t.mobileHash),
]);

/** Courier pickup request (PR): one per pickup address + date + courier account; covers one or more shipments. */
export const pickupRequests = pgTable("pickup_requests", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  warehouseId: text("warehouse_id").notNull().references(() => warehouses.id),
  providerAccountId: text("provider_account_id").notNull(),
  pickupDate: text("pickup_date").notNull(), // YYYY-MM-DD (IST)
  providerRef: text("provider_ref"), // the courier's PR / pickup ID
  status: text("status").notNull(), // requested | auto | failed | cancelled
  shipmentIds: jsonb("shipment_ids").notNull().default([]),
  packageCount: integer("package_count").notNull().default(0),
  agentName: text("agent_name"),
  agentPhone: text("agent_phone"),
  lastError: text("last_error"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("pickup_requests_org").on(t.orgId, t.pickupDate)]);

export const shipmentEvents = pgTable("shipment_events", {
  id: id(),
  shipmentId: text("shipment_id").notNull().references(() => shipments.id),
  dedupeKey: text("dedupe_key").notNull(),
  status: text("status").notNull(),
  rawStatus: text("raw_status"),
  location: text("location"),
  occurredAt: ts("occurred_at").notNull(),
  source: text("source").notNull(), // webhook | poll | manual
  remark: text("remark"),
  createdAt: created(),
}, (t) => [uniqueIndex("shipment_events_dedupe").on(t.dedupeKey)]);

/**
 * Proof of Delivery copied from the courier into private storage (one row per delivered shipment).
 * state: pending (courier has not published it yet; retried with back-off) | available | unsupported (courier API has
 * no POD) | failed (gave up after the retry window). Customers only ever get our own copy, never the courier's URL.
 */
export const shipmentPods = pgTable("shipment_pods", {
  shipmentId: text("shipment_id").primaryKey().references(() => shipments.id),
  orgId: text("org_id").notNull(),
  state: text("state").notNull().default("pending"),
  fileKey: text("file_key"),
  fileMime: text("file_mime"),
  signatureKey: text("signature_key"),
  signatureMime: text("signature_mime"),
  receiverName: text("receiver_name"),
  receiverRelation: text("receiver_relation"),
  deliveryMode: text("delivery_mode"), // otp | pod — how the courier proved the delivery
  deliveredAt: ts("delivered_at"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: ts("next_attempt_at"),
  lastError: text("last_error"),
  fetchedAt: ts("fetched_at"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [index("shipment_pods_org").on(t.orgId), index("shipment_pods_due").on(t.state, t.nextAttemptAt)]);

/** Destination changes confirmed by the carrier (never inferred from scan locations). */
export const destinationAmendments = pgTable("destination_amendments", {
  id: id(),
  orderId: text("order_id").notNull().references(() => orders.id),
  shipmentId: text("shipment_id").notNull(),
  previous: jsonb("previous").notNull(),
  next: jsonb("next").notNull(),
  source: text("source").notNull(), // webhook | poll
  dedupeKey: text("dedupe_key").notNull().unique(),
  occurredAt: ts("occurred_at").notNull(),
  createdAt: created(),
});

export const ndrCases = pgTable("ndr_cases", {
  id: id(),
  orgId: text("org_id").notNull(),
  shipmentId: text("shipment_id").notNull().references(() => shipments.id),
  kind: text("kind").notNull(), // ndr | rto
  reason: text("reason"),
  attempt: integer("attempt").notNull().default(1),
  deadlineAt: ts("deadline_at"),
  status: text("status").notNull().default("open"), // open | action_requested | acknowledged | closed
  requestedAction: text("requested_action"), // reattempt | update_address | rto
  requestPayload: jsonb("request_payload"),
  createdAt: created(),
});

export const weightDisputes = pgTable("weight_disputes", {
  id: id(),
  orgId: text("org_id").notNull(),
  shipmentId: text("shipment_id").notNull().references(() => shipments.id),
  declaredGrams: integer("declared_grams").notNull(),
  carrierGrams: integer("carrier_grams").notNull(),
  revisedChargeableGrams: integer("revised_chargeable_grams").notNull(),
  chargePaise: paise("charge_paise").notNull(),
  evidence: jsonb("evidence").notNull().default([]),
  deadlineAt: ts("deadline_at").notNull(),
  status: text("status").notNull().default("open"), // open | disputed | accepted | waived | charged
  resolution: text("resolution"),
  /** csv (courier report import) | api (courier tracking reply) | manual | seed */
  source: text("source").notNull().default("manual"),
  /** Chargeable weight the client was billed for at booking. */
  bookedChargeableGrams: integer("booked_chargeable_grams"),
  /** Extra pre-tax amount the courier billed Vishwaship, when the courier report states it. */
  courierExtraPaise: paise("courier_extra_paise"),
  /** Calculation breakdown (before / after cost, client price, GST, markup) shown to the client and Admin. */
  calc: jsonb("calc"),
  chargedAt: ts("charged_at"),
  createdAt: created(),
}, (t) => [index("weight_disputes_shipment").on(t.shipmentId), index("weight_disputes_status_deadline").on(t.status, t.deadlineAt)]);

/** Weight / size photos of the packed parcel, taken by the customer before pickup. Files in private storage; deleted 4 days after delivery. Migration 0148. */
export const parcelPhotos = pgTable("parcel_photos", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  orderId: text("order_id").notNull().references(() => orders.id),
  shipmentId: text("shipment_id").notNull().references(() => shipments.id),
  /** weight | size | parcel */
  kind: text("kind").notNull(),
  fileKey: text("file_key").notNull(),
  mime: text("mime").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("parcel_photos_shipment").on(t.shipmentId)]);

// ---------- wallet ----------
export const wallets = pgTable("wallets", {
  id: id(),
  orgId: text("org_id").notNull().unique().references(() => orgs.id),
  postedPaise: paise("posted_paise").notNull().default(0),
  reservedPaise: paise("reserved_paise").notNull().default(0),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const ledgerEntries = pgTable("ledger_entries", {
  id: id(),
  walletId: text("wallet_id").notNull().references(() => wallets.id),
  kind: text("kind").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  holdDeltaPaise: paise("hold_delta_paise").notNull().default(0),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  reservationId: text("reservation_id"),
  refType: text("ref_type"),
  refId: text("ref_id"),
  balanceAfterPaise: paise("balance_after_paise").notNull(),
  reservedAfterPaise: paise("reserved_after_paise").notNull(),
  memo: text("memo"),
  createdAt: created(),
}, (t) => [index("ledger_wallet_created").on(t.walletId, t.createdAt)]);

export const reservations = pgTable("reservations", {
  id: id(),
  walletId: text("wallet_id").notNull().references(() => wallets.id),
  amountPaise: paise("amount_paise").notNull(),
  status: text("status").notNull(), // open | settled | released
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const recharges = pgTable("recharges", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  /** Wallet amount to credit (the requested recharge). */
  amountPaise: paise("amount_paise").notNull(),
  currency: text("currency").notNull().default("INR"),
  /** razorpay | cashfree | manual | demo */
  method: text("method").notNull().default("razorpay"),
  /** Customer-facing reference, e.g. RR100023. */
  requestNumber: text("request_number").unique(),
  razorpayOrderId: text("razorpay_order_id").unique(),
  razorpayPaymentId: text("razorpay_payment_id").unique(),
  /** Gateway order / payment ids for non-Razorpay gateways (Cashfree order_id / cf_payment_id). */
  providerOrderId: text("provider_order_id"),
  providerPaymentId: text("provider_payment_id"),
  // payment_pending | pending_verification | info_required | credited | rejected | failed | expired | cancelled | mismatch
  // (older rows: pending → payment_pending, captured → credited)
  status: text("status").notNull().default("payment_pending"),
  /** Manual UPI: discount and payable fixed at request time (later setting changes never alter it). */
  discountBps: integer("discount_bps").notNull().default(0),
  discountPaise: paise("discount_paise").notNull().default(0),
  payablePaise: paise("payable_paise"),
  /** Customer-reported (manual) or gateway-confirmed amount received. */
  paidPaise: paise("paid_paise"),
  utr: text("utr"),
  utrDuplicate: boolean("utr_duplicate").notNull().default(false),
  paidAt: ts("paid_at"),
  proofKey: text("proof_key"),
  proofName: text("proof_name"),
  proofMime: text("proof_mime"),
  remarks: text("remarks"),
  ticketId: text("ticket_id"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [
  uniqueIndex("recharges_provider_order").on(t.method, t.providerOrderId),
  // one UTR can back only one credited manual recharge
  uniqueIndex("recharges_utr_credited").on(t.utr).where(sql`${t.status} = credited and ${t.method} = manual`),
  index("recharges_org_created").on(t.orgId, t.createdAt),
  index("recharges_status").on(t.status),
]);

/**
 * Money that reached Vishwaship's own bank account, read from the bank's credit SMS (forwarded by the owner's
 * phone) or pasted by Admin. A Manual UPI recharge with the same UTR and the exact payable amount is credited
 * automatically. Migration 0108.
 */
export const bankCredits = pgTable("bank_credits", {
  id: id(),
  /** UPI / IMPS reference from the SMS (null when the message was not a usable credit). */
  utr: text("utr"),
  amountPaise: paise("amount_paise"),
  sender: text("sender"),
  rawText: text("raw_text").notNull(),
  /** sms | paste */
  source: text("source").notNull().default("sms"),
  /** unmatched | matched | amount_mismatch | ignored */
  status: text("status").notNull().default("unmatched"),
  rechargeId: text("recharge_id"),
  note: text("note"),
  createdAt: created(),
}, (t) => [
  uniqueIndex("bank_credits_utr").on(t.utr).where(sql`${t.utr} is not null`),
  index("bank_credits_created").on(t.createdAt),
]);

/** Approval / payment history of a recharge (shown to Admin; customer-facing notes also go to the ticket). */
export const rechargeEvents = pgTable("recharge_events", {
  id: id(),
  rechargeId: text("recharge_id").notNull().references(() => recharges.id),
  action: text("action").notNull(), // created | submitted | info_requested | info_provided | approved | rejected | gateway_success | gateway_failed | flagged_duplicate_utr
  actorKind: text("actor_kind").notNull(), // customer | staff | system | gateway
  actorUserId: text("actor_user_id"),
  note: text("note"),
  createdAt: created(),
}, (t) => [index("recharge_events_rc").on(t.rechargeId, t.createdAt)]);

/** Admin notification bell (all staff; seen-state per user in users.prefs.staffAlertsSeenAt). */
export const staffAlerts = pgTable("staff_alerts", {
  id: id(),
  kind: text("kind").notNull(), // manual_recharge | recharge_info | ...
  title: text("title").notNull(),
  href: text("href"),
  perm: text("perm"), // permission needed to see it
  createdAt: created(),
}, (t) => [index("staff_alerts_created").on(t.createdAt)]);

// ---------- notifications & credits ----------
export const creditBalances = pgTable("credit_balances", {
  orgId: text("org_id").primaryKey().references(() => orgs.id),
  credits: integer("credits").notNull().default(0),
  held: integer("held").notNull().default(0),
});

export const creditEntries = pgTable("credit_entries", {
  id: id(),
  orgId: text("org_id").notNull(),
  kind: text("kind").notNull(), // purchase | hold | settle | release | waiver | adjustment
  credits: integer("credits").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  refType: text("ref_type"),
  refId: text("ref_id"),
  pricePaise: paise("price_paise"),
  gstPaise: paise("gst_paise"),
  createdAt: created(),
});

export const creditPacks = pgTable("credit_packs", {
  id: id(),
  credits: integer("credits").notNull(),
  unitPricePaise: integer("unit_price_paise").notNull(), // e.g. 25 = ₹0.25
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
});

export const notificationSettings = pgTable("notification_settings", {
  id: id(),
  orgId: text("org_id"), // null = admin default
  channel: text("channel").notNull(), // email | sms | whatsapp | webhook
  event: text("event").notNull(), // "*" = master switch
  enabled: boolean("enabled").notNull(),
  templateId: text("template_id"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("notif_org_chan_evt").on(t.orgId, t.channel, t.event)]);

export const notificationTemplates = pgTable("notification_templates", {
  id: id(),
  channel: text("channel").notNull(),
  event: text("event").notNull(),
  language: text("language").notNull().default("en"),
  body: text("body").notNull(),
  providerTemplateName: text("provider_template_name"),
  headerImage: text("header_image"), // Meta templates with a photo header: public path of the photo (/wa/<event>.jpg)
  approvalState: text("approval_state").notNull().default("draft"), // draft | submitted | approved | rejected
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const notificationDeliveries = pgTable("notification_deliveries", {
  id: id(),
  orgId: text("org_id").notNull(),
  channel: text("channel").notNull(),
  event: text("event").notNull(),
  dedupeKey: text("dedupe_key").notNull().unique(), // event id + channel + recipient
  recipientMasked: text("recipient_masked").notNull(),
  providerAccountId: text("provider_account_id"),
  providerMessageId: text("provider_message_id"),
  status: text("status").notNull(), // queued | sent | delivered | read | failed | skipped_no_credit
  creditsCharged: integer("credits_charged").notNull().default(0),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  createdAt: created(),
});

export const codConfirmations = pgTable("cod_confirmations", {
  id: id(),
  orgId: text("org_id").notNull(),
  orderId: text("order_id").notNull().unique().references(() => orders.id),
  status: text("status").notNull(),
  // pending | confirmed | rejected | no_response | needs_review | send_failed | expired
  sentAt: ts("sent_at"),
  buyerResponse: text("buyer_response"), // confirm | cancel
  cancellationStatus: text("cancellation_status"), // requested | cancelled | failed | action_required
  cancellationReason: text("cancellation_reason"),
  cancellationAt: ts("cancellation_at"),
  reminderAt: ts("reminder_at"),
  expiresAt: ts("expires_at"),
  decidedAt: ts("decided_at"),
  replyMessageId: text("reply_message_id"),
  createdAt: created(),
});

// ---------- support ----------
export const tickets = pgTable("tickets", {
  id: id(),
  orgId: text("org_id").notNull(),
  number: text("number").notNull().unique(),
  category: text("category").notNull(),
  subject: text("subject").notNull(),
  shipmentId: text("shipment_id"),
  awb: text("awb"),
  orderId: text("order_id"),
  orderNumber: text("order_number"),
  status: text("status").notNull().default("open"),
  /** Client submission key: a retried / double-clicked "Save" returns the same ticket. */
  idemKey: text("idem_key"),
  /** Customer's rating of the support (1–5) and comment, asked when the ticket is resolved / closed. */
  rating: integer("rating"),
  feedback: text("feedback"),
  ratedAt: timestamp("rated_at", { withTimezone: true }),
  /** Support Chat (0076): when the customer / our team last read the conversation (unread counts, blue ✓✓). */
  customerReadAt: timestamp("customer_read_at", { withTimezone: true }),
  staffReadAt: timestamp("staff_read_at", { withTimezone: true }),
  /** Support Chat: the quick reply the customer picked (delay, weight, ndr, cod, pickup, other). */
  chatTopic: text("chat_topic"),
  /** "typing…" for the customer (0118): until when a reply from our side is being written. */
  typingUntil: timestamp("typing_until", { withTimezone: true }),
  /** The running ticket about the same complaint that this one repeats (0119): the work goes on there, not here. */
  duplicateOf: text("duplicate_of"),
  /** Phase 3 (0086): which team handles it, how urgent, when the first reply is due and when it was given. All optional. */
  team: text("team"),
  priority: text("priority"),
  slaDueAt: timestamp("sla_due_at", { withTimezone: true }),
  /** TicketCare (0114): who the open ticket waits for, why it is not closed and the next step, written by the support agent. */
  care: jsonb("care"),
  firstResponseAt: timestamp("first_response_at", { withTimezone: true }),
  assignedTo: text("assigned_to"),
  /** Support boxes (0151): the kind of problem (lib/support-boxes.ts) and who chose it: rule, ai or staff. */
  box: text("box"),
  boxBy: text("box_by"),
  createdAt: created(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("tickets_box_status").on(t.box, t.status), uniqueIndex("tickets_org_idem").on(t.orgId, t.idemKey), index("tickets_org_status").on(t.orgId, t.status), index("tickets_category_updated").on(t.category, t.updatedAt)]);

export const ticketMessages = pgTable("ticket_messages", {
  id: id(),
  ticketId: text("ticket_id").notNull().references(() => tickets.id),
  authorUserId: text("author_user_id").notNull(),
  authorKind: text("author_kind").notNull(),
  body: text("body").notNull(),
  attachments: jsonb("attachments").notNull().default([]),
  /** Client message key: a retried send never creates a second message. */
  clientId: text("client_id"),
  createdAt: created(),
}, (t) => [uniqueIndex("ticket_messages_client").on(t.ticketId, t.clientId), index("ticket_messages_ticket_created").on(t.ticketId, t.createdAt)]);

/**
 * Courier Tickets (0078): a ticket Vishwaship raises WITH the booking partner (Velocity, Shipmozo, Delhivery,
 * Shiprocket …) about one AWB. None of the partners has a ticket API, so it is e-mailed to the partner's
 * support address saved in Admin → Courier Tickets; the partner's own ticket number can be noted afterwards.
 */
export const courierTickets = pgTable("courier_tickets", {
  id: id(),
  number: text("number").notNull().unique(),
  shipmentId: text("shipment_id").notNull().references(() => shipments.id),
  orgId: text("org_id").notNull(),
  /** Booking partner adapter (velocity, shipmozo, delhivery_b2b …) and its display name at the time. */
  provider: text("provider").notNull(),
  partnerName: text("partner_name").notNull(),
  awb: text("awb"),
  issue: text("issue").notNull(),
  note: text("note").notNull().default(""),
  /** [{ key, name, mime, size, kind }] — proof files, stored privately and attached to the e-mail. */
  attachments: jsonb("attachments").notNull().default([]),
  /** open | closed */
  status: text("status").notNull().default("open"),
  /** The partner's own ticket number (e.g. Velocity #128637), typed in by staff. */
  partnerRef: text("partner_ref"),
  /** Every e-mail sent for this ticket: [{ at, to[], kind: "new" | "reminder", by }]. */
  sends: jsonb("sends").notNull().default([]),
  lastError: text("last_error"),
  createdBy: text("created_by").notNull(),
  closedAt: ts("closed_at"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [index("courier_tickets_shipment").on(t.shipmentId), index("courier_tickets_status_updated").on(t.status, t.updatedAt), index("courier_tickets_provider").on(t.provider)]);

export const inAppAlerts = pgTable("in_app_alerts", {
  id: id(),
  orgId: text("org_id").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  href: text("href"),
  readAt: ts("read_at"),
  /** Set once the Android push for this alert was dispatched (or skipped): each alert is pushed at most once. */
  pushedAt: ts("pushed_at"),
  createdAt: created(),
});

// ---------- store integrations ----------
export const storeConnections = pgTable("store_connections", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  platform: text("platform").notNull(), // shopify | woocommerce | cscart | amazon | flipkart
  storeUrl: text("store_url").notNull(), // https://shop.myshopify.com or https://store.example.com
  credentialsEnc: text("credentials_enc").notNull(), // write-only
  credentialsHint: text("credentials_hint"),
  status: text("status").notNull().default("connected"), // connected | error | disconnected
  warehouseId: text("warehouse_id").references(() => warehouses.id),
  defaultPackage: jsonb("default_package").notNull().default({ lengthCm: 20, breadthCm: 15, heightCm: 10, weightKg: 0.5 }),
  autoSync: boolean("auto_sync").notNull().default(false),
  pushTracking: boolean("push_tracking").notNull().default(true),
  lastSyncAt: ts("last_sync_at"),
  lastError: text("last_error"),
  createdAt: created(),
}, (t) => [uniqueIndex("store_conn_org_url").on(t.orgId, t.storeUrl)]);

export const storeImportLog = pgTable("store_import_log", {
  id: id(),
  connectionId: text("connection_id").notNull().references(() => storeConnections.id),
  runId: text("run_id").notNull(),
  externalOrderId: text("external_order_id").notNull(),
  externalOrderName: text("external_order_name"),
  outcome: text("outcome").notNull(), // imported | duplicate | error | skipped
  message: text("message"),
  orderId: text("order_id"),
  createdAt: created(),
}, (t) => [index("store_import_conn").on(t.connectionId, t.createdAt)]);

// ---------- developer API & webhooks ----------
export const apiKeys = pgTable("api_keys", {
  id: id(), // public key id, e.g. vsk_live_xxx
  orgId: text("org_id"), // null for admin service accounts
  label: text("label").notNull(),
  secretHash: text("secret_hash").notNull(),
  scopes: jsonb("scopes").notNull(),
  expiresAt: ts("expires_at"),
  revokedAt: ts("revoked_at"),
  lastUsedAt: ts("last_used_at"),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
  /** Safety limits (0123): empty list = any IP. */
  allowedIps: jsonb("allowed_ips").notNull().default([]),
  dailyOrderLimit: integer("daily_order_limit").notNull().default(500),
  maxOrderValuePaise: paise("max_order_value_paise").notNull().default(10_000_000),
  /** off | rules | cheapest — book new API orders at once. */
  autoBook: text("auto_book").notNull().default("off"),
});

export const idempotencyRecords = pgTable("idempotency_records", {
  key: text("key").primaryKey(), // org + api key + Idempotency-Key header
  requestHash: text("request_hash").notNull(),
  responseStatus: integer("response_status"),
  responseBody: jsonb("response_body"),
  createdAt: created(),
});

export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: id(),
  orgId: text("org_id").notNull(),
  url: text("url").notNull(),
  secretEnc: text("secret_enc").notNull(),
  events: jsonb("events").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
});

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: id(),
  endpointId: text("endpoint_id").notNull().references(() => webhookEndpoints.id),
  eventId: text("event_id").notNull(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull(), // pending | delivered | failed | dead
  attempts: integer("attempts").notNull().default(0),
  lastStatusCode: integer("last_status_code"),
  nextAttemptAt: ts("next_attempt_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("wh_deliv_ep_evt").on(t.endpointId, t.eventId)]);

export const inboundEvents = pgTable("inbound_events", {
  id: id(),
  provider: text("provider").notNull(),
  dedupeKey: text("dedupe_key").notNull().unique(),
  verified: boolean("verified").notNull(),
  payloadRedacted: jsonb("payload_redacted").notNull(),
  processedAt: ts("processed_at"),
  error: text("error"),
  createdAt: created(),
});

export const jobs = pgTable("jobs", {
  id: id(),
  queue: text("queue").notNull(),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("queued"), // queued | running | done | failed | dead
  attempts: integer("attempts").notNull().default(0),
  runAt: ts("run_at").notNull().default(sql`now()`),
  lastError: text("last_error"),
  dedupeKey: text("dedupe_key").unique(),
  createdAt: created(),
});

// ---------- subscriptions & feature access ----------
export const plans = pgTable("plans", {
  id: id(),
  name: text("name").notNull(),
  description: text("description"),
  pricePaise: paise("price_paise").notNull().default(0),
  billingPeriodDays: integer("billing_period_days").notNull().default(30),
  modules: jsonb("modules").notNull().default([]), // module keys included
  events: jsonb("events").notNull().default([]), // notification events included (e.g. whatsapp:out_for_delivery)
  active: boolean("active").notNull().default(true),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
  createdAt: created(),
});

export const orgSubscriptions = pgTable("org_subscriptions", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  planId: text("plan_id").notNull().references(() => plans.id),
  status: text("status").notNull().default("active"), // active | cancelled
  startsAt: ts("starts_at").notNull().default(sql`now()`),
  expiresAt: ts("expires_at"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("org_sub_org").on(t.orgId)]);

/** scope=global (orgId null) or scope=org. An org override beats the plan; global default beats module default. */
export const featureOverrides = pgTable("feature_overrides", {
  id: id(),
  orgId: text("org_id"),
  module: text("module").notNull(),
  enabled: boolean("enabled").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("feature_override_scope").on(t.orgId, t.module)]);

// ---------- pickup guarantee + call me (owner 2026-12-17) ----------
/** One row per shipment of an account with "pickup_guarantee": backup courier, the question asked, and the switch. */
export const pickupGuarantees = pgTable("pickup_guarantees", {
  id: id(),
  orgId: text("org_id").notNull(),
  orderId: text("order_id").notNull(),
  shipmentId: text("shipment_id").notNull(),
  status: text("status").notNull().default("watch"), // GuaranteeStatus in src/lib/pickup-guarantee.ts
  attempt: integer("attempt").notNull().default(1), // 2 = this shipment is itself the backup courier of an earlier one
  backupQuoteId: text("backup_quote_id"),
  backupName: text("backup_name"),
  /** The most the customer agreed to pay for the backup courier; a dearer price is asked again. */
  backupMaxPaise: paise("backup_max_paise"),
  approvedBy: text("approved_by"),
  approvedAt: ts("approved_at"),
  asks: integer("asks").notNull().default(0),
  askedAt: ts("asked_at"),
  answer: text("answer"), // picked | not_picked
  answeredAt: ts("answered_at"),
  switchingAt: ts("switching_at"),
  newShipmentId: text("new_shipment_id"),
  note: text("note"),
  teamAlertedAt: ts("team_alerted_at"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("pickup_guarantees_shipment").on(t.shipmentId), index("pickup_guarantees_org").on(t.orgId, t.status)]);

/** "Call me" requests; one open request per account (partial unique index in the migration). */
export const callbackRequests = pgTable("callback_requests", {
  id: id(),
  orgId: text("org_id").notNull(),
  userId: text("user_id"),
  name: text("name").notNull(),
  mobile: text("mobile").notNull(),
  topic: text("topic").notNull(),
  note: text("note"),
  orderId: text("order_id"),
  status: text("status").notNull().default("open"), // open | done
  dueAt: ts("due_at").notNull(),
  tries: integer("tries").notNull().default(0), // calls the customer did not pick up
  lateAlertedAt: ts("late_alerted_at"),
  result: text("result"),
  doneBy: text("done_by"),
  doneAt: ts("done_at"),
  createdAt: created(),
}, (t) => [index("callback_requests_due").on(t.status, t.dueAt)]);

/** Customer care phone line: one row per incoming call (server/care/line.ts), migration 0143. */
export const careCalls = pgTable("care_calls", {
  id: id(),
  callUuid: text("call_uuid").notNull(),
  mobile: text("mobile").notNull().default(""), // 10 digits; "" = hidden number
  name: text("name"),
  orgId: text("org_id"),
  topic: text("topic"), // CARE_TOPICS key
  status: text("status").notNull().default("live"), // live | answered | missed
  closed: boolean("closed").notNull().default(false), // came outside office hours
  agent: text("agent"),
  seconds: integer("seconds"),
  recordUrl: text("record_url"),
  startedAt: ts("started_at").notNull().default(sql`now()`),
  answeredAt: ts("answered_at"),
  endedAt: ts("ended_at"),
  backAt: ts("back_at"), // called back (or not needed any more)
  backBy: text("back_by"),
  backNote: text("back_note"),
}, (t) => [uniqueIndex("care_calls_uuid").on(t.callUuid), index("care_calls_status").on(t.status, t.startedAt)]);

// ---------- Same Day Delivery via Porter (owner 2026-12-17): separate from orders / shipments, migration 0121 ----------
export const sameDaySettings = pgTable("same_day_settings", {
  id: id(), // always "porter"
  enabled: boolean("enabled").notNull().default(false),
  mode: text("mode").notNull().default("live"), // live | test (Porter UAT: no wallet money moves)
  liveKeyEnc: text("live_key_enc"),
  liveKeyHint: text("live_key_hint"),
  testKeyEnc: text("test_key_enc"),
  testKeyHint: text("test_key_hint"),
  webhookTokenEnc: text("webhook_token_enc"),
  marginBps: integer("margin_bps").notNull().default(1000),
  minMarginPaise: paise("min_margin_paise").notNull().default(1000),
  /** GST we pay ourselves on Porter's fare (reverse charge, 5%): part of our cost. */
  rcmBps: integer("rcm_bps").notNull().default(500),
  vehicles: jsonb("vehicles").$type<string[]>().notNull().default(["two_wheeler"]),
  lastTestOk: boolean("last_test_ok"),
  lastTestAt: ts("last_test_at"),
  lastTestMessage: text("last_test_message"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const sameDayOrders = pgTable("same_day_orders", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  number: text("number").notNull(),
  clientKey: text("client_key").notNull(), // one per opened form: a double click books once
  requestId: text("request_id").notNull(), // sent to Porter, never reused
  mode: text("mode").notNull(),
  status: text("status").notNull().default("creating"), // creating | checking | open | accepted | live | ended | cancelled | failed
  city: text("city").notNull(),
  warehouseId: text("warehouse_id"),
  vehicleType: text("vehicle_type").notNull(),
  vehicleLabel: text("vehicle_label").notNull(),
  pickup: jsonb("pickup").$type<import("@/lib/same-day").Stop>().notNull(),
  drop: jsonb("drop").$type<import("@/lib/same-day").Stop>().notNull(),
  goods: text("goods").notNull(),
  note: text("note"),
  pricing: jsonb("pricing").$type<import("@/lib/same-day").PriceRule>().notNull(),
  quotedFarePaise: paise("quoted_fare_paise").notNull(),
  actualFarePaise: paise("actual_fare_paise"),
  /** The wallet charge equals Porter's final fare; no more money moves for this order. */
  fareFinal: boolean("fare_final").notNull().default(false),
  costPaise: paise("cost_paise").notNull(),
  sellPaise: paise("sell_paise").notNull(),
  chargedPaise: paise("charged_paise").notNull().default(0),
  reservationId: text("reservation_id"),
  porterOrderId: text("porter_order_id"),
  trackingUrl: text("tracking_url"),
  driver: jsonb("driver").$type<import("@/lib/same-day").Driver>(),
  estimatedPickupAt: ts("estimated_pickup_at"),
  acceptedAt: ts("accepted_at"),
  startedAt: ts("started_at"),
  endedAt: ts("ended_at"),
  cancelledAt: ts("cancelled_at"),
  error: text("error"),
  /** Why our team has to look at it (Admin → Same Day); null = nothing to do. */
  attention: text("attention"),
  nextPollAt: ts("next_poll_at"),
  polls: integer("polls").notNull().default(0),
  createdBy: text("created_by"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("same_day_orders_client_key").on(t.orgId, t.clientKey), uniqueIndex("same_day_orders_number").on(t.number),
  uniqueIndex("same_day_orders_porter").on(t.porterOrderId), index("same_day_orders_org").on(t.orgId, t.createdAt), index("same_day_orders_poll").on(t.nextPollAt)]);

export const sameDayEvents = pgTable("same_day_events", {
  id: id(),
  orderId: text("order_id").notNull(),
  kind: text("kind").notNull(),
  details: jsonb("details"),
  createdAt: created(),
}, (t) => [index("same_day_events_order").on(t.orderId, t.createdAt)]);

// ---------- editable customer-facing content ----------
export const contentBlocks = pgTable("content_blocks", {
  key: text("key").notNull(),
  locale: text("locale").notNull().default("en"),
  draft: text("draft"),
  published: text("published"),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
  publishedBy: text("published_by"),
  publishedAt: ts("published_at"),
}, (t) => [uniqueIndex("content_key_locale").on(t.key, t.locale)]);

// ---------- branded tracking page ----------
export const trackingPages = pgTable("tracking_pages", {
  orgId: text("org_id").primaryKey().references(() => orgs.id),
  slug: text("slug").notNull().unique(),
  draft: jsonb("draft").notNull().default({}),
  published: jsonb("published"),
  isPublished: boolean("is_published").notNull().default(false),
  publishedAt: ts("published_at"),
  disabledByAdmin: boolean("disabled_by_admin").notNull().default(false),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

// ---------- WhatsApp message log ----------
export const whatsappMessages = pgTable("whatsapp_messages", {
  id: id(),
  orgId: text("org_id").notNull(),
  orderId: text("order_id"),
  shipmentId: text("shipment_id"),
  event: text("event").notNull(), // out_for_delivery | cod_confirmation
  templateName: text("template_name"),
  recipientMasked: text("recipient_masked").notNull(),
  dedupeKey: text("dedupe_key").notNull().unique(),
  providerMessageId: text("provider_message_id"),
  status: text("status").notNull(), // queued | sent | delivered | read | failed | skipped
  buyerResponse: text("buyer_response"),
  respondedAt: ts("responded_at"),
  error: text("error"),
  creditsCharged: integer("credits_charged").notNull().default(0),
  isDemo: boolean("is_demo").notNull().default(false),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [index("wa_org_created").on(t.orgId, t.createdAt), index("wa_provider_msg").on(t.providerMessageId)]);

// ---------- Others: buyers, products, packaging, tags ----------
export const buyers = pgTable("buyers", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  name: text("name").notNull(),
  mobile: text("mobile").notNull(), // 10 digits
  email: text("email"),
  addresses: jsonb("addresses").notNull().default([]), // [{label,line1,line2,pincode,city,state}]
  notes: text("notes"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("buyers_org_mobile").on(t.orgId, t.mobile)]);

export const products = pgTable("products", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  name: text("name").notNull(),
  sku: text("sku").notNull(),
  unitPricePaise: paise("unit_price_paise").notNull().default(0), // declared value per unit
  hsn: text("hsn"),
  weightGrams: integer("weight_grams").notNull().default(0),
  lengthMm: integer("length_mm").notNull().default(0),
  breadthMm: integer("breadth_mm").notNull().default(0),
  heightMm: integer("height_mm").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("products_org_sku").on(t.orgId, t.sku)]);

export const packagingPresets = pgTable("packaging_presets", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  name: text("name").notNull(),
  lengthMm: integer("length_mm").notNull(),
  breadthMm: integer("breadth_mm").notNull(),
  heightMm: integer("height_mm").notNull(),
  tareGrams: integer("tare_grams").notNull().default(0),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: created(),
}, (t) => [uniqueIndex("packaging_org_name").on(t.orgId, t.name)]);

export const orderTags = pgTable("order_tags", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  name: text("name").notNull(),
  color: text("color").notNull().default("#0b1f3a"),
  createdAt: created(),
}, (t) => [uniqueIndex("order_tags_org_name").on(t.orgId, t.name)]);

export const orderTagLinks = pgTable("order_tag_links", {
  orderId: text("order_id").notNull().references(() => orders.id),
  tagId: text("tag_id").notNull().references(() => orderTags.id),
}, (t) => [primaryKey({ columns: [t.orderId, t.tagId] })]);

// ---------- per-account settings (label, invoice, courier prefs, EDD widget, OMS) ----------
export const orgSettings = pgTable("org_settings", {
  orgId: text("org_id").notNull().references(() => orgs.id),
  key: text("key").notNull(),
  value: jsonb("value").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [primaryKey({ columns: [t.orgId, t.key] })]);

export const assignRules = pgTable("assign_rules", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  name: text("name").notNull(),
  priority: integer("priority").notNull().default(100), // lower runs first
  active: boolean("active").notNull().default(true),
  conditions: jsonb("conditions").notNull().default({}), // {mode,payment,warehouseId,pinPrefixes[],minGrams,maxGrams}
  couriers: jsonb("couriers").notNull().default([]), // carrier codes in preference order
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [index("assign_rules_org").on(t.orgId, t.priority)]);

// ---------- report download centre ----------
export const reportExports = pgTable("report_exports", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  userId: text("user_id"),
  reportKey: text("report_key").notNull(),
  filters: jsonb("filters").notNull().default({}),
  format: text("format").notNull(), // csv | xlsx
  status: text("status").notNull().default("queued"), // queued | running | ready | failed
  rowCount: integer("row_count"),
  fileB64: text("file_b64"), // small exports kept inline; expires after 7 days
  error: text("error"),
  createdAt: created(),
  finishedAt: ts("finished_at"),
  expiresAt: ts("expires_at"),
}, (t) => [index("report_exports_org").on(t.orgId, t.createdAt)]);

// ---------- COD remittance batches ----------
export const codRemittances = pgTable("cod_remittances", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  reference: text("reference"), // bank UTR / payout reference once paid
  cycleDate: ts("cycle_date").notNull(),
  expectedPayoutAt: ts("expected_payout_at").notNull(),
  grossPaise: paise("gross_paise").notNull(),
  deductionsPaise: paise("deductions_paise").notNull().default(0), // early-COD fee, adjustments
  netPaise: paise("net_paise").notNull(),
  deductionNote: text("deduction_note"),
  status: text("status").notNull().default("scheduled"), // scheduled | paid | cancelled
  earlyCod: boolean("early_cod").notNull().default(false),
  // the client's unpaid dues (negative wallet) settled from this COD: credited to the wallet when the payout is made
  walletOffsetPaise: paise("wallet_offset_paise").notNull().default(0),
  runId: text("run_id"), // one "Pay all" click
  paidAt: ts("paid_at"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("cod_remit_org").on(t.orgId, t.cycleDate)]);

export const codRemittanceItems = pgTable("cod_remittance_items", {
  remittanceId: text("remittance_id").notNull().references(() => codRemittances.id),
  shipmentId: text("shipment_id").notNull().unique().references(() => shipments.id), // a shipment is remitted once
  codPaise: paise("cod_paise").notNull(),
}, (t) => [primaryKey({ columns: [t.remittanceId, t.shipmentId] })]);

// ---------- COD the couriers have paid to Vishwaship (Delhivery remittance mail, Shipmozo portal file) ----------
export const codReceiptImports = pgTable("cod_receipt_imports", {
  id: id(),
  source: text("source").notNull(), // delhivery_mail | courier_file
  fileName: text("file_name"),
  courier: text("courier"), // delhivery | shipmozo | velocity | other — chosen by staff on upload
  fileRows: integer("file_rows"), // AWB rows in the whole file
  fileTotalPaise: paise("file_total_paise"), // sum of every COD amount in the file (ours or not)
  rows: integer("rows").notNull().default(0),
  matched: integer("matched").notNull().default(0),
  flagged: integer("flagged").notNull().default(0),
  totalPaise: paise("total_paise").notNull().default(0),
  createdBy: text("created_by"),
  createdAt: created(),
});

export const codReceipts = pgTable("cod_receipts", {
  id: id(),
  awb: text("awb").notNull().unique(), // one courier payment per AWB; a re-sent file updates it
  shipmentId: text("shipment_id").references(() => shipments.id),
  orgId: text("org_id").references(() => orgs.id),
  amountPaise: paise("amount_paise").notNull(), // what the courier paid us for this AWB
  expectedPaise: paise("expected_paise"), // the order's COD amount
  utr: text("utr"),
  remittedOn: ts("remitted_on"),
  // matched: paid in full · short / excess: amount differs · unknown_awb: no such shipment · not_cod: not a COD order
  // accepted: staff accepted a different amount (that amount is paid to the client)
  status: text("status").notNull(),
  note: text("note"),
  importId: text("import_id").references(() => codReceiptImports.id),
  resolvedBy: text("resolved_by"),
  createdAt: created(),
  updatedAt: ts("updated_at"),
}, (t) => [index("cod_receipts_shipment").on(t.shipmentId), index("cod_receipts_status").on(t.status)]);

/** Where a client's COD is paid. The account number is stored encrypted; only its last 4 digits are shown. */
export const orgPayoutAccounts = pgTable("org_payout_accounts", {
  orgId: text("org_id").primaryKey().references(() => orgs.id),
  holderName: text("holder_name").notNull(),
  accountEnc: text("account_enc").notNull(),
  accountLast4: text("account_last4").notNull(),
  ifsc: text("ifsc").notNull(),
  bankName: text("bank_name"),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at"),
});

// ---------- Vishwaship billing documents (tax invoices, credit / debit notes) ----------
export const billingDocuments = pgTable("billing_documents", {
  id: id(),
  /** Customer the document is for; null only for a Vishwaship invoice / note to a franchise (recipient_franchise_id). */
  orgId: text("org_id").references(() => orgs.id),
  /** Set when a franchise issued it to its own customer (franchise billing model); null = issued by Vishwaship. Migration 0058. */
  issuerFranchiseId: text("issuer_franchise_id"),
  /** Set when Vishwaship issued it to a franchise (the franchise's purchase invoice). */
  recipientFranchiseId: text("recipient_franchise_id"),
  /** Supplier printed on the document when it is not Vishwaship (the franchise's legal name and address, at posting time). */
  supplierName: text("supplier_name"),
  supplierAddress: text("supplier_address"),
  kind: text("kind").notNull(), // invoice | credit_note | debit_note
  number: text("number").notNull().unique(),
  docDate: ts("doc_date").notNull(),
  periodFrom: ts("period_from"),
  periodTo: ts("period_to"),
  taxablePaise: paise("taxable_paise").notNull(),
  gstPaise: paise("gst_paise").notNull(),
  totalPaise: paise("total_paise").notNull(),
  reason: text("reason"),
  refType: text("ref_type"), // shipment | invoice | dispute
  refId: text("ref_id"),
  lines: jsonb("lines").notNull().default([]), // [{description, ref, taxablePaise, gstPaise, key?, chargeType?, awb?, shipmentId?, rateBps?, cgstPaise?, sgstPaise?, utgstPaise?, igstPaise?}]
  createdBy: text("created_by"),
  /**
   * GST snapshot taken when the document was posted (null taxSnapshotAt = issued before 2026-11-23: the split is
   * derived at read time and shown as such). Never changed afterwards, even when the customer edits their GSTIN.
   */
  supplierGstin: text("supplier_gstin"),
  supplierState: text("supplier_state"), // 2-digit GST state code
  recipientName: text("recipient_name"),
  recipientGstin: text("recipient_gstin"),
  /** Billing address and its GST state code at posting time (migration 0105; null on older documents). */
  recipientAddress: text("recipient_address"),
  recipientState: text("recipient_state"),
  placeOfSupply: text("place_of_supply"), // 2-digit GST state code
  sac: text("sac"),
  rateBps: integer("rate_bps"),
  cgstPaise: paise("cgst_paise"),
  sgstPaise: paise("sgst_paise"),
  utgstPaise: paise("utgst_paise"),
  igstPaise: paise("igst_paise"),
  /** Credit / debit note: the invoice it adjusts, when known. */
  originalDocId: text("original_doc_id"),
  /** GST return period the document belongs to (YYYY-MM, IST). */
  taxPeriod: text("tax_period"),
  taxSnapshotAt: ts("tax_snapshot_at"),
  /** Migration 0129. system | external (issued outside the platform, original file kept). A DB trigger blocks every change and delete except publishedAt and the IRN fields. */
  source: text("source").notNull().default("system"),
  fileKey: text("file_key"),
  fileSha256: text("file_sha256"),
  /** External documents: when the customer may see it (system documents are visible at once). */
  publishedAt: ts("published_at"),
  /** Company details (name, address, bank, terms) printed on the document, kept so every later download is the same. */
  issuer: jsonb("issuer"),
  /** How the invoice was paid at issue: {walletPaise, codPaise, duePaise}. */
  settlement: jsonb("settlement"),
  /** E-invoice: only ever what the Invoice Registration Portal returned. */
  irn: text("irn"),
  irnAckNo: text("irn_ack_no"),
  irnAckAt: ts("irn_ack_at"),
  irnQr: text("irn_qr"),
  createdAt: created(),
}, (t) => [index("billing_docs_org").on(t.orgId, t.kind, t.docDate), index("billing_documents_date").on(t.docDate)]);

// ---------- Courier purchases (input GST): bills Vishwaship receives from Delhivery and other couriers ----------
export const courierBills = pgTable("courier_bills", {
  id: id(),
  kind: text("kind").notNull(), // invoice | credit_note | debit_note
  supplierName: text("supplier_name").notNull(),
  supplierGstin: text("supplier_gstin"),
  /** The Vishwaship GSTIN the courier billed. */
  billedGstin: text("billed_gstin"),
  number: text("number").notNull(),
  docDate: ts("doc_date").notNull(),
  /** Credit / debit note from a courier: the bill it adjusts. */
  originalBillId: text("original_bill_id"),
  placeOfSupply: text("place_of_supply"),
  taxablePaise: paise("taxable_paise").notNull(),
  cgstPaise: paise("cgst_paise").notNull().default(0),
  sgstPaise: paise("sgst_paise").notNull().default(0),
  utgstPaise: paise("utgst_paise").notNull().default(0),
  igstPaise: paise("igst_paise").notNull().default(0),
  totalPaise: paise("total_paise").notNull(),
  taxPeriod: text("tax_period").notNull(),
  /** Private file key of the original PDF (storage.ts). */
  fileKey: text("file_key"),
  /** For the CA: pending_review | eligible | ineligible | blocked. Never "verified" without GST portal data. */
  itcStatus: text("itc_status").notNull().default("pending_review"),
  /** not_checked until GSTR-2B data is imported for the period. */
  gstr2bStatus: text("gstr2b_status").notNull().default("not_checked"),
  source: text("source").notNull().default("manual"), // manual | import
  importBatch: text("import_batch"),
  notes: text("notes"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("courier_bills_doc").on(t.supplierName, t.kind, t.number), index("courier_bills_period").on(t.taxPeriod)]);

/** AWB annexure of a courier bill. shipmentId null = not matched to a Vishwaship shipment (Unmatched queue). */
export const courierBillLines = pgTable("courier_bill_lines", {
  id: id(),
  billId: text("bill_id").notNull().references(() => courierBills.id),
  awb: text("awb"),
  shipmentId: text("shipment_id"),
  orgId: text("org_id"),
  chargeType: text("charge_type").notNull().default("forward"), // forward | rto | reverse | weight | cod | fuel | other
  taxablePaise: paise("taxable_paise").notNull(),
  gstPaise: paise("gst_paise").notNull().default(0),
  totalPaise: paise("total_paise").notNull(),
  matchStatus: text("match_status").notNull().default("unmatched"), // matched | unmatched | resolved
  note: text("note"),
}, (t) => [index("courier_bill_lines_bill").on(t.billId), index("courier_bill_lines_ship").on(t.shipmentId), index("courier_bill_lines_awb").on(t.awb)]);

/**
 * Courier partner wallets (owner 2026-12-11): what a partner's prepaid wallet should hold by Vishwaship's own records
 * (opening + recharges − bookings − weight extras − RTO + refunds) vs what the partner shows. server/finance/partner-wallets.ts
 */
export const partnerWallets = pgTable("partner_wallets", {
  id: id(),
  label: text("label").notNull(),
  /** provider_accounts sharing this one wallet (e.g. Shipmozo B2C + B2B when the partner keeps one wallet). */
  providerAccountIds: jsonb("provider_account_ids").$type<string[]>().notNull().default([]),
  /** The balance the owner confirmed in the partner's panel at openingAt; everything after it is checked. */
  openingPaise: paise("opening_paise").notNull().default(0),
  openingAt: ts("opening_at").notNull(),
  lowBalancePaise: paise("low_balance_paise").notNull().default(200_000),
  /** Differences up to this are rounding, not an alert. */
  tolerancePaise: paise("tolerance_paise").notNull().default(1_000),
  /** "wallet" = prepaid balance; "postpaid" = the partner bills us (Delhivery B2B): balance = minus what we owe. */
  billing: text("billing").$type<"wallet" | "postpaid">().notNull().default("wallet"),
  active: boolean("active").notNull().default(true),
  /** Typed from the partner panel; null = not known, never shown as zero. Migration 0138. */
  holdPaise: paise("hold_paise"), depositPaise: paise("deposit_paise"), creditLimitPaise: paise("credit_limit_paise"), termsAt: ts("terms_at"),
  lastSyncAt: ts("last_sync_at"),
  lastSyncError: text("last_sync_error"),
  createdAt: created(),
});

/** Money moves Vishwaship records itself: recharge (owner paid into the wallet), refund received, adjustment. */
export const partnerWalletMoves = pgTable("partner_wallet_moves", {
  id: id(),
  walletId: text("wallet_id").notNull().references(() => partnerWallets.id),
  kind: text("kind").notNull(), // recharge | refund | adjustment
  amountPaise: paise("amount_paise").notNull(), // + into the wallet, − out of it
  at: ts("at").notNull(),
  reference: text("reference"),
  note: text("note"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("partner_wallet_moves_wallet").on(t.walletId, t.at)]);

/** A balance the partner showed (API or typed by the owner) next to what Vishwaship expected at that moment. */
export const partnerWalletReadings = pgTable("partner_wallet_readings", {
  id: id(),
  walletId: text("wallet_id").notNull().references(() => partnerWallets.id),
  at: ts("at").notNull(),
  actualPaise: paise("actual_paise").notNull(),
  expectedPaise: paise("expected_paise").notNull(),
  /** Charges Vishwaship knows are coming but not their exact amount yet (RTO, weight disputes): estimated. */
  openPaise: paise("open_paise").notNull().default(0),
  /** actual − expected: negative = the partner holds less than it should. */
  diffPaise: paise("diff_paise").notNull(),
  status: text("status").notNull(), // match | short | extra
  source: text("source").notNull(), // api | manual | statement
  note: text("note"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("partner_wallet_readings_wallet").on(t.walletId, t.at)]);

/** One line of the partner's own wallet passbook (API or uploaded file), checked against Vishwaship's records. */
export const partnerStatementLines = pgTable("partner_statement_lines", {
  id: id(),
  walletId: text("wallet_id").notNull().references(() => partnerWallets.id),
  /** The partner's transaction id, else a hash of the line — re-imports never double count. */
  extId: text("ext_id").notNull(),
  at: ts("at").notNull(),
  amountPaise: paise("amount_paise").notNull(), // − debit, + credit
  description: text("description"),
  awb: text("awb"),
  reference: text("reference"),
  balanceAfterPaise: paise("balance_after_paise"),
  source: text("source").notNull(), // api | upload
  shipmentId: text("shipment_id"),
  /** What Vishwaship expected for this line (signed like amountPaise). */
  expectedPaise: paise("expected_paise"),
  verdict: text("verdict").notNull().default("unchecked"), // ok | over | under | duplicate | unknown | not_ours | recharge | refund | refund_missing | unchecked
  diffPaise: paise("diff_paise").notNull().default(0),
  note: text("note"),
  resolution: text("resolution"), // complaint_raised | accepted | refunded
  resolvedBy: text("resolved_by"),
  resolvedAt: ts("resolved_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("partner_statement_lines_ext").on(t.walletId, t.extId), index("partner_statement_lines_awb").on(t.awb), index("partner_statement_lines_wallet_at").on(t.walletId, t.at)]);

/** Money Vishwaship actually paid a courier (bank transfer, wallet adjustment …). */
export const courierPayments = pgTable("courier_payments", {
  id: id(),
  supplierName: text("supplier_name").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  paidAt: ts("paid_at").notNull(),
  reference: text("reference").notNull(),
  method: text("method"),
  notes: text("notes"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("courier_payments_ref").on(t.supplierName, t.reference)]);

/** Which bills a payment settled (only what the settlement record supports). */
export const courierPaymentAllocations = pgTable("courier_payment_allocations", {
  id: id(),
  paymentId: text("payment_id").notNull().references(() => courierPayments.id),
  billId: text("bill_id").notNull().references(() => courierBills.id),
  amountPaise: paise("amount_paise").notNull(),
}, (t) => [uniqueIndex("courier_payment_alloc").on(t.paymentId, t.billId)]);

// ---------- Early COD (faster remittance) — separate from WhatsApp COD Confirmation ----------
export const earlyCodSubscriptions = pgTable("early_cod_subscriptions", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  status: text("status").notNull(), // active | cancelled
  feeBps: integer("fee_bps").notNull(), // snapshot of terms at subscription time
  cycleDays: integer("cycle_days").notNull(), // payout D+N after delivery
  termsVersion: integer("terms_version").notNull(),
  startedAt: ts("started_at").notNull().default(sql`now()`),
  cancelledAt: ts("cancelled_at"),
  createdAt: created(),
}, (t) => [index("early_cod_org").on(t.orgId)]);

// ---------- public website media (logos, team photos, hero video/poster, page images) ----------
// Stored in the database so uploads survive redeploys on hosts that replace the disk. Public by design.
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });
export const siteAssets = pgTable("site_assets", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // image | video
  mime: text("mime").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  name: text("name"),
  data: bytea("data").notNull(),
  createdBy: text("created_by"),
  createdAt: created(),
});

// ---------- pickup manifests ----------
/**
 * A generated pickup handover manifest. The AWB list (groups) and the PDF are frozen at generation, so a re-download
 * is always the original even after shipment statuses change. A new generation always gets a new Manifest ID.
 */
export const manifests = pgTable("manifests", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  manifestNo: text("manifest_no").notNull().unique(),
  scope: text("scope").notNull(), // daily | shipment
  bookingDate: text("booking_date").notNull(), // YYYY-MM-DD (IST)
  filters: jsonb("filters").notNull().default({}),
  groups: jsonb("groups").notNull().default([]), // [{ carrier, pickup, rows: [{ shipmentId, awb, orderNumber, receiver, city, pincode, boxes }] }]
  awbCount: integer("awb_count").notNull(),
  boxCount: integer("box_count").notNull(),
  pdfKey: text("pdf_key").notNull(),
  signedCopy: jsonb("signed_copy"), // { key, name, mime, size, uploadedAt }
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("manifests_org_created").on(t.orgId, t.createdAt)]);

// ---------- transactional email (Admin → Settings → Email) ----------
export const emailSenders = pgTable("email_senders", {
  id: id(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  replyTo: text("reply_to"),
  isDefault: boolean("is_default").notNull().default(false),
  /** pending | verified | failed (provider domain verification) · disabled */
  status: text("status").notNull().default("pending"),
  statusDetail: text("status_detail"),
  checkedAt: ts("checked_at"),
  createdAt: created(),
});
export const emailTemplates = pgTable("email_templates", {
  event: text("event").primaryKey(),
  subject: text("subject").notNull(),
  body: text("body").notNull(), // plain text with {{placeholders}}; wrapped in the branded layout when sent
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});
export const emailRules = pgTable("email_rules", {
  event: text("event").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  senderId: text("sender_id"), // null = default sender
  toClient: boolean("to_client").notNull().default(true),
  toRecipient: boolean("to_recipient").notNull().default(false),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});
export const emailLogs = pgTable("email_logs", {
  id: id(),
  event: text("event").notNull(),
  dedupeKey: text("dedupe_key").unique(), // event + subject + address: a repeated courier update never sends twice
  orgId: text("org_id"),
  shipmentId: text("shipment_id"),
  toEmail: text("to_email").notNull(),
  toKind: text("to_kind").notNull(), // client | recipient | signup | test
  senderEmail: text("sender_email").notNull(),
  subject: text("subject").notNull(),
  /** Placeholder values with secrets (OTP) masked — used for retry and shown to Admin. */
  vars: jsonb("vars").notNull().default({}),
  status: text("status").notNull().default("queued"), // queued | sent | failed | skipped
  error: text("error"),
  providerId: text("provider_id"),
  attempts: integer("attempts").notNull().default(0),
  retryable: boolean("retryable").notNull().default(true),
  sentAt: ts("sent_at"),
  createdAt: created(),
}, (t) => [index("email_logs_created").on(t.createdAt)]);

// ---------- Android app ----------
/** One row per signed-in app install. Push token is cleared on logout so alerts never reach a device after sign-out. */
export const mobileDevices = pgTable("mobile_devices", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id),
  orgId: text("org_id").notNull(),
  /** sha256 of the session token this device signed in with (sessions.id). */
  sessionId: text("session_id").notNull(),
  installId: text("install_id").notNull(), // random per install, generated on the device
  platform: text("platform").notNull().default("android"),
  appVersion: text("app_version"),
  pushToken: text("push_token"), // FCM registration token; null when push is off or after logout
  pushEnabled: boolean("push_enabled").notNull().default(false),
  lastSeenAt: ts("last_seen_at").notNull().default(sql`now()`),
  revokedAt: ts("revoked_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("mobile_devices_install").on(t.installId), index("mobile_devices_org").on(t.orgId)]);

/** Web Push (owner 2026-12-14): a phone / browser / installed app that turned notifications on (migration 0110). */
export const webPushSubscriptions = pgTable("web_push_subscriptions", {
  id: id(),
  userId: text("user_id").notNull(),
  orgId: text("org_id"),
  kind: text("kind").notNull().default("customer"),
  /** sessions.id it was turned on with; the push stops when that sign-in ends. */
  sessionId: text("session_id"),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  lastOkAt: ts("last_ok_at"),
  failCount: integer("fail_count").notNull().default(0),
  revokedAt: ts("revoked_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("web_push_subscriptions_endpoint").on(t.endpoint), index("web_push_subscriptions_org").on(t.orgId)]);

/** App beta feedback from /download-app/ (owner 2026-12-14, migration 0111). */
export const appFeedback = pgTable("app_feedback", {
  id: id(),
  rating: integer("rating").notNull(),
  message: text("message").notNull(),
  name: text("name"),
  contact: text("contact"),
  phoneOs: text("phone_os"),
  userId: text("user_id"),
  orgId: text("org_id"),
  ip: text("ip"),
  createdAt: created(),
});

/** In-app / web "Delete my account" requests (Google Play account-deletion requirement). Staff process them in Admin. */
export const accountDeletionRequests = pgTable("account_deletion_requests", {
  id: id(),
  userId: text("user_id").references(() => users.id),
  orgId: text("org_id"),
  email: text("email").notNull(),
  reason: text("reason"),
  source: text("source").notNull(), // app | web
  status: text("status").notNull().default("requested"), // requested | processing | completed | rejected
  note: text("note"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  createdAt: created(),
}, (t) => [index("account_deletion_status").on(t.status)]);

// ---------- online store (merchant storefronts) ----------
/**
 * One storefront per org (Phase 1). Theme config lives in `draftTheme`; `publishedTheme` is what buyers see.
 * Every published version is kept in store_theme_versions so the merchant can restore it.
 */
export const stores = pgTable("stores", {
  id: id(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  status: text("status").notNull().default("draft"), // draft | live | paused | suspended
  /** Onboarding: highest step reached (1-7) and the steps marked done. */
  onboardingStep: integer("onboarding_step").notNull().default(1),
  stepsDone: jsonb("steps_done").notNull().default([]),
  themeKey: text("theme_key").notNull().default("bazaar"),
  draftTheme: jsonb("draft_theme").notNull().default({}),
  publishedTheme: jsonb("published_theme"),
  /** Contact, about, policies, SEO defaults, checkout basics (COD, shipping fee). */
  settings: jsonb("settings").notNull().default({}),
  /** Admin applied a custom design: merchant theme switching is locked to it. */
  customDesign: boolean("custom_design").notNull().default(false),
  suspendedReason: text("suspended_reason"),
  /** Billing (Phase 4): free trial end, paid-until date of the current plan, and the Vishwaship staff member looking after the store. */
  trialEndsAt: ts("trial_ends_at"),
  paidUntil: ts("paid_until"),
  planId: text("plan_id"),
  assignedStaffId: text("assigned_staff_id"),
  publishedAt: ts("published_at"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("stores_slug").on(t.slug), uniqueIndex("stores_org").on(t.orgId), index("stores_status").on(t.status)]);

export const storeThemeVersions = pgTable("store_theme_versions", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  version: integer("version").notNull(),
  themeKey: text("theme_key").notNull(),
  config: jsonb("config").notNull(),
  publishedBy: text("published_by"),
  note: text("note"),
  createdAt: created(),
}, (t) => [uniqueIndex("store_theme_versions_v").on(t.storeId, t.version)]);

export const storeDomains = pgTable("store_domains", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  hostname: text("hostname").notNull(),
  verifyToken: text("verify_token").notNull(),
  status: text("status").notNull().default("pending_dns"), // pending_dns | verified | failed
  sslStatus: text("ssl_status").notNull().default("pending_setup"), // pending_setup | pending | active | failed
  isPrimary: boolean("is_primary").notNull().default(false),
  lastCheckedAt: ts("last_checked_at"),
  lastCheckMessage: text("last_check_message"),
  verifiedAt: ts("verified_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("store_domains_host").on(t.hostname), index("store_domains_store").on(t.storeId)]);

export const storeCategories = pgTable("store_categories", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  sort: integer("sort").notNull().default(0),
  createdAt: created(),
}, (t) => [uniqueIndex("store_categories_slug").on(t.storeId, t.slug)]);

export const storeProducts = pgTable("store_products", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  title: text("title").notNull(),
  slug: text("slug").notNull(),
  description: text("description"),
  pricePaise: paise("price_paise").notNull(),
  comparePaise: paise("compare_paise"),
  categoryId: text("category_id").references(() => storeCategories.id),
  /** Ordered list of store_media ids. */
  images: jsonb("images").notNull().default([]),
  stock: integer("stock").notNull().default(0),
  weightGrams: integer("weight_grams").notNull().default(500),
  status: text("status").notNull().default("active"), // draft | active | archived
  featured: boolean("featured").notNull().default(false),
  seo: jsonb("seo").notNull().default({}),
  sku: text("sku"),
  hsn: text("hsn"),
  /** GST rate in basis points (prices are tax-inclusive; used for invoices). */
  taxBps: integer("tax_bps").notNull().default(0),
  lowStockAt: integer("low_stock_at").notNull().default(5),
  lengthMm: integer("length_mm").notNull().default(0),
  breadthMm: integer("breadth_mm").notNull().default(0),
  heightMm: integer("height_mm").notNull().default(0),
  /** Option names when the product has variants, e.g. ["Size","Colour"]. Empty = no variants (stock on the product). */
  options: jsonb("options").notNull().default([]),
  /** Units held for orders that have not left the warehouse yet (`stock` is what can still be sold). */
  reserved: integer("reserved").notNull().default(0),
  /** Units set aside as damaged (not sellable). */
  damaged: integer("damaged").notNull().default(0),
  /** Purchase cost per unit (for profit). Null = not entered yet. */
  unitCostPaise: paise("unit_cost_paise"),
  /** Per-piece costs on top of the purchase cost: { packagingPaise, labourPaise, otherPaise, overheadPaise } (owner 2026-11-23). */
  costExtras: jsonb("cost_extras"),
  /** "Frequently bought together": up to 6 other product ids of this store chosen by the merchant (compatible add-ons). */
  addonIds: jsonb("addon_ids").notNull().default([]),
  /** Filterable attributes shown as shop filters and in Specifications: [{name, value}] e.g. Finish = Chrome (max 12). */
  attributes: jsonb("attributes").notNull().default([]),
  /** Product page details: {highlights, specs: [{label, value}], usage, inBox, care, warranty}. */
  details: jsonb("details").notNull().default({}),
  /** Storefront look of each option: { [optionName]: { style: buttons|swatch|image|dropdown, swatches: { [value]: "#hex" } } }. */
  optionStyles: jsonb("option_styles").notNull().default({}),
  /** Alt text per photo: { [store_media id]: text }. */
  imageAlts: jsonb("image_alts").notNull().default({}),
  /** Brand for catalogues (Meta); null = the store name. */
  brand: text("brand"),
  /** Linked listings (same item, other colour / design): products with the same group; linkInfo = {option, value, sort}. */
  linkGroup: text("link_group"),
  linkInfo: jsonb("link_info"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("store_products_slug").on(t.storeId, t.slug), index("store_products_store").on(t.storeId, t.status)]);

/** A sellable variant (e.g. "M / Red") with its own price, stock and weight. */
export const storeProductVariants = pgTable("store_product_variants", {
  id: id(),
  productId: text("product_id").notNull().references(() => storeProducts.id),
  storeId: text("store_id").notNull(),
  orgId: text("org_id").notNull(),
  title: text("title").notNull(),
  optionValues: jsonb("option_values").notNull().default([]),
  sku: text("sku"),
  pricePaise: paise("price_paise").notNull(),
  comparePaise: paise("compare_paise"),
  stock: integer("stock").notNull().default(0),
  weightGrams: integer("weight_grams"),
  sort: integer("sort").notNull().default(0),
  archived: boolean("archived").notNull().default(false),
  reserved: integer("reserved").notNull().default(0),
  damaged: integer("damaged").notNull().default(0),
  /** Null = use the product's unit cost. */
  unitCostPaise: paise("unit_cost_paise"),
  /** One of the product's photos (store_media id) shown when this variant is chosen. Null = product photos. */
  image: text("image"),
  /** Barcode (EAN / UPC / own code). */
  barcode: text("barcode"),
  /** This variant's own gallery (store_media ids of the product's photos, in order). Empty = the product gallery. */
  images: jsonb("images").notNull().default([]),
  /** Packed box size of this variant; null = the product's box. */
  lengthMm: integer("length_mm"),
  breadthMm: integer("breadth_mm"),
  heightMm: integer("height_mm"),
  /** Low-stock alert level; null = the product's. */
  lowStockAt: integer("low_stock_at"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [index("store_variants_product").on(t.productId)]);

export const storeCoupons = pgTable("store_coupons", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  code: text("code").notNull(),
  kind: text("kind").notNull(), // percent | flat | free_shipping
  /** percent: basis points; flat: paise; free_shipping: 0 */
  value: integer("value").notNull().default(0),
  maxDiscountPaise: paise("max_discount_paise"),
  minSubtotalPaise: paise("min_subtotal_paise").notNull().default(0),
  maxUses: integer("max_uses"),
  used: integer("used").notNull().default(0),
  startsAt: ts("starts_at"),
  endsAt: ts("ends_at"),
  active: boolean("active").notNull().default(true),
  /** Show this coupon as an offer on product pages. */
  showOnStore: boolean("show_on_store").notNull().default(false),
  createdAt: created(),
}, (t) => [uniqueIndex("store_coupons_code").on(t.storeId, t.code)]);

/**
 * A buyer's order on a merchant store. Payment state lives here; fulfilment (booking, AWB, pickup, delivery, COD
 * collection and remittance) lives on the linked shipping order (orders.id) and its shipment, so it is never copied.
 * Online payments go to the merchant's own Razorpay account and never touch the Vishwaship wallet.
 */
/** Online Store buyer accounts (per store). Login by mobile OTP (Firebase) or email code; no passwords. */
export const storeBuyers = pgTable("store_buyers", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  /** 10-digit Indian mobile, verified by OTP when set through login. */
  mobile: text("mobile"),
  /** Lower-case email, verified by an email code when set through login. */
  email: text("email"),
  name: text("name").notNull().default(""),
  /** Saved delivery addresses: [{id, label, name, mobile, line1, line2, pincode, city, state, isDefault}] (max 10). */
  addresses: jsonb("addresses").notNull().default([]),
  lastLoginAt: ts("last_login_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("store_buyers_mobile").on(t.storeId, t.mobile), uniqueIndex("store_buyers_email").on(t.storeId, t.email)]);

export const storeOrders = pgTable("store_orders", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  number: text("number").notNull(),
  /** Client-generated key for one checkout attempt: retries return the same order. */
  checkoutKey: text("checkout_key").notNull(),
  /** Random token that lets the buyer open the confirmation page. */
  buyerToken: text("buyer_token").notNull(),
  status: text("status").notNull(), // pending_payment | placed | cancelled
  paymentMethod: text("payment_method").notNull(), // cod | razorpay | cashfree | phonepe | paytm
  paymentStatus: text("payment_status").notNull(), // pending | paid | failed | refund_due | refunded | cod_pending
  buyer: jsonb("buyer").notNull(), // name, mobile, email, line1, line2, pincode, city, state
  lines: jsonb("lines").notNull(), // [{productId, variantId, title, variantTitle, sku, qty, unitPaise, weightGrams, hsn, taxBps}]
  subtotalPaise: paise("subtotal_paise").notNull(),
  discountPaise: paise("discount_paise").notNull().default(0),
  shippingPaise: paise("shipping_paise").notNull().default(0),
  codFeePaise: paise("cod_fee_paise").notNull().default(0),
  totalPaise: paise("total_paise").notNull(),
  couponCode: text("coupon_code"),
  razorpayOrderId: text("razorpay_order_id"),
  razorpayPaymentId: text("razorpay_payment_id"),
  /** Cashfree / PhonePe / Paytm: our order reference at the gateway, its payment id, and the checkout session to resume. */
  pgOrderId: text("pg_order_id"),
  pgPaymentId: text("pg_payment_id"),
  pgSession: jsonb("pg_session"),
  /** Linked shipping order (orders.id) created once the order is placed. */
  shippingOrderId: text("shipping_order_id"),
  stockReleased: boolean("stock_released").notNull().default(false),
  /** reserved (held for this order) | deducted (left the warehouse) | legacy (orders from before reservations). */
  stockState: text("stock_state").notNull().default("reserved"),
  /** Merchant decision on a placed order: pending | accepted | rejected. */
  acceptance: text("acceptance").notNull().default("pending"),
  acceptedAt: ts("accepted_at"),
  acceptedBy: text("accepted_by"),
  rejectReason: text("reject_reason"),
  /** Merchant confirmed the parcel is packed (Packing & Dispatch). */
  packedAt: ts("packed_at"),
  packedBy: text("packed_by"),
  /** Process Orders steps: label printed (Print → Pack) and parcel handed to the courier (Handover). */
  labelPrintedAt: ts("label_printed_at"),
  handedOverAt: ts("handed_over_at"),
  /** Vishwaship platform fee on a delivered order (1.5% of the order value + GST, from the wallet). RTO / cancelled orders: none. */
  feePaise: paise("fee_paise"),
  feeGstPaise: paise("fee_gst_paise"),
  feeChargedAt: ts("fee_charged_at"),
  /** How the fee is collected: "wallet" (prepaid: the money went to the merchant's own gateway) or "cod" (deducted from the COD remittance). */
  feeVia: text("fee_via"),
  /** Rate, order value and rule the fee was worked out with (migration 0129), so a later rate change never alters it. */
  feeBps: integer("fee_bps"),
  feeBasePaise: paise("fee_base_paise"),
  feeRule: text("fee_rule"),
  /** Goods that came back (RTO or customer return), counted once: [{index, sellable, damaged, missing}] + who / when. */
  returnInspection: jsonb("return_inspection"),
  returnInspectedAt: ts("return_inspected_at"),
  /** Refund at the gateway: {gateway, refId, gatewayRefundId, amountPaise, status: pending|processed|failed, message, startedAt, updatedAt}. */
  refund: jsonb("refund"),
  /** Unit cost of each line when the goods left the warehouse: [{productId, variantId, qty, unitCostPaise|null}]. */
  costs: jsonb("costs"),
  /** UTM / click ids captured on the storefront (used by marketing attribution). */
  attribution: jsonb("attribution").notNull().default({}),
  /** Store buyer account that placed the order (null = guest checkout). */
  buyerId: text("buyer_id"),
  /** Buyer return / exchange request: {type, reason, note, lines, status, requestedAt, decidedAt, decidedBy, merchantNote, history}. */
  returnRequest: jsonb("return_request"),
  note: text("note"),
  paidAt: ts("paid_at"),
  placedAt: ts("placed_at"),
  cancelledAt: ts("cancelled_at"),
  createdAt: created(),
}, (t) => [
  uniqueIndex("store_orders_number").on(t.storeId, t.number),
  uniqueIndex("store_orders_checkout").on(t.storeId, t.checkoutKey),
  uniqueIndex("store_orders_rzp_order").on(t.razorpayOrderId),
  uniqueIndex("store_orders_rzp_payment").on(t.razorpayPaymentId),
  uniqueIndex("store_orders_pg_order").on(t.pgOrderId),
  index("store_orders_store_created").on(t.storeId, t.createdAt),
]);

/** Every stock change on a store product/variant (orders, receipts, corrections, damage, returns). */
export const storeStockMoves = pgTable("store_stock_moves", {
  id: id(),
  storeId: text("store_id").notNull(),
  orgId: text("org_id").notNull(),
  productId: text("product_id").notNull(),
  variantId: text("variant_id"),
  /** order_reserved | order_released | order_dispatched | receipt | adjust | damage | return_sellable | return_damaged | return_missing */
  kind: text("kind").notNull(),
  /** Change in sellable, held and damaged units. */
  available: integer("available").notNull().default(0),
  reserved: integer("reserved").notNull().default(0),
  damaged: integer("damaged").notNull().default(0),
  unitCostPaise: paise("unit_cost_paise"),
  storeOrderId: text("store_order_id"),
  reason: text("reason"),
  actorUserId: text("actor_user_id"),
  createdAt: created(),
}, (t) => [index("store_stock_moves_product").on(t.productId, t.createdAt), index("store_stock_moves_store").on(t.storeId, t.createdAt)]);

/**
 * Merchant expenses for the store P&L (packaging, rent, salaries, ads …). Amount is what was paid (GST included);
 * gstPaise is the GST inside it. Tagged to an order when it belongs to one, else store-level overhead.
 * A recurring expense is copied once per month by the background job (recurringOf + month is unique). Deleting keeps
 * the row (deletedAt) for the audit trail.
 */
export const storeExpenses = pgTable("store_expenses", {
  id: id(),
  storeId: text("store_id").notNull(),
  orgId: text("org_id").notNull(),
  /** IST calendar date YYYY-MM-DD. */
  spentOn: text("spent_on").notNull(),
  category: text("category").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  gstPaise: paise("gst_paise").notNull().default(0),
  /** GST on this bill can be claimed back (input tax credit). */
  gstRecoverable: boolean("gst_recoverable").notNull().default(false),
  note: text("note"),
  storeOrderId: text("store_order_id"),
  receiptKey: text("receipt_key"),
  receiptMime: text("receipt_mime"),
  recurring: boolean("recurring").notNull().default(false),
  recurringOf: text("recurring_of"),
  /** YYYY-MM of a generated recurring copy. */
  recurringMonth: text("recurring_month"),
  createdBy: text("created_by"),
  deletedAt: ts("deleted_at"),
  createdAt: created(),
}, (t) => [index("store_expenses_store_day").on(t.storeId, t.spentOn), uniqueIndex("store_expenses_recurring").on(t.recurringOf, t.recurringMonth)]);

/**
 * RTO charge of one shipment to the merchant: estimate when it turns RTO (quoted / awaiting), then the final amount
 * from a carrier invoice, settlement file, integration or an audited staff adjustment (confirmed / adjusted), and
 * reconciled once the wallet matches. chargedPaise is what has actually moved through the wallet (rto_charge debits
 * minus rto_credit credits), so a re-confirmation only moves the difference. History keeps every change.
 */
export const rtoCharges = pgTable("rto_charges", {
  id: id(),
  orgId: text("org_id").notNull(),
  shipmentId: text("shipment_id").notNull(),
  state: text("state").notNull().default("awaiting"), // quoted | awaiting | confirmed | adjusted | reconciled
  estimatePaise: paise("estimate_paise").notNull().default(0),
  estimateBasis: text("estimate_basis"),
  /** Merchant-facing final RTO charge incl. GST, and the GST inside it. */
  finalPaise: paise("final_paise"),
  gstPaise: paise("gst_paise"),
  /** Other reverse charges / surcharges inside finalPaise, and credits given back. */
  otherPaise: paise("other_paise").notNull().default(0),
  creditsPaise: paise("credits_paise").notNull().default(0),
  source: text("source"), // carrier_invoice | settlement_file | integration | staff_adjustment
  reference: text("reference"),
  chargedPaise: paise("charged_paise").notNull().default(0),
  /** Forward + RTO plan: RTO cost (pre-tax) taken from the client's RTO cover pool for this return; 0 = not covered. */
  coverPaise: paise("cover_paise").notNull().default(0),
  history: jsonb("history").notNull().default([]),
  /** What the courier partner really took for the return (net of refunds), its lines and the latest line's time. server/rto/auto.ts */
  courierPrePaise: paise("courier_pre_paise"),
  courierGstPaise: paise("courier_gst_paise"),
  courierAt: ts("courier_at"),
  courierLines: jsonb("courier_lines").notNull().default([]),
  /** Not passed on automatically: why a person must look first. */
  holdReason: text("hold_reason"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("rto_charges_shipment").on(t.shipmentId), index("rto_charges_org").on(t.orgId, t.state)]);

/** Any other courier charge of a shipment, one row per courier line. server/rto/extra.ts (owner 2026-12-23) */
export const courierExtraCharges = pgTable("courier_extra_charges", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull(),
  shipmentId: text("shipment_id").notNull(),
  lineId: text("line_id").notNull(),
  kind: text("kind").notNull().default("other"),
  label: text("label").notNull(),
  courierAt: ts("courier_at").notNull(),
  courierPrePaise: paise("courier_pre_paise").notNull(),
  courierGstPaise: paise("courier_gst_paise").notNull(),
  /** Customer pays, incl. GST. */
  chargePaise: paise("charge_paise").notNull().default(0),
  /** pending | charged | held | dismissed | refunded */
  state: text("state").notNull(),
  holdReason: text("hold_reason"),
  chargedAt: ts("charged_at"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("courier_extra_line").on(t.lineId), index("courier_extra_shipment").on(t.shipmentId), index("courier_extra_org").on(t.orgId, t.chargedAt)]);

/** A merchant's question about the COD money of one shipment (Vishwaship staff resolve it). */
export const codDisputes = pgTable("cod_disputes", {
  id: id(),
  orgId: text("org_id").notNull(),
  shipmentId: text("shipment_id").notNull(),
  note: text("note").notNull(),
  status: text("status").notNull().default("open"), // open | resolved
  resolution: text("resolution"),
  createdBy: text("created_by"),
  resolvedBy: text("resolved_by"),
  createdAt: created(),
  resolvedAt: ts("resolved_at"),
}, (t) => [index("cod_disputes_org").on(t.orgId, t.status), index("cod_disputes_ship").on(t.shipmentId)]);

/** Timeline of a store order (placed, paid, accepted, rejected, refund, dispatched …). */
export const storeOrderEvents = pgTable("store_order_events", {
  id: id(),
  storeOrderId: text("store_order_id").notNull(),
  orgId: text("org_id").notNull(),
  kind: text("kind").notNull(),
  message: text("message").notNull(),
  actorUserId: text("actor_user_id"),
  createdAt: created(),
}, (t) => [index("store_order_events_order").on(t.storeOrderId, t.createdAt)]);

/** Store images (logo, banners, product photos). Kept in the database so redeploys never lose them. */
export const storeMedia = pgTable("store_media", {
  id: text("id").primaryKey(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  mime: text("mime").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  /** Null = only in the file storage (storage_key). */
  data: bytea("data"),
  /** Set once an identical copy is in the private file storage (store/media.ts). */
  storageKey: text("storage_key"),
  createdAt: created(),
}, (t) => [index("store_media_store").on(t.storeId)]);

/** Public "Request help" leads from the Create Your Online Store page. */
export const storeHelpRequests = pgTable("store_help_requests", {
  id: id(),
  name: text("name").notNull(),
  mobile: text("mobile").notNull(),
  email: text("email"),
  message: text("message"),
  orgId: text("org_id"),
  status: text("status").notNull().default("new"), // new | contacted | closed
  createdAt: created(),
});

// ---------- online store: marketing (pixels, conversions, ad stats, visits) ----------
/**
 * One server-side conversion per store order and platform (Meta Conversions API, GA4 Measurement Protocol).
 * eventId is shared with the browser pixel so the platform de-duplicates the two.
 */
export const storeConversions = pgTable("store_conversions", {
  id: id(),
  storeOrderId: text("store_order_id").notNull().references(() => storeOrders.id),
  orgId: text("org_id").notNull(),
  platform: text("platform").notNull(), // meta | ga4
  eventId: text("event_id").notNull(),
  status: text("status").notNull().default("pending"), // pending | sent | skipped | failed
  reason: text("reason"),
  attempts: integer("attempts").notNull().default(0),
  sentAt: ts("sent_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("store_conversions_once").on(t.storeOrderId, t.platform)]);

/** One Meta catalogue item (a product, or one variant of it) of a store and its last sync result. */
export const storeCatalogItems = pgTable("store_catalog_items", {
  id: id(),
  storeId: text("store_id").notNull(),
  orgId: text("org_id").notNull(),
  /** Stable id sent to Meta (content_id): the variant id, or the product id for a product without variants. */
  retailerId: text("retailer_id").notNull(),
  productId: text("product_id").notNull(),
  variantId: text("variant_id"),
  status: text("status").notNull().default("pending"), // pending | synced | failed | deleted
  lastError: text("last_error"),
  /** Hash of the data last sent: unchanged items are skipped by incremental syncs. */
  hash: text("hash"),
  syncedAt: ts("synced_at"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("store_catalog_items_rid").on(t.storeId, t.retailerId), index("store_catalog_items_status").on(t.storeId, t.status)]);

/** One catalogue sync run (full, incremental or manual) with its counts. */
export const storeCatalogRuns = pgTable("store_catalog_runs", {
  id: id(),
  storeId: text("store_id").notNull(),
  orgId: text("org_id").notNull(),
  kind: text("kind").notNull(), // full | incremental | manual
  status: text("status").notNull().default("running"), // running | done | failed
  total: integer("total").notNull().default(0),
  ok: integer("ok").notNull().default(0),
  failed: integer("failed").notNull().default(0),
  message: text("message"),
  startedAt: ts("started_at").notNull().default(sql`now()`),
  finishedAt: ts("finished_at"),
}, (t) => [index("store_catalog_runs_store").on(t.storeId, t.startedAt)]);

/** Browser events (ViewContent, AddToCart, InitiateCheckout …) mirrored to the Meta Conversions API with the pixel's event id. */
export const storeMetaEvents = pgTable("store_meta_events", {
  id: id(),
  storeId: text("store_id").notNull(),
  orgId: text("org_id").notNull(),
  eventName: text("event_name").notNull(),
  eventId: text("event_id").notNull(),
  status: text("status").notNull().default("pending"), // pending | sent | failed | skipped
  attempts: integer("attempts").notNull().default(0),
  reason: text("reason"),
  payload: jsonb("payload").notNull(),
  sentAt: ts("sent_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("store_meta_events_once").on(t.storeId, t.eventId), index("store_meta_events_store").on(t.storeId, t.createdAt)]);

/** Storefront funnel per day (product views, add to cart, checkout started, search) — counts only, no buyer data. */
export const storeFunnelDaily = pgTable("store_funnel_daily", {
  storeId: text("store_id").notNull(),
  day: text("day").notNull(),
  event: text("event").notNull(),
  n: integer("n").notNull().default(0),
}, (t) => [primaryKey({ name: "store_funnel_daily_pk", columns: [t.storeId, t.day, t.event] })]);

/** Daily ad results per platform/campaign: from the platform API (meta) or a merchant CSV upload (google). */
export const storeAdStats = pgTable("store_ad_stats", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  platform: text("platform").notNull(), // meta | google
  day: text("day").notNull(), // YYYY-MM-DD (IST)
  campaignId: text("campaign_id").notNull().default(""),
  campaignName: text("campaign_name"),
  spendPaise: paise("spend_paise").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  /** What the ad platform says it attributed — shown separately from orders we can match ourselves. */
  platformPurchases: integer("platform_purchases").notNull().default(0),
  platformValuePaise: paise("platform_value_paise").notNull().default(0),
  source: text("source").notNull(), // api | csv
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("store_ad_stats_day").on(t.storeId, t.platform, t.day, t.campaignId)]);

/** Storefront traffic per day (page views; unique visitors are counted in store_visitors). */
export const storeVisitsDaily = pgTable("store_visits_daily", {
  storeId: text("store_id").notNull().references(() => stores.id),
  day: text("day").notNull(),
  views: integer("views").notNull().default(0),
  visitors: integer("visitors").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.storeId, t.day] })]);

export const storeVisitors = pgTable("store_visitors", {
  storeId: text("store_id").notNull(),
  day: text("day").notNull(),
  /** sha256 of a random browser id + day: no personal data. */
  visitorHash: text("visitor_hash").notNull(),
}, (t) => [primaryKey({ columns: [t.storeId, t.day, t.visitorHash] })]);

// ---------- online store: plans, deposits, managed Meta Ads (phase 4) ----------
/** Store plans an admin sells (price includes GST). Paid from the shipping wallet. */
export const storePlans = pgTable("store_plans", {
  id: id(),
  name: text("name").notNull(),
  /** month | year */
  interval: text("interval").notNull(),
  pricePaise: paise("price_paise").notNull(),
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

/** One row per plan purchase (also the receipt). */
export const storeSubscriptions = pgTable("store_subscriptions", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  planId: text("plan_id").notNull(),
  planName: text("plan_name").notNull(),
  interval: text("interval").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  basePaise: paise("base_paise").notNull(),
  gstPaise: paise("gst_paise").notNull(),
  periodStart: ts("period_start").notNull(),
  periodEnd: ts("period_end").notNull(),
  receiptNumber: text("receipt_number").notNull(),
  ledgerEntryId: text("ledger_entry_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("store_subscriptions_receipt").on(t.receiptNumber), uniqueIndex("store_subscriptions_idem").on(t.idempotencyKey), index("store_subscriptions_store").on(t.storeId, t.createdAt)]);

/** Managed Meta Ads security deposit, held from the wallet with its own ledger entry and receipt. */
export const storeDeposits = pgTable("store_deposits", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  /** held | refund_requested | refunded | forfeited */
  status: text("status").notNull().default("held"),
  receiptNumber: text("receipt_number").notNull(),
  ledgerEntryId: text("ledger_entry_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  termsVersion: integer("terms_version").notNull(),
  paidBy: text("paid_by"),
  refundRequestedAt: ts("refund_requested_at"),
  refundReason: text("refund_reason"),
  refundPaise: paise("refund_paise"),
  refundLedgerEntryId: text("refund_ledger_entry_id"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  createdAt: created(),
}, (t) => [uniqueIndex("store_deposits_receipt").on(t.receiptNumber), uniqueIndex("store_deposits_idem").on(t.idempotencyKey), index("store_deposits_store").on(t.storeId), index("store_deposits_status").on(t.status)]);

/** Managed Meta Ads service for a store: onboarding checklist, accepted terms, status. */
export const storeManagedAds = pgTable("store_managed_ads", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  /** onboarding | active | paused | ended */
  status: text("status").notNull().default("onboarding"),
  /** Manual checklist items: { [key]: { at, by, kind: "merchant" | "staff" } } */
  checklist: jsonb("checklist").notNull().default({}),
  termsVersion: integer("terms_version"),
  termsAcceptedAt: ts("terms_accepted_at"),
  termsAcceptedBy: text("terms_accepted_by"),
  /** Monthly ad spend ceiling the merchant agreed to (paid to Meta from their own ad account). */
  monthlyCapPaise: paise("monthly_cap_paise"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("store_managed_ads_store").on(t.storeId), index("store_managed_ads_status").on(t.status)]);

/**
 * Campaign changes by Vishwaship staff. Anything that can raise spend (new campaign, budget increase, resume)
 * waits for the merchant's explicit approval; the rest is recorded as done. Together they are the change history.
 */
export const storeAdChanges = pgTable("store_ad_changes", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  /** new_campaign | budget_increase | budget_decrease | pause | resume | end | creative | note */
  kind: text("kind").notNull(),
  campaignName: text("campaign_name").notNull(),
  dailyBudgetPaise: paise("daily_budget_paise"),
  totalBudgetPaise: paise("total_budget_paise"),
  startDate: text("start_date"),
  endDate: text("end_date"),
  details: text("details"),
  /** pending | approved | rejected | applied | withdrawn */
  status: text("status").notNull(),
  needsApproval: boolean("needs_approval").notNull(),
  proposedBy: text("proposed_by").notNull(),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  appliedBy: text("applied_by"),
  appliedAt: ts("applied_at"),
  metaCampaignId: text("meta_campaign_id"),
  createdAt: created(),
}, (t) => [index("store_ad_changes_store").on(t.storeId, t.createdAt), index("store_ad_changes_status").on(t.status)]);

// ---------- online store: sale events & reviews (phase 5) ----------
/** A timed sale: % off for the whole store, some categories or some products. Prices are applied on the server. */
export const storeSaleEvents = pgTable("store_sale_events", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  name: text("name").notNull(),
  /** whole percent, 1-90 */
  percentOff: integer("percent_off").notNull(),
  /** all | categories | products */
  scope: text("scope").notNull().default("all"),
  categoryIds: jsonb("category_ids").notNull().default([]),
  productIds: jsonb("product_ids").notNull().default([]),
  startsAt: ts("starts_at").notNull(),
  endsAt: ts("ends_at").notNull(),
  /** Bar text shown at the top of the store while the sale runs. */
  bannerText: text("banner_text"),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [index("store_sale_events_store").on(t.storeId, t.endsAt)]);

/** Buyer product reviews. Published at once; the merchant can hide or delete. */
/**
 * Online Store carts kept on the server for abandoned-cart recovery (migration 0051). Only for buyers who ticked
 * "WhatsApp updates & offers" at checkout; one row per store and mobile. status: open | ordered | empty.
 * wa_opt_in / wa_opt_out_at is the buyer's WhatsApp marketing consent for this store (STOP sets the opt-out).
 */
export const storeCarts = pgTable("store_carts", {
  id: id(),
  storeId: text("store_id").notNull(),
  orgId: text("org_id").notNull(),
  mobile: text("mobile").notNull(),
  name: text("name").notNull().default(""),
  /** [{productId, variantId, qty}] */
  lines: jsonb("lines").notNull().default([]),
  valuePaise: paise("value_paise").notNull().default(0),
  waOptIn: boolean("wa_opt_in").notNull().default(false),
  optInAt: ts("opt_in_at"),
  waOptOutAt: ts("wa_opt_out_at"),
  /** Random token in the recovery link (restores the cart). */
  token: text("token").notNull(),
  status: text("status").notNull().default("open"),
  remindersSent: integer("reminders_sent").notNull().default(0),
  lastReminderAt: ts("last_reminder_at"),
  orderedAt: ts("ordered_at"),
  /** Last visit while logged in, or last cart save (migration 0052): "came back without ordering". */
  lastSeenAt: ts("last_seen_at"),
  /** WhatsApp offers: at most one a week. */
  lastPromoAt: ts("last_promo_at"),
  promosSent: integer("promos_sent").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: created(),
}, (t) => [index("store_carts_seen").on(t.waOptIn, t.lastSeenAt), uniqueIndex("store_carts_store_mobile").on(t.storeId, t.mobile), uniqueIndex("store_carts_token").on(t.token), index("store_carts_due").on(t.status, t.updatedAt), index("store_carts_mobile").on(t.mobile)]);

export const storeReviews = pgTable("store_reviews", {
  id: id(),
  storeId: text("store_id").notNull().references(() => stores.id),
  orgId: text("org_id").notNull(),
  productId: text("product_id").notNull(),
  rating: integer("rating").notNull(),
  title: text("title"),
  body: text("body").notNull(),
  name: text("name").notNull(),
  /** Bought this product in this store (matched by the mobile on a placed order). The mobile itself is not kept. */
  verified: boolean("verified").notNull().default(false),
  /** published | hidden */
  status: text("status").notNull().default("published"),
  createdAt: created(),
}, (t) => [index("store_reviews_product").on(t.storeId, t.productId, t.status), index("store_reviews_store").on(t.storeId, t.createdAt)]);

// ---------- franchise ----------
/**
 * A franchise partner that Vishwaship appoints for one or more areas (districts / extra PINs).
 * Phase 1: admin-managed record, areas, security deposit and agreement. Login, referral and commission come later.
 */
export const franchises = pgTable("franchises", {
  id: id(),
  /** Short public code, e.g. VSF-0001 (also the future referral code). */
  code: text("code").notNull(),
  businessName: text("business_name").notNull(),
  ownerName: text("owner_name").notNull(),
  mobile: text("mobile").notNull(),
  email: text("email").notNull(),
  gstin: text("gstin"),
  pan: text("pan"),
  /** { line1, line2, city, state, pincode } */
  address: jsonb("address"),
  /** draft | active | suspended | terminated */
  status: text("status").notNull().default("draft"),
  statusReason: text("status_reason"),
  /** Deposit the admin set for this franchise (paise). */
  depositRequiredPaise: paise("deposit_required_paise").notNull().default(0),
  /** Minimum shipments per month expected by the agreement (0 = no target). */
  monthlyTargetShipments: integer("monthly_target_shipments").notNull().default(0),
  /** Agreement term (dates, IST calendar days stored as UTC midnight). */
  termStart: ts("term_start"),
  termEnd: ts("term_end"),
  /** Terms & Conditions version this franchise is on, and when the signed agreement was recorded. */
  termsVersion: integer("terms_version"),
  agreementSignedAt: ts("agreement_signed_at"),
  kycVerifiedAt: ts("kyc_verified_at"),
  notes: text("notes"),
  /** Franchise dashboard login (users.kind = "franchise"). */
  userId: text("user_id"),
  /**
   * Commission (phase 3). Vishwaship's price to the franchise = courier cost + base markup; the franchise sets its
   * customers' markup between min and max; commission = customer markup − base markup on the same cost, per delivered
   * shipment. Null base = commission not set up yet. commission_from: only shipments booked from this time count.
   */
  baseMarkupBps: integer("base_markup_bps"),
  minCustomerBps: integer("min_customer_bps"),
  maxCustomerBps: integer("max_customer_bps"),
  defaultCustomerBps: integer("default_customer_bps"),
  commissionFrom: ts("commission_from"),
  /** Extra incentive per delivered shipment, paid by Vishwaship on top of the markup commission (migration 0056); 0 = none. */
  incentivePerShipmentPaise: integer("incentive_per_shipment_paise").notNull().default(0),
  incentiveFrom: ts("incentive_from"),
  /** The franchise's own Meta Lead Ads Page: leads land in its Marketing → Leads (token encrypted, never shown). Migration 0057. */
  /**
   * Billing model (migration 0058): vishwaship = Vishwaship invoices the franchise's customers (as before);
   * franchise = Vishwaship invoices the franchise, the franchise invoices its customers (needs GSTIN + prefix).
   * Applies to shipments booked from billing_from.
   */
  billingModel: text("billing_model").notNull().default("vishwaship"),
  billingFrom: ts("billing_from"),
  legalName: text("legal_name"),
  /** Short series prefix for the franchise's own invoice numbers (e.g. NGP1 → NGP1/2627/0001). */
  invoicePrefix: text("invoice_prefix"),
  /** Branding shown to the franchise's own customers: { name, logo (data URL), phone, email, whatsapp, show } (migration 0060). */
  branding: jsonb("branding"),
  /** Meta Ads account (act_…) whose daily spend per campaign is pulled into the franchise's campaign spend. */
  metaAdAccountId: text("meta_ad_account_id"),
  metaAdsSyncedAt: ts("meta_ads_synced_at"),
  metaPageId: text("meta_page_id"),
  metaTokenEnc: text("meta_token_enc"),
  metaPageName: text("meta_page_name"),
  metaPolledAt: ts("meta_polled_at"),
  metaError: text("meta_error"),
  /** Payout bank details: holder name, last 4 digits only, IFSC (payment itself is made outside Vishwaship). */
  payoutAccountName: text("payout_account_name"),
  payoutAccountLast4: text("payout_account_last4"),
  payoutIfsc: text("payout_ifsc"),
  /** What Admin lets this franchise do in its portal (lib/franchise-perms keys); null = everything. Migration 0054. */
  permissions: jsonb("permissions"),
  createdBy: text("created_by"),
  activatedAt: ts("activated_at"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("franchises_code").on(t.code), index("franchises_status").on(t.status), uniqueIndex("franchises_user").on(t.userId)]);

/**
 * Areas given to a franchise. area_key is "d:<state>|<district>" or "p:<pincode>" (lower-case); an area can be held by only
 * one franchise at a time (partial unique index on live rows). Released rows stay as history.
 */
export const franchiseAreas = pgTable("franchise_areas", {
  id: id(),
  franchiseId: text("franchise_id").notNull().references(() => franchises.id),
  /** district | pincode */
  kind: text("kind").notNull(),
  state: text("state").notNull(),
  district: text("district"),
  pincode: text("pincode"),
  areaKey: text("area_key").notNull(),
  assignedBy: text("assigned_by"),
  releasedAt: ts("released_at"),
  releasedBy: text("released_by"),
  createdAt: created(),
}, (t) => [
  uniqueIndex("franchise_areas_live_key").on(t.areaKey).where(sql`released_at is null`),
  index("franchise_areas_franchise").on(t.franchiseId),
  index("franchise_areas_state").on(t.state),
]);

/** Security deposit received from a franchise (bank transfer / UPI / cheque), recorded by finance, with refund or forfeit. */
export const franchiseDeposits = pgTable("franchise_deposits", {
  id: id(),
  franchiseId: text("franchise_id").notNull().references(() => franchises.id),
  receiptNumber: text("receipt_number").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  /** bank_transfer | upi | cheque | cash */
  method: text("method").notNull(),
  /** UTR / cheque number (never card or account numbers). */
  reference: text("reference"),
  receivedOn: ts("received_on").notNull(),
  /** held | refunded | forfeited | partly_refunded */
  status: text("status").notNull().default("held"),
  refundPaise: paise("refund_paise").notNull().default(0),
  forfeitPaise: paise("forfeit_paise").notNull().default(0),
  refundReference: text("refund_reference"),
  decisionNote: text("decision_note"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  recordedBy: text("recorded_by").notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("franchise_deposits_receipt").on(t.receiptNumber), index("franchise_deposits_franchise").on(t.franchiseId)]);

/** Every published version of the franchise Terms & Conditions, so a franchise's agreement points at the exact text. */
export const franchiseTerms = pgTable("franchise_terms", {
  version: integer("version").primaryKey(),
  body: text("body").notNull(),
  createdBy: text("created_by"),
  createdAt: created(),
});

/** One commission line per delivered shipment of a franchise customer. */
export const franchiseCommissions = pgTable("franchise_commissions", {
  id: id(),
  franchiseId: text("franchise_id").notNull().references(() => franchises.id),
  orgId: text("org_id").notNull(),
  shipmentId: text("shipment_id").notNull(),
  /** markup (customer % − base %) | incentive (fixed per shipment from Vishwaship). One line of each kind per shipment. */
  kind: text("kind").notNull().default("markup"),
  /** Franchise billing model only: the franchise's taxable sale on this shipment (base for GST TCS and TDS 194-O). */
  supplyPaise: paise("supply_paise").notNull().default(0),
  /** Courier cost the markup applies to (pre-tax), from the booking quote. */
  eligiblePaise: paise("eligible_paise").notNull(),
  customerBps: integer("customer_bps").notNull(),
  baseBps: integer("base_bps").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  /** earned | in_payout | paid | void */
  status: text("status").notNull().default("earned"),
  payoutId: text("payout_id"),
  deliveredAt: ts("delivered_at").notNull(),
  /** IST month of delivery, e.g. 2026-11 (the payout period). */
  period: text("period").notNull(),
  voidReason: text("void_reason"),
  createdAt: created(),
}, (t) => [uniqueIndex("franchise_commissions_shipment_kind").on(t.shipmentId, t.kind), index("franchise_commissions_fr_period").on(t.franchiseId, t.period, t.status)]);

/** Monthly commission statement and payout for one franchise. */
export const franchisePayouts = pgTable("franchise_payouts", {
  id: id(),
  franchiseId: text("franchise_id").notNull().references(() => franchises.id),
  period: text("period").notNull(),
  statementNumber: text("statement_number").notNull(),
  shipments: integer("shipments").notNull(),
  grossPaise: paise("gross_paise").notNull(),
  /** Part of gross that is incentive (the rest is markup commission). */
  incentivePaise: paise("incentive_paise").notNull().default(0),
  /** Franchise billing model: its sales value in this statement, and the deductions on it (like Amazon / Meesho). tds_paise includes tds_194o_paise. */
  supplyPaise: paise("supply_paise").notNull().default(0),
  tds194oPaise: paise("tds_194o_paise").notNull().default(0),
  tcsPaise: paise("tcs_paise").notNull().default(0),
  tdsBps: integer("tds_bps").notNull(),
  tdsPaise: paise("tds_paise").notNull(),
  adjustmentPaise: paise("adjustment_paise").notNull().default(0),
  adjustmentNote: text("adjustment_note"),
  netPaise: paise("net_paise").notNull(),
  /** draft | approved | paid | cancelled */
  status: text("status").notNull().default("draft"),
  utr: text("utr"),
  paidOn: ts("paid_on"),
  createdBy: text("created_by").notNull(),
  approvedBy: text("approved_by"),
  approvedAt: ts("approved_at"),
  paidBy: text("paid_by"),
  note: text("note"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("franchise_payouts_statement").on(t.statementNumber), uniqueIndex("franchise_payouts_live_period").on(t.franchiseId, t.period).where(sql`status <> 'cancelled'`)]);

// ---------- sales CRM (Admin → CRM Leads) ----------
/**
 * One prospective client (seller / B2B shipper). Comes from Meta Lead Ads forms automatically, or is added by staff
 * (WhatsApp / call / website enquiries). Staff work it from Admin → CRM Leads: WhatsApp / call, notes, follow-ups.
 */
export const crmLeads = pgTable("crm_leads", {
  id: id(),
  name: text("name").notNull(),
  mobile: text("mobile"), // 10-digit Indian mobile when it is one, else the number as given
  email: text("email"),
  city: text("city"),
  company: text("company"),
  source: text("source").notNull().default("manual"), // meta_form | whatsapp | instagram | website | call | referral | manual
  campaign: text("campaign"),
  adName: text("ad_name"),
  metaLeadId: text("meta_lead_id"),
  interest: text("interest"), // what they sell / ship
  volume: text("volume"), // monthly orders / shipping volume
  currentCourier: text("current_courier"),
  answers: jsonb("answers").notNull().default([]), // [{ q, a }] every form answer as received
  status: text("status").notNull().default("new"), // new | contacted | follow_up | interested | signed_up | not_interested | lost
  assignedTo: text("assigned_to").references(() => users.id),
  nextFollowUpAt: ts("next_follow_up_at"),
  preferredTime: text("preferred_time"), // "Evening 6–8 PM", as the lead said
  lastActivityAt: ts("last_activity_at"),
  lastNote: text("last_note"),
  /** WhatsApp (CRM Cloud API): last message from / to the lead; replies not yet seen by staff. */
  lastWaInAt: ts("last_wa_in_at"),
  lastWaOutAt: ts("last_wa_out_at"),
  waUnread: integer("wa_unread").notNull().default(0),
  lastCallOutcome: text("last_call_outcome"), // CALL_OUTCOMES key of the latest logged call
  /** Calls made so far (Call 1, 2, 3 …), the latest one, and the first time we actually spoke (migration 0061). */
  callAttempts: integer("call_attempts").notNull().default(0),
  lastCallAt: ts("last_call_at"),
  connectedAt: ts("connected_at"),
  /** 3 hot · 2 warm · 1 normal · 0 cold — from the volume they gave (lib/crm leadPriority). */
  priority: integer("priority").notNull().default(1),
  /** hot | potential | cold as set by staff; null = from priority (migration 0062). */
  temperature: text("temperature"),
  /** First WhatsApp to this lead (CRM button or Cloud API). */
  firstMessagedAt: ts("first_messaged_at"),
  orgId: text("org_id"), // the customer account once they sign up
  /** Phase 4 (migration 0087): campaign attribution, logistics discovery, lost reason, Marketing → Sales handoff. All optional. */
  campaignId: text("campaign_id"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  sourceKey: text("source_key"),
  segment: text("segment"), // b2b | b2c | both
  lanes: text("lanes"),
  monthlyShipments: integer("monthly_shipments"),
  avgWeightGrams: integer("avg_weight_grams"),
  codNeed: text("cod_need"), // none | some | mostly
  lostReason: text("lost_reason"),
  qualifiedAt: ts("qualified_at"),
  qualifiedBy: text("qualified_by"),
  handedOffAt: ts("handed_off_at"),
  createdBy: text("created_by"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
  // ---- Sales360 (migration 0091): see lib/sales360.ts ----
  /** Display number, #VS-1048. */
  leadNo: integer("lead_no").notNull().default(sql`nextval('crm_leads_lead_no_seq')`),
  /** One of the 14 Sales360 stages; the old `status` is derived from it on every Sales360 write. */
  stage: text("stage").notNull().default("new"),
  /** unrated | hot | warm | potential | cold | junk — separate from stage and call outcome. */
  quality: text("quality").notNull().default("unrated"),
  /** 0–100 with the reasons that made it ([{ label, points }]). */
  score: integer("score").notNull().default(0),
  scoreReasons: jsonb("score_reasons").notNull().default([]),
  emailNorm: text("email_norm"),
  /** Monthly orders live in monthly_shipments (0087); daily orders as the lead said. */
  dailyOrders: integer("daily_orders"),
  salesChannel: text("sales_channel"),
  stageChangedAt: ts("stage_changed_at"),
  firstContactAt: ts("first_contact_at"),
  /** First response due by (assignment time + SLA minutes) until the first call / message. */
  slaDueAt: ts("sla_due_at"),
  assignedAt: ts("assigned_at"),
  /** Set once when the first response time was missed (phase 2 escalation). */
  slaEscalatedAt: ts("sla_escalated_at"),
  /** WhatsApp STOP from this lead (migration 0093): no template / automated message is sent again. */
  waOptOutAt: ts("wa_opt_out_at"),
  // ---- Meta Lead Ads attribution (migration 0092): exactly as Meta sent it, never guessed ----
  metaCampaignId: text("meta_campaign_id"),
  metaAdsetId: text("meta_adset_id"),
  metaAdsetName: text("meta_adset_name"),
  metaAdId: text("meta_ad_id"),
  metaFormId: text("meta_form_id"),
  metaFormName: text("meta_form_name"),
  metaPlatform: text("meta_platform"),
  metaIsOrganic: boolean("meta_is_organic"),
  metaCreatedAt: ts("meta_created_at"),
  // ---- six sales steps + automatic classification (migration 0097) ----
  stageV1: text("stage_v1"), // the old 14-stage value, kept for history / rollback
  lostReasonV1: text("lost_reason_v1"),
  qualityV1: text("quality_v1"),
  businessType: text("business_type"), // manufacturer | d2c | trader | courier | other (sales360-class.ts)
  sellChannel: text("sell_channel"), // shopify | website | social | manual | other
  classifiedAt: ts("classified_at"),
  convertedAt: ts("converted_at"), // first verified recharge
  firstRechargePaise: bigint("first_recharge_paise", { mode: "number" }),
  // ---- contact plan (migration 0107): 5 messages + 5 calls, see lib/sales360-cadence.ts ----
  cadenceStartAt: ts("cadence_start_at"), // first assignment; every step is due N hours after it
  waSteps: integer("wa_steps").notNull().default(0), // plan messages sent (Msg 3/5); calls = call_attempts
  cadenceNext: text("cadence_next"), // msg:2 | call:3 | done; null = not worked out yet
  cadenceNextAt: ts("cadence_next_at"),
  // ---- Vishwaship CRM app (migration 0112) ----
  /** Dashboard demo: not_discussed | offered | interested | declined | not_required | scheduled | completed | reschedule | pending | not_verified */
  demoStatus: text("demo_status").notNull().default("not_discussed"),
  demoFeatures: jsonb("demo_features").notNull().default([]),
  /** The first due time of the current follow-up (kept when it is moved) and how often it was moved. */
  fuFirstDueAt: ts("fu_first_due_at"),
  fuReschedules: integer("fu_reschedules").notNull().default(0),
  // ---- guided work / CRM 2.0 (migration 0115), see lib/crm2.ts ----
  /** Lifecycle derived from stage + the real account (LIVES); kept here for fast lists, recomputed by server/crm2/sync.ts. */
  life: text("life"),
  lifeAt: ts("life_at"),
  /** Manual step set by a manager: { life, base, by, at, reason }. Never changes KYC, payments or shipments. */
  lifeHold: jsonb("life_hold"),
  /** The exact result of the last call (OUTCOMES key); last_call_outcome keeps the 5 classic ones. */
  lastCallResult: text("last_call_result"),
  /** Unanswered calls in a row since we last spoke. */
  naStreak: integer("na_streak").notNull().default(0),
  nextAction: text("next_action"),
  nextNote: text("next_note"), // why / what was agreed
  signupLinkAt: ts("signup_link_at"),
  /** Set after the last allowed unanswered call: a manager decides (never closed automatically). */
  reviewAt: ts("review_at"),
  introState: text("intro_state"), // opened | confirmed | exception (verified comes from WhatsApp itself)
  introAt: ts("intro_at"),
  introNote: text("intro_note"),
  /** Potential-customer details without an own column: { pickupPin, currentRates, website, onboardDate, productCategory }. */
  qual: jsonb("qual").notNull().default({}),
  firstShipmentAt: ts("first_shipment_at"),
  lastShipmentAt: ts("last_shipment_at"),
  /** Came from an ad, or added / assigned by staff; false = only wrote on WhatsApp (migration 0137). Lists use server/crm/shown.ts. */
  inLeads: boolean("in_leads").notNull().default(true),
}, (t) => [
  index("crm_leads_life").on(t.assignedTo, t.life),
  index("crm_leads_org").on(t.orgId),
  uniqueIndex("crm_leads_meta").on(t.metaLeadId),
  index("crm_leads_stage_class_idx").on(t.stage, t.businessType, t.sellChannel, t.segment),
  index("crm_leads_cadence_idx").on(t.assignedTo, t.cadenceNextAt),
  index("crm_leads_stage").on(t.stage, t.updatedAt),
  index("crm_leads_email_norm").on(t.emailNorm),
  uniqueIndex("crm_leads_lead_no").on(t.leadNo),
  index("crm_leads_meta_campaign").on(t.metaCampaignId),
  index("crm_leads_status").on(t.status, t.updatedAt),
  index("crm_leads_assigned").on(t.assignedTo, t.status),
  index("crm_leads_follow_up").on(t.nextFollowUpAt),
  index("crm_leads_mobile").on(t.mobile),
]);

/** Start Work: one open session per person (migration 0115). status: active | paused | ended. */
export const crmWorkSessions = pgTable("crm_work_sessions", {
  id: id(),
  userId: text("user_id").notNull(),
  day: text("day").notNull(), // IST date
  category: text("category").notNull().default("all"),
  status: text("status").notNull().default("active"),
  startedAt: ts("started_at").notNull().default(sql`now()`),
  lastSeenAt: ts("last_seen_at").notNull().default(sql`now()`),
  endedAt: ts("ended_at"),
}, (t) => [index("crm_work_sessions_user").on(t.userId, t.day), uniqueIndex("crm_work_sessions_open").on(t.userId).where(sql`status <> 'ended'`)]);
/** The leads of a work session, in order. state: pending | open | done | skipped | gone (no longer needs work). */
export const crmWorkItems = pgTable("crm_work_items", {
  id: id(),
  sessionId: text("session_id").notNull().references(() => crmWorkSessions.id),
  userId: text("user_id").notNull(),
  leadId: text("lead_id").notNull().references(() => crmLeads.id),
  pos: integer("pos").notNull(),
  bucket: text("bucket").notNull(),
  state: text("state").notNull().default("pending"),
  reason: text("reason"),
  openedAt: ts("opened_at"),
  closedAt: ts("closed_at"),
}, (t) => [uniqueIndex("crm_work_items_lead").on(t.sessionId, t.leadId), index("crm_work_items_user").on(t.userId, t.closedAt)]);
/** One row per Save button press (key made on the phone): a repeated or retried save returns the first result (migration 0115). */
export const crmSaves = pgTable("crm_saves", {
  key: text("key").primaryKey(),
  userId: text("user_id").notNull(),
  leadId: text("lead_id").notNull(),
  result: jsonb("result"),
  createdAt: created(),
});

/** Timeline of a lead: notes, calls, WhatsApp chats, status / owner / follow-up changes. */
export const crmActivities = pgTable("crm_activities", {
  id: id(),
  leadId: text("lead_id").notNull().references(() => crmLeads.id),
  kind: text("kind").notNull(), // created | note | call | whatsapp | status | assign | follow_up | form
  body: text("body"),
  meta: jsonb("meta").notNull().default({}),
  byUserId: text("by_user_id"),
  /** verified (provider event / system record) | manual (staff reported) | system | ai — null on old rows (migration 0112). */
  source: text("source"),
  createdAt: created(),
}, (t) => [index("crm_activities_lead").on(t.leadId, t.createdAt), index("crm_activities_by").on(t.byUserId, t.createdAt), index("crm_activities_kind_at").on(t.kind, t.createdAt)]);

/** Sales360 phase 6: Meta ad spend per campaign per day, before GST (migration 0096). */
export const metaCampaignSpend = pgTable("meta_campaign_spend", {
  id: id(),
  day: text("day").notNull(), // YYYY-MM-DD as Meta reports it
  campaignId: text("campaign_id").notNull(),
  campaignName: text("campaign_name").notNull().default(""),
  spendPaise: bigint("spend_paise", { mode: "number" }).notNull().default(0),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("meta_campaign_spend_day").on(t.day, t.campaignId)]);

/** Sales360 phase 6: CRM events sent to Meta (Conversions API, lead ID only), once per lead per event (migration 0096). */
export const metaCapiEvents = pgTable("meta_capi_events", {
  id: id(),
  leadId: text("lead_id").notNull(),
  event: text("event").notNull(), // qualified | converted
  status: text("status").notNull().default("sent"), // sent | failed
  error: text("error"),
  attempts: integer("attempts").notNull().default(1),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("meta_capi_events_lead_event").on(t.leadId, t.event)]);

/** Sales360 phase 4: calls, meetings, demos and visits on the sales calendar (migration 0094). */
export const crmEvents = pgTable("crm_events", {
  id: id(),
  leadId: text("lead_id"),
  userId: text("user_id").notNull(),
  kind: text("kind").notNull().default("call"), // call | meeting | demo | visit
  title: text("title").notNull(),
  startsAt: ts("starts_at").notNull(),
  endsAt: ts("ends_at"),
  note: text("note"),
  status: text("status").notNull().default("planned"), // planned | done | cancelled
  remindedAt: ts("reminded_at"),
  createdBy: text("created_by"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
  // ---- Vishwaship CRM app meetings & demos (migration 0112) ----
  platform: text("platform"), // google_meet | anydesk | teams | zoom | phone | in_person | other
  purpose: text("purpose"),
  link: text("link"),
  actualStartAt: ts("actual_start_at"),
  actualEndAt: ts("actual_end_at"),
  /** manual (staff reported) | provider — never "verified" just because a link was opened. */
  verifiedBy: text("verified_by").notNull().default("manual"),
  feedback: text("feedback"),
  demoFeatures: jsonb("demo_features").notNull().default([]),
}, (t) => [index("crm_events_user_start").on(t.userId, t.startsAt), index("crm_events_lead").on(t.leadId)]);

/** Sales360 phase 5: monthly targets per person (user_id) or the team default (user_id null) (migration 0095). */
export const salesTargets = pgTable("sales_targets", {
  id: id(),
  userId: text("user_id"),
  month: text("month").notNull(), // YYYY-MM (IST)
  callsPerDay: integer("calls_per_day").notNull().default(0),
  qualified: integer("qualified").notNull().default(0),
  conversions: integer("conversions").notNull().default(0),
  rechargePaise: bigint("recharge_paise", { mode: "number" }).notNull().default(0),
  setBy: text("set_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [index("sales_targets_month").on(t.month)]);

/** Sales360 phase 3: one automated WhatsApp per lead per rule (migration 0093). status: sent | failed | skipped. */
export const crmAutomationRuns = pgTable("crm_automation_runs", {
  id: id(),
  leadId: text("lead_id").notNull(),
  ruleId: text("rule_id").notNull(),
  template: text("template"),
  status: text("status").notNull().default("sent"),
  attempts: integer("attempts").notNull().default(1),
  message: text("message"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("crm_automation_runs_lead_rule").on(t.leadId, t.ruleId), index("crm_automation_runs_at").on(t.createdAt)]);

/** Sales360 phase 2: every Meta lead ID that reached us (webhook / 5-minute poll) and what happened to it (migration 0092). */
export const metaLeadEvents = pgTable("meta_lead_events", {
  id: id(),
  metaLeadId: text("meta_lead_id").notNull(),
  via: text("via").notNull().default("webhook"), // webhook | poll | retry
  status: text("status").notNull().default("queued"), // queued | created | merged | duplicate | failed | dead
  leadId: text("lead_id"),
  formId: text("form_id"),
  /** The form's question keys as Meta sent them (for the field-mapping screen; no answers here). */
  fieldNames: jsonb("field_names").notNull().default([]),
  seenCount: integer("seen_count").notNull().default(1),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  receivedAt: ts("received_at").notNull().default(sql`now()`),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("meta_lead_events_lead").on(t.metaLeadId), index("meta_lead_events_status").on(t.status, t.receivedAt)]);

/** Sales360: every change of a lead's owner (manual, round robin, smart), who did it and why (migration 0091). */
export const crmLeadAssignments = pgTable("crm_lead_assignments", {
  id: id(),
  leadId: text("lead_id").notNull().references(() => crmLeads.id),
  fromUserId: text("from_user_id"),
  toUserId: text("to_user_id"),
  byUserId: text("by_user_id"),
  mode: text("mode").notNull().default("manual"), // manual | round_robin | smart | auto
  reason: text("reason"),
  createdAt: created(),
}, (t) => [index("crm_lead_assignments_lead").on(t.leadId, t.createdAt), index("crm_lead_assignments_to").on(t.toUserId, t.createdAt)]);

/** A franchise's own business expenses (rent, staff, ads…) for its net P&L (migration 0053). source: manual | meta. */
export const franchiseExpenses = pgTable("franchise_expenses", {
  id: id(),
  franchiseId: text("franchise_id").notNull().references(() => franchises.id),
  category: text("category").notNull(),
  spentOn: ts("spent_on").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  note: text("note").notNull().default(""),
  source: text("source").notNull().default("manual"),
  /** Ad spend for one of the franchise's campaigns (category ads). */
  campaignId: text("campaign_id"),
  createdBy: text("created_by"),
  deletedAt: ts("deleted_at"),
  createdAt: created(),
}, (t) => [index("franchise_expenses_fr_date").on(t.franchiseId, t.spentOn)]);

/** Franchise staff logins (users.kind = "franchise"); the owner is franchises.user_id. role: operations | support | sales | accounts | custom. */
export const franchiseMembers = pgTable("franchise_members", {
  id: id(),
  franchiseId: text("franchise_id").notNull().references(() => franchises.id),
  userId: text("user_id").notNull(),
  role: text("role").notNull(),
  permissions: jsonb("permissions").notNull().default([]),
  active: boolean("active").notNull().default(true),
  invitedBy: text("invited_by"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("franchise_members_user").on(t.userId), index("franchise_members_franchise").on(t.franchiseId)]);

/** Franchise marketing campaigns: each has a tracked signup link /r/<code>/?c=<slug> (and QR). channel: meta | google | instagram | whatsapp | offline | other. */
export const franchiseCampaigns = pgTable("franchise_campaigns", {
  id: id(),
  franchiseId: text("franchise_id").notNull().references(() => franchises.id),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  channel: text("channel").notNull(),
  archivedAt: ts("archived_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("franchise_campaigns_slug").on(t.franchiseId, t.slug)]);

/**
 * A franchise's sales leads (manual, Meta lead form, or matched on signup). One per franchise + mobile (duplicates merge).
 * status: new | contacted | interested | signed_up | lost — later stages (KYC, first shipment, repeat) come from the linked account.
 */
export const franchiseLeads = pgTable("franchise_leads", {
  id: id(),
  franchiseId: text("franchise_id").notNull().references(() => franchises.id),
  campaignId: text("campaign_id"),
  name: text("name").notNull().default(""),
  mobile: text("mobile"),
  email: text("email"),
  city: text("city"),
  source: text("source").notNull(),
  metaLeadId: text("meta_lead_id"),
  status: text("status").notNull().default("new"),
  orgId: text("org_id"),
  notes: text("notes").notNull().default(""),
  followUpOn: ts("follow_up_on"),
  assignedUserId: text("assigned_user_id"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [
  uniqueIndex("franchise_leads_mobile").on(t.franchiseId, t.mobile).where(sql`mobile is not null`),
  uniqueIndex("franchise_leads_meta").on(t.metaLeadId).where(sql`meta_lead_id is not null`),
  index("franchise_leads_fr_status").on(t.franchiseId, t.status),
]);

/** Ownership history: which franchise had a customer, from when to when. source: referral | admin | transfer | campaign. */
export const franchiseOrgLinks = pgTable("franchise_org_links", {
  id: id(),
  orgId: text("org_id").notNull(),
  franchiseId: text("franchise_id").notNull(),
  fromAt: ts("from_at").notNull(),
  toAt: ts("to_at"),
  source: text("source").notNull(),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("franchise_org_links_org").on(t.orgId)]);

/**
 * Moving a customer between franchises (or between a franchise and Vishwaship direct). A franchise can only ask;
 * Admin approves or rejects. from/to null = Vishwaship direct. status: pending | approved | rejected | cancelled.
 */
export const franchiseTransfers = pgTable("franchise_transfers", {
  id: id(),
  orgId: text("org_id").notNull(),
  fromFranchiseId: text("from_franchise_id"),
  toFranchiseId: text("to_franchise_id"),
  reason: text("reason").notNull().default(""),
  status: text("status").notNull().default("pending"),
  requestedBy: text("requested_by"),
  requestedKind: text("requested_kind").notNull(),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  createdAt: created(),
}, (t) => [uniqueIndex("franchise_transfers_pending").on(t.orgId).where(sql`status = 'pending'`)]);

/** Franchise in-app notifications (also emailed to the owner); one per franchise + dedupe key. */
export const franchiseAlerts = pgTable("franchise_alerts", {
  id: id(),
  franchiseId: text("franchise_id").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  href: text("href"),
  dedupeKey: text("dedupe_key").notNull(),
  readAt: ts("read_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("franchise_alerts_dedupe").on(t.franchiseId, t.dedupeKey)]);

// ---------- AI support agent (migration 0069) ----------
/** The owner's own mailboxes that complaints to courier partners go out from (Gmail / SMTP). Password encrypted. */
export const supportMailboxes = pgTable("support_mailboxes", {
  id: id(),
  label: text("label").notNull(),
  email: text("email").notNull(),
  displayName: text("display_name").notNull(),
  kind: text("kind").notNull(), // gmail | smtp
  smtpHost: text("smtp_host"),
  smtpPort: integer("smtp_port"),
  imapHost: text("imap_host"),
  imapPort: integer("imap_port"),
  username: text("username"),
  secretsEnc: text("secrets_enc"), // { password } AES-GCM, write-only
  isDefault: boolean("is_default").notNull().default(false),
  active: boolean("active").notNull().default(true),
  lastTestAt: ts("last_test_at"),
  lastTestOk: boolean("last_test_ok"),
  lastTestMessage: text("last_test_message"),
  /** Inbox read position (IMAP UID) for partner replies. */
  imapLastUid: integer("imap_last_uid").notNull().default(0),
  imapUidValidity: text("imap_uid_validity"),
  imapCheckedAt: ts("imap_checked_at"),
  imapError: text("imap_error"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("support_mailboxes_email").on(t.email)]);

/** Who a complaint goes to: per booking partner, and optionally per courier of that partner ("*" = all couriers). */
export const escalationContacts = pgTable("escalation_contacts", {
  id: id(),
  provider: text("provider").notNull(),
  carrierCode: text("carrier_code").notNull().default("*"),
  toEmails: jsonb("to_emails").notNull().default([]),
  ccEmails: jsonb("cc_emails").notNull().default([]),
  note: text("note"),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("escalation_contacts_key").on(t.provider, t.carrierCode)]);

/** One complaint about one AWB raised with the courier partner (by email; no partner documents a ticket API). */
export const partnerEscalations = pgTable("partner_escalations", {
  id: id(),
  /** Short reference in the mail subject ("[VSE-7K2Q9P]"), used to match the partner's replies. */
  ref: text("ref").notNull(),
  shipmentId: text("shipment_id"),
  awb: text("awb").notNull(),
  provider: text("provider").notNull(),
  carrierCode: text("carrier_code"),
  ticketId: text("ticket_id"),
  issueType: text("issue_type").notNull(),
  status: text("status").notNull().default("draft"), // draft | awaiting_reply | replied | resolved | closed
  mailboxId: text("mailbox_id"),
  subject: text("subject").notNull(),
  followUps: integer("follow_ups").notNull().default(0),
  nextFollowUpAt: ts("next_follow_up_at"),
  lastSentAt: ts("last_sent_at"),
  lastReplyAt: ts("last_reply_at"),
  replySummary: text("reply_summary"),
  /** The partner's own ticket number (read from their reply, or typed by staff after raising it in the partner's panel). */
  partnerRef: text("partner_ref"),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [
  uniqueIndex("partner_escalations_ref").on(t.ref),
  index("partner_escalations_shipment").on(t.shipmentId),
  index("partner_escalations_status").on(t.status, t.nextFollowUpAt),
]);

/**
 * Every message of the support agent: drafts waiting for the owner's approval, everything sent (partner mails,
 * follow-ups, customer ticket replies) and partner replies read from the mailbox. This is the audit log.
 */
export const supportAgentMessages = pgTable("support_agent_messages", {
  id: id(),
  kind: text("kind").notNull(), // partner_email | partner_update | partner_followup | partner_digest | partner_reply | customer_reply
  direction: text("direction").notNull().default("out"), // out | in
  escalationId: text("escalation_id"),
  ticketId: text("ticket_id"),
  mailboxId: text("mailbox_id"),
  fromEmail: text("from_email"),
  toEmails: jsonb("to_emails").notNull().default([]),
  ccEmails: jsonb("cc_emails").notNull().default([]),
  subject: text("subject"),
  body: text("body").notNull(),
  language: text("language"),
  status: text("status").notNull().default("draft"), // draft | held | sending | sent | failed | discarded | received
  aiGenerated: boolean("ai_generated").notNull().default(false),
  /** The agent's own short note for the owner (what it understood). */
  aiNote: text("ai_note"),
  error: text("error"),
  /** RFC Message-ID of the sent / received mail (threads partner replies). */
  messageId: text("message_id"),
  inReplyTo: text("in_reply_to"),
  /** Files on the mail (TicketAttachment[]): the customer's proof going out, or what the partner attached. */
  attachments: jsonb("attachments").notNull().default([]),
  dedupeKey: text("dedupe_key"),
  /** What this mail to a partner is about (IssueType); null on older rows and on customer replies. */
  issueType: text("issue_type"),
  createdBy: text("created_by"),
  approvedBy: text("approved_by"),
  sentAt: ts("sent_at"),
  createdAt: created(),
}, (t) => [
  uniqueIndex("support_agent_messages_dedupe").on(t.dedupeKey),
  index("support_agent_messages_status").on(t.status, t.createdAt),
  index("support_agent_messages_escalation").on(t.escalationId),
  index("support_agent_messages_ticket").on(t.ticketId),
]);

// ---------- sales team commission (Admin → CRM → Sales Team, migration 0074) ----------
/** A salesman's own commission terms (null = the default in pricing_settings "sales_commission") and payout details. */
export const salesReps = pgTable("sales_reps", {
  userId: text("user_id").primaryKey(),
  shareBps: integer("share_bps"),
  bonusPaise: paise("bonus_paise"),
  months: integer("months"),
  /** Gets new leads automatically (round robin). */
  autoAssign: boolean("auto_assign").notNull().default(true),
  /** Sales360 Sales Manager: sees and assigns every lead (migration 0091). */
  isManager: boolean("is_manager").notNull().default(false),
  /** Team name for reports (migration 0115). */
  team: text("team"),
  upiId: text("upi_id"),
  accountName: text("account_name"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

/** One commission line: kind share (a delivered shipment of the salesman's customer) | bonus (once per customer). status: earned | void. */
export const salesCommissions = pgTable("sales_commissions", {
  id: id(),
  userId: text("user_id").notNull(),
  orgId: text("org_id").notNull(),
  shipmentId: text("shipment_id"),
  kind: text("kind").notNull(),
  /** Vishwaship's profit on the shipment the share was taken from. */
  basisPaise: paise("basis_paise").notNull().default(0),
  bps: integer("bps").notNull().default(0),
  amountPaise: paise("amount_paise").notNull(),
  status: text("status").notNull().default("earned"),
  voidReason: text("void_reason"),
  earnedAt: ts("earned_at").notNull().default(sql`now()`),
  createdAt: created(),
}, (t) => [
  uniqueIndex("sales_commissions_shipment").on(t.shipmentId).where(sql`shipment_id is not null`),
  uniqueIndex("sales_commissions_bonus").on(t.orgId).where(sql`kind = 'bonus'`),
  index("sales_commissions_user").on(t.userId, t.earnedAt),
  index("sales_commissions_org").on(t.orgId, t.earnedAt),
]);

/** A salesman's withdrawal request. status: requested | paid | rejected. Paid by the owner (UPI / bank) and marked with the UTR. */
export const salesPayouts = pgTable("sales_payouts", {
  id: id(),
  userId: text("user_id").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  status: text("status").notNull().default("requested"),
  upiId: text("upi_id"),
  accountName: text("account_name"),
  utr: text("utr"),
  note: text("note"),
  requestedAt: ts("requested_at").notNull().default(sql`now()`),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
}, (t) => [index("sales_payouts_user").on(t.userId, t.requestedAt)]);

/** Business expenses outside shipments (Meta ads, salaries, rent …) — entered by the owner, deducted in Profit & Loss. */
export const businessExpenses = pgTable("business_expenses", {
  id: id(),
  category: text("category").notNull(),
  spentOn: ts("spent_on").notNull(),
  amountPaise: paise("amount_paise").notNull(),
  /** GST paid on top of amountPaise (Meta ads: 18%); 0 for hand-entered rows, whose amount is what was paid. */
  gstPaise: paise("gst_paise").notNull().default(0),
  /** The GST is input credit (bill in Vishwaship's GSTIN): it lowers GST payable and is not a cost. Migration 0078. */
  gstCredit: boolean("gst_credit").notNull().default(false),
  /** manual | meta (Meta ad account) | meta_wa (WhatsApp bill from Meta) — synced rows are replaced on every sync. */
  source: text("source").notNull().default("manual"),
  note: text("note"),
  // bill details, recurring and imports (migration 0138)
  title: text("title"), vendor: text("vendor"), billingPeriod: text("billing_period"), paymentMethod: text("payment_method"), invoiceNumber: text("invoice_number"), fileKey: text("file_key"),
  paymentStatus: text("payment_status").notNull().default("paid"), // paid | unpaid
  scheduleId: text("schedule_id"),
  /** One row per recurring period / imported line, whatever runs twice. */
  dedupeKey: text("dedupe_key"),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("business_expenses_spent").on(t.spentOn), uniqueIndex("business_expenses_dedupe").on(t.dedupeKey)]);

/** A bill that comes again and again (Finance & Accounts → Expenses). Dates are IST days, YYYY-MM-DD. Migration 0138. */
export const expenseSchedules = pgTable("expense_schedules", {
  id: id(), title: text("title").notNull(), category: text("category").notNull(), vendor: text("vendor"), note: text("note"),
  amountPaise: paise("amount_paise").notNull(), gstPaise: paise("gst_paise").notNull().default(0), gstCredit: boolean("gst_credit").notNull().default(false),
  frequency: text("frequency").notNull(), // daily | weekly | monthly | quarterly | annual
  /** Quarterly / annual bill: count it month by month instead of all on the bill date. */
  spread: boolean("spread").notNull().default(false),
  paymentMethod: text("payment_method"), startsOn: text("starts_on").notNull(), endsOn: text("ends_on"), active: boolean("active").notNull().default(true), createdBy: text("created_by"), createdAt: created(),
});
/** What staff decided about a reconciliation finding: disputed | resolved. The finding itself is worked out fresh every time. */
export const finFindings = pgTable("fin_findings", {
  key: text("key").primaryKey(), status: text("status").notNull(), note: text("note").notNull(), amountPaise: paise("amount_paise").notNull().default(0), decidedBy: text("decided_by"), decidedAt: ts("decided_at").notNull().default(sql`now()`),
});

// ---------- Team Live: staff online / active time per IST day (Admin → CRM → Team Live, migration 0075) ----------
export const staffPresence = pgTable("staff_presence", {
  userId: text("user_id").notNull(),
  /** IST date, "2026-12-06". */
  day: text("day").notNull(),
  firstSeenAt: ts("first_seen_at").notNull().default(sql`now()`),
  /** Admin panel open on screen. */
  lastSeenAt: ts("last_seen_at").notNull().default(sql`now()`),
  /** Mouse / keyboard / touch in the last 10 minutes. */
  lastActiveAt: ts("last_active_at"),
  activeMinutes: integer("active_minutes").notNull().default(0),
  lastPath: text("last_path"),
  // ---- Vishwaship CRM app (migration 0112) ----
  /** Self-reported work status: available | break | meeting | demo | away | leave (null = not set). */
  workStatus: text("work_status"),
  workStatusAt: ts("work_status_at"),
  workStatusNote: text("work_status_note"),
  /** The lead open on the person's screen (CRM app / Sales360 lead page). */
  currentLeadId: text("current_lead_id"),
  currentLeadAt: ts("current_lead_at"),
  /** Last heartbeat from the CRM mobile app. */
  appSeenAt: ts("app_seen_at"),
  lastLogoutAt: ts("last_logout_at"),
}, (t) => [primaryKey({ name: "staff_presence_pk", columns: [t.userId, t.day] })]);

// ---------- Vishwaship CRM app (migration 0112) ----------
/** Status periods (break, meeting, leave …) — self-reported unless source = auto. */
export const crmStatusLog = pgTable("crm_status_log", {
  id: id(),
  userId: text("user_id").notNull(),
  status: text("status").notNull(),
  source: text("source").notNull().default("self"),
  note: text("note"),
  leadId: text("lead_id"),
  startedAt: ts("started_at").notNull().default(sql`now()`),
  endedAt: ts("ended_at"),
}, (t) => [index("crm_status_log_user").on(t.userId, t.startedAt)]);

/** The CRM app's notification bell (one row per person); also sent as a push notification. */
export const crmNotifications = pgTable("crm_notifications", {
  id: id(),
  userId: text("user_id").notNull(),
  category: text("category").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  href: text("href"),
  dedupeKey: text("dedupe_key"),
  readAt: ts("read_at"),
  pushedAt: ts("pushed_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("crm_notifications_dedupe").on(t.dedupeKey), index("crm_notifications_user").on(t.userId, t.createdAt)]);

/** Admin remarks / instructions to an employee (about a lead, a delay …) with the employee's answer. */
export const crmRemarks = pgTable("crm_remarks", {
  id: id(),
  about: text("about").notNull().default("employee"),
  userId: text("user_id").notNull(),
  leadId: text("lead_id"),
  instruction: text("instruction").notNull(),
  priority: text("priority").notNull().default("normal"),
  dueAt: ts("due_at"),
  status: text("status").notNull().default("open"), // open | answered | closed
  response: text("response"),
  respondedAt: ts("responded_at"),
  reviewedBy: text("reviewed_by"),
  reviewedAt: ts("reviewed_at"),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
}, (t) => [index("crm_remarks_user").on(t.userId, t.status)]);

/** Promises made to a customer (send rates, call back, demo …). */
export const crmCommitments = pgTable("crm_commitments", {
  id: id(),
  leadId: text("lead_id").notNull(),
  userId: text("user_id").notNull(),
  kind: text("kind").notNull().default("other"),
  details: text("details").notNull(),
  dueAt: ts("due_at").notNull(),
  status: text("status").notNull().default("open"), // open | done | cancelled
  doneAt: ts("done_at"),
  delayReason: text("delay_reason"),
  remindedAt: ts("reminded_at"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [index("crm_commitments_user").on(t.userId, t.status, t.dueAt), index("crm_commitments_lead").on(t.leadId)]);

/** Large lead assignments (10,000+), run in batches by the job worker. */
export const crmBulkJobs = pgTable("crm_bulk_jobs", {
  id: id(),
  byUserId: text("by_user_id").notNull(),
  kind: text("kind").notNull().default("assign"),
  spec: jsonb("spec").notNull().default({}),
  leadIds: jsonb("lead_ids").notNull().default([]),
  plan: jsonb("plan").notNull().default([]),
  total: integer("total").notNull().default(0),
  done: integer("done").notNull().default(0),
  changed: integer("changed").notNull().default(0),
  failed: integer("failed").notNull().default(0),
  failedIds: jsonb("failed_ids").notNull().default([]),
  status: text("status").notNull().default("running"), // running | done | failed
  error: text("error"),
  createdAt: created(),
  finishedAt: ts("finished_at"),
});

// ---------- Internal Management Portal (migrations 0083+) ----------
export * from "./schema-team";
export * from "./schema-client";
export * from "./schema-dept";
export * from "./schema-owner";
export * from "./schema-signup";
export * from "./schema-agreement";
export * from "./schema-staff-joining";

// ---------- GST billing, accounting and reconciliation (migration 0129; docs/gst-finance/) ----------

/** Last number used per document series, e.g. "VS/26-27/" (one row lock per number: no duplicates, no gaps). */
export const docSequences = pgTable("doc_sequences", { series: text("series").primaryKey(), last: integer("last").notNull().default(0), updatedAt: ts("updated_at").notNull().default(sql`now()`) });

/** Tax rule of a service from a date (IST, YYYY-MM-DD). A rate change is a new row, so earlier supplies keep their rate. */
export const gstServiceConfigs = pgTable("gst_service_configs", {
  id: id(), service: text("service").notNull(), name: text("name").notNull(), category: text("category").notNull(), sac: text("sac").notNull(), rateBps: integer("rate_bps").notNull(),
  priceBasis: text("price_basis").notNull().default("exclusive"), // exclusive | inclusive
  taxability: text("taxability").notNull().default("taxable"), // taxable | nil | exempt | non_gst
  posRule: text("pos_rule").notNull().default("recipient"), // recipient | transport_goods
  mechanism: text("mechanism").notNull().default("forward"), // forward | reverse
  effectiveFrom: text("effective_from").notNull(), effectiveTo: text("effective_to"), notificationRef: text("notification_ref"),
  caStatus: text("ca_status").notNull().default("pending"), // pending | approved | rejected
  caBy: text("ca_by"), caAt: ts("ca_at"), note: text("note"), createdBy: text("created_by"), createdAt: created(),
}, (t) => [uniqueIndex("gst_service_configs_from").on(t.service, t.effectiveFrom)]);

/** GST registrations of a customer. The default one is mirrored on orgs (gstin, gst_legal_name, address), which invoices read. */
export const orgGstRegistrations = pgTable("org_gst_registrations", {
  id: id(), orgId: text("org_id").notNull().references(() => orgs.id), gstin: text("gstin").notNull(), legalName: text("legal_name").notNull(), tradeName: text("trade_name"), address: jsonb("address").notNull().default({}),
  billingEmail: text("billing_email"), contactName: text("contact_name"), contactPhone: text("contact_phone"), businessStatus: text("business_status"), isDefault: boolean("is_default").notNull().default(false),
  status: text("status").notNull().default("unverified"), // unverified | verified | invalid (set by staff after checking the GST portal)
  verifiedBy: text("verified_by"), verifiedAt: ts("verified_at"), verifyNote: text("verify_note"), active: boolean("active").notNull().default(true), createdAt: created(), updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("org_gst_registrations_gstin").on(t.orgId, t.gstin)]);

/** Invoice prepared but not issued: draft → approved → issued (or rejected). Has no number and is not a tax invoice. */
export const invoiceDrafts = pgTable("invoice_drafts", {
  id: id(), orgId: text("org_id").notNull().references(() => orgs.id), periodFrom: ts("period_from").notNull(), periodTo: ts("period_to").notNull(), status: text("status").notNull().default("draft"),
  taxablePaise: paise("taxable_paise").notNull(), gstPaise: paise("gst_paise").notNull(), lines: integer("lines").notNull(), linesHash: text("lines_hash").notNull(), note: text("note"), docId: text("doc_id"),
  createdBy: text("created_by"), approvedBy: text("approved_by"), approvedAt: ts("approved_at"), createdAt: created(),
}, (t) => [index("invoice_drafts_org").on(t.orgId, t.status)]);

/** Double-entry journal. Append-only (DB trigger). One source record = one or more journals (seq 2+ are corrections by difference). */
export const accJournals = pgTable("acc_journals", {
  id: id(), entryDate: ts("entry_date").notNull(), period: text("period").notNull(), sourceType: text("source_type").notNull(), sourceId: text("source_id").notNull(), seq: integer("seq").notNull().default(1),
  memo: text("memo").notNull(), orgId: text("org_id"), createdBy: text("created_by"), createdAt: created(),
}, (t) => [uniqueIndex("acc_journals_source").on(t.sourceType, t.sourceId, t.seq), index("acc_journals_date").on(t.entryDate)]);
export const accLines = pgTable("acc_lines", {
  id: id(), journalId: text("journal_id").notNull().references(() => accJournals.id), account: text("account").notNull(),
  party: text("party"), // org:<id> | franchise:<id> | supplier:<name>
  debitPaise: paise("debit_paise").notNull().default(0), creditPaise: paise("credit_paise").notNull().default(0),
}, (t) => [index("acc_lines_journal").on(t.journalId), index("acc_lines_account").on(t.account, t.party)]);

/** Monthly closing: open → reviewed → approved (CA) → locked. */
export const finPeriods = pgTable("fin_periods", {
  period: text("period").primaryKey(), status: text("status").notNull().default("open"), checks: jsonb("checks").notNull().default([]), checkedAt: ts("checked_at"), reviewedBy: text("reviewed_by"), reviewedAt: ts("reviewed_at"),
  approvedBy: text("approved_by"), approvedAt: ts("approved_at"), lockedBy: text("locked_by"), lockedAt: ts("locked_at"), note: text("note"),
});
/** Return preparation: draft → verified → ca_approved → exported → filed (needs the ARN) → reconciled. The platform never files a return. */
export const gstFilings = pgTable("gst_filings", {
  id: id(), returnType: text("return_type").notNull(), period: text("period").notNull(), status: text("status").notNull().default("draft"), figures: jsonb("figures"), arn: text("arn"), filedOn: text("filed_on"), evidenceKey: text("evidence_key"),
  history: jsonb("history").notNull().default([]), updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("gst_filings_period").on(t.returnType, t.period)]);
/** CA decisions, append-only; the latest row of a topic counts. */
export const caApprovals = pgTable("ca_approvals", {
  id: id(), topic: text("topic").notNull(), decision: text("decision").notNull(), choice: text("choice"), caName: text("ca_name").notNull(), caMembership: text("ca_membership"), reference: text("reference").notNull(), note: text("note"), evidenceKey: text("evidence_key"),
  recordedBy: text("recorded_by").notNull(), recordedRole: text("recorded_role").notNull(), createdAt: created(),
}, (t) => [index("ca_approvals_topic").on(t.topic, t.createdAt)]);
export const finImports = pgTable("fin_imports", {
  id: id(), kind: text("kind").notNull(), name: text("name").notNull(), sha256: text("sha256").notNull(), rows: integer("rows").notNull(), added: integer("added").notNull(), period: text("period"), fileKey: text("file_key"), createdBy: text("created_by"), createdAt: created(),
}, (t) => [uniqueIndex("fin_imports_file").on(t.kind, t.sha256)]);
/** GSTR-2B rows from a file downloaded from the GST portal by the business / CA. */
export const gstr2bLines = pgTable("gstr2b_lines", {
  id: id(), importId: text("import_id").notNull().references(() => finImports.id), period: text("period").notNull(), supplierGstin: text("supplier_gstin").notNull(), supplierName: text("supplier_name"), kind: text("kind").notNull().default("invoice"), number: text("number").notNull(), docDate: text("doc_date"),
  taxablePaise: paise("taxable_paise").notNull(), cgstPaise: paise("cgst_paise").notNull().default(0), sgstPaise: paise("sgst_paise").notNull().default(0), igstPaise: paise("igst_paise").notNull().default(0), itcAvailable: boolean("itc_available"),
  status: text("status").notNull().default("missing_in_books"), billId: text("bill_id"), note: text("note"),
}, (t) => [uniqueIndex("gstr2b_lines_doc").on(t.period, t.supplierGstin, t.kind, t.number)]);
/** Bank statement rows (amount + = money in, − = money out). */
export const bankLines = pgTable("bank_lines", {
  id: id(), importId: text("import_id").notNull().references(() => finImports.id), account: text("account").notNull(), txnDate: ts("txn_date").notNull(), narration: text("narration").notNull(), reference: text("reference"), amountPaise: paise("amount_paise").notNull(), balancePaise: paise("balance_paise"),
  rowHash: text("row_hash").notNull().unique(), status: text("status").notNull().default("unmatched"), matchType: text("match_type"), matchIds: jsonb("match_ids").notNull().default([]), differencePaise: paise("difference_paise").notNull().default(0), note: text("note"), matchedBy: text("matched_by"), matchedAt: ts("matched_at"),
}, (t) => [index("bank_lines_date").on(t.txnDate, t.status)]);
/** Receipt vouchers (GST on advances) and refund vouchers. Written only after the CA approves the "advance" treatment. Append-only. */
export const gstVouchers = pgTable("gst_vouchers", {
  id: id(), orgId: text("org_id").notNull().references(() => orgs.id), kind: text("kind").notNull(), number: text("number").notNull().unique(), voucherDate: ts("voucher_date").notNull(), period: text("period").notNull(), amountPaise: paise("amount_paise").notNull(), taxablePaise: paise("taxable_paise").notNull(),
  cgstPaise: paise("cgst_paise").notNull().default(0), sgstPaise: paise("sgst_paise").notNull().default(0), utgstPaise: paise("utgst_paise").notNull().default(0), igstPaise: paise("igst_paise").notNull().default(0), rateBps: integer("rate_bps").notNull(), placeOfSupply: text("place_of_supply"), snapshot: jsonb("snapshot").notNull(),
  sourceKey: text("source_key").notNull().unique(), createdAt: created(),
}, (t) => [index("gst_vouchers_period").on(t.period, t.orgId)]);
/** Online Store fee rate for one customer (scope org) or store plan (scope plan); no rule = the "store_fee_bps" setting. */
export const storeFeeRules = pgTable("store_fee_rules", {
  id: id(), scope: text("scope").notNull(), scopeId: text("scope_id").notNull(), feeBps: integer("fee_bps").notNull(), effectiveFrom: ts("effective_from").notNull(), note: text("note"), createdBy: text("created_by"), createdAt: created(),
}, (t) => [index("store_fee_rules_scope").on(t.scope, t.scopeId, t.effectiveFrom)]);
export const exportJobs = pgTable("export_jobs", {
  id: id(), orgId: text("org_id"), kind: text("kind").notNull(), params: jsonb("params").notNull(), status: text("status").notNull().default("queued"), fileKey: text("file_key"), fileName: text("file_name"), sizeBytes: integer("size_bytes"), error: text("error"), requestedBy: text("requested_by").notNull(),
  createdAt: created(), finishedAt: ts("finished_at"),
}, (t) => [index("export_jobs_org").on(t.orgId, t.createdAt)]);

/** Franchise Lite (owner 2026-12-26), one row per account: its margin on our rates, and its own details printed on receipts. */
export const franchiseLiteSettings = pgTable("franchise_lite_settings", {
  orgId: text("org_id").primaryKey().references(() => orgs.id),
  marginBps: integer("margin_bps").notNull().default(0),
  marginFlatPaise: paise("margin_flat_paise").notNull().default(0),
  /** LiteSeller (src/lib/franchise-lite.ts); null = taken from the account's profile. */
  seller: jsonb("seller"),
  updatedBy: text("updated_by"), updatedAt: ts("updated_at").notNull().defaultNow(),
});
/** The account's own bill to its customer for one shipment: one per shipment, numbered per financial year (April to March). */
export const franchiseLiteReceipts = pgTable("franchise_lite_receipts", {
  id: id(), orgId: text("org_id").notNull().references(() => orgs.id), shipmentId: text("shipment_id").notNull().references(() => shipments.id),
  fy: text("fy").notNull(), seq: integer("seq").notNull(), number: text("number").notNull(),
  data: jsonb("data").notNull(), totalPaise: paise("total_paise").notNull(),
  updatedBy: text("updated_by"), createdAt: created(), updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("franchise_lite_receipts_shipment").on(t.shipmentId), uniqueIndex("franchise_lite_receipts_seq").on(t.orgId, t.fy, t.seq)]);

// ---------- Client CRM (owner 2026-12-29, migration 0146): a customer account's own leads, chats, staff and connections ----------
export const ccrmSettings = pgTable("ccrm_settings", {
  orgId: text("org_id").primaryKey().references(() => orgs.id), lastLeadNo: integer("last_lead_no").notNull().default(0),
  autoAssign: boolean("auto_assign").notNull().default(false), messages: jsonb("messages"), updatedAt: ts("updated_at").notNull().defaultNow(),
});
/** Sales staff of the account: users.kind = "client_staff" (users.org_id stays empty), own login at /client-crm/login/. */
export const ccrmMembers = pgTable("ccrm_members", {
  userId: text("user_id").primaryKey().references(() => users.id), orgId: text("org_id").notNull().references(() => orgs.id),
  /** manager | executive */ role: text("role").notNull().default("executive"),
  getsLeads: boolean("gets_leads").notNull().default(true), active: boolean("active").notNull().default(true), createdAt: created(),
}, (t) => [index("ccrm_members_org").on(t.orgId)]);
export const ccrmLeads = pgTable("ccrm_leads", {
  id: id(), orgId: text("org_id").notNull().references(() => orgs.id), leadNo: integer("lead_no").notNull(),
  name: text("name").notNull(), mobile: text("mobile"), email: text("email"), city: text("city"), company: text("company"), interest: text("interest"),
  source: text("source").notNull().default("manual"), campaign: text("campaign"), adName: text("ad_name"), formName: text("form_name"), answers: jsonb("answers").notNull().default([]),
  /** new | follow_up | potential | won | closed */ stage: text("stage").notNull().default("new"), closeReason: text("close_reason"), quality: text("quality").notNull().default("unrated"),
  assignedTo: text("assigned_to"), assignedAt: ts("assigned_at"),
  callAttempts: integer("call_attempts").notNull().default(0), lastCallAt: ts("last_call_at"), lastCallOutcome: text("last_call_outcome"), nextFollowUpAt: ts("next_follow_up_at"), lastNote: text("last_note"),
  lastWaInAt: ts("last_wa_in_at"), waUnread: integer("wa_unread").notNull().default(0), waOptOutAt: ts("wa_opt_out_at"),
  wonAt: ts("won_at"), /** Orders booked after this make the lead a customer. */ wonFrom: ts("won_from").notNull().defaultNow(),
  createdBy: text("created_by"), lastActivityAt: ts("last_activity_at").notNull().defaultNow(), createdAt: created(), updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ccrm_leads_org_id").on(t.orgId, t.id), uniqueIndex("ccrm_leads_no").on(t.orgId, t.leadNo), index("ccrm_leads_stage").on(t.orgId, t.stage, t.assignedTo), index("ccrm_leads_mobile").on(t.orgId, t.mobile)]);
export const ccrmActivities = pgTable("ccrm_activities", {
  id: id(), orgId: text("org_id").notNull(), leadId: text("lead_id").notNull(), kind: text("kind").notNull(), body: text("body"), meta: jsonb("meta").notNull().default({}), byUserId: text("by_user_id"), createdAt: created(),
}, (t) => [index("ccrm_activities_lead_at").on(t.leadId, t.createdAt), index("ccrm_activities_org_at").on(t.orgId, t.kind, t.createdAt)]);
export const ccrmConnections = pgTable("ccrm_connections", {
  id: id(), orgId: text("org_id").notNull().references(() => orgs.id), /** meta | meta_login | whatsapp */ kind: text("kind").notNull(), /** Page ID or phone number ID */ externalId: text("external_id").notNull(),
  name: text("name").notNull(), /** encryptJson: tokens and app secret, never sent to a browser */ secretEnc: text("secret_enc").notNull(), config: jsonb("config").notNull().default({}), webhookKey: text("webhook_key").notNull(),
  lastOkAt: ts("last_ok_at"), lastEventAt: ts("last_event_at"), lastError: text("last_error"), createdBy: text("created_by"), createdAt: created(), updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ccrm_connections_one").on(t.orgId, t.kind, t.externalId), uniqueIndex("ccrm_connections_key").on(t.webhookKey), index("ccrm_connections_ext").on(t.kind, t.externalId)]);
export const ccrmMetaLeads = pgTable("ccrm_meta_leads", {
  orgId: text("org_id").notNull().references(() => orgs.id), metaLeadId: text("meta_lead_id").notNull(), leadId: text("lead_id").notNull(), createdAt: created(),
}, (t) => [primaryKey({ columns: [t.orgId, t.metaLeadId] })]);
export const ccrmMessages = pgTable("ccrm_messages", {
  id: id(), orgId: text("org_id").notNull().references(() => orgs.id), leadId: text("lead_id"), mobile: text("mobile").notNull(), name: text("name"), /** in | out */ direction: text("direction").notNull(), body: text("body").notNull(),
  waMsgId: text("wa_msg_id"), status: text("status"), error: text("error"), byUserId: text("by_user_id"), createdAt: created(),
}, (t) => [uniqueIndex("ccrm_messages_wa").on(t.orgId, t.waMsgId), index("ccrm_messages_chat").on(t.orgId, t.mobile, t.createdAt)]);
