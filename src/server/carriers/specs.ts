/**
 * Courier integration catalogue (Admin → Settings → Courier Integrations).
 *
 * Everything security-relevant about a provider lives here in code, never in Admin-editable config:
 * the HTTPS hosts an account may call, which fields are secrets, and which capabilities the adapter
 * implements. Admin can only pick an approved base URL, enter credentials and record verification.
 */
import type { Capability } from "@/server/providers/types";

export type Service = "B2C" | "B2B";
export type Route = "direct" | "aggregator";

export interface FieldSpec { key: string; label: string; secret?: boolean; placeholder?: string; help?: string }

export interface CarrierSpec {
  adapter: string;
  name: string;
  /** Logo shown in Admin (customer quotes show the actual courier's logo). */
  logo?: string;
  route: Route;
  services: Service[];
  /** "implemented" = adapter code exists and can be verified; "documentation_required" = no adapter yet. */
  build: "implemented" | "documentation_required";
  /** Approved base URLs per environment. An editable base URL must be one of these hosts. */
  hosts: { test: string[]; live: string[] };
  defaultBaseUrl?: { test?: string; live?: string };
  baseUrlEditable?: boolean;
  /** Credential and account fields (secrets are encrypted, write-only, masked). */
  fields: FieldSpec[];
  /** Is there a sandbox separate from production? */
  sandbox: boolean;
  webhooks: string;
  docs: string;
  /** What is still needed before each capability can be built or verified. */
  missing: Partial<Record<Capability | "general", string>>;
  /** Per-service notes shown on the account page. */
  serviceNotes?: Partial<Record<Service, string>>;
}

export const SHIPMOZO_HOSTS = ["shipping-api.com"];

