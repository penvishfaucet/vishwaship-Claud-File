import type { PDFFont, PDFImage, PDFPage } from "pdf-lib";
import { rgb } from "pdf-lib";
import { code128Bars } from "@/lib/code128";
import { BIG_LOGO, RETURN_ADDRESS_HIDDEN } from "@/lib/label-brand";
import { LABEL_TERMS, LABEL_TERMS_PLAIN } from "@/lib/order-view";
import { B2B_HANDOVER, type Box, PT } from "./sheet";
import { type SellerMark, type TableLabel, ansi, drawSellerMark, rupees, wrap } from "./table-label";

/**
 * "Full details" Vishwaship label: everything about the shipment on one label —
 * logos (the customer's own logo when set — Vishwaship then moves to a "Shipping Partner:" line at the very bottom —, else Vishwaship; the courier on the right) · AWB + barcode · Ship to | payment, invoice value,
 * date · Seller | order barcode · product table (qty, price, total) · pickup / return address.
 * Same data and barcodes as the normal label (the courier's own barcodes are carried exactly); only the layout differs.
 * Sizes: one A4 slot (4 per sheet) and thermal 4 × 6 in. Unlike the normal label, this one prints the COD amount to
 * collect (owner 2026-12-09); the normal label still never does.
 */
export type FullExtras = {
  /** Order lines with money in paise; empty = the product summary line is printed instead. */
  items: Array<{ name: string; qty: number; pricePaise: number; totalPaise: number }>;
  /** The seller's own address / phone (Invoice settings), else the pickup address. */
  sellerAddress: string; sellerPhone: string;
  /** Who hands the parcel over at the pickup address (warehouse name / contact). */
  pickupName: string;
  /** Cash the courier collects from the receiver (COD, FOD + COD); 0 = nothing to collect. */
  codPaise: number;
  /**
   * Courier-service-provider accounts only (see account-overrides.ts): the account's business name and its default
   * pickup warehouse. When set, "Seller" prints the shipment's own pickup location and the last block is headed
   * "Courier Service Provider" with these details. Address / phone are empty when the account has no default warehouse.
   */
  provider?: { name: string; address: string; phone: string } | null;
  /**
   * Courier-service-provider accounts only: every box of the order in carton order (one entry per box, sizes in cm,
   * weight in kg per box). Label N prints box N's size and weight (owner 2026-12-12, AK Superfast).
   */
  boxes?: Array<{ l: number; b: number; h: number; kg: number }>;
};

const MIN_FONT = 5, MIN_MODULE_MM = 0.19;
/** Reference design size (mm); everything scales from it. */
const REF_W = 97, REF_H = 138;
const ROWS = { head: 13, awb: 24, extra: 9, seller: 20, th: 5, tr: 4.6, pickup: 17 };

type Part = { t: string; font?: PDFFont; size?: number; center?: boolean };

