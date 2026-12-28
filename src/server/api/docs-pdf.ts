import "server-only";
import { PDFDocument, type PDFFont, type PDFPage, StandardFonts, rgb } from "pdf-lib";

/**
 * "Vishwaship API Documentation" PDF (Profile > API Keys > Download API PDF), like the API PDFs courier
 * aggregators give. Built from code so it always matches the live API. No secrets, no partner names.
 */
type Block =
  | { h1: string } | { h2: string } | { p: string } | { code: string } | { bullets: string[] }
  | { table: { cols: number[]; head: string[]; rows: string[][] } } | { pagebreak: true };

const latin = (s: string) => s.replace(/₹/g, "Rs ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...").replace(/[^\x09\x0A\x20-\x7E\xB7]/g, "");

function content(base: string): Block[] {
  const B = `${base}/api/v1`;
  return [
    { h1: "1. Overview" },
    { p: "The Vishwaship API lets your website, online store, ERP or software connect directly to your Vishwaship account. Every new order on your side can be placed on Vishwaship automatically, booked with the best courier, and tracked until delivery - without logging in to the portal." },
    { bullets: [
      `Base URL: ${B}/`,
      "Format: JSON over HTTPS. Send header Content-Type: application/json on POST.",
      "Money: whole paise in answers (Rs 1 = 100 paise). In order requests send rupees (fields ending in Rupees).",
      "Every path ends with a slash, e.g. /api/v1/orders/ (a path without the slash is redirected and a POST may be lost).",
      "Each API key works only for the one Vishwaship account it was created in. It can never see or touch another account.",
    ] },
    { h1: "2. Get your API key" },
    { bullets: [
      "Log in to Vishwaship > My Profile > API Keys (or Integrations > API) > Generate Key.",
      "Choose 'Store connection' to place and book orders automatically, or a smaller set of permissions.",
      "Set the limits: max orders per day, max value per order, allowed server IPs and Auto-book.",
      "Copy the API Key and API Secret. The secret is shown only once - Vishwaship stores only a one-way hash of it.",
    ] },
    { h2: "Authentication" },
    { p: "Send the key and secret joined by a dot in the Authorization header of every request:" },
    { code: "Authorization: Bearer vsk_0123456789abcdef.YOUR_API_SECRET" },
    { p: "Test your key - this answers with your account name, permissions and limits:" },
    { code: `curl ${B}/me/ \\\n  -H "Authorization: Bearer vsk_xxx.SECRET"` },
    { h2: "Permissions (scopes)" },
    { table: { cols: [120, 403], head: ["Scope", "Allows"], rows: [
      ["orders:write", "Create orders and cancel orders"],
      ["shipments:write", "Book an order with a courier (the charge is taken from your wallet)"],
      ["orders:read", "List orders, read one order, list pickup addresses"],
      ["quotes:read", "Get courier rates for a parcel"],
      ["tracking:read", "Tracking timeline of an AWB"],
      ["labels:read", "Download shipping labels (PDF)"],
    ] } },
    { h1: "3. Security and limits" },
    { bullets: [
      "120 requests per minute per key. Above that: HTTP 429 with a Retry-After header.",
      "Max orders per day per key (you choose, up to 5,000). Resets at midnight IST. Above it: 429 daily_limit.",
      "Max value per order (you choose, up to Rs 5,00,000). Above it: 422 limit_exceeded.",
      "Allowed IPs: when set, the key works only from those server IPs (403 ip_not_allowed from any other).",
      "20 wrong keys from one IP within 10 minutes block that IP for 10 minutes.",
      "Idempotency-Key header is required on every POST. Re-sending the same request with the same key returns the first answer - an order is never created or booked twice.",
      "Your own order number must be unique in your account; a repeat is refused with 409 and the existing order id.",
      "No wallet balance (or a negative wallet) = the order is saved but not booked. Nothing is ever booked on credit.",
      "Rotate a key to get a new secret (the old one stops at once). Revoke a key the moment it may have leaked.",
      "Every API action is written to your account's Connection log (Profile > API Keys).",
    ] },
    { h1: "4. Endpoints" },
    { table: { cols: [52, 190, 281], head: ["Method", "Path", "What it does"], rows: [
      ["GET", "/api/v1/me/", "Test the key: account, scopes, limits"],
      ["GET", "/api/v1/warehouses/", "Your pickup addresses (warehouseId)"],
      ["POST", "/api/v1/quotes/", "Courier rates for a parcel"],
      ["POST", "/api/v1/orders/", "Create an order (auto-book optional)"],
      ["GET", "/api/v1/orders/?page=1&q=", "List orders, 50 per page"],
      ["GET", "/api/v1/orders/{id}/", "One order + shipment (id or order number)"],
      ["POST", "/api/v1/orders/{id}/book/", "Book with a quote_id or courier rules/cheapest"],
      ["POST", "/api/v1/orders/{id}/cancel/", "Cancel (before pickup); refund to wallet"],
      ["GET", "/api/v1/tracking/{awb}/", "Tracking timeline"],
      ["GET", "/api/v1/labels/?ids=..&format=", "Label PDF (thermal_4x6 or a4_4up)"],
    ] } },
    { h2: "4.1 Create order - POST /api/v1/orders/  (scope orders:write)" },
    { p: "Send this from your store when a new order comes in. With auto_book \"rules\" (your Auto-Assign rules) or \"cheapest\", the order is booked at once and the AWB comes back. Leave auto_book out to use the key's own setting. warehouseId is optional: without it your first pickup address is used." },
    { code: `curl -X POST ${B}/orders/ \\
  -H "Authorization: Bearer vsk_xxx.SECRET" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: store-order-10045" \\
  -d '{
  "orderNumber": "10045",
  "mode": "B2C",
  "paymentType": "cod",
  "codAmountRupees": 1299,
  "declaredValueRupees": 1299,
  "warehouseId": "wh_xxxxx",
  "consignee": { "name": "Rahul Sharma", "mobile": "9876543210",
    "line1": "House 12, Ranipur More", "pincode": "249401",
    "city": "Haridwar", "state": "Uttarakhand" },
  "products": [ { "name": "Bath fitting set", "qty": 1, "unitPriceRupees": 1299 } ],
  "packages": [ { "count": 1, "lengthCm": 20, "breadthCm": 15,
    "heightCm": 10, "weightKg": 0.8 } ],
  "auto_book": "rules"
}'` },
    { table: { cols: [150, 373], head: ["Field", "Rule"], rows: [
      ["orderNumber", "Your order id (letters, numbers, - / #), max 40. Optional"],
      ["mode", "B2C (parcel) or B2B (cargo)"],
      ["paymentType", "prepaid, cod, or fod (B2B only)"],
      ["codAmountRupees", "Required for cod"],
      ["declaredValueRupees", "Invoice value; B2B above Rs 50,000 needs ewayBill"],
      ["consignee", "name, mobile (10 digits), email?, line1, line2?, pincode, city, state"],
      ["products[]", "name, qty, unitPriceRupees, sku?, hsn?, discountRupees?, taxPct? (1-100 items)"],
      ["packages[]", "count, lengthCm, breadthCm, heightCm, weightKg (1-50 rows)"],
      ["direction", "forward (default) or reverse"],
      ["invoiceNumber, ewayBill, buyerGstin", "Optional"],
      ["saveAs", "ready (default) or draft"],
      ["auto_book", "off, rules or cheapest (default = key setting)"],
    ] } },
    { p: "Answer (201):" },
    { code: `{ "data": { "id": "ord_xxx", "order_number": "10045", "status": "booked",
  "booking": { "booked": true, "shipment_id": "shp_xxx", "awb": "1234567890",
    "booking_state": "confirmed", "carrier": "Delhivery", "service": "Surface",
    "total_paise": 8732 } } }` },
    { p: "If booking was not possible (for example low wallet balance), the order is still created and booking says why: { \"booked\": false, \"code\": \"insufficient_balance\", \"message\": \"...\" }. Recharge and call /book/ later. A COD order may wait for the buyer's WhatsApp COD confirmation first (status cod_hold) when that service is on." },
    { h2: "4.2 Rates - POST /api/v1/quotes/  (scope quotes:read)" },
    { code: `{ "mode": "B2C", "originPincode": "249401", "destinationPincode": "110001",
  "paymentType": "prepaid", "declaredValueRupees": 999,
  "packages": [ { "count": 1, "lengthCm": 20, "breadthCm": 15, "heightCm": 10, "weightKg": 0.5 } ] }` },
    { p: "Answer: data[] with quote_id, carrier, service, eta_days, charges[], subtotal_paise, gst_paise, total_paise, expires_at. Book one with POST /orders/{id}/book/ and { \"quote_id\": \"...\" }." },
    { h2: "4.3 Book - POST /api/v1/orders/{id}/book/  (scope shipments:write)" },
    { code: `{ "courier": "rules" }        or        { "quote_id": "qt_xxx" }` },
    { p: "Answer 201: shipment_id, awb, booking_state (confirmed or pending_async). 202 = we are confirming with the courier; the money is held and released if it fails." },
    { h2: "4.4 Cancel - POST /api/v1/orders/{id}/cancel/  (scope orders:write)" },
    { code: `{ "reason": "Customer cancelled" }` },
    { p: "Works before pickup. A booked shipment is cancelled with the courier and the shipping charge is refunded to your wallet. After pickup: 409 (raise an RTO from the portal). If the courier does not answer: 202 with status cancel_requested; we keep asking and refund once it is cancelled." },
    { h2: "4.5 Order, tracking and labels" },
    { code: `GET ${B}/orders/10045/
GET ${B}/tracking/1234567890/
GET ${B}/labels/?ids=shp_xxx,shp_yyy&format=thermal_4x6` },
    { p: "Labels come back as a PDF with your logo (up to 100 per call). A label not ready yet answers 409 label_pending - try again in a minute." },
    { pagebreak: true },
    { h1: "5. Webhooks (status updates to your server)" },
    { p: "Add your URL in the portal: Notifications > Webhook. We POST every shipment status change (booked, picked up, in transit, out for delivery, delivered, NDR, RTO ...)." },
    { bullets: [
      "Headers: X-Vishwaship-Event-Id, X-Vishwaship-Timestamp, X-Vishwaship-Signature.",
      "Signature = hex HMAC-SHA256(your webhook secret, timestamp + \".\" + raw body). Check it before trusting the call.",
      "Reject a timestamp older than 300 seconds; ignore an Event-Id you have already processed.",
      "Answer 2xx within 10 seconds. Failed calls are retried with back-off; the portal shows each delivery.",
    ] },
    { h1: "6. Errors" },
    { p: "Every error has the same shape: { \"error\": { \"code\": \"...\", \"message\": \"...\" } }" },
    { table: { cols: [52, 150, 321], head: ["HTTP", "code", "Meaning"], rows: [
      ["400", "validation_error", "Body is not JSON, or Idempotency-Key missing"],
      ["401", "unauthorized", "Key missing, wrong, revoked or expired"],
      ["402", "insufficient_balance", "Wallet balance too low - recharge"],
      ["402", "wallet_negative", "Wallet is below zero - recharge first"],
      ["422", "agreement_required", "Accept the client agreement once in the portal (Profile)"],
      ["403", "forbidden", "Key does not have this permission"],
      ["403", "ip_not_allowed", "Call came from an IP not on the key's list"],
      ["404", "not_found", "Not found in your account"],
      ["409", "conflict", "Order number exists / idempotency conflict"],
      ["409", "quote_expired, price_changed", "Get new rates (price_changed gives new_quote_id)"],
      ["409", "not_serviceable", "No courier serves this PIN / weight"],
      ["422", "validation_error", "A field is wrong - see issues[]"],
      ["422", "limit_exceeded", "Order value above the key's limit"],
      ["429", "rate_limited, daily_limit", "Too many calls / orders today"],
      ["502", "provider_failed", "Courier did not answer - safe to retry"],
    ] } },
    { h1: "7. Going live checklist" },
    { bullets: [
      "Add at least one pickup address and complete KYC in the portal.",
      "Keep enough wallet balance for auto-booking.",
      "Call /me/ with your key, then create one test order with auto_book \"off\" and check it in Orders > New.",
      "Send a unique Idempotency-Key per store order (for example your order id).",
      "Store the API Secret on your server only - never in a website page, mobile app or public code.",
      "Set allowed IPs and a sensible daily order limit on the key.",
    ] },
    { h1: "8. Support" },
    { p: `Raise a ticket from the portal (Support), or write to support@vishwaship.com with the order number and the time of the call. Never send your API Secret to anyone - Vishwaship staff will never ask for it.` },
  ];
}

