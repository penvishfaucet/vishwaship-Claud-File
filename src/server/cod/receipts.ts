import "server-only";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { collectsCod } from "@/lib/payment";

/**
 * COD the couriers have paid to Vishwaship, per AWB (owner 2026-11-24).
 *   Delhivery  sends a COD remittance e-mail: read from the owner's mailbox over IMAP every hour (delhivery-mail.ts),
 *              or forwarded to the Resend inbox (weight/inbound-mail.ts), or pasted in Admin
 *   Shipmozo   has no remittance API: its panel's COD remittance export (Excel / CSV) is uploaded in Admin → COD Remittance
 * Each AWB is matched to its shipment and compared with the order's COD amount. Only COD paid in full ("matched"), or a
 * different amount staff accepted, is paid on to the client (see payouts.ts); everything else waits in "Check" for staff.
 */

/** `orderRef`: the sheet's order id column, if any (Delhivery B2B: our order id without "_" + the box number). */
export type CodRow = { line: number; awb: string; amountPaise: number; utr: string | null; remittedOn: Date | null; orderRef?: string | null };
export type ReceiptStatus = "matched" | "short" | "excess" | "unknown_awb" | "not_cod" | "accepted" | "outside";
export const RECEIPT_LABEL: Record<ReceiptStatus, string> = {
  matched: "Received in full", short: "Courier paid less", excess: "Courier paid more", unknown_awb: "AWB not found", not_cod: "Not a COD order", accepted: "Accepted by staff",
  outside: "Marked paid by staff (outside the portal)",
};
/** Settled: paid on to the client by the payout (matched / accepted) or by staff themselves (outside). */
export const SETTLED: ReceiptStatus[] = ["matched", "accepted", "outside"];
/** Courier and order amounts may differ by rounding only. */
const TOLERANCE_PAISE = 100;
export const MAX_COD_ROWS = 5000;

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const AWB_COL = [/^(awb|awb no|awb number|awb num|airway bill( no| number)?|waybill|waybill no|waybill number|tracking (id|no|number)|lr no|lr number|lrn|docket( no)?)$/, /\b(awb|waybill)\b/];
const AMOUNT_COL = [/^(cod amount|cod amt|cod value|remitted amount|remittance amount|amount remitted|collected amount|cod collected|net cod|cod remitted)$/, /\bcod\b.*\b(amount|amt|value)\b|\bremit\w*\b.*\bamount\b|\bamount\b.*\bremit\w*\b|\bcollected\b/, /^(amount|net amount|amount rs|amount inr)$/,
  // Velocity's COD settlement file (2026-12-18): "Total Order Amount" is the COD it paid — used only when no COD column is there
  /^(total order amount|order amount|total amount)$/];
/** Velocity: "Credit" = COD paid to us, "Debit" = taken back. */
const TXN_TYPE_COL = /^(transaction type|txn type)$/;
const UTR_COL = [/\butr\b/, /^(bank ref( no)?|bank reference( no| number)?|transaction (id|ref|no|number)|payment ref( no)?|reference( no| number)?|ref no)$/];
const DATE_COL = [/\b(remittance|remitted|payment|settlement|utr|transfer|paid)\b.*\bdate\b|\bdate\b.*\b(remittance|remitted|payment|settlement)\b/, /^(date|remittance date|payment date)$/];

function findCol(header: string[], pats: RegExp[], not: RegExp = /\b(charge|charges|fee|freight|gst|tax)\b/) {
  for (const p of pats) { const i = header.findIndex((h) => p.test(h) && !not.test(h)); if (i >= 0) return i; }
  return -1;
}

/** "₹ 1,234.50" → 123450 paise; anything else → NaN. */
export function rupeesToPaise(v: string): number {
  const t = String(v ?? "").replace(/₹|rs\.?|inr/gi, "").replace(/,/g, "").trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) return NaN;
  return Math.round(Number(t) * 100);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** dd-mm-yyyy, dd/mm/yyyy, yyyy-mm-dd, "24 Nov 2026", or a spreadsheet's own date text. Noon IST, so the day never shifts. */
