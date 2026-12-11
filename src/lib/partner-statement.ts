/**
 * Courier partner wallet passbook — reading the partner's statement (API rows or an uploaded CSV / Excel file) and
 * judging every line against Vishwaship's own records (owner 2026-12-11: "a partner must take money only for the
 * shipments I booked; anything else must raise an error so I can complain").
 * Pure functions: no database. server/finance/partner-wallets.ts does the lookups.
 */

export type StatementRow = {
  /** The partner's transaction id, else a stable hash of the line. */
  extId: string;
  at: Date;
  /** − debit (money taken from the wallet), + credit. */
  amountPaise: number;
  description: string;
  awb: string | null;
  reference: string | null;
  balanceAfterPaise: number | null;
};

export type ChargeKind = "forward" | "rto" | "weight" | "cod" | "refund" | "recharge" | "fee" | "other";

export type Verdict =
  | "ok" // matches what Vishwaship expected
  | "over" // more than expected for this shipment
  | "under" // less than expected (in Vishwaship's favour; shown, never an alert)
  | "duplicate" // the same charge for the same shipment again
  | "unknown" // a charge Vishwaship has no record of (no AWB, or a charge type it never expected)
  | "not_ours" // an AWB that is not a shipment booked through this wallet
  | "recharge" // money put into the wallet
  | "refund"; // money given back (cancellation, dispute won …)

/** Lines that need the owner's attention (a complaint to the partner). */
export const PROBLEM_VERDICTS: Verdict[] = ["over", "duplicate", "unknown", "not_ours"];

export const VERDICT_LABEL: Record<Verdict | "unchecked", string> = {
  ok: "Matches", over: "Charged more", under: "Charged less", duplicate: "Charged twice", unknown: "Unknown charge",
  not_ours: "Not our shipment", recharge: "Recharge", refund: "Refund", unchecked: "Not checked yet",
};

/** "₹1,234.50", "-1234.5", "1,234.50 Dr", "(1,234.50)" → paise (sign kept; Dr / brackets = negative). */
export function parseAmount(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  let s = String(v ?? "").trim();
  if (!s) return null;
  let neg = /^\(.*\)$/.test(s) || /\bdr\b\.?$/i.test(s) || /^-/.test(s.replace(/[₹\s]|rs\.?/gi, ""));
  if (/\bcr\b\.?$/i.test(s)) neg = false;
  s = s.replace(/[(),₹\s]|rs\.?|inr|dr\.?|cr\.?/gi, "").replace(/^[-+]/, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const p = Math.round(Number(s) * 100);
  return neg ? -p : p;
}

const MON: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
/** Dates as partners write them, read as India time: 11-12-2026 14:05, 11/12/2026, 2026-12-11T14:05:00, 11 Dec 2026, Excel dates. */
export function parseDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "number" && v > 30_000 && v < 80_000) return new Date(Math.round((v - 25_569) * 86_400_000) - 330 * 60_000); // Excel serial (IST)
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s) && /(Z|[+-]\d{2}:?\d{2})$/.test(s)) { const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d; }
  const time = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i.exec(s);
  let hh = time ? Number(time[1]) : 0; const mm = time ? Number(time[2]) : 0, ss = time?.[3] ? Number(time[3]) : 0;
  if (time?.[4]) { const pm = time[4].toLowerCase() === "pm"; if (pm && hh < 12) hh += 12; if (!pm && hh === 12) hh = 0; }
  let y: number, m: number, d: number;
  let r = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (r) { y = +r[1]; m = +r[2] - 1; d = +r[3]; }
  else if ((r = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(s))) { d = +r[1]; m = +r[2] - 1; y = +r[3] < 100 ? 2000 + +r[3] : +r[3]; }
  else if ((r = /^(\d{1,2})[-\s]([a-z]{3})[a-z]*[-\s,]*(\d{4})/i.exec(s)) && MON[r[2].toLowerCase()] != null) { d = +r[1]; m = MON[r[2].toLowerCase()]; y = +r[3]; }
  else if ((r = /^([a-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})/i.exec(s)) && MON[r[1].toLowerCase()] != null) { m = MON[r[1].toLowerCase()]; d = +r[2]; y = +r[3]; }
  else return null;
  if (m < 0 || m > 11 || d < 1 || d > 31) return null;
  return new Date(Date.UTC(y, m, d, hh, mm, ss) - 330 * 60_000);
}