export const CARRIER_SPECS: Record<string, CarrierSpec> = {
  shipmozo: {
    adapter: "shipmozo", name: "Shipmozo", route: "aggregator", services: ["B2C", "B2B"], build: "implemented",
    hosts: { test: SHIPMOZO_HOSTS, live: SHIPMOZO_HOSTS },
    defaultBaseUrl: { test: "https://shipping-api.com/app/api/v1", live: "https://shipping-api.com/app/api/v1" }, baseUrlEditable: true,
    fields: [
      { key: "publicKey", label: "Public key", secret: true, help: "Shipmozo panel → Profile (or the Login API)" },
      { key: "privateKey", label: "Private key", secret: true },
    ],
    sandbox: false,
    webhooks: "Not in the supplied guide — tracking is polled every 10 minutes until Shipmozo supplies a signed webhook contract.",
    docs: "Shipmozo API Setup Guide (PDF supplied 2026-11-18): info, push-order, assign-courier, schedule-pickup, cancel-order, get-order-detail, rate-calculator, pincode-serviceability, get-order-label, track-order, create/get-warehouses.",
    missing: {
      general: "Shipmozo has no sandbox in the guide: every test call runs on the live account. Confirm the base URL and that API access is enabled for your account.",
      quote: "The guide does not document the rate-calculator response. Field mapping (courier_id, charges, GST, ETA, pickups_automatically_scheduled) is verified from a real response, and a Rate check against the Shipmozo panel with identical inputs must match before rates are marked verified.",
      book: "B2B: push-order documents a single weight and one set of dimensions. Multi-carton B2B bookings need Shipmozo's B2B / MPS push-order fields (per-box dimensions, invoice / e-way bill rules) before B2B booking can be verified.",
      inbound_events: "Webhook payload, signing method and event list for your account.",
    },
    serviceNotes: {
      B2C: "Single-package parcels (type_of_package SPS). Courier IDs come from the rate-calculator response.",
      B2B: "Multi-carton / cargo (type_of_package set below, default MPS; LTL cargo rates — type B2B — are asked for as well). Ask Shipmozo which package type, courier IDs and rate card apply to your B2B account.",
    },
  },
  delhivery_b2c: {
    adapter: "delhivery_b2c", name: "Delhivery B2C Direct", route: "direct", services: ["B2C"], build: "implemented",
    hosts: { test: ["staging-express.delhivery.com", "express-dev-test.delhivery.com"], live: ["track.delhivery.com"] },
    fields: [{ key: "apiToken", label: "API token", secret: true, help: "Delhivery ONE → Settings → API setup" }],
    sandbox: true,
    webhooks: "Delhivery pushes scans only after its webhook form is approved for your client — polled every 10 minutes until then.",
    docs: "Delhivery One B2C developer portal (one.delhivery.com/developer-portal/documents/b2c).",
    missing: { quote: "Confirm whether your contract is billed from the Shipping Cost API or a contracted rate card (set the rate source on the Delhivery settings page)." },
  },
  delhivery_b2b: {
    adapter: "delhivery_b2b", name: "Delhivery Direct B2B", route: "direct", services: ["B2B"], build: "implemented",
    hosts: { test: ["ltl-clients-api-dev.delhivery.com"], live: ["ltl-clients-api.delhivery.com"] },
    fields: [{ key: "username", label: "B2B API username", secret: true }, { key: "password", label: "B2B API password", secret: true }],
    sandbox: true,
    webhooks: "Status push needs Delhivery's webhook form approval — polled every 10 minutes until then.",
    docs: "Delhivery One B2B developer portal + B2B API reference (apidocs.delhivery.in).",
    missing: { quote: "Confirm Freight Estimator access or supply the contracted B2B rate card (set on the Delhivery settings page)." },
  },
  shiporax: {
    adapter: "shiporax", name: "Shipora X", route: "aggregator", services: ["B2C"], build: "implemented",
    hosts: { test: ["shiporax.com"], live: ["shiporax.com"] },
    defaultBaseUrl: { test: "https://shiporax.com", live: "https://shiporax.com" }, baseUrlEditable: true,
    fields: [
      { key: "apiKey", label: "API key (X-Api-Key)", secret: true },
      { key: "webhookToken", label: "Webhook token (any long random text you choose)", secret: true, help: "Put it in the webhook URL you give Shipora X" },
    ],
    sandbox: false,
    webhooks: "Tracking push supported: give Shipora X the webhook URL shown on this page (it carries your webhook token). Payload { waybillDetails: { waybill, currentStatus, statusDate } }. Tracking is also polled every 10 minutes.",
    docs: "Endpoint list from the owner (2026-11-18) + live read-only checks: GET /api/couriers, POST /api/orders/calc-rate (weight kg, pickup_pincode, delivery_pincode, length/breadth/height cm), webhook payload.",
    missing: {
      general: "Ask Shipora X whether they sign webhooks (header + secret); until then the token in the URL authenticates pushes.",
      quote: "Whether calc-rate 'total' includes GST (no GST field is returned) — set the GST basis under Service settings — and how to request COD charges (codCharge stayed 0 for every COD request tried), so COD is off until confirmed.",
      book: "Built from a real test order (2026-11-18): import (customer_* fields, warehouse_id) → read back and check address + pickup warehouse → PATCH /api/orders/:id/ship {courierId, rateId} → AWB from GET /api/orders/:id. Not yet run end-to-end with a real shipment: the first live booking verifies the ship response and charge. B2B: Shipora X's B2B rate/booking parameters are still needed.",
      label: "GET /api/orders/:id/label returns an HTML 4×6 / A4 label; served sandboxed from the order page (not in bulk PDF downloads).",
      cancel: "POST /api/orders/:id/cancel (confirmed on the test order).",
      track: "Response shape of GET /api/orders/track-by-awb/:awb and the full status list (pickup / out-for-delivery codes).",
    },
  },
  shiprocket: {
    adapter: "shiprocket", name: "Shiprocket", route: "aggregator", services: ["B2C"], build: "implemented",
    hosts: { test: ["apiv2.shiprocket.in"], live: ["apiv2.shiprocket.in"] },
    defaultBaseUrl: { test: "https://apiv2.shiprocket.in/v1/external", live: "https://apiv2.shiprocket.in/v1/external" },
    fields: [
      { key: "email", label: "API user email", secret: true, help: "Shiprocket panel → Settings → API → Configure → Create an API User (use an email different from your login)" },
      { key: "password", label: "API user password", secret: true },
    ],
    sandbox: false,
    webhooks: "Tracking is polled every 10 minutes (Shiprocket webhooks are set per account in its panel; not wired yet).",
    docs: "Shiprocket API (apiv2.shiprocket.in/v1/external): auth/login (token 240 h), courier/serviceability, orders/create/adhoc, courier/assign/awb, courier/generate/pickup, courier/generate/label, courier/track/awb, orders/cancel, settings/company/pickup + addpickup.",
    missing: {
      general: "No sandbox: every call runs on the live Shiprocket account and bookings spend its wallet. Keep the Shiprocket wallet recharged; a new pickup address may need OTP verification in the Shiprocket panel before its first booking.",
      quote: "Confirm with one Rate check that 'rate' matches the Shiprocket panel for the same inputs and whether it includes GST (Service settings, default: excluding GST, 18% added).",
    },
    serviceNotes: { B2C: "Single-package parcels. B2B cargo (Shiprocket Cargo) is a separate product with its own API — not connected." },
  },
  velocity: {
    adapter: "velocity", name: "Velocity", route: "aggregator", services: ["B2C"], build: "implemented",
    hosts: { test: ["shazam.velocity.in"], live: ["shazam.velocity.in"] },
    defaultBaseUrl: { test: "https://shazam.velocity.in/custom/api/v1", live: "https://shazam.velocity.in/custom/api/v1" },
    fields: [
      { key: "apiKey", label: "API key", secret: true, help: "dashboard.velocity.in → Settings → API Keys → Generate API Key (shown once; valid up to 365 days — renew it here before it expires)" },
      { key: "webhookToken", label: "Webhook token (any long random text you choose)", secret: true, help: "Put it in the webhook URL you add in Velocity → Settings → Webhooks (authentication: None)" },
    ],
    sandbox: false,
    webhooks: "Tracking push supported: add the webhook URL shown on this page in Velocity → Settings → Webhooks (it carries your webhook token). Payload { event, event_id, event_timestamp, data { tracking_number, status, sub_status } }. Velocity switches a webhook off after 5 failed tries; tracking is also polled every 10 minutes.",
    docs: "Velocity Shipping API (velocity.in/shipping-faq/api, read 2026-12-03): rates, forward-order + forward-order-shipment, order-tracking, cancel-order, reattempt / initiate-rto, warehouse, shipments (order details), cod-remittance, shipping-charges, webhooks.",
    missing: {
      general: "No sandbox: every call runs on the live Velocity account and bookings spend its balance. The guide's samples disagree on the 'Bearer' prefix — Vishwaship tries Bearer first and remembers the form that works.",
      quote: "The guide does not say whether /rates charges include GST. Default here: excluding GST (18% added) — confirm with one Rate check against the Velocity panel and change it under Service settings if needed. The platform fee is charged as its own line.",
      book: "Built from the guide: forward-order → forward-order-shipment (carrier_id from the rate). The first live booking verifies the AWB, label and pickup reply. One package per order; FOD is not offered.",
      pickup: "No separate pickup API: Velocity schedules the pickup when the AWB is assigned (pickup_generated).",
      cancel: "cancel-order by AWB, asynchronous, only before pickup.",
      reverse: "Reverse pickups (reverse-order-orchestration) are not connected yet.",
    },
    serviceNotes: { B2C: "Single-package parcels. Courier ids (carrier_id) come from the rates reply; restrict them below if needed." },
  },
  shypfy: {
    adapter: "shypfy", name: "Shypfy", route: "aggregator", services: ["B2C", "B2B"], build: "implemented",
    hosts: { test: ["app.shypfy.com"], live: ["app.shypfy.com"] },
    defaultBaseUrl: { test: "https://app.shypfy.com", live: "https://app.shypfy.com" },
    fields: [
      { key: "clientId", label: "Client ID", secret: true, help: "Given by Shypfy at onboarding (ask your Shypfy account manager)" },
      { key: "username", label: "API username", secret: true },
      { key: "password", label: "API password", secret: true },
      { key: "webhookToken", label: "Webhook token (any long random text you choose)", secret: true, help: "Put it in the webhook URL you add in Shypfy → Webhooks (topic track_updated; Shypfy also asks for a secret of 8–30 characters — any text)" },
    ],
    sandbox: false,
    webhooks: "Tracking push supported: add the webhook URL shown on this page in Shypfy (topic track_updated). Payload { id, wbn, status, desc, location, ctime, edd }. Tracking is also polled every 10 minutes.",
    docs: "Shypfy API Docs v3.8.2 + Shypfy B2B API Docs v1.0.0 (OpenAPI files from the owner, 2026-12-04): auth token, v3 serviceability with rates, package create / cancel / label, B2B shipment + label, track, NDR v2, address v2, manifest v2, webhooks v2.",
    missing: {
      general: "No sandbox: every call runs on the live Shypfy account and bookings spend its balance. B2B must be switched on for the account by the Shypfy account manager.",
      quote: "B2C: live rates from /data/v3/serviceability (GST shown separately). Shypfy picks the courier itself at booking, so one rate is shown at the dearest courier group it could pick — unless Shypfy confirms courier selection (courier_group) for your account and it is switched on below. B2B: no rate API — rates come from the courier-wise contract card in code (Delhivery, Xpressbees, Movin; zone to zone, FSC, docket, FOV, green tax, handling, ODA). ODA is read from the Delhivery B2B account's pincode check and charged whenever it cannot be confirmed.",
      book: "Built from the API documents: B2C package/create (one package, COD up to ₹49,999), B2B shipment (Prepaid only, E-Way Bill needed from ₹50,000). The first live booking of each verifies the reply, label and pickup.",
      pickup: "No pickup API: Shypfy schedules the pickup when the shipment is created.",
      cancel: "B2C cancel by tracking id. The B2B document has no cancel API — the same cancel is tried; if it fails, cancel in the Shypfy panel.",
      reverse: "Reverse pickups (payment_mode Pickup) are not connected yet.",
    },
    serviceNotes: {
      B2C: "Single-package parcels. Courier groups come from the rates reply; restrict them below if needed.",
      B2B: "Multi-box cargo, Prepaid only. Rates from the courier-wise contract card (Delhivery / Xpressbees / Movin). With courier selection off, one rate at the dearest courier.",
    },
  },
  indiapost: {
    adapter: "indiapost", name: "India Post", logo: "india-post", route: "direct", services: ["B2C"], build: "implemented",
    // UAT host from the India Post integration document. The production host comes with the production credentials
    // (after UAT sign-off and IP whitelisting) and is added here only then.
    hosts: { test: ["test.cept.gov.in"], live: [] },
    defaultBaseUrl: { test: "https://test.cept.gov.in/beextcustomer" },
    fields: [
      { key: "username", label: "API username", secret: true, help: "Issued by India Post (CEPT) at onboarding — sandbox first, production after UAT sign-off" },
      { key: "password", label: "API password", secret: true },
      { key: "customerId", label: "Bulk customer id (10 digits)", placeholder: "3000064781" },
      { key: "contractSpeedPost", label: "Contract id — Speed Post (8 digits)", placeholder: "41585456" },
      { key: "contractBusinessParcel", label: "Contract id — Business Parcel", placeholder: "41585456", help: "Sandbox: blank = the Speed Post contract (one test contract covers every product)" },
      { key: "contract24Doc", label: "Contract id — 24 hr Speed Post document (optional)", placeholder: "41585456" },
      { key: "contract48Doc", label: "Contract id — 48 hr Speed Post document (optional)", placeholder: "41585456" },
      { key: "contract24Parcel", label: "Contract id — 24 hr Speed Post parcel (optional)", placeholder: "41585456" },
      { key: "barcodeFrom", label: "Barcode (AWB) series — first", placeholder: "ET21433001", help: "Two letters + 8 digits, as India Post assigned (the check digit and IN are added)" },
      { key: "barcodeTo", label: "Barcode (AWB) series — last", placeholder: "ET21434000" },
      { key: "dropoffOfficeId", label: "Drop-off post office id (optional, 8 digits)", help: "Blank = the delivery post office of each pickup PIN (India Post pincode search)" },
      { key: "webhookToken", label: "Webhook token (any long random text you choose)", secret: true, help: "Give India Post the webhook URL shown on this page; they also whitelist a static IP" },
    ],
    sandbox: true,
    webhooks: "India Post pushes tracking events to a webhook URL you give them (URL shown on this page, with your webhook token); they need a static IP to be whitelisted. Payload { article_number, event_code, event_description, event_date, event_time, event_office_name, … }. Tracking is also polled every 10 minutes (bulk tracking API).",
    docs: "India Post – External Integrations – Approach Document (updated 14.10.2026, mailed by CEPT 2026-12-31): access/login token (10 h), pincode-search, Speed Post / Business Parcel / 24 & 48 hr tariffs, process-articles booking, label/create/domestic, tracking/bulk, webhook payload.",
    missing: {
      general: "UAT (sandbox) first: India Post issues sandbox credentials, you test token, tariff, booking and tracking, both sides sign off, then production credentials + the production API address are issued (your server's IP must be whitelisted).",
      quote: "Tariff APIs per product (Speed Post, Business Parcel; 24 / 48 hr products when switched on). Rates exclude GST — Vishwaship adds 18% once. Verify one Rate check against the India Post tariff for the same inputs.",
      book: "process-articles with one article per order, drop-off at the booking post office. The barcode comes from your assigned series (S10 check digit). Prepaid only (COD only on the 24 hr parcel product).",
      label: "The document's label API needs the full booking data; Vishwaship prints its own label with the India Post barcode.",
      pickup: "Drop-off only for now (pickup booking needs India Post's pickup slots for your contract).",
      cancel: "No cancellation API in the document — an article not handed over at the post office is not booked.",
    },
    serviceNotes: { B2C: "One article per order, up to 35 kg (Speed Post document products up to 500 g). Speed Post up to 500 g: at most 42 × 29 × 2 cm. Parcels: at least 14 × 9 × 1 cm, at most 150 cm a side. Other sizes are not offered." },
  },
  ekart: {
    adapter: "ekart", name: "Ekart Direct", logo: "ekart", route: "direct", services: ["B2C"], build: "implemented",
    hosts: { test: ["app.elite.ekartlogistics.in"], live: ["app.elite.ekartlogistics.in"] },
    defaultBaseUrl: { test: "https://app.elite.ekartlogistics.in", live: "https://app.elite.ekartlogistics.in" },
    fields: [
      { key: "clientId", label: "Client ID", secret: true, help: "Given by Ekart at onboarding (ask your Ekart account manager)" },
      { key: "username", label: "API username", secret: true },
      { key: "password", label: "API password", secret: true },
      { key: "webhookToken", label: "Webhook token (any long random text you choose)", secret: true, help: "Put it in the webhook URL you add in the Ekart panel → Webhooks (topic track_updated; Ekart also asks for a secret of 6–30 characters — any text)" },
    ],
    sandbox: false,
    webhooks: "Tracking push supported: add the webhook URL shown on this page in the Ekart panel (topic track_updated). Payload { id, wbn, status, desc, location, ctime, edd }. Tracking is also polled every 10 minutes.",
    docs: "Ekart API Docs v3.8.10 (OpenAPI file from the owner, 2026-12-13; app.elite.ekartlogistics.in): auth token, v3 serviceability with rates, package create / cancel / label, track, NDR v2, address v2, manifest v2, webhooks v2.",
    missing: {
      general: "No sandbox: every call runs on the live Ekart account. Ekart runs on the same platform as Shypfy, so this adapter shares Shypfy's tested client.",
      quote: "Live rates from /data/v3/serviceability, one per service switched on below (Surface by default, Express optional). GST is shown separately in the reply. Confirm one Rate check against the Ekart panel before activation.",
      book: "package/create with service SURFACE / EXPRESS, one package, COD up to ₹49,999. The first live booking verifies the reply, label and pickup.",
      pickup: "No pickup API: Ekart schedules the pickup when the shipment is created.",
      reverse: "Reverse pickups (payment_mode Pickup, QC) and multi-package (MPS) shipments are not connected yet.",
    },
    serviceNotes: { B2C: "Single-package parcels booked directly with Ekart (Surface and, if switched on, Express)." },
  },
  dtdc: {
    adapter: "dtdc", name: "DTDC Direct", logo: "dtdc", route: "direct", services: ["B2C"], build: "implemented",
    hosts: { test: ["pxapi.dtdc.in"], live: ["pxapi.dtdc.in"] },
    defaultBaseUrl: { test: "https://pxapi.dtdc.in", live: "https://pxapi.dtdc.in" },
    fields: [
      { key: "apiKey", label: "API key", secret: true, help: "Given by DTDC for your customer code (ask your DTDC account manager)" },
      { key: "customerCode", label: "DTDC customer code", placeholder: "e.g. GL12345", help: "Shown in the DTDC customer portal next to your company name" },
      { key: "hubCode", label: "DTDC hub code (optional)", help: "Only if DTDC says no hub was found for your pickup PIN — ask DTDC for the code of your branch" },
    ],
    sandbox: false,
    webhooks: "Not in the DTDC API guide — tracking is polled every 10 minutes.",
    docs: "API guide in the DTDC customer portal (customer.dtdc.in, read 2026-12-18): softdata upload v2 (booking), shipping label, track, cancel. No rate, pickup, PIN check or NDR API.",
    missing: {
      general: "No sandbox: every booking is made on the live DTDC account.",
      quote: "DTDC has no rate API. Rates come from the account's contract card, read from the portal's Rate Calculator on 2026-12-19, up to 20 kg. DTDC's own PIN-to-zone list is not available: a lane that was not checked is priced at the dearer zone. Compare a Rate check with the portal calculator.",
      book: "The first live booking verifies the reply, label and tracking. DTDC refuses a PIN it does not serve at booking; nothing is charged then.",
      pickup: "No pickup API: arrange the pickup in the DTDC portal or with your DTDC branch.",
      ndr: "No NDR API in the guide: use the DTDC portal or the branch.",
    },
    serviceNotes: { B2C: "Single-package parcels up to 20 kg on your own DTDC account: Smart Express, Priority and Premium. COD is offered only after DTDC's COD charge is entered below." },
  },
  quickpost: {
    adapter: "quickpost", name: "QuickPost", route: "aggregator", services: ["B2C"], build: "implemented",
    hosts: { test: ["api.shipexindia.com"], live: ["api.shipexindia.com"] },
    defaultBaseUrl: { test: "https://api.shipexindia.com/v1/api/external", live: "https://api.shipexindia.com/v1/api/external" },
    fields: [
      { key: "email", label: "Panel login email", secret: true, help: "The email you log in to app.quickpost.in with" },
      { key: "password", label: "Panel password", secret: true },
    ],
    sandbox: false,
    webhooks: "No webhook in the API document — tracking is polled every 10 minutes (trackOrder needs your QuickPost user id: panel → Profile → User ID, set below).",
    docs: "QuickPost B2C API (Postman collection from the owner, 2026-12-13; base https://api.shipexindia.com/v1/api/external): generateToken, createOrder, serviceableCourierServices/rate, orderBooking, generateLabel, cancelledOrder, trackOrder, exceptionList, ndr/create, createPickupAddress, generateManifest.",
    missing: {
      general: "No sandbox: every call runs on the live QuickPost account and bookings spend its wallet. Ask QuickPost how long a token lasts.",
      quote: "QuickPost has no pincode-based rate API: rates exist only for a created order. With \"Live rates by rate-check order\" on, each new shipment shape creates one sample order (status new, never booked, cached 30 min). Ask QuickPost whether that is fine, or for a rate API by pincode / their rate card. Whether forward.charges includes the COD charge is not documented — COD rates add codCharges on top (verify with one COD Rate check).",
      book: "createOrder → rates for that order → orderBooking with the quoted courier. Booking stops (nothing booked) if the courier now costs more than quoted. The first live booking verifies the AWB, label and pickup.",
      pickup: "No pickup API: the courier partner schedules the pickup on booking.",
      cancel: "Only orders in Ready To Ship can be cancelled.",
      reverse: "Reverse pickups are not in the API document.",
    },
    serviceNotes: { B2C: "Single-package parcels. Courier services (e.g. Delhivery Surface 1KG, Dtdc Surface, Amazon Shipping) come from the rate reply; restrict them below if needed." },
  },
  quickpost_b2b: {
    adapter: "quickpost_b2b", name: "QuickPost Cargo", route: "aggregator", services: ["B2B"], build: "implemented",
    hosts: { test: ["api.shipexindia.com"], live: ["api.shipexindia.com"] },
    defaultBaseUrl: { test: "https://api.shipexindia.com/v1/api/external/b2b", live: "https://api.shipexindia.com/v1/api/external/b2b" },
    fields: [
      { key: "apiKey", label: "B2B API key (b2b_live_…)", secret: true, help: "QuickPost → Cargo panel → Settings → API & Webhooks. Not the B2C login." },
      { key: "webhookToken", label: "Webhook token (any long random text you choose)", secret: true, help: "Goes into the webhook URL you paste in QuickPost → Cargo → Settings → API & Webhooks" },
    ],
    sandbox: false,
    webhooks: "Tracking push supported: paste the webhook URL shown on this page as both the Tracking and the Shipment Details callback URL in QuickPost's Cargo panel (authentication: None — the token in the URL is the check). Tracking is also polled every 10 minutes.",
    docs: "QuickPost B2B API Documentation (PDF) + Postman collection from the owner, 2026-12-17: services, rateCalculator, createOrder, serviceableCourierServices/rate, orderBooking, order, trackOrder, cancelOrder, generatePickup, generateLabel, webhooks.",
    missing: {
      general: "No sandbox: every call runs on the live QuickPost account and bookings spend its Cargo wallet. The account needs an active B2B plan and completed KYC at QuickPost.",
      quote: "Live rates from /rateCalculator (no sample order needed), before GST with the full breakup. Confirm one Rate check against the Cargo panel.",
      book: "createOrder → the order is priced again → orderBooking. Nothing is booked if the service now costs more than quoted. Some couriers assign the AWB a few minutes later; it is then picked up automatically.",
      pickup: "Pickup is requested automatically after booking (generatePickup).",
      cancel: "Only before pickup (Ready To Ship).",
      ndr: "No NDR call in the B2B document — act in the QuickPost panel.",
      reverse: "Reverse pickups are not in the API document.",
    },
    serviceNotes: { B2B: "Multi-box cargo, Prepaid or COD, owner's risk. Services come from your QuickPost B2B plan; restrict them below if needed." },
  },
  blitzshipz: {
    adapter: "blitzshipz", name: "BlitzShipz", route: "aggregator", services: ["B2C"], build: "implemented",
    hosts: { test: ["open.blitzshipz.com"], live: ["open.blitzshipz.com"] },
    defaultBaseUrl: { test: "https://open.blitzshipz.com/api/v1", live: "https://open.blitzshipz.com/api/v1" },
    fields: [
      { key: "apiKey", label: "Access key", secret: true, help: "BlitzShipz panel → Settings → Profile → Access Key → Generate Key" },
      { key: "webhookToken", label: "Webhook token (any long random text you choose)", secret: true, help: "Goes into the webhook URL you add in BlitzShipz → Settings → Webhooks" },
    ],
    sandbox: false,
    webhooks: "Tracking push supported (ORDER_STATUS_UPDATE): add the webhook URL shown on this page in BlitzShipz → Settings → Webhooks. Needed in practice: BlitzShipz allows 100 requests per 15 minutes, so polling alone is slow with many shipments.",
    docs: "BlitzShipz Open API documentation (www.app.blitzshipz.com/open-api/documentation, read 2026-12-21): serviceability-rates, warehouses, orders, rates, generate-awb, track, cancel, labels/thermal, webhooks.",
    missing: {
      general: "No sandbox: every call runs on the live BlitzShipz account and bookings spend its wallet. Keep \"Auto Live\" switched off in the BlitzShipz panel, or it may ship orders on its own.",
      quote: "Live rates by PIN code, cached 20 minutes per lane and 0.5 kg step (limit: 100 requests per 15 minutes for everything). Totals are read as including GST, as in their panel; confirm with one prepaid and one COD Rate check. Not offered for values of ₹50,000 or more (no e-way bill field in the API).",
      book: "Pickup address (at its first booking) → order → priced again → AWB. Nothing is booked if the courier now costs more than quoted. An unclear answer stays on hold and is read back from BlitzShipz.",
      pickup: "No pickup call in the API: confirm on the first live booking that the courier comes by itself.",
      cancel: "By AWB, before pickup.",
      ndr: "The API document gives no action or remark for NDR — act in the BlitzShipz panel.",
      reverse: "Reverse orders exist in the API; not connected yet.",
    },
    serviceNotes: { B2C: "Single-package parcels, Prepaid and COD. Couriers (e.g. DTDC Surface, Delhivery Surface, Shadowfax) come from the rate reply; restrict them below if needed. Freight (B2B) is not in the BlitzShipz API." },
  },
  fship: {
    adapter: "fship", name: "Fship", route: "aggregator", services: ["B2C"], build: "implemented",
    hosts: { test: ["fship.in"], live: ["fship.in"] },
    defaultBaseUrl: { test: "https://capi-qc.fship.in/api", live: "https://capi.fship.in/api" },
    fields: [
      { key: "signature", label: "Client key (signature)", secret: true, help: "Fship panel → Settings → API Details → Client Key. The staging key is printed in their API guide." },
    ],
    sandbox: true,
    webhooks: "No webhook in the API guide — tracking is polled every 10 minutes.",
    docs: "Fship API Integration Guide V1.2.3.3 (PDF from the owner, 2026-12-29), checked against their staging server the same day: getallcourier, addwarehouse, ratecalculator, createforwardorder, registerpickup, trackinghistory, cancelorder, reattemptorder.",
    missing: {
      quote: "Live rates by PIN code, one call for all couriers, cached 10 minutes. Read as including GST, as on their staging server (the guide says excluding): confirm with one prepaid and one COD Rate check. Not offered for values of ₹50,000 or more (no e-way bill field in the API).",
      book: "Priced again → booked in one call, never sent twice: Fship makes a second AWB for a repeated order. Without a clear answer the money stays on hold and the order shows in Order Exceptions; look for the order number in the Fship panel.",
      label: "Their label link is used when it opens; otherwise the Vishwaship label is drawn with the AWB Fship gave.",
      cancel: "Only in Booked or Manifested state.",
      reverse: "Reverse orders exist in the API; not connected yet.",
    },
    serviceNotes: { B2C: "Single-package parcels, Prepaid and COD. Couriers (e.g. Delhivery, DTDC Surface, Ekart, Amazon) come from the rate reply; restrict them below if needed. The guide has no B2B." },
  },
  tci: {
    adapter: "tci", name: "TCI Express", route: "direct", services: ["B2B"], build: "documentation_required",
    hosts: { test: [], live: [] }, baseUrlEditable: true,
    fields: [{ key: "username", label: "API username", secret: true }, { key: "password", label: "API password", secret: true }, { key: "customerCode", label: "Customer code" }],
    sandbox: true, webhooks: "Unknown until the API contract is supplied.",
    docs: "Not supplied yet.",
    missing: {
      general: "TCI Express API document for your customer code, with sandbox + production URLs.",
      quote: "Rate API access or the contracted B2B rate card (per-kg, minimum weight, docket, fuel, ODA, GST).",
      book: "Docket / LR creation API, package-level IDs and duplicate behaviour.",
      label: "Docket / box label format.", track: "Docket tracking API and status codes.", pickup: "Pickup request API.",
    },
  },
  bluedart: {
    adapter: "bluedart", name: "Blue Dart Direct", logo: "blue-dart", route: "direct", services: ["B2C", "B2B"], build: "implemented",
    hosts: { test: ["apigateway-sandbox.bluedart.com"], live: ["apigateway.bluedart.com"] },
    defaultBaseUrl: { test: "https://apigateway-sandbox.bluedart.com", live: "https://apigateway.bluedart.com" },
    fields: [
      { key: "clientId", label: "Client ID", secret: true, help: "developer.dhl.com → My Apps → your app with the Blue Dart APIs (may be shown as API Key)" },
      { key: "clientSecret", label: "Client Secret", secret: true, help: "From the same app (may be shown as API Secret)" },
      { key: "loginId", label: "Login ID", secret: true, help: "From Blue Dart's mail with the API licence key" },
      { key: "licenseKey", label: "Licence key", secret: true, help: "Blue Dart's ShippingAPI licence key" },
      { key: "customerCode", label: "Customer code", placeholder: "6 digits, e.g. 000123", help: "The digits of your Blue Dart account code, with the zeros in front" },
      { key: "areaCode", label: "Area code", placeholder: "3 letters, e.g. DEL", help: "The letters of your Blue Dart account code" },
    ],
    sandbox: true, webhooks: "None used — tracking is polled.",
    docs: "Blue Dart API specs on developer.dhl.com (read 2026-12-30): Authentication, Waybill, Transit Time, Tracking. Rates: the signed contract card.",
    missing: {
      general: "Client ID and Client Secret: register on developer.dhl.com, create an app and choose the Blue Dart APIs. The licence key alone is not enough.",
      quote: "Blue Dart has no rate API. Rates = the contract card + fuel surcharge and CAF, which change every month: save them in Service settings each month, otherwise no Blue Dart rate is shown. Compare one Rate check with Blue Dart's own price before switching on.",
      book: "Which product code and pack type Blue Dart bills as e-com Air, e-com lite Surface, B2B Air and B2B Surface: get it in writing, save it in Service settings and tick the confirmation. Until then rates show as pending and nothing can be booked.",
      label: "Blue Dart sends its label only once, with the booking; it is stored then.",
      pickup: "The pickup is registered with the booking. A repeat pickup is asked from Blue Dart.",
      ndr: "No NDR API: write to Blue Dart customer care.",
    },
    serviceNotes: {
      B2C: "One package per order, prepaid or COD (up to ₹50,000): Air and Surface from the contract's e-com card. The Blue Dart wallet is prepaid and must have balance.",
      B2B: "Cargo from 10 kg, several boxes under one waybill, prepaid at owner's risk: Air and Surface. An extended-delivery PIN whose distance Blue Dart does not state is shown but cannot be booked.",
    },
  },
};