export function parseDay(v: string): Date | null {
  const t = String(v ?? "").trim();
  if (!t) return null;
  let y: number, m: number, d: number;
  let x = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (x) { y = +x[1]; m = +x[2]; d = +x[3]; }
  else if ((x = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) { d = +x[1]; m = +x[2]; y = +x[3] < 100 ? 2000 + +x[3] : +x[3]; }
  else if ((x = t.match(/^(\d{1,2})[\s-]([a-z]{3})[a-z]*[\s-,]+(\d{4})/i)) && MONTHS.includes(x[2].toLowerCase())) { d = +x[1]; m = MONTHS.indexOf(x[2].toLowerCase()) + 1; y = +x[3]; }
  else { const dt = new Date(t); if (Number.isNaN(+dt)) return null; return new Date(`${dt.toISOString().slice(0, 10)}T12:00:00+05:30`); }
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  return new Date(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T12:00:00+05:30`);
}

/** "'123", " 123 ", "123.0", and Delhivery's Excel-guarded ="24919710015960" → the bare number. */
const cleanAwb = (v: string) => String(v ?? "").trim().replace(/^=\s*"?/, "").replace(/"$/, "").replace(/^'+/, "").replace(/\s+/g, "").replace(/\.0+$/, "").toUpperCase();

/** Rows of a courier's COD remittance sheet (first rows may be a title; the header row is found by its columns). */
export function codRowsFromGrid(grid: string[][]): { rows: CodRow[]; error?: string } {
  for (let h = 0; h < Math.min(grid.length, 40); h++) {
    const header = grid[h].map(norm);
    const a = findCol(header, AWB_COL), m = findCol(header, AMOUNT_COL);
    if (a < 0 || m < 0) continue;
    const u = findCol(header, UTR_COL, /\b(awb|waybill)\b/), dt = findCol(header, DATE_COL, /\b(pickup|delivered|delivery|booking|order|manifest)\b/);
    const oc = header.findIndex((x) => /^(order id|order no|order number|client order id)$/.test(x));
    const tt = header.findIndex((x) => TXN_TYPE_COL.test(x));
    const rows: CodRow[] = [];
    for (let i = h + 1; i < grid.length && rows.length < MAX_COD_ROWS; i++) {
      const r = grid[i];
      const awb = cleanAwb(r[a] ?? "");
      if (!/^[A-Z0-9-]{6,30}$/.test(awb)) continue; // totals, blank and note rows
      const orderRef = oc >= 0 ? cleanAwb(r[oc] ?? "") : "";
      // a "Debit" row is money the courier took back, never COD received: kept negative so the preview shows it for staff to check
      const paise = rupeesToPaise(r[m] ?? "");
      const debit = tt >= 0 && /^\s*debit\s*$/i.test(String(r[tt] ?? ""));
      rows.push({ line: i + 1, awb, amountPaise: debit && Number.isFinite(paise) ? -Math.abs(paise) : paise, utr: u >= 0 ? (String(r[u] ?? "").trim() || null) : null, remittedOn: dt >= 0 ? parseDay(r[dt] ?? "") : null,
        ...(/^[A-Z0-9]{8,40}$/.test(orderRef) ? { orderRef } : {}) });
    }
    return { rows };
  }
  return { rows: [], error: "No AWB and COD amount columns found. The file needs an AWB / Waybill column and a COD amount column." };
}

/** The UTR and remittance date written in a COD mail's text (used when its table or attached sheet has none). */
export function mailRefs(text: string): { utr: string | null; day: Date | null } {
  // "UTR No: …", or Delhivery's "Transaction ID: AXISP00865970759" / "Bank Reference: …"
  const utr = text.match(/\bUTR\b[\s:#.-]*(?:no\.?|number)?[\s:#.-]*([A-Z0-9]{8,30})/i)?.[1]
    ?? text.match(/\b(?:bank\s+)?(?:transaction|txn|bank\s+ref(?:erence)?)\s*(?:id|no\.?|number|ref(?:erence)?)?\s*[:#-]\s*([A-Z0-9]{8,30})\b/i)?.[1] ?? null;
  const day = parseDay(text.match(/\b(?:remittance|payment|transfer|credit|value)\s*date\b[\s:-]*([0-9]{1,4}[-/.][0-9a-z]{1,3}[-/.][0-9]{2,4}|\d{1,2}\s+[a-z]{3}[a-z]*,?\s+\d{4})/i)?.[1] ?? "");
  return { utr, day };
}

/**
 * A Delhivery COD remittance e-mail (text). Its table comes through as lines of cells; each line with a waybill
 * (9–16 digits) and an amount is one AWB. The UTR and date are read from the mail when the table has none.
 */
export function codRowsFromMail(subject: string, text: string): CodRow[] {
  if (!/\bcod\b/i.test(`${subject} ${text}`) || !/remit|settle/i.test(`${subject} ${text}`)) return [];
  const lines = text.split(/\n/);
  // a header row with columns → read it like a sheet (cells separated by tabs, "|" or 2+ spaces)
  const grid = lines.map((l) => l.split(/\t|\s*\|\s*|\s{2,}/).map((c) => c.trim()).filter((c, i, all) => c || i < all.length - 1));
  const sheet = codRowsFromGrid(grid);
  const { utr: mailUtr, day: mailDay } = mailRefs(text);
  if (sheet.rows.length) return sheet.rows.map((r) => ({ ...r, utr: r.utr ?? mailUtr, remittedOn: r.remittedOn ?? mailDay }));
  // no header: "<waybill or LR> … <amount>" lines (Delhivery B2B LR numbers are 9 digits, B2C waybills 10–16)
  const out: CodRow[] = [];
  lines.forEach((l, i) => {
    const awb = l.match(/(?:^|\s)(\d{9,16})(?=\s|$)/)?.[1];
    if (!awb) return;
    // "499.00", "1,250.50", or a whole amount written with ₹ / Rs / INR ("₹ 1,250")
    const money = [...l.matchAll(/(?:(?:₹|rs\.?|inr)\s*(\d[\d,]*(?:\.\d{1,2})?)|(\d{1,3}(?:,\d{2,3})*\.\d{1,2}|\d+\.\d{1,2}))(?=\s|$|\/)/gi)].map((x) => rupeesToPaise(x[1] ?? x[2])).filter((n) => Number.isFinite(n));
    if (!money.length) return;
    out.push({ line: i + 1, awb, amountPaise: money[money.length - 1], utr: mailUtr, remittedOn: mailDay });
  });
  return out;
}

/**
 * Delhivery B2B remittance reports list each box's waybill (kept as the shipment's pieceIds) and our order id + box
 * number ("ordmwosv60kr73phmjrgz3qsfpf1"), not the LR. Such rows are moved onto the shipment's AWB / LR, one row per
 * shipment with its boxes' COD added up (payouts take one receipt per shipment). Rows already on an AWB / LR are kept.
 */
export async function toShipmentAwbs(rows: CodRow[]): Promise<CodRow[]> {
  const db = await getDb();
  const S = schema.shipments, O = schema.orders;
  const awbs = [...new Set(rows.map((r) => r.awb))];
  if (!awbs.length) return rows;
  const direct = await db.select({ awb: S.awb, lr: S.lrNumber }).from(S).where(or(inArray(S.awb, awbs), inArray(S.lrNumber, awbs)));
  const known = new Set(direct.flatMap((d) => [d.awb, d.lr]).filter((x): x is string => !!x).map((x) => x.toUpperCase()));
  const rest = rows.filter((r) => !known.has(r.awb));
  if (!rest.length) return rows;
  const target = new Map<string, string>(); // a row's waybill → its shipment's AWB / LR
  const pieces = [...new Set(rest.map((r) => r.awb))];
  const byPiece = await db.select({ awb: S.awb, lr: S.lrNumber, pieces: S.pieceIds }).from(S)
    .where(sql`${S.pieceIds} ?| array[${sql.join(pieces.map((p) => sql`${p}`), sql`, `)}]::text[]`);
  for (const s of byPiece) {
    const key = (s.awb ?? s.lr)?.toUpperCase();
    if (!key) continue;
    for (const p of (Array.isArray(s.pieces) ? s.pieces : []) as unknown[]) { const k = String(p).toUpperCase(); if (pieces.includes(k)) target.set(k, key); }
  }
  // not found by waybill: our order id + box number (1–3 digits) in the order id column
  const cands = new Map<string, string[]>();
  for (const r of rest) {
    if (target.has(r.awb) || !r.orderRef) continue;
    const c: string[] = [];
    for (let k = 1; k <= 3; k++) if (/^\d+$/.test(r.orderRef.slice(-k)) && r.orderRef.length - k >= 8) c.push(r.orderRef.slice(0, -k));
    if (c.length) cands.set(r.awb, c);
  }
  const all = [...new Set([...cands.values()].flat())];
  if (all.length) {
    const hits = await db.select({ key: sql<string>`upper(replace(${O.id}, '_', ''))`, awb: S.awb, lr: S.lrNumber }).from(S).innerJoin(O, eq(O.id, S.orderId))
      .where(and(inArray(sql`upper(replace(${O.id}, '_', ''))`, all), sql`${S.bookingStatus} <> 'cancelled'`));
    const byKey = new Map(hits.filter((h) => h.awb ?? h.lr).map((h) => [h.key, (h.awb ?? h.lr)!.toUpperCase()]));
    for (const [awb, c] of cands) { const hit = c.find((x) => byKey.has(x)); if (hit) target.set(awb, byKey.get(hit)!); }
  }
  if (!target.size) return rows;
  const out: CodRow[] = [];
  const merged = new Map<string, CodRow>();
  for (const r of rows) {
    const to = target.get(r.awb);
    if (!to) { out.push(r); continue; }
    const m = merged.get(to);
    if (!m) { const n = { ...r, awb: to }; merged.set(to, n); out.push(n); continue; }
    m.amountPaise += r.amountPaise; // another box of the same LR
    m.utr ??= r.utr; m.remittedOn ??= r.remittedOn;
  }
  return out;
}

export type ImportedRow = CodRow & { status: ReceiptStatus | "invalid"; expectedPaise: number | null; orgName: string | null; orderNumber: string | null; message?: string; kept?: boolean };

/**
 * Record what the courier paid. Preview (commit = false) writes nothing. A re-sent file updates the AWB's row; an
 * amount staff accepted stays accepted while the courier's amount is unchanged. AWBs already paid to the client are
 * recorded but never paid twice (payouts take each shipment once).
 */
/** What staff tell us about an uploaded file: which courier sent it, and the whole file (every row, ours or not). */
export type UploadInfo = { courier?: CodCourier | null; fileRows?: number | null; fileTotalPaise?: number | null };
export const COD_COURIERS = ["delhivery", "shipmozo", "velocity", "other"] as const;
export type CodCourier = (typeof COD_COURIERS)[number];
export const COURIER_LABEL: Record<CodCourier, string> = { delhivery: "Delhivery", shipmozo: "Shipmozo", velocity: "Velocity", other: "Other" };

/** Every COD amount in the file, ours or not (rows whose amount is not a number are left out). */
export const fileTotals = (rows: CodRow[]) => ({ fileRows: rows.length, fileTotalPaise: rows.reduce((t, r) => t + (Number.isFinite(r.amountPaise) && r.amountPaise > 0 ? r.amountPaise : 0), 0) });

export async function importCodReceipts(input: CodRow[], opts: { source: "delhivery_mail" | "courier_file"; fileName?: string | null; actorUserId: string | null; commit: boolean } & UploadInfo) {
  const db = await getDb();
  const S = schema.shipments, O = schema.orders;
  const rows = await toShipmentAwbs(input);
  const awbs = [...new Set(rows.map((r) => r.awb))];
  const found = awbs.length ? await db.select({ s: S, o: O, org: schema.orgs.businessName }).from(S).innerJoin(O, eq(O.id, S.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, S.orgId))
    .where(or(inArray(S.awb, awbs), inArray(S.lrNumber, awbs))) : [];
  const byAwb = new Map<string, (typeof found)[number]>();
  for (const f of found) { if (f.s.awb) byAwb.set(f.s.awb.toUpperCase(), f); if (f.s.lrNumber && !byAwb.has(f.s.lrNumber.toUpperCase())) byAwb.set(f.s.lrNumber.toUpperCase(), f); }
  const prior = awbs.length ? await db.select().from(schema.codReceipts).where(inArray(schema.codReceipts.awb, awbs)) : [];
  const priorBy = new Map(prior.map((p) => [p.awb, p]));
  const seen = new Set<string>();
  const out: ImportedRow[] = [];
  for (const r of rows) {
    if (seen.has(r.awb)) { out.push({ ...r, status: "invalid", expectedPaise: null, orgName: null, orderNumber: null, message: "Same AWB again in this file (first row used)" }); continue; }
    seen.add(r.awb);
    if (!Number.isFinite(r.amountPaise) || r.amountPaise < 0) { out.push({ ...r, status: "invalid", expectedPaise: null, orgName: null, orderNumber: null, message: r.amountPaise < 0 ? "Debit row (courier took this amount back) — not recorded, check by hand" : "COD amount is not a number" }); continue; }
    const f = byAwb.get(r.awb);
    let status: ReceiptStatus;
    if (!f) status = "unknown_awb";
    else if (!collectsCod(f.o.paymentType, f.o.codAmountPaise) || f.o.codAmountPaise <= 0) status = "not_cod";
    else if (Math.abs(r.amountPaise - f.o.codAmountPaise) <= TOLERANCE_PAISE) status = "matched";
    else status = r.amountPaise < f.o.codAmountPaise ? "short" : "excess";
    const p = priorBy.get(r.awb);
    // what staff decided (linked to an order, or marked paid outside the portal) stays while the courier's amount is the same
    if (p?.resolvedBy && p.amountPaise === r.amountPaise && (p.status === "outside" || (p.shipmentId && !f))) {
      out.push({ ...r, status: p.status as ReceiptStatus, expectedPaise: p.expectedPaise, orgName: null, orderNumber: null, kept: true });
      continue;
    }
    if (p?.status === "accepted" && p.amountPaise === r.amountPaise && status !== "matched") status = "accepted";
    out.push({ ...r, status, expectedPaise: f ? f.o.codAmountPaise : null, orgName: f?.org ?? null, orderNumber: f?.o.orderNumber ?? null });
  }
  const valid = out.filter((r): r is ImportedRow & { status: ReceiptStatus } => r.status !== "invalid");
  const summary = {
    rows: out, matched: valid.filter((r) => r.status === "matched" || r.status === "accepted").length,
    flagged: valid.filter((r) => !SETTLED.includes(r.status)).length,
    totalPaise: valid.reduce((t, r) => t + r.amountPaise, 0), importId: null as string | null,
  };
  if (!opts.commit || !valid.length) return summary;
  const importId = newId("cri");
  await db.transaction(async (tx) => {
    await tx.insert(schema.codReceiptImports).values({ id: importId, source: opts.source, fileName: opts.fileName ?? null, rows: valid.length, matched: summary.matched, flagged: summary.flagged, totalPaise: summary.totalPaise, createdBy: opts.actorUserId,
      courier: opts.courier ?? null, fileRows: opts.fileRows ?? null, fileTotalPaise: opts.fileTotalPaise ?? null });
    for (const r of valid) {
      if (r.kept) { await tx.update(schema.codReceipts).set({ utr: r.utr, remittedOn: r.remittedOn, importId, updatedAt: new Date() }).where(eq(schema.codReceipts.awb, r.awb)); continue; }
      const f = byAwb.get(r.awb);
      const v = { shipmentId: f?.s.id ?? null, orgId: f?.s.orgId ?? null, amountPaise: r.amountPaise, expectedPaise: r.expectedPaise, utr: r.utr, remittedOn: r.remittedOn, status: r.status, importId };
      await tx.insert(schema.codReceipts).values({ id: newId("crc"), awb: r.awb, ...v }).onConflictDoUpdate({ target: schema.codReceipts.awb, set: { ...v, updatedAt: new Date() } });
    }
  });
  summary.importId = importId;
  return summary;
}

/** Staff accept a courier amount that differs from the order (e.g. a partial collection): that amount is paid to the client. */
export async function acceptReceipt(id: string, actorUserId: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.codReceipts).where(eq(schema.codReceipts.id, id));
  if (!r) return { ok: false as const, message: "Not found" };
  if (!r.shipmentId || r.status === "unknown_awb" || r.status === "not_cod") return { ok: false as const, message: "Only a COD order of ours can be accepted" };
  if (r.status === "matched" || r.status === "accepted") return { ok: true as const, receipt: r };
  const [u] = await db.update(schema.codReceipts).set({ status: "accepted", resolvedBy: actorUserId, updatedAt: new Date() }).where(eq(schema.codReceipts.id, id)).returning();
  return { ok: true as const, receipt: u };
}

/**
 * Staff link a courier payment the system could not match (a box waybill, a booking made outside the portal) to one
 * of our shipments, by its LR / AWB, order number or order id. The amount is then compared with the order's COD like
 * any other: paid in full → it goes into the client's payout; a different amount waits for staff to accept it.
 */
export async function linkReceipt(id: string, ref: string, actorUserId: string) {
  const db = await getDb();
  const S = schema.shipments, O = schema.orders, R = schema.codReceipts;
  const [r] = await db.select().from(R).where(eq(R.id, id));
  if (!r) return { ok: false as const, message: "Not found" };
  if (SETTLED.includes(r.status as ReceiptStatus)) return { ok: false as const, message: "This payment is already settled" };
  const q = ref.trim().toUpperCase();
  if (q.length < 4) return { ok: false as const, message: "Enter the LR / AWB or the order number" };
  const hits = await db.select({ s: S, o: O }).from(S).innerJoin(O, eq(O.id, S.orderId))
    .where(and(sql`${S.bookingStatus} <> 'cancelled'`, or(sql`upper(${S.awb}) = ${q}`, sql`upper(${S.lrNumber}) = ${q}`, sql`upper(${O.orderNumber}) = ${q}`, sql`upper(${O.id}) = ${q}`)));
  if (!hits.length) return { ok: false as const, message: `No shipment with LR / AWB or order number ${ref.trim()}` };
  if (new Set(hits.map((h) => h.s.id)).size > 1) return { ok: false as const, message: `${ref.trim()} matches more than one shipment — enter its LR / AWB` };
  const { s, o } = hits[0];
  const other = await db.select().from(R).where(and(eq(R.shipmentId, s.id), sql`${R.id} <> ${id}`));
  if (other.length) return { ok: false as const, message: `Shipment ${s.awb ?? s.lrNumber} already has a courier payment recorded (${other[0].awb}, ${RECEIPT_LABEL[other[0].status as ReceiptStatus] ?? other[0].status})` };
  let status: ReceiptStatus;
  if (!collectsCod(o.paymentType, o.codAmountPaise) || o.codAmountPaise <= 0) status = "not_cod";
  else if (Math.abs(r.amountPaise - o.codAmountPaise) <= TOLERANCE_PAISE) status = "matched";
  else status = r.amountPaise < o.codAmountPaise ? "short" : "excess";
  const [u] = await db.update(R).set({ shipmentId: s.id, orgId: s.orgId, expectedPaise: o.codAmountPaise, status, resolvedBy: actorUserId, note: `Linked by staff to ${s.awb ?? s.lrNumber} (order ${o.orderNumber})`, updatedAt: new Date() }).where(eq(R.id, id)).returning();
  return { ok: true as const, receipt: u, orderNumber: o.orderNumber, shipmentAwb: s.awb ?? s.lrNumber };
}

/**
 * Staff mark a courier payment as settled outside the portal (e.g. a booking made on the courier's own panel whose
 * client is paid by hand). It leaves "to check" and is never paid by a portal payout.
 */
export async function markReceiptOutside(id: string, note: string, actorUserId: string) {
  const db = await getDb();
  const R = schema.codReceipts;
  const [r] = await db.select().from(R).where(eq(R.id, id));
  if (!r) return { ok: false as const, message: "Not found" };
  if (r.shipmentId && (r.status === "matched" || r.status === "accepted")) return { ok: false as const, message: "This payment is paid to the client by the portal payout" };
  const [u] = await db.update(R).set({ status: "outside", resolvedBy: actorUserId, note: note.trim().slice(0, 300) || "Marked paid by staff", updatedAt: new Date() }).where(eq(R.id, id)).returning();
  return { ok: true as const, receipt: u };
}

/**
 * An uploaded courier report (owner 2026-12-05): only AWBs of our portal are recorded, and an AWB already recorded is
 * never recorded again (a later report that lists it once more changes nothing). The other rows come back marked
 * "invalid" with the reason, so the preview still shows every row of the file.
 */
export async function importNewCodReceipts(input: CodRow[], opts: { source: "delhivery_mail" | "courier_file"; fileName?: string | null; actorUserId: string | null; commit: boolean } & UploadInfo) {
  const look = await importCodReceipts(input, { ...opts, commit: false });
  const db = await getDb();
  const cand = look.rows.filter((r) => r.status !== "invalid" && r.status !== "unknown_awb");
  const had = new Set(cand.length ? (await db.select({ awb: schema.codReceipts.awb }).from(schema.codReceipts).where(inArray(schema.codReceipts.awb, cand.map((r) => r.awb)))).map((x) => x.awb) : []);
  const fresh = cand.filter((r) => !had.has(r.awb));
  const skipped = look.rows.filter((r) => !fresh.includes(r)).map((r): ImportedRow => r.status === "invalid" ? r
    : { ...r, status: "invalid", message: r.status === "unknown_awb" ? "Not in the portal — not recorded" : "Already recorded — skipped" });
  const r = fresh.length ? await importCodReceipts(fresh.map(({ line, awb, amountPaise, utr, remittedOn }) => ({ line, awb, amountPaise, utr, remittedOn })), opts)
    : { rows: [] as ImportedRow[], matched: 0, flagged: 0, totalPaise: 0, importId: null as string | null };
  // a file with nothing new is still listed as uploaded (with its total), so staff see every file they sent
  if (opts.commit && !r.importId) {
    r.importId = newId("cri");
    await db.insert(schema.codReceiptImports).values({ id: r.importId, source: opts.source, fileName: opts.fileName ?? null, rows: 0, matched: 0, flagged: 0, totalPaise: 0, createdBy: opts.actorUserId,
      courier: opts.courier ?? null, fileRows: opts.fileRows ?? null, fileTotalPaise: opts.fileTotalPaise ?? null });
  }
  return { ...r, rows: [...r.rows, ...skipped].sort((a, b) => a.line - b.line), skipped: skipped.length };
}