type Col = "id" | "date" | "amount" | "debit" | "credit" | "type" | "awb" | "description" | "reference" | "balance";
const HEAD: Array<[Col, RegExp]> = [
  ["balance", /balance|closing|available/i],
  ["debit", /^(debit|dr|withdraw|deducted|debit amount)/i],
  ["credit", /^(credit|cr|deposit|added|credit amount)/i],
  ["amount", /amount|^amt|value|charge/i],
  ["awb", /awb|tracking|waybill|lrn?\b|lr no|docket|shipment no|consignment/i],
  ["date", /date|time|created|on$/i],
  ["type", /^(type|txn type|transaction type|dr\/cr|cr\/dr|mode|nature)/i],
  ["id", /(txn|transaction|entry|ledger)\s*(id|no|number)|^id$|^s\.?\s*no/i],
  ["reference", /ref|order|utr|invoice/i],
  ["description", /desc|remark|narration|particular|detail|note|reason|purpose/i],
];

/** Which column holds what, from the header row. */
export function detectColumns(headers: string[]): Partial<Record<Col, number>> {
  const out: Partial<Record<Col, number>> = {};
  headers.forEach((h, i) => {
    const t = String(h ?? "").trim();
    if (!t) return;
    for (const [col, re] of HEAD) if (out[col] == null && re.test(t)) { out[col] = i; return; }
  });
  return out;
}