// the second Shipmozo account (lib/shipmozo-accounts.ts)
CARRIER_SPECS.shipmozo_plus = { ...CARRIER_SPECS.shipmozo, adapter: "shipmozo_plus", name: "Shipmozo Plus" };

/** "Custom" providers added from Admin reuse one of these protocols with their own brand and credentials. */
export const REUSABLE_PROTOCOLS = ["shipmozo"] as const;

export function specFor(adapter: string, protocol?: string): CarrierSpec | null {
  return CARRIER_SPECS[adapter] ?? (protocol ? CARRIER_SPECS[protocol] ?? null : null);
}

/** Validate an Admin-entered base URL against the provider's approved HTTPS hosts. */
export function validateBaseUrl(spec: CarrierSpec, mode: "test" | "live", raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return { ok: false, reason: "Enter a full URL starting with https://" }; }
  if (u.protocol !== "https:") return { ok: false, reason: "Only HTTPS base URLs are allowed" };
  if (u.username || u.password || u.search || u.hash) return { ok: false, reason: "The base URL must not contain credentials, a query or a fragment" };
  const hosts = spec.hosts[mode];
  if (!hosts.length) return { ok: false, reason: `${spec.name} has no approved ${mode === "live" ? "production" : "sandbox"} host yet — it is approved in code once the API document is verified` };
  if (!hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) return { ok: false, reason: `Host ${u.hostname} is not approved for ${spec.name}. Approved: ${hosts.join(", ")}` };
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/, "")}` }; // the guide warns against a trailing slash
}

/** Capabilities that must be verified before an account can take customer bookings. */
export const REQUIRED_CAPS: Capability[] = ["authenticate", "quote", "book", "label", "track"];
export const SHOWN_CAPS: Capability[] = ["authenticate", "serviceability", "quote", "book", "label", "pickup", "track", "cancel"];
export const CAP_LABEL: Partial<Record<Capability, string>> = {
  authenticate: "Authentication", serviceability: "Serviceability", quote: "Rates", book: "Booking", label: "Label", pickup: "Pickup", track: "Tracking", cancel: "Cancellation",
};

/**
 * Courier partner code shown in small print on every customer rate ("Partner code VISW001B2C"), so the owner can
 * tell which provider account a rate came from. Admin can override per account (config.partnerCode).
 */
export const DEFAULT_PARTNER_CODES: Record<string, string> = {
  "shipmozo:B2C": "VISW001B2C", "shipmozo:B2B": "VISW002B2B",
  "shipmozo_plus:B2C": "VPLUS01B2C", "shipmozo_plus:B2B": "VPLUS02B2B",
  "delhivery_b2c:B2C": "DHL0001B2C", "delhivery_b2b:B2B": "DHL0002B2B",
  "shiporax:B2C": "VISIPO00B2C", "shiporax:B2B": "VISIPO00B2B",
  "shiprocket:B2C": "VISR001B2C",
  "velocity:B2C": "VIVL001B2C",
  "shypfy:B2C": "VISF001B2C", "shypfy:B2B": "VISF002B2B",
  "indiapost:B2C": "VIIP001B2C",
  "ekart:B2C": "VIEK001B2C",
  "dtdc:B2C": "VIDT001B2C",
  "bluedart:B2C": "VIBD001B2C", "bluedart:B2B": "VIBD002B2B",
  "quickpost:B2C": "VIQP001B2C", "quickpost_b2b:B2B": "VIQP002B2B",
  "blitzshipz:B2C": "VIBZ001B2C",
  "fship:B2C": "F001B2C", // owner 2026-12-29: a new code starting with F
};

export function partnerCodeFor(adapter: string, config: Record<string, unknown> | null | undefined): string | null {
  const own = typeof config?.partnerCode === "string" ? config.partnerCode.trim() : "";
  // customers see the code: one typed with the partner's name in it (BLITZSHIPZ00B2C) gives way to the default (owner 2026-12-29)
  if (own && !own.toLowerCase().replace(/[^a-z0-9]/g, "").includes(adapter.split("_")[0])) return own;
  const service = config?.service === "B2B" || adapter === "delhivery_b2b" ? "B2B" : "B2C";
  return DEFAULT_PARTNER_CODES[`${adapter}:${service}`] ?? null;
}
