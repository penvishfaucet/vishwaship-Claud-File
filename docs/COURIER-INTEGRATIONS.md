# Courier integrations — Shipmozo, Velocity, Delhivery Direct, Shipora X, Shiprocket, Ekart, TCI, Blue Dart (2026-11-18, Velocity + margins 2026-12-03)

## Where things are
| What | Admin menu path |
|---|---|
| Add, test, verify, activate, pause and monitor every courier account | **Admin → Settings → Courier Integrations** (`/admin/carriers/`) → *Manage* (`/admin/carriers/<account>/`) |
| Delhivery payment modes (COD / FOD), contract rate card, B2B billing address | Courier Integrations → Delhivery account → *Delhivery payment modes, rate card & billing* (`/admin/carriers/delhivery/`) |
| Markup: global default, provider/service defaults | **Admin → Finance → Pricing** (`/admin/pricing/`) |
| Margin for one customer, per provider (Shipmozo, Velocity, Delhivery B2B, Delhivery B2C, Shipora X, Shiprocket) or one for all (incl. 0%) | **Admin → Customers → customer → Pricing** |
| Search shipments by Vishwaship ID, order, external order ID, AWB, LR; last tracking sync | **Admin → Operations → All Shipments** |

Each row in Courier Integrations is **one provider account + one service** (B2C or B2B), so B2B and B2C are configured, verified and switched on separately. The route is shown on every account: *aggregator* (Shipmozo hands the order to the courier you picked) or *direct*. A Delhivery service bought through Shipmozo is a Shipmozo quote and booking; Delhivery Direct is a separate account and never mixed with it.

### Setup states
Missing Credentials → Credentials saved, not tested → **Connected** (authentication passed only) → **Ready for Activation** (authentication, rates, booking, label and tracking verified in the current environment) → **Active** → **Paused**. Providers without an adapter show **Documentation Required**. An account that is switched on but not fully verified shows *Enabled but unverified — not quoting* and is blocked at runtime (quotes and booking both check).

### How each capability gets verified
- **Authentication** — *Test authentication* (Shipmozo: `/info` + `/get-warehouses`).
- **Rates** — *Rate check*: Admin runs a shipment, enters the provider-panel amounts for the same inputs (`courier_id=amount`), and rates are verified only when every entered amount matches within ₹1. The raw provider response is shown (no credentials) so the field mapping can be checked.
- **Booking / label / pickup / tracking** — add a **pilot customer** to the account while it is in setup; only that customer sees the service (marked "verification"). Their real booking, label download, pickup and tracking scan mark each capability verified automatically. Label and tracking can also be verified by AWB from the account page.
- Verification is per environment: a sandbox pass does not count in production.

## Pricing
Customer price = round to the paisa (verified provider rate × (1 + markup ÷ 100)), then GST once on the Vishwaship price.
Markup priority (`pickMarkup`, `src/server/pricing/engine.ts`): **1. customer-specific** (an explicit 0% counts) — first the client's % for this provider + service (`velocity:B2C`), then for this provider (`velocity`, `shipmozo`, `delhivery_b2b` …), then the client's one-for-all % (`*`) → **2. provider + service default** (`shipmozo:B2C`, `shipmozo:B2B`, `velocity:B2C`, `delhivery_b2c`, `delhivery_b2b`, …), else the built-in provider default (Velocity 15%) → **3. global default** (10%). Migration 0009 moved the old Shipmozo-wide global and customer percentages to the new global/customer keys unchanged.

**Plans switched off (owner 2026-12-04, `PLANS_ON = false` in `src/lib/plans.ts`):** every account has one price again — the client's own % per courier partner (Admin → Customers → Pricing: Delhivery B2B, Delhivery B2C, Shipora X, Shipmozo B2B, Shipmozo B2C, Velocity B2C, Shiprocket, one % for the rest), else the provider / service default (Admin → Pricing). **Velocity:** the provider rate gets 10% added first and the margin goes on top (₹100 → ₹110 → ₹110 × (1 + margin); `PROVIDER_BASE_UPLIFT_BPS`, `withBaseUplift` — folded into one markup, so cost and P&L keep the real rate). No plan strip, badge, My Plan page or ₹5,000 recharge rule; saved plan data is kept unused. The paragraph below describes the dormant plan code.