/** An AWB / LR written inside a description ("Freight charges for AWB 1234567890"). */
export function awbIn(text: string): string | null {
  const m = /(?:awb|lr|lrn|waybill|tracking|shipment)\s*(?:no\.?|number|#|:)?\s*[:#-]?\s*([A-Z0-9]{8,22})/i.exec(text)
    ?? /\b(?=[A-Z0-9]*\d)([A-Z0-9]{10,22})\b/.exec(text);
  return m ? m[1].toUpperCase() : null;
}

/** Simple stable hash (FNV-1a) for lines without a transaction id. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

export type ParseResult = { rows: StatementRow[]; skipped: number; columns: Partial<Record<Col, number>>; error?: string };

/** A table (first row = headers, as the partner's export has it) → statement rows. */
export function rowsFromTable(table: unknown[][]): ParseResult {
  const hi = table.findIndex((r) => { const c = detectColumns(r.map((x) => String(x ?? ""))); return c.date != null && (c.amount != null || c.debit != null || c.credit != null); });
  if (hi < 0) return { rows: [], skipped: table.length, columns: {}, error: "Could not find the header row: the file needs a date column and an amount (or debit / credit) column." };
  const columns = detectColumns(table[hi].map((x) => String(x ?? "")));
  const rows: StatementRow[] = [];
  let skipped = 0;
  const seen = new Map<string, number>();
  for (const r of table.slice(hi + 1)) {
    const get = (c: Col) => (columns[c] == null ? undefined : r[columns[c]!]);
    const at = parseDate(get("date"));
    let amt: number | null = null;
    const dr = parseAmount(get("debit")), cr = parseAmount(get("credit"));
    if (dr || cr) amt = (cr ? Math.abs(cr) : 0) - (dr ? Math.abs(dr) : 0);
    else {
      amt = parseAmount(get("amount"));
      const type = String(get("type") ?? "").toLowerCase();
      if (amt != null && /debit|dr\b|deduct|withdraw/.test(type)) amt = -Math.abs(amt);
      else if (amt != null && /credit|cr\b|refund|recharge|deposit|added/.test(type)) amt = Math.abs(amt);
    }
    if (!at || amt == null || amt === 0) { skipped++; continue; }
    const description = [get("description"), get("type")].filter((x) => x != null && String(x).trim()).map(String).join(" · ").slice(0, 300);
    const awb = String(get("awb") ?? "").trim().toUpperCase() || awbIn(description);
    const reference = String(get("reference") ?? "").trim() || null;
    const bal = parseAmount(get("balance"));
    const idRaw = String(get("id") ?? "").trim();
    let extId = idRaw && !/^\d{1,4}$/.test(idRaw) ? `id:${idRaw}` : `h:${hash([at.toISOString(), amt, awb ?? "", description, reference ?? "", bal ?? ""].join("|"))}`;
    const n = seen.get(extId) ?? 0; seen.set(extId, n + 1);
    if (n) extId += `:${n}`; // two identical lines in one file are two lines
    rows.push({ extId, at, amountPaise: amt, description, awb: awb || null, reference, balanceAfterPaise: bal });
  }
  return { rows, skipped, columns };
}

/** What kind of charge a line is, from its wording. */
export function chargeKind(description: string, amountPaise: number): ChargeKind {
  const d = description.toLowerCase();
  if (amountPaise > 0) {
    if (/recharge|top.?up|deposit|added to wallet|razorpay|payu|cashfree|neft|imps|upi|bank transfer|wallet load/.test(d)) return "recharge";
    return "refund";
  }
  if (/\brto\b|return to origin|reverse|return charge/.test(d)) return "rto";
  if (/weight|discrepan|excess|re-?weigh|volumetric|dead ?weight|wt\.? diff/.test(d)) return "weight";
  if (/\bcod\b|cash on delivery|collect/.test(d) && !/freight|shipping|booking/.test(d)) return "cod";
  if (/freight|shipping|forward|booking|shipment|awb|order|courier|manifest|lr\b/.test(d)) return "forward";
  if (/fee|subscription|plan|platform|gst|tax|penalt|charge/.test(d)) return "fee";
  return "other";
}

/** What Vishwaship knows about the shipment a line points at. */
export type ShipFacts = {
  shipmentId: string;
  /** Booking charge incl. GST the partner should take once (0 when the receiver pays the courier: FoD). */
  forwardPaise: number;
  cancelled: boolean;
  rto: boolean;
  /** Courier's weight extra incl. GST Vishwaship has on record (0 = none recorded). */
  weightPaise: number;
};

export type Judged = { verdict: Verdict; expectedPaise: number | null; diffPaise: number; note: string };

/**
 * Judge one line. `earlier` = amounts (signed) of earlier lines of the same kind for the same AWB in this wallet.
 * Tolerance: paise a line may differ from the expectation (rounding).
 */
export function judgeLine(row: Pick<StatementRow, "amountPaise" | "description" | "awb">, kind: ChargeKind, ship: ShipFacts | null, earlier: number[], tolerance = 100): Judged {
  const amt = row.amountPaise;
  if (kind === "recharge") return { verdict: "recharge", expectedPaise: null, diffPaise: 0, note: "Money put into the wallet" };
  if (kind === "refund") {
    if (!ship && row.awb) return { verdict: "refund", expectedPaise: null, diffPaise: 0, note: "Credit for an AWB not booked through this wallet" };
    return { verdict: "refund", expectedPaise: null, diffPaise: 0, note: ship?.cancelled ? "Refund for a cancelled shipment" : "Credit / refund" };
  }
  // debits from here on
  if (!row.awb) return { verdict: "unknown", expectedPaise: null, diffPaise: amt, note: kind === "fee" ? "Fee with no shipment — ask the partner what it is" : "Money taken with no AWB — ask the partner what it is" };
  if (!ship) return { verdict: "not_ours", expectedPaise: null, diffPaise: amt, note: "This AWB is not a shipment Vishwaship booked through this wallet" };
  const net = earlier.reduce((t, x) => t + x, 0); // earlier debits (−) and refunds (+) of the same kind
  if (kind === "forward" || kind === "other" || kind === "fee" || kind === "cod") {
    const exp = -ship.forwardPaise;
    if (ship.forwardPaise === 0) return { verdict: "unknown", expectedPaise: 0, diffPaise: amt, note: "Receiver pays this courier (FoD): no wallet charge expected" };
    if (net <= exp + tolerance && earlier.some((x) => x < 0)) return { verdict: "duplicate", expectedPaise: 0, diffPaise: amt, note: "This shipment was already charged" };
    const diff = amt - exp; // negative = took more
    if (diff < -tolerance) return { verdict: "over", expectedPaise: exp, diffPaise: diff, note: `Took ₹${(-diff / 100).toFixed(2)} more than the booking cost` };
    if (diff > tolerance) return { verdict: "under", expectedPaise: exp, diffPaise: diff, note: "Took less than the booking cost" };
    return { verdict: "ok", expectedPaise: exp, diffPaise: 0, note: ship.cancelled ? "Booking charge (shipment later cancelled — refund expected)" : "Booking charge" };
  }
  if (kind === "weight") {
    if (ship.weightPaise <= 0) return { verdict: "unknown", expectedPaise: 0, diffPaise: amt, note: "Weight charge Vishwaship has no record of — no weight discrepancy was reported for this AWB" };
    const exp = -ship.weightPaise;
    const diff = amt + net - exp;
    if (diff < -tolerance) return { verdict: "over", expectedPaise: exp, diffPaise: diff, note: `Weight charge ₹${(-diff / 100).toFixed(2)} above the discrepancy on record` };
    return { verdict: "ok", expectedPaise: exp, diffPaise: 0, note: "Weight discrepancy on record" };
  }
  // rto
  if (!ship.rto) return { verdict: "unknown", expectedPaise: 0, diffPaise: amt, note: "RTO charge, but this shipment is not marked RTO" };
  if (earlier.some((x) => x < 0) && net < -tolerance) return { verdict: "duplicate", expectedPaise: 0, diffPaise: amt, note: "RTO already charged for this shipment" };
  return { verdict: "ok", expectedPaise: amt, diffPaise: 0, note: "RTO charge (shipment returned)" };
}