export function drawFullLabel(page: PDFPage, f: { r: PDFFont; b: PDFFont }, logos: { vs: PDFImage | null; carrier: PDFImage | null; seller?: SellerMark | null; plain?: boolean }, d: TableLabel & { full: FullExtras }, box: Box, mono: boolean): string | null {
  let err: string | null = null;
  const baseTerms = logos.plain ? LABEL_TERMS_PLAIN : LABEL_TERMS;
  // no return address on the label: the note does not point to one
  const terms = d.show?.address === false ? { ...baseTerms, full: baseTerms.full.replace("the pickup address above", "the pickup address") } : baseTerms;
  const black = rgb(0, 0, 0), white = rgb(1, 1, 1), grey = rgb(0.35, 0.35, 0.35);
  // heading bands: navy on A4 (colour printers), solid black on thermal rolls
  const tone = mono ? black : rgb(0.06, 0.16, 0.35);
  const inset = 1.5 * PT;
  const availW = box.w - 2 * inset, availH = box.h - 2 * inset;
  const k = Math.min(availW / PT / REF_W, availH / PT / REF_H, 1.3);
  const W = REF_W * k * PT;
  const x0 = box.x + inset + Math.max(0, (availW - W) / 2), top = box.y + box.h - inset, bottom = box.y + inset;
  const mm = (v: number) => v * k * PT;
  const fs = Math.max(MIN_FONT, 7 * k), small = Math.max(MIN_FONT, 6 * k), big = Math.max(MIN_FONT + 1, 10 * k);
  const LH = 1.2, pad = mm(1.4), line = 0.7;

  const rect = (x: number, yTop: number, w: number, h: number) => page.drawRectangle({ x, y: yTop - h, width: w, height: h, borderColor: black, borderWidth: line });
  const fit = (s: string, font: PDFFont, size: number, w: number) => {
    let t = ansi(s);
    if (font.widthOfTextAtSize(t, size) <= w) return t;
    while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > w) t = t.slice(0, -1);
    return `${t}...`;
  };
  /** Text block in a cell, top-aligned, shrunk step by step until it fits. False (an error when mandatory) if it cannot. */
  const block = (x: number, yTop: number, w: number, h: number, make: (sc: number) => Part[], mandatory: boolean) => {
    for (const sc of [1, 0.92, 0.84, 0.76, 0.68, 0.6, 0.52, 0.45]) {
      const lines: Array<{ s: string; font: PDFFont; size: number; center?: boolean }> = [];
      for (const p of make(sc)) { const size = Math.max(MIN_FONT, (p.size ?? fs) * sc); for (const s of wrap(p.t, p.font ?? f.r, size, w - 2 * pad)) lines.push({ s, font: p.font ?? f.r, size, center: p.center }); }
      const need = lines.reduce((t, l) => t + l.size * LH, 0);
      if (need > h - 2 * pad + 0.5) continue;
      let y = yTop - pad;
      for (const l of lines) {
        y -= l.size * LH;
        const tw = l.font.widthOfTextAtSize(l.s, l.size);
        page.drawText(l.s, { x: l.center ? x + (w - tw) / 2 : x + pad, y: y + l.size * 0.24, size: l.size, font: l.font, color: black });
      }
      return true;
    }
    if (mandatory) err ??= "Not all mandatory details fit";
    return false;
  };
  /** Filled heading band with white bold text. Returns its height. */
  const band = (x: number, yTop: number, w: number, text: string, size = fs) => {
    const h = size * 1.55;
    page.drawRectangle({ x, y: yTop - h, width: w, height: h, color: tone });
    page.drawText(fit(text, f.b, size, w - 2 * pad), { x: x + pad, y: yTop - h + size * 0.42, size, font: f.b, color: white });
    return h;
  };
  /** "Label: VALUE" in the band when the whole value fits; else the label in the band and the value as the first bold line below. */
  const titled = (x: number, yTop: number, w: number, label: string, value: string): { h: number; lead: Part[] } => {
    const v = ansi(value), whole = `${label} ${v}`;
    for (const size of [fs * 1.15, fs, small]) if (f.b.widthOfTextAtSize(whole, size) <= w - 2 * pad) return { h: band(x, yTop, w, whole, size), lead: [] };
    return { h: band(x, yTop, w, label, fs), lead: v ? [{ t: v, font: f.b, size: fs * 1.05 }] : [] };
  };
  const image = (img: PDFImage, x: number, yTop: number, w: number, h: number) => {
    const s = Math.min((w - 2 * pad) / img.width, (h - 2 * pad) / img.height);
    page.drawImage(img, { x: x + (w - img.width * s) / 2, y: yTop - h + (h - img.height * s) / 2, width: img.width * s, height: img.height * s });
  };
  /** Code 128 centred in an area; false (nothing drawn) when its bars would be too thin to scan, unless forced. */
  const bars = (value: string, x: number, yBottom: number, w: number, h: number, maxModMm = 0.42, force = false, compact = false) => {
    const c = code128Bars(ansi(value), compact);
    const bw = Math.min(w, c.modules * maxModMm * PT), mod = bw / c.modules;
    if (!force && (mod < MIN_MODULE_MM * PT || h < 3 * PT)) return false;
    const bx = x + (w - bw) / 2;
    for (const [b0, wd] of c.bars) page.drawRectangle({ x: bx + b0 * mod, y: yBottom, width: wd * mod, height: h, color: black });
    return true;
  };
  const centre = (s: string, x: number, w: number, y: number, size: number, font: PDFFont) => {
    const t = fit(s, font, size, w);
    page.drawText(t, { x: x + (w - font.widthOfTextAtSize(t, size)) / 2, y, size, font, color: black });
  };

  let y = top;
  const show = d.show ?? {};
  // rows of the product table (needed first: the bigger logo area only takes height the label has to spare)
  const items = d.full.items;
  const shownItems = items.length > 3 ? items.slice(0, 2) : items;
  const tableRows = items.length ? shownItems.length + (items.length > shownItems.length ? 1 : 0) : 1;
  const extras = (d.extraCodes ?? []).slice(0, 2);
  const lH = mm(ROWS.seller), tH = mm(ROWS.th) + mm(ROWS.tr) * tableRows, uH = mm(ROWS.pickup);
  const spare = top - bottom - mm(ROWS.head + ROWS.awb + ROWS.extra * extras.length) - lH - tH - uH - mm(7) - mm(28);

  // ---- header: the customer's own logo (else Vishwaship) | courier
  const hH = mm(ROWS.head) + (d.bigLogo ? Math.min(mm(BIG_LOGO.extraMm), Math.max(0, spare)) : 0);
  rect(x0, y, W, hH);
  const cX = x0 + W * (d.bigLogo ? BIG_LOGO.fullShare : 0.56), cW = x0 + W - cX;
  page.drawLine({ start: { x: cX, y: y - pad }, end: { x: cX, y: y - hH + pad }, thickness: 1, color: black });
  if (logos.seller) {
    // the customer's own logo / brand name takes the whole left side; Vishwaship moves to the bottom line (owner 2026-12-09)
    drawSellerMark(page, f.b, logos.seller, { x: x0 + pad, y: y - hH + pad, w: cX - x0 - 2 * pad, h: hH - 2 * pad }, "center");
  } else if (logos.vs) image(logos.vs, x0, y, cX - x0, hH);
  else centre("vishwaship.com", x0, cX - x0, y - hH / 2 - big * 0.35, big, f.b);
  if (logos.carrier) image(logos.carrier, cX, y, cW, hH);
  else centre(d.carrier.toUpperCase(), cX + pad, cW - 2 * pad, y - hH / 2 - fs * 0.35, fs * 1.2, f.b);
  y -= hH;

  // ---- AWB / LRN + barcode (the carton waybill when there is one), PIN at the bottom left
  const aH = mm(ROWS.awb);
  rect(x0, y, W, aH);
  const code = d.cartonId || d.parentId;
  centre(`${d.idLabel}# ${d.parentId}`, x0 + pad, W - 2 * pad, y - pad - big * 0.82, big, f.b);
  const footLine = small * LH, barTop = y - pad - big * LH, barH = barTop - (y - aH + pad + footLine);
  let barX = x0 + W * 0.1, barW = W * 0.8;
  if (d.matrix) {
    // the courier's 2D code, redrawn exactly, at the left of the barcode
    const sz = barH, s = sz / Math.max(d.matrix.w, d.matrix.h), ox = x0 + pad, oy = barTop - sz;
    for (const [rx, ry, rl] of d.matrix.runs) page.drawRectangle({ x: ox + rx * s, y: oy + sz - (ry + 1) * s, width: rl * s + s * 0.02, height: s * 1.02, color: black });
    barX = x0 + pad + sz + mm(4); barW = x0 + W - pad - barX;
  }
  // the main barcode never blocks the label: widen it to the whole row, and on a very small label draw it as dense as it has to be
  if (!bars(code, barX, barTop - barH, barW, barH, 0.5) && !bars(code, x0 + pad, barTop - barH, W - 2 * pad, barH, 0.5)) bars(code, x0 + pad, barTop - barH, W - 2 * pad, barH, 0.5, true);
  page.drawText(ansi(d.to.pincode ?? ""), { x: x0 + pad, y: y - aH + pad + small * 0.2, size: fs * 1.1, font: f.b, color: black });
  // several boxes, each with its own AWB: the booking's (master) AWB too, as the courier prints it
  if (d.idLabel === "AWB" && d.masterId) centre(`Master AWB: ${d.masterId}`, barX, barW, y - aH + pad + small * 0.2, small, f.b);
  else if (code !== d.parentId) centre(code, barX, barW, y - aH + pad + small * 0.2, small, f.r);
  y -= aH;

  // ---- the courier's other barcodes (as on its label), each in its own row
  for (const extra of extras) {
    const h = mm(ROWS.extra), textH = small * LH;
    rect(x0, y, W, h);
    // the courier's extra codes (e.g. its long order reference) are secondary: when the bars would be too thin, the text alone is printed
    if (!bars(extra, x0 + W * 0.05, y - h + pad + textH, W * 0.9, h - 2 * pad - textH, 0.3)) bars(extra, x0 + pad, y - h + pad + textH, W - 2 * pad, h - 2 * pad - textH, 0.3);
    centre(extra, x0, W, y - h + pad + small * 0.2, small, f.r);
    y -= h;
  }

  // ---- the Ship-to row takes the height the rows below leave
  // with the customer's logo on top, the last line of the label is "Shipping Partner: [Vishwaship logo]"
  const pH = logos.seller && !logos.plain ? mm(7) : 0; // white-label accounts: no such line
  const sH = Math.min(mm(46), Math.max(mm(20), y - bottom - lH - tH - uH - pH));

  // ---- Ship to | payment, invoice value / date, weight
  const leftW = W * 0.62, rightW = W - leftW;
  rect(x0, y, leftW, sH); rect(x0 + leftW, y, rightW, sH);
  const t = d.to;
  const norm = (x?: string) => (x ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const line2 = t.line2 && !norm(t.line1).includes(norm(t.line2)) ? t.line2 : "";
  const ship = titled(x0, y, leftW, "Ship to:", (t.name ?? "").toUpperCase());
  block(x0, y - ship.h, leftW, sH - ship.h, () => [
    ...ship.lead,
    { t: [t.line1, line2].filter(Boolean).join(", "), size: fs * 1.3 },
    { t: [t.city, t.state].filter(Boolean).join(", "), size: fs * 1.3 },
    ...(t.mobile && show.buyerPhone !== false ? [{ t: `MOB: ${t.mobile}`, font: f.b, size: fs * 1.4 }] : []),
    // courier-service-provider accounts (AK Superfast): the receiver's optional second number too (owner 2026-12-12)
    ...(d.full.provider && t.altMobile && show.buyerPhone !== false ? [{ t: `ALT MOB: ${t.altMobile}`, font: f.b, size: fs * 1.25 }] : []),
    { t: `PIN - ${t.pincode ?? ""}`, font: f.b, size: fs * 1.6 },
  ], true);
  const payH = sH * 0.54;
  page.drawLine({ start: { x: x0 + leftW, y: y - payH }, end: { x: x0 + W, y: y - payH }, thickness: line, color: black });
  block(x0 + leftW, y, rightW, payH, () => [
    ...(d.demo ? [{ t: "DEMO - NOT FOR HANDOVER", font: f.b, size: small }] : []),
    { t: d.payment, font: f.b, size: fs * 1.45 },
    ...(d.full.codPaise > 0 ? [{ t: "Collect on delivery:", size: small }, { t: rupees(d.full.codPaise), font: f.b, size: fs * 1.45 }] : []),
    ...(show.amount === false ? [] : [{ t: `Invoice Value: ${d.full.codPaise > 0 ? rupees(d.invoicePaise) : ""}`.trim(), size: small }]),
    ...(d.full.codPaise > 0 || show.amount === false ? [] : [{ t: rupees(d.invoicePaise), font: f.b, size: fs * 1.25 }]),
  ], true);
  // provider accounts: this box's own size (cm) and weight, so the courier office sees what it is handing over
  const bx = d.full.provider && d.carton > 0 ? d.full.boxes?.[d.carton - 1] : undefined;
  const cm = (v: number) => String(Math.round(v * 10) / 10);
  const boxLines = (withDate: boolean, withService: boolean): Part[] => [
    ...(withDate ? [{ t: `Date: ${d.date}`, size: fs }] : []),
    { t: `Box ${d.carton} of ${Math.max(d.cartons, 1)}`, font: f.b, size: fs },
    ...(bx ? [{ t: `${cm(bx.l)} x ${cm(bx.b)} x ${cm(bx.h)} cm`, font: f.b, size: fs }, { t: `Box wt: ${bx.kg.toFixed(2)} kg`, size: fs }] : []),
    { t: `Charged wt: ${d.weightKg.toFixed(2)} kg`, size: small },
    ...(withService ? [{ t: [d.mode, d.service].filter(Boolean).join(" | "), size: small }] : []),
  ];
  if (bx) {
    const cell = (make: () => Part[]) => block(x0 + leftW, y - payH, rightW, sH - payH, make, false);
    if (!cell(() => boxLines(true, true)) && !cell(() => boxLines(true, false))) cell(() => boxLines(false, false));
  } else block(x0 + leftW, y - payH, rightW, sH - payH, () => [
    { t: `Date: ${d.date}`, size: fs },
    { t: `Weight: ${d.weightKg.toFixed(2)} kg`, size: fs },
    ...(d.cartons > 1 ? [{ t: `Box ${d.carton} of ${d.cartons}`, font: f.b, size: fs }] : []),
    { t: [d.mode, d.service].filter(Boolean).join(" | "), size: small },
  ], false) || block(x0 + leftW, y - payH, rightW, sH - payH, () => [{ t: `Date: ${d.date}`, size: fs }, ...(d.cartons > 1 ? [{ t: `Box ${d.carton} of ${d.cartons}`, font: f.b, size: fs }] : [])], false);
  y -= sH;

  // ---- Seller | order barcode
  const selW = W * 0.6, ordW = W - selW;
  rect(x0, y, selW, lH); rect(x0 + selW, y, ordW, lH);
  const prov = d.full.provider ?? null;
  const p = d.shipper.pickup;
  const pAddr = [p?.line1, p?.line2, p?.city, p?.state, p?.pincode].filter(Boolean).join(", ");
  // provider accounts: the seller is the pickup location this shipment was booked from (its name, address, contact number)
  const sel = titled(x0, y, selW, "Seller:", (prov ? d.full.pickupName || d.shipper.company : d.shipper.company).toUpperCase());
  const sellerLines = (withGst: boolean) => () => prov ? [
    ...sel.lead,
    ...(pAddr && show.address !== false ? [{ t: pAddr, size: small }] : []),
    ...(p?.mobile && show.phone !== false ? [{ t: `MOBILE NO: ${p.mobile}`, font: f.b, size: fs }] : []),
  ] : [
    ...sel.lead,
    ...(d.full.sellerAddress && show.address !== false ? [{ t: d.full.sellerAddress, size: small }] : []),
    ...(d.full.sellerPhone && show.phone !== false ? [{ t: `MOBILE NO: ${d.full.sellerPhone}`, font: f.b, size: fs }] : []),
    ...(withGst && d.shipper.gstin && show.gst !== false ? [{ t: `GSTIN: ${d.shipper.gstin}`, size: small }] : []),
  ];
  if (!block(x0, y - sel.h, selW, lH - sel.h, sellerLines(true), false)) block(x0, y - sel.h, selW, lH - sel.h, sellerLines(false), false);
  // the order number as a barcode when it is short enough to scan; always as text
  const showOrd = show.orderNumber !== false;
  const ordLines = showOrd ? wrap(d.orderNumber, f.b, small, ordW - 2 * pad).slice(0, 2) : [];
  const invLine = d.invoiceNumber && showOrd ? 1 : 0;
  const ordTextH = (ordLines.length + invLine) * small * LH;
  const obH = lH - 2 * pad - ordTextH - 1;
  // the barcode holds the order number, so it goes too when the number is hidden
  const drewOrd = showOrd && show.orderBarcode !== false && bars(d.orderNumber, x0 + selW + pad, y - pad - obH, ordW - 2 * pad, obH, 0.3, false, true); // digits in pairs: VS + 10 digits is too wide for an A4 slot otherwise
  let oy = drewOrd ? y - pad - obH - 1 : y - (lH - ordTextH - small * LH) / 2;
  if (!drewOrd && showOrd) { oy -= small * LH; centre("Order ID", x0 + selW, ordW, oy + small * 0.24, small, f.r); }
  for (const l of ordLines) { oy -= small * LH; centre(l, x0 + selW + pad, ordW - 2 * pad, oy + small * 0.24, small, f.b); }
  if (invLine) { oy -= small * LH; centre(`Inv: ${d.invoiceNumber}`, x0 + selW + pad, ordW - 2 * pad, oy + small * 0.24, small, f.r); }
  y -= lH;

  // ---- products: name | qty | price | total
  const thH = mm(ROWS.th), trH = mm(ROWS.tr);
  // amounts hidden: the name takes the place of the price columns
  const priced = show.amount !== false;
  const cols = priced ? [W * 0.6, W * 0.1, W * 0.15, W * 0.15] : [W * 0.88, W * 0.12];
  const colX = cols.map((_, i) => x0 + cols.slice(0, i).reduce((a, b) => a + b, 0));
  page.drawRectangle({ x: x0, y: y - thH, width: W, height: thH, color: tone });
  const hs = Math.min(fs, thH * 0.62);
  ["Product Name", "Qty.", "Price", "Total"].slice(0, cols.length).forEach((h, i) => {
    const tw = f.b.widthOfTextAtSize(h, hs);
    page.drawText(h, { x: i === 0 ? colX[i] + pad : colX[i] + (cols[i] - tw) / 2, y: y - thH + (thH - hs) / 2 + hs * 0.15, size: hs, font: f.b, color: white });
  });
  y -= thH;
  rect(x0, y, W, trH * tableRows);
  for (let i = 1; i < cols.length; i++) page.drawLine({ start: { x: colX[i], y }, end: { x: colX[i], y: y - trH * tableRows }, thickness: line, color: black });
  const money = (p: number) => rupees(p).replace(/^Rs\. /, "");
  const row = (cells: string[], bold = false) => {
    const size = Math.min(small, trH * 0.68), ty = y - trH + (trH - size) / 2 + size * 0.15;
    cells.slice(0, cols.length).forEach((c, i) => {
      const font = bold || i === 3 ? f.b : f.r, s = fit(c, font, size, cols[i] - 2 * pad), tw = font.widthOfTextAtSize(s, size);
      page.drawText(s, { x: i === 0 ? colX[i] + pad : i === 1 ? colX[i] + (cols[i] - tw) / 2 : colX[i] + cols[i] - pad - tw, y: ty, size, font, color: black });
    });
    y -= trH;
  };
  if (!items.length) row([d.products || "-", "", "", money(d.invoicePaise)]);
  else {
    for (const it of shownItems) row([it.name, String(it.qty), money(it.pricePaise), money(it.totalPaise)]);
    const rest = items.slice(shownItems.length);
    if (rest.length) row([`+ ${rest.length} more item${rest.length > 1 ? "s" : ""}`, String(rest.reduce((a, b) => a + b.qty, 0)), "", money(rest.reduce((a, b) => a + b.totalPaise, 0))]);
  }

  // ---- pickup / return address (an undelivered parcel returns to the pickup address)
  rect(x0, y, W, uH);
  const pk = band(x0, y, W, prov ? "Courier Service Provider:" : "Pickup / Return Address:", fs);
  const pickupLines = (withName: boolean) => () => prov ? [
    // the account itself and its default warehouse — the same on every label, whichever location the parcel left from
    { t: prov.name.toUpperCase(), font: f.b, size: fs },
    ...(prov.address && show.address !== false ? [{ t: prov.address, size: small }] : []),
    ...(withName && prov.phone && show.phone !== false ? [{ t: `MOBILE: ${prov.phone}`, font: f.b, size: fs }] : []),
  ] : [
    // address hidden: the business name, not the warehouse's own label (often a person or a place)
    ...(show.address === false ? [{ t: d.shipper.company.toUpperCase(), font: f.b, size: fs }] : withName && d.full.pickupName ? [{ t: d.full.pickupName.toUpperCase(), font: f.b, size: fs }] : []),
    { t: show.address === false ? RETURN_ADDRESS_HIDDEN : pAddr || d.full.sellerAddress || "-", size: small },
    ...(p?.mobile && show.phone !== false ? [{ t: `MOBILE: ${p.mobile}`, font: f.b, size: fs }] : []),
  ];
  if (!block(x0, y - pk, W, uH - pk, pickupLines(true), false)) block(x0, y - pk, W, uH - pk, pickupLines(false), true);
  y -= uH;

  // ---- very bottom: who the parcel was shipped through
  if (pH) {
    const label = "Shipping Partner:", ts = Math.min(fs, pH * 0.5), tw = f.b.widthOfTextAtSize(label, ts), gap = mm(1.5);
    const lh = pH * 0.78, lw = logos.vs ? (lh * logos.vs.width) / logos.vs.height : f.b.widthOfTextAtSize("vishwaship.com", ts);
    const sx = x0 + (W - tw - gap - lw) / 2;
    page.drawLine({ start: { x: x0, y: bottom + pH }, end: { x: x0 + W, y: bottom + pH }, thickness: 0.5, color: grey });
    page.drawText(label, { x: sx, y: bottom + (pH - ts) / 2 + ts * 0.15, size: ts, font: f.b, color: black });
    if (logos.vs) page.drawImage(logos.vs, { x: sx + tw + gap, y: bottom + (pH - lh) / 2, width: lw, height: lh });
    else page.drawText("vishwaship.com", { x: sx + tw + gap, y: bottom + (pH - ts) / 2 + ts * 0.15, size: ts, font: f.b, color: black });
  }

  // ---- footnote: B2B handover + terms, only what fits (between the table and the bottom line)
  const notes = d.mode === "B2B" ? [B2B_HANDOVER.labelShort(d.carton, d.cartons)] : [];
  for (const variant of [[...notes, terms.full].join(" | "), [...notes, terms.short].join(" | "), notes.join("")]) {
    if (!variant) continue;
    const ls = wrap(variant, f.r, MIN_FONT, W);
    if (ls.length * MIN_FONT * LH + 2 > y - bottom - pH) continue;
    let ty = y - 1;
    for (const l of ls) { ty -= MIN_FONT * LH; page.drawText(l, { x: x0, y: ty + MIN_FONT * 0.22, size: MIN_FONT, font: f.r, color: grey }); }
    break;
  }
  return err;
}