**Customer plans (owner 2026-12-03, `src/server/plans.ts`, migrations `0064_customer_plans`, `0065_plan_rules_per_shipment`, `0066_plans_for_all_accounts`, `0067_four_plans_platinum`):** every courier is offered at four prices (owner 2026-12-04; 0067 renamed the old Gold to Platinum) — **Platinum** = per-provider margins (Shipmozo 5%, Velocity 25%, Delhivery B2B 10%, Delhivery B2C 10%, Shipora X 30%, Shiprocket 10%, any other 5%); **Gold** = Platinum + 5 points; **Silver** = Platinum + 10 points; **Bronze** = Silver + 10 points — all editable in Admin → Pricing → Customer plans (`pricing_settings.customer_plans`). The three Rate Calculators share one form and result list (`RateCalcV3`, owner 2026-12-04): the website (`/api/public/rates`, Bronze headline), the Franchise Rate List (`/api/franchise-rate-list/rates`, franchise margin, no plans) and the Customer Portal (`/api/portal/rates`, the account's prices) — all through `publicRates`. Every courier shows Bronze / Silver / Gold / Platinum in one compact strip (2×2 on a phone) (`PlanPriceChart`, `plan-chart.css`); the booking screens (New Shipment and Orders → Assign Courier) show the same strip and the customer picks the plan per shipment (`getQuotes(..., { withPlans: true })` → `offer.plans`, each a saved quote). A client's own % or Flat plan gets one price. Conditions per plan, counted from bookings on that plan (`planBook`; cancelled / failed not counted): **Platinum** first 10 shipments on any recharge (min ₹500), then ₹5,000; **Gold** first 20, then ₹5,000; **Silver** first 30, then ₹5,000; **Bronze** no condition. Once a plan's trial is used, every wallet recharge on the account (online, manual UPI, app) must be at least that plan's minimum (`accountMinRecharge`). One recharge of the minimum (any time) activates a plan for good; Admin can set an account's plan without it (Customers → customer → Pricing → "Set this customer's plan", `setStaffPlan`; Bronze clears it). The account's best active plan shows as a medal badge (`PlanBadge`) on the profile, account menu, mobile More, dashboard, My Plan and the Admin customer header. `bookOrder` checks the quote's plan (`planBookingGate`); a re-quote keeps the same plan. Automatic bookings (bulk, API, auto-assign) and the single-price views use the best active plan (`defaultPlan`, else Bronze). Every account is on the plans (0066 moved the old Standard accounts); a client's own %, the Flat plan, or an account Admin moves to **Standard** gets one price with no plan choice. Customers never see provider names or %.

**Defaults (owner 2026-12-03, migration `0063_margin_defaults`):** 10% on Shipmozo B2C/B2B, Delhivery B2C, Delhivery B2B, Shipora X, Shiprocket and the global default; **15% on Velocity**. All editable in Admin → Pricing. The old active values were cleared (versioned, never edited) and each is recorded in the Audit Log as `pricing.default_replaced` with its old %. Where no client-specific % is set, the defaults apply on every surface that quotes a price — they all call `getQuotes` → `pickMarkup`:

| Surface | Code | Margin |
|---|---|---|
| Website calculator (public) | `api/public/quote`, `quotes/public-rates.ts` | defaults (never a customer rule) |
| Customer portal calculator, order quote, booking re-quote, bulk / store / auto-assign, `/api/v1/quotes`, EDD | `api/portal/quote`, `api/portal/orders/[id]/quote`, `booking/service.ts`, `auto-assign.ts`, `api/v1/quotes`, `edd.ts`, `store/edd.ts` | client's own % → defaults |
| New / non-KYC accounts | `nonKycRule` | defaults — the separate non-KYC margin is **off** since 0063 (its % is kept; Admin → Pricing can switch it on again; a client's own % always wins) |
| Rate Chart / PDF (client) | `price-list.ts`, `rate-chart-pdf-models.ts` | client's own % → defaults (cache version 4 rebuilds old charts) |
| Franchise Rate List page + PDF | `api/franchise-rate-list/quote`, `franchise-rates/live-list.ts` | defaults (page margin blank = defaults; 0063 cleared the old fixed page margin, logged as `franchise_rate_list.default_margin`). A personal link with its own % keeps it. |
| Send Rate List / best-rates offer emails | `rate-list-email.ts` | defaults unless a % is typed for that firm |
| Franchise customers | `franchise/commission.ts` | the franchise sets the customer's one-for-all % in its range (a client-specific value) |

Comparable rate per provider:
- **Shipmozo** — `before_tax_total_charges` (shipping + overhead charges; GST from `gst` / `gst_percentage` is removed and charged once by Vishwaship). The whole comparable rate is marked up. ₹1,000 → ₹1,250 (25%), ₹1,100 (customer 10%), ₹1,000 (customer 0%).
- **Delhivery Direct B2B** — base freight only is marked up; fuel, docket, ROV, ODA, COD/FOD pass through at cost (earlier owner rule).
- **Delhivery B2C Direct** — margin on the whole pre-tax Delhivery price, default 20% (owner 2026-12-24, migration 0134; it was 10%). Shipping Cost API allows 50 calls / 5 min, so prices are cached 30 min; embargoed PINs and PINs without pickup are not offered; NDR re-attempt, address change and return go by API.

Every quote stores the provider breakdown, tax treatment, applied markup and rule, final price and 30-minute expiry. Customers see the final price and their charge lines; cost and margin are Admin-only. Each provider has its own 12-second budget, so one slow provider never hides the others. At booking an expired quote — or an order whose details changed — is re-quoted on the same account and service; if the price changed the customer must confirm the new price before anything is charged or sent.

## Shipmozo (implemented, `src/server/providers/shipmozo.ts`)

**Two accounts (owner 2026-12-24, `src/lib/shipmozo-accounts.ts`, migration 0135):** `shipmozo` = the first account (VISW001B2C / VISW002B2B), `shipmozo_plus` = "Shipmozo Plus", the second one with better rates (VPLUS01B2C / VPLUS02B2B). Same adapter code, separate keys, warehouses, wallet, margin (25% on the default list; other lists use their "all other couriers" %) and panel login (Admin → Weight Disputes).
Base URL `https://shipping-api.com/app/api/v1` (editable only to the approved host `shipping-api.com`, no trailing slash). Headers `public-key` / `private-key` from the server only.
- Quote: `rate-calculator` (grams, cm, rupees; `type_of_package` SPS for B2C, configurable for B2B; `order_amount` falls back to ₹100 when no declared value because 0 is rejected). Serviceability is decided by rate-calculator — on the live account `pincode-serviceability` returned `false` for a lane where rate-calculator returned 27 couriers.
- Book: `create-warehouse` (title `VS-<warehouse code>`, once per pickup address) → `push-order` (order_id = stable Vishwaship order ID; duplicate = continue) → `assign-courier` with the quoted `courier_id` → `schedule-pickup` only when the quote said `pickups_automatically_scheduled = NO` → `get-order-detail/{order_id}` for the AWB. Timeouts are reconciled by `get-order-detail` before any retry.
- Label: `get-order-label/{awb}` (base64 PNG), served from the customer's authenticated order page, one page per label.
- Tracking: `track-order?awb_number=` every 30 minutes (no webhook contract supplied). "Picked Up" only from an explicit pickup / in-transit scan; unknown text never advances status.
- Cancel: `cancel-order`.

## Velocity (implemented, `src/server/providers/velocity.ts`, 2026-12-03)
Aggregator, B2C parcels, one package per order. Base `https://shazam.velocity.in/custom/api/v1` (host approved in code), no sandbox. Guide: velocity.in/shipping-faq/api.
- **Credentials:** API key from dashboard.velocity.in → Settings → API Keys (shown once, valid up to 365 days — renew it in Admin before it expires), sent as `Authorization: Bearer`; the guide's samples also show the bare key, so on a 401 the bare form is tried once and remembered. Webhook token = any long random text.
- **Rates:** `POST /rates` (dead_weight in grams, cm, `payment_method` cod / prepaid, `shipment_value` for COD) → freight + COD charge + platform fee as separate lines; chargeable weight = `applicable_weight`. GST basis is not stated in the guide → Service settings, default *excluding GST* (18% added). Restrict carriers with the carrier_id list.
- **Booking:** pickup address registered once (`POST /warehouse` → warehouse_id) → `POST /forward-order` (order_id = Vishwaship order id, weight kg, payment COD / PREPAID, cod_collectible) → `POST /forward-order-shipment` with the quoted carrier_id → AWB, label, pickup. Before creating, `POST /shipments` (order_display_id) is checked so a retried booking never makes a second order; a timeout is "ambiguous" and reconciled the same way.
- **Pickup:** Velocity schedules it at AWB assignment (`pickup_generated`); there is no pickup API, so the pickup automation skips Velocity shipments.
- **Label:** `label_url` (pre-signed PDF) from `POST /order-tracking`, 4×6.
- **Tracking:** `POST /order-tracking` (≤ 50 AWBs, 50 calls / 5 min) every 30 minutes, plus the webhook `/api/webhooks/tracking/<account>/?token=…` (add it in Velocity → Settings → Webhooks, authentication None; Velocity disables a webhook after 5 failures). The top-level `shipment_status` is used; every documented status code is mapped and unknown text stays "booked", so it never advances a shipment.
- **Cancel:** `POST /cancel-order` by AWB (asynchronous, only before pickup); the wallet refund follows the usual cancellation rules.
- **NDR:** re-attempt (`/reattempt`, with new address line / phone) and RTO (`/initiate-rto`) from the NDR screen, WhatsApp and AI calls.
- **COD:** prepaid + COD (FOD not offered). Job `cod.velocity_sync` (every 2 hours) asks `POST /cod-remittance` about delivered COD AWBs without a receipt and records the remitted ones (UTR present) through the same matching as a courier file → COD Center buckets → Tuesday / Friday payouts.
- **Weight discrepancy:** off until Admin ticks *Raise weight discrepancies from Velocity's applied weight* (Service settings) — then, after pickup, `applied_weight` (unit stated, grams) from `/shipments` raises discrepancies with the same markup + GST rules (prepaid / COD debited, FoD never charged). Check a few AWBs in *Test tracking* first.
- **Reconciliation:** `velocityShippingCharges` reads `/shipping-charges` (pre-tax debits / credits per AWB).
- **Not connected yet:** reverse pickups (`reverse-order-orchestration`), multi-package, B2B.
- **Before going live (owner):** save the API key → Test authentication → Rate check against the Velocity panel (confirms GST basis) → one pilot booking (spends the Velocity balance — only with the owner's go-ahead).

## Shypfy (implemented, `src/server/providers/shypfy.ts`, 2026-12-04)

- Docs: Shypfy API Docs v3.8.2 (B2C) and Shypfy B2B API Docs v1.0.0, both OpenAPI files from the owner. Host `app.shypfy.com`, no sandbox.
- Credentials (Admin → Courier Integrations → Shypfy B2C / B2B → Credentials): Client ID, API username, API password, webhook token. Token from `POST /integrations/v2/auth/token/{client_id}`, cached until 5 min before expiry, renewed on a 401.
- Partner codes: `VISF001B2C`, `VISF002B2B`. Margin: global 10% default; per client in Customers → Pricing (`shypfy:B2C`, `shypfy:B2B`).
- B2C rates: live `POST /data/v3/serviceability` (freight + fuel + COD, GST separate). The documented create body has no courier field, so by default one rate is shown at the dearest courier group (Shypfy picks the courier). Switch on "courier selection" only after Shypfy confirms `courier_group` works for the account; then each group is shown and sent as `courier_group`.
- B2B rates: no rate API in the B2B document. Courier-wise contract card from the owner ("Shypfy B2B Rate Card Courier Wise", from 1 Nov) in `src/server/providers/shypfy-b2b-card.ts`: Delhivery / Xpressbees / Movin ₹/kg zone matrices (generated from the sheet) plus each courier's min kg / min freight, FSC 15%, docket, FOV, green tax, handling and ODA. PIN → zone from India Post district + state; edge or unknown districts are priced at the dearer zone. ODA from the Delhivery B2B account's pincode check (`oda-check.ts`, cached 24 h); unknown = ODA charged. Courier selection off = one rate at the dearest courier. A new card means updating that file.
- Booking: B2C `PUT /api/v1/package/create` (one package, COD ≤ ₹49,999); B2B `POST /data/v2/b2b/shipment` (Prepaid, CUSTOM consignee, E-Way Bill needed from ₹50,000). AWB = Shypfy tracking id; courier waybill = LR number; B2B box waybills = piece ids. No lookup API: a timeout is `ambiguous`.
- Label PDF (B2C `/api/v1/package/label`, B2B `/data/v2/b2b/shipment/label`), cancel `DELETE /api/v1/package/cancel` (B2B: same call tried; no B2B cancel in the doc), NDR v2 Re-Attempt (next day by default) / RTO, track `GET /api/v1/track/{id}` (open), webhook `track_updated` via `/api/webhooks/tracking/<account>?token=`.
- Not connected yet: reverse pickups, manifest button (`shypfyManifest` helper exists), B2B appointments / invoice update / customer master, `shipment_recreated` (new tracking id) handling, COD remittance sync (no API in the docs).

## Ekart Direct (implemented, `src/server/providers/ekart.ts`, 2026-12-13)
- Ekart's own Elite panel, `https://app.elite.ekartlogistics.in` (Ekart API Docs v3.8.10 from the owner). No sandbox: every call runs on the live account.
- Same platform as Shypfy, so it shares Shypfy's client (`goswiftClient` in shypfy.ts): token `/integrations/v2/auth/token/{client_id}`, rates `/data/v3/serviceability`, booking `PUT /api/v1/package/create`, label, open tracking, cancel, NDR v2, address v2, webhook `track_updated`.
- Differences: `service` SURFACE / EXPRESS is required (one rate per service ticked in Service settings, Surface by default); `consignee_alternate_phone` is required (the consignee's mobile is sent). Ekart is the courier itself, so rates show as "Ekart Surface" / "Ekart Express".
- Credentials: Client ID, API username, API password (from Ekart onboarding) + a webhook token of your choice. Partner code VIEK001B2C. Per-client margin key `ekart`.
- Not connected yet: reverse pickups (Pickup + QC), multi-package (MPS), delayed dispatch / dispatch date, EWBN update after booking.

## DTDC Direct (implemented, `src/server/providers/dtdc.ts` + `dtdc-card.ts`, 2026-12-19)
- The owner's own DTDC account (customer.dtdc.in, Shipsy platform). Live host `https://pxapi.dtdc.in`, header `api-key` on every call. No sandbox.
- **No rate API.** Rates = the account's contract card read from the portal Rate Calculator on 2026-12-19 (Smart Express, Priority, Premium; 500 g steps to 5 kg, whole kg to 20 kg; volumetric ÷5000, Smart Express ÷4750). A changed contract means updating `dtdc-card.ts`.
- Zones follow lanes read in the calculator. DTDC's PIN-to-zone list is not available: long lanes that were not read are priced at Rest of India B (the dearer one).
- COD: off until DTDC's COD charge (fixed ₹ and / or %) is entered in Service settings.
- Booking `POST …/upload/softdata/v2`, label `…/shippinglabel/stream` (4×6 PDF), tracking `…/track`, cancel `…/cancel` (all under `/api/customer/integration/consignment`). No lookup by order id: a timeout is `ambiguous`.
- Not in the guide: pickup request (arrange it in the DTDC portal or with the branch), NDR actions, webhook (polled every 30 minutes), PIN check (DTDC refuses at booking).
- Credentials: API key, customer code, hub code (optional). Partner code VIDT001B2C. Margin key `dtdc`, default 20% (migration 0124), editable in Admin → Pricing.

## QuickPost (implemented, `src/server/providers/quickpost.ts`, 2026-12-13)
- Aggregator (hidden from customers), B2C only. Postman collection "QuickPost B2C API"; base `https://api.shipexindia.com/v1/api/external` (panel app.quickpost.in). No sandbox.
- Login: panel email + password → JWT (`/generateToken`). Tracking (`/trackOrder`) also needs the QuickPost **user id** (Service settings).
- **Rates exist only for a created order** (`/serviceableCourierServices/rate { orderId }`). Customer quotes therefore need the switch "Live rates by rate-check order": one sample order per shipment shape (never booked, cached 30 min). Off = no QuickPost rates. Ask QuickPost for a pincode rate API or their rate card to avoid sample orders.
- Booking: createOrder (real addresses) → rates for that order → `orderBooking` with the quoted courier, only if it costs no more than the quote (+₹1); otherwise nothing is booked. providerOrderRef `QP:<orderId>:<courierId>` (the courier id is needed for NDR).
- Label link from `/generateLabel/{awb}`, cancel `/cancelledOrder/{awb}` (Ready To Ship only), NDR `/ndr/create`, pickup address `/createPickupAddress` (409 = exists). No webhook: polled.
- Partner code VIQP001B2C, client margin key `quickpost`.

## QuickPost Cargo B2B (implemented, `src/server/providers/quickpost-b2b.ts`, 2026-12-17)
- Separate from the B2C API: base `https://api.shipexindia.com/v1/api/external/b2b`, permanent API key (Cargo panel → Settings → API & Webhooks), own webhooks. Adapter `quickpost_b2b`, partner code VIQP002B2B, client margin key `quickpost_b2b`.
- Rates from `/rateCalculator` (no sample order). Cost = `charges.subtotal` (before GST); charges without their own line go to "Other courier charges".
- Booking: createOrder (shipmentId = hash of order + content, so retries are safe) → priced again → orderBooking only if it costs no more than the quote (+₹1). An unclear answer stays pending; `lookupBooking` reads GET /order/{id} and cancels a never-booked order before the wallet hold is released.
- Pickup `/generatePickup` runs automatically after booking; label PDF `/generateLabel/{id}?format=pdf`; no NDR call. Prepaid and COD, owner's risk only (not in SECURE_ADAPTERS).
- Webhook: `/api/webhooks/tracking/<account id>/?token=<webhook token>` for Tracking and Shipment Details, authentication None.

## BlitzShipz (implemented, `src/server/providers/blitzshipz.ts`, 2026-12-21)
- Aggregator (hidden from customers), B2C "Express" only; Freight (B2B) is in their panel but not in the Open API. Documentation: `www.app.blitzshipz.com/open-api/documentation`; base `https://open.blitzshipz.com/api/v1`, header `x-api-key`. No sandbox.
- **Limit: 100 requests per 15 minutes for the account.** Rates (`/serviceability-rates`) are cached 20 minutes per lane + 0.5 kg step (+ amount for COD). Rates stop at 55 requests in the window and tracking at 70, so bookings always have room. The counter lives in the running process.
- `totalAmount` is read as **including GST** with the COD charge inside (panel, 249401 → 400001, 0.5 kg: DTDC Surface prepaid 46.00 + 8.28 = 54.28; COD ₹1,000: 75.50 + 13.59 = 89.09). Switch in Service settings if a Rate check says otherwise.
- Booking: pickup address (registered at its first booking, name = hash of the address) → `/orders` → `/rates` for that order → `/generate-awb` only if it costs no more than the quote (+₹1). An order already live answers 409 with its waybill, so a repeat never ships twice. Unclear answers stay pending; `lookupBooking` reads the track call. providerOrderRef `BZ:<orderId>`.
- Not offered: ₹50,000 and above (no e-way bill field), several boxes, FOD, reverse. Not in the API document: pickup request, NDR action details.
- Label `/labels/thermal` (PDF), cancel by AWB, webhook `ORDER_STATUS_UPDATE` → `/api/webhooks/tracking/<account id>/?token=<webhook token>` (switched off by them after 5 failures in a row).
- Partner code VIBZ001B2C, margin key `blitzshipz`, default 20% (migration 0125).

## Blue Dart Direct (implemented, `src/server/providers/bluedart.ts` + `bluedart-card.ts`, 2026-12-30)
- The owner's own Blue Dart account, one provider account each for B2C (VIBD001B2C) and B2B (VIBD002B2B). API specs: developer.dhl.com. Written from the specs with faked replies; **no call to Blue Dart has been made yet**.
- Login: `GET /in/transportation/token/v1/login` (ClientID, clientSecret) gives a JWT for all calls; Login ID + licence key travel in the body profile (tracking: in the query, as documented). The token path comes from a public client, not from the official page (login needed there).
- **No rate API.** Rates = contract card (e-com Air / e-com lite Surface per 500 g; B2B Air / Surface per kg, 10 kg minimum) + fuel surcharge, CAF, IDC 5% (air), docket, FOV, ECC, RAS, OS/OW, VCHC, EDL.
- **Every month:** Service settings → month, Air fuel %, Surface fuel %, CAF % (bluedart.com). In a month without figures there is no Blue Dart rate at all.
- From January 2027 the card is raised by 12% (top of Blue Dart's announced 9–12%) until another figure is saved.
- Doubts priced at the dearer reading until a bill shows otherwise: fuel also on CAF and IDC; the air fuel % on surface; e-com surface volumetric ÷2700; ECC on every B2B docket with an end in the North or J&K; metro pairs inside one region pay Metro; "intra city" only with the same district and the same first 3 PIN digits.
- Extended delivery (B2B): km read from Blue Dart's transit-time reply; up to 100 km is priced, any other distance is shown as pending and cannot be booked.
- Product codes: defaults A (air) / E (surface), sub-product P / C for e-com. Which code and pack type is billed at which contract rate is not documented: nothing can be booked until Admin ticks the confirmation.
- Label: comes only in the booking reply, stored in private storage (`courier-labels/bluedart/`); without it the Vishwaship label is drawn with the waybill number.
- Pickup is registered with the booking (no separate request). A booking without a clear answer is looked up by reference and stays on hold for staff, never released by itself.

## Fship (implemented, `src/server/providers/fship.ts`, 2026-12-29)
- Aggregator (hidden from customers), B2C only. Source: *Fship API Integration Guide* V1.2.3.3. Live `https://capi.fship.in/api`, staging `https://capi-qc.fship.in/api`, header `signature` (panel → Settings → API Details → Client Key).
- **The same orderId sent twice makes two AWBs** (seen on staging), and orders can be found only by AWB. So `book` sends the order once; a timeout or 5xx is `ambiguous` (money on hold, Admin → Order Exceptions) and a person checks the Fship panel.
- `/ratecalculator` returns every courier with `shipping_charge` and `cod_charge` (always filled in, added only on COD). Amounts are read as **including GST** (staging amounts are whole rupees × 1.18; the guide says excluding). Switch in Service settings.
- Booking: `/addwarehouse` (once per pickup address) → priced again → `/createforwardorder`. Email is required. Pickup `/registerpickup` runs after booking and gives the same pickup back when repeated. NDR `/reattemptorder` (re-attempt, change-address, change-phone, rto).
- providerOrderRef `FS:<apiorderid>|<label link>`. When the label link does not open, the Vishwaship label is drawn from the booking.
- Partner code F001B2C, margin key `fship`: Gold 20%, Gold Plus 15%, Smart Saver 13% (migration 0145).

## India Post (implemented, `src/server/providers/indiapost.ts`, 2026-12-08)
Direct carrier (CEPT "beextcustomer" API). Source: *India Post – External Integrations – Approach Document* (updated 14.10.2026, compared with the code 2026-12-31). Partner code `VIIP001B2C`; margin key `indiapost` (Admin → Pricing default, Customers → Pricing per client).
- **Environments:** UAT `https://test.cept.gov.in/beextcustomer` is approved in code. The production address arrives with the production credentials after UAT sign-off and IP whitelisting — add it to `hosts.live` / `INDIAPOST_BASE.live` then.
- **Credentials (Admin → Courier Integrations → India Post → Credentials, per environment):** API username + password (secret); bulk customer id (10 digits); contract id per product (Speed Post, Business Parcel, 24 hr doc, 48 hr doc, 24 hr parcel); barcode series first / last (e.g. `ET21433001` – `ET21434000`); optional fixed drop-off office id; webhook token.
- **Auth:** `POST /v1/access/login` → bearer token (10 h by the document; the reply's `expires_in` is followed), cached per account, parallel calls share one login, renewed once on a 401.
- **Rates:** Speed Post (`/v1/speed-post/tariffs`) and Business Parcel (`/v1/business-parcel-tariff/calculate`); 24 / 48 hr products only when `config.ndd` is on (they need source / destination office ids from `pincode-search`). Pre-tax = `final_amount − total_tax`; GST 18% added once by Vishwaship. Prepaid, one article per order, ≤ 35 kg.
- **Booking:** `POST /process-articles/{customerId}` with one article, DROPOFF at the pickup PIN's delivery post office (or the saved office id). Barcode = next number of the assigned series with the S10 check digit (`indiapost-barcodes.ts`, atomic counter `config_public.ipBarcodeNext.<mode>`). A timeout is `ambiguous` and names the barcode.
- **Label:** Vishwaship's own label with the India Post barcode (the document's label API needs the full booking payload — not connected). **Tracking:** `POST /v1/tracking/bulk` every 30 minutes + webhook `/api/webhooks/tracking/<account>?token=…` (India Post needs the URL and a static IP). **Not available in the document:** cancel, booking lookup, NDR actions, pickup booking.
- **Go-live steps (owner):** save sandbox credentials → Test authentication → Rate check → pilot booking with the test customer id / contracts / barcode series from the document → UAT sign-off with India Post → production credentials + address → switch to production, verify, Activate.

## Background jobs and migration
- **Migration** `0009_courier_integrations` runs automatically at server start (embedded migrations). It adds shipment indexes, moves markup rows to the new keys, and puts any pre-existing Shipmozo account back into setup as the B2C service (it was never verified).
- **Jobs** run inside the web server by default. If `WORKER_MODE=external` is set, run `npm run worker` as a separate always-on process. Jobs used here: `booking.reconcile` (uncertain / async bookings — asks the provider by order reference first, settles or releases the wallet hold once), `tracking.poll` (every 30 minutes, up to 500 open shipments per slot, all live providers including paused accounts).

## Credentials needed per provider and service
| Provider / service | Fields (Admin → Courier Integrations → account → Credentials) | Environments |
|---|---|---|
| Shipmozo B2C | Public key, Private key | Production only (no sandbox in the guide) |
| Shipmozo B2B | Public key, Private key (same or separate B2B keys — confirm with Shipmozo) | Production only |
| Delhivery B2C Direct | API token | Sandbox + production |
| Delhivery Direct B2B | B2B API username, password | Sandbox + production |
| Shipora X B2C | API key (`X-Api-Key`), webhook token (your own random text) | Production (https://shiporax.com) |
| Velocity B2C | API key (dashboard → Settings → API Keys), webhook token (your own random text) | Production only (no sandbox) |
| Ekart Direct B2C | Client ID, API username, API password, webhook token | Production only (no sandbox) |
| TCI Express B2B | API username, password, customer code | Sandbox + production |
| Blue Dart Direct B2C / B2B | Client ID, Client Secret, Login ID, licence key, customer code, area code | Sandbox + production |
| India Post | API username, password, bulk customer id, contract ids, barcode series, webhook token | UAT (test.cept.gov.in) + production (address issued after sign-off) |

## Status (verified 2026-11-18)
| Provider / service | Sandbox | Live credentials | Pending — what you need to supply |
|---|---|---|---|
| **Shipmozo B2C** | No sandbox exists | ✅ Authentication passed on your live account (11 warehouses). ✅ Live rate API returned 27 courier rates (122001 → 110001, 0.5 kg); response mapping confirmed from the real response; shown to a pilot customer in the portal with logos and 25% markup. | ❗ Rate check against the **Shipmozo panel** with the same inputs (enter panel amounts in Rate check). ❗ One **pilot booking** to verify push-order → assign-courier → AWB → label → pickup → tracking (creates a real Shipmozo order — not run without your go-ahead). Webhook payload + signing method if Shipmozo offers one. **Not activated.** |
| **Shipmozo B2B** | No sandbox exists | Not tested | Shipmozo's B2B details for your account: `type_of_package` code, which courier_ids are B2B, B2B rate card, and the multi-carton push-order fields (per-box dimensions, invoice / e-way bill). Then rate check + pilot booking. **Not activated.** |
| **Delhivery B2C Direct** | Adapter built earlier; not run (no token) | Not run | B2C API token (staging + production) from Delhivery ONE; confirm Shipping Cost API vs contract rate card. Then rate check + pilot booking. |
| **Delhivery Direct B2B** | Adapter built earlier; not run (no credentials) | Not run | B2B API username/password (dev + production); confirm Freight Estimator access or supply the rate card; billing address (GST/PAN). Then rate check + pilot booking. |
| **Shipora X B2C** | No sandbox | ✅ API key accepted (40 couriers). ✅ calc-rate returned 39 live rates (122001 → 110001, 0.5 kg); request fields confirmed (`weight` kg, `pickup_pincode`, `delivery_pincode`, `length`/`breadth`/`height` cm). ✅ Tracking webhook parsed and token-checked locally. | GST basis of `total` (set in Service settings — no rates until chosen); how COD charges are quoted (COD off until then); full body + response of `POST /api/orders/webhook/import`, `PATCH /api/orders/:id/ship` response (AWB field), label response, track-by-awb response and full status list, correct cancel route, webhook signing. Customers see Shipora X rates only after booking is built. |
| **Velocity B2C** (2026-12-03) | No sandbox | Not run — no key saved yet | Owner saves the API key in Admin → Courier Integrations → Velocity → Credentials, then Test authentication, Rate check (GST basis) and one pilot booking. Tests: `src/server/carriers/velocity.test.ts`, `src/server/cod/velocity-cod.test.ts`. **Not activated.** |
| **Ekart Direct B2C** | Implemented 2026-12-13 | — | Owner enters credentials, runs Test login + Rate check against the Ekart panel, then the first live booking verifies booking, label and tracking. |
| **TCI Express B2B** | Documentation required | — | TCI API document for your customer code, rate API or contracted B2B rate card, docket/LR creation with package IDs, label, tracking, pickup. |
| **Blue Dart Direct B2C / B2B** | Implemented 2026-12-30, never run against Blue Dart | — | Client ID / Secret (developer.dhl.com app), written product codes, one Rate check against Blue Dart's own price, first live booking. **Not activated.** |

Automated tests (`src/server/carriers/carriers.test.ts`, 20): markup priority and ₹1,000 → ₹1,250 / ₹1,100 / ₹1,000; Shipmozo mapping incl. the live response shape; host/base-URL validation; a provider timing out leaves other quotes usable; B2C/B2B separation and pilot-only visibility; paused and unverified accounts never quote or book; booking sends the exact quoted courier_id; repeated clicks make one provider booking and one charge; timeouts reconcile instead of re-booking; price change asks before charging; verification states.