let cache: { at: number; base: string; pdf: Uint8Array } | null = null;

export async function apiDocsPdf(base: string): Promise<Uint8Array> {
  if (cache && cache.base === base && Date.now() - cache.at < 3600_000) return cache.pdf;
  const pdf = await PDFDocument.create();
  pdf.setTitle("Vishwaship API Documentation"); pdf.setAuthor("Vishwaship"); pdf.setSubject("Connect your store to Vishwaship");
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold), mono = await pdf.embedFont(StandardFonts.Courier);
  const W = 595.28, H = 841.89, M = 36, CW = W - 2 * M;
  const navy = rgb(0.04, 0.17, 0.42), ink = rgb(0.07, 0.1, 0.18), mut = rgb(0.36, 0.4, 0.47), orange = rgb(0.91, 0.35, 0.05), line = rgb(0.86, 0.89, 0.93), soft = rgb(0.96, 0.97, 0.99);
  let logo = null as Awaited<ReturnType<PDFDocument["embedPng"]>> | null;
  try {
    const { readFile } = await import("node:fs/promises"); const { join } = await import("node:path");
    logo = await pdf.embedPng(await readFile(join(process.cwd(), "public", "brand", "vishwaship-logo-on-dark.png")));
  } catch { logo = null; }

  let page: PDFPage = null as unknown as PDFPage, y = 0, pageNo = 0;
  const footer = () => {
    page.drawText(latin(`Vishwaship API v1  ·  ${base.replace(/^https?:\/\//, "")}  ·  Page ${pageNo}`), { x: M, y: 20, size: 7.5, font, color: mut });
  };
  const newPage = () => {
    if (page) footer();
    page = pdf.addPage([W, H]); pageNo++; y = H - M;
    if (pageNo > 1) { page.drawText("Vishwaship API Documentation", { x: M, y: H - 24, size: 8, font: bold, color: navy }); page.drawLine({ start: { x: M, y: H - 30 }, end: { x: W - M, y: H - 30 }, thickness: 0.6, color: orange }); y = H - 48; }
  };
  const need = (h: number) => { if (y - h < M + 14) newPage(); };
  const wrap = (s: string, width: number, size: number, f: PDFFont) => {
    const out: string[] = [];
    for (const para of latin(s).split("\n")) {
      let cur = "";
      for (const w of para.split(/ +/)) {
        const v = cur ? `${cur} ${w}` : w;
        if (f.widthOfTextAtSize(v, size) > width && cur) { out.push(cur); cur = w; } else cur = v;
      }
      out.push(cur);
    }
    return out;
  };

  // ---- cover band ----
  newPage();
  const bandH = 120;
  page.drawRectangle({ x: 0, y: H - bandH, width: W, height: bandH, color: navy });
  page.drawRectangle({ x: 0, y: H - bandH - 5, width: W, height: 5, color: orange });
  if (logo) { const h = 80, w = (logo.width / logo.height) * h; page.drawImage(logo, { x: M - 6, y: H - 70 - h / 2 + 10, width: w, height: h }); }
  page.drawText("API Documentation", { x: W - M - bold.widthOfTextAtSize("API Documentation", 22), y: H - 58, size: 22, font: bold, color: rgb(1, 1, 1) });
  const sub = "Connect your store - orders placed on Vishwaship automatically";
  page.drawText(sub, { x: W - M - font.widthOfTextAtSize(sub, 9.5), y: H - 78, size: 9.5, font, color: rgb(0.85, 0.89, 0.97) });
  const ver = `Version 1.0  ·  ${new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" })}`;
  page.drawText(ver, { x: W - M - font.widthOfTextAtSize(ver, 8.5), y: H - 96, size: 8.5, font, color: rgb(0.85, 0.89, 0.97) });
  y = H - bandH - 30;

  for (const b of content(base)) {
    if ("pagebreak" in b) { newPage(); continue; }
    if ("h1" in b) {
      need(40); y -= 8;
      page.drawRectangle({ x: M, y: y - 4, width: 4, height: 18, color: orange });
      page.drawText(latin(b.h1), { x: M + 10, y, size: 14, font: bold, color: navy }); y -= 22; continue;
    }
    if ("h2" in b) { need(28); y -= 4; for (const l of wrap(b.h2, CW, 10.5, bold)) { page.drawText(l, { x: M, y, size: 10.5, font: bold, color: ink }); y -= 15; } continue; }
    if ("p" in b) { for (const l of wrap(b.p, CW, 9.5, font)) { need(14); page.drawText(l, { x: M, y, size: 9.5, font, color: ink }); y -= 13.5; } y -= 4; continue; }
    if ("bullets" in b) {
      for (const it of b.bullets) {
        const ls = wrap(it, CW - 14, 9.5, font);
        need(ls.length * 13.5);
        page.drawCircle({ x: M + 4, y: y + 3, size: 1.8, color: orange });
        for (const l of ls) { page.drawText(l, { x: M + 14, y, size: 9.5, font, color: ink }); y -= 13.5; }
        y -= 2;
      }
      y -= 4; continue;
    }
    if ("code" in b) {
      const lines = latin(b.code).split("\n").flatMap((l) => { const out: string[] = []; let s = l; while (mono.widthOfTextAtSize(s, 8) > CW - 16) { const n = Math.floor((CW - 16) / mono.widthOfTextAtSize("M", 8)); out.push(s.slice(0, n)); s = "  " + s.slice(n); } out.push(s); return out; });
      let i = 0;
      while (i < lines.length) {
        need(30);
        const fit = Math.max(1, Math.min(lines.length - i, Math.floor((y - M - 22) / 11)));
        const h = fit * 11 + 10;
        page.drawRectangle({ x: M, y: y - h + 8, width: CW, height: h, color: soft, borderColor: line, borderWidth: 0.7 });
        y -= 3;
        for (const l of lines.slice(i, i + fit)) { page.drawText(l, { x: M + 8, y, size: 8, font: mono, color: navy }); y -= 11; }
        i += fit; y -= 10;
      }
      continue;
    }
    if ("table" in b) {
      const { cols, head, rows } = b.table;
      const row = (cells: string[], isHead: boolean, shade: boolean) => {
        const f = isHead ? bold : font, size = 8.5;
        const wrapped = cells.map((c, i) => wrap(c, cols[i] - 10, size, i === 0 && !isHead ? bold : f));
        const h = Math.max(...wrapped.map((w) => w.length)) * 11.5 + 7;
        need(h);
        if (isHead || shade) page.drawRectangle({ x: M, y: y - h + 10, width: CW, height: h, color: isHead ? navy : soft });
        let x = M;
        wrapped.forEach((ls, i) => { let yy = y; for (const l of ls) { page.drawText(l, { x: x + 5, y: yy, size, font: isHead || i === 0 ? bold : font, color: isHead ? rgb(1, 1, 1) : ink }); yy -= 11.5; } x += cols[i]; });
        y -= h;
      };
      row(head, true, false);
      rows.forEach((r, i) => row(r, false, i % 2 === 1));
      y -= 10; continue;
    }
  }
  footer();
  const bytes = await pdf.save();
  cache = { at: Date.now(), base, pdf: bytes };
  return bytes;
}
