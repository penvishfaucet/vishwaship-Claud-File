import "server-only";
import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { sha256 } from "@/server/security/crypto";
import { parseCsv, parseXlsx } from "@/server/orders/bulk";
import { carrierKey } from "@/lib/carrier-key";
import { carrierFromName, mapShipmozoStatus } from "@/server/providers/shipmozo";
import { firstString } from "@/server/providers/delhivery-common";

/**
 * Delivery history from the courier partners' own records (owner 2026-12-04): our accounts' past shipments on the
 * Shipmozo / Shiprocket / Velocity panels — including ones booked straight in the panel, not through Vishwaship — feed
 * the risk ratio at booking (courier delivery / pickup / RTO % per PIN, buyer COD risk).
 *
 * The partners share only our own accounts' shipments, never other sellers'. Two ways in:
 *  - Shiprocket: GET /orders (documented order list) every 24 h for each Shiprocket account with a saved API user.
 *  - Any partner: Admin uploads the panel's shipments / orders export (CSV or Excel); columns found by their headers.
 * Kept per row: AWB, delivery PIN, courier, outcome, COD or not, booking date, and the buyer mobile only as a hash.
 * A row is skipped (and counted as such) when the AWB, delivery PIN or status cannot be read — nothing is guessed.
 */
export type Outcome = "delivered" | "rto" | "lost" | "cancelled" | "open";
export type HistoryRow = { provider: string; awb: string; pincode: string; mobileHash: string | null; cod: boolean; carrierKey: string; carrierName: string; outcome: Outcome; picked: boolean; bookedAt: Date | null; source: "api" | "file" };

export const PARTNERS = { shipmozo: "Shipmozo", shiprocket: "Shiprocket", velocity: "Velocity", shypfy: "Shypfy", other: "Other courier partner" } as const;
export type Partner = keyof typeof PARTNERS;

/** Buyer mobile → hash of its last 10 digits (the same number in any format gives the same hash). */
export const mobileHash = (mobile: string | null | undefined) => {
  const m = String(mobile ?? "").replace(/\D/g, "").slice(-10);
  return /^[6-9]\d{9}$/.test(m) ? sha256(`buyer:${m}`) : null;
};

/** Courier status text → outcome, and whether the courier had collected the parcel. */
export function outcomeOf(status: string): { outcome: Outcome; picked: boolean } | null {
  const raw = String(status ?? "").trim();
  if (!raw) return null;
  const s = mapShipmozoStatus(raw);
  const low = raw.toLowerCase().replace(/[_-]+/g, " ");
  if (s === "delivered" && !/\b(rto|return)/.test(low)) return { outcome: "delivered", picked: true };
  if (s === "rto_initiated" || s === "rto_in_transit" || s === "rto_delivered" || /\brto\b|return(ed)? to origin/.test(low)) return { outcome: "rto", picked: true };
  if (s === "lost") return { outcome: "lost", picked: true };
  if (s === "cancelled") return { outcome: "cancelled", picked: false };
  if (s === "booked" || s === "pickup_pending" || /\b(new|pickup (scheduled|generated|pending|error|exception|queued)|manifest|ready to ship|awb assigned|label generated|not picked)\b/.test(low)) return { outcome: "open", picked: false };
  return { outcome: "open", picked: true }; // in transit, out for delivery, NDR …
}

const isCod = (v: string) => /\bcod\b|cash ?on ?delivery|^collect/i.test(String(v ?? "").trim());
const parseDate = (v: string | null | undefined): Date | null => {
  const t = String(v ?? "").trim();
  if (!t) return null;
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(t); // 28-11-2026 / 28/11/2026 (Indian order)
  const d = dmy ? new Date(Date.UTC(+dmy[3], +dmy[2] - 1, +dmy[1])) : new Date(t.replace(/,/g, ""));
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2015 || d.getTime() > Date.now() + 86400_000 ? null : d;
};

/** One shipment → a history row, or why it was skipped. */
export function toRow(provider: string, f: { awb?: string | null; pincode?: string | null; mobile?: string | null; payment?: string | null; status?: string | null; courier?: string | null; date?: string | null }, source: "api" | "file"): HistoryRow | { skip: string } {
  const awb = String(f.awb ?? "").trim().replace(/^'/, "");
  if (!/^[A-Za-z0-9-]{6,40}$/.test(awb)) return { skip: "no AWB" };
  const pincode = String(f.pincode ?? "").replace(/\D/g, "");
  if (!/^[1-9]\d{5}$/.test(pincode)) return { skip: "no delivery PIN" };
  const o = outcomeOf(f.status ?? "");
  if (!o) return { skip: "no status" };
  const courier = String(f.courier ?? "").trim();
  const c = courier ? carrierFromName(courier) : { code: "unknown", name: "Courier" };
  return { provider, awb: awb.toUpperCase(), pincode, mobileHash: mobileHash(f.mobile), cod: isCod(f.payment ?? ""), carrierKey: carrierKey(c.code), carrierName: c.name, outcome: o.outcome, picked: o.picked, bookedAt: parseDate(f.date), source };
}

/** Save rows; an AWB seen again gets its latest outcome. */
export async function saveRows(rows: HistoryRow[]) {
  if (!rows.length) return 0;
  const db = await getDb();
  const P = schema.partnerShipments;
  const seen = new Map<string, HistoryRow>();
  for (const r of rows) seen.set(`${r.provider}|${r.awb}`, r);
  const list = [...seen.values()];
  for (let i = 0; i < list.length; i += 500) {
    await db.insert(P).values(list.slice(i, i + 500).map((r) => ({ id: newId("psh"), ...r }))).onConflictDoUpdate({
      target: [P.provider, P.awb],
      set: { pincode: sql`excluded.pincode`, mobileHash: sql`coalesce(excluded.mobile_hash, ${P.mobileHash})`, cod: sql`excluded.cod`, carrierKey: sql`excluded.carrier_key`, carrierName: sql`excluded.carrier_name`,
        outcome: sql`excluded.outcome`, picked: sql`excluded.picked`, bookedAt: sql`coalesce(excluded.booked_at, ${P.bookedAt})`, importedAt: sql`now()` },
    });
  }
  return list.length;
}

// ── panel export (CSV / Excel) ───────────────────────────────────────────────────────────────────────────────
const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const BUYER = /\b(customer|consignee|shipping|delivery|drop|receiver|buyer|destination|ship to|billing)\b/;
type Cols = Partial<Record<"awb" | "pincode" | "mobile" | "payment" | "status" | "courier" | "date", number>>;

/** Which column holds what, from the header row. A plain "Pincode" / "Phone" counts only when it is the only one. */
export function findColumns(header: string[]): Cols {
  const h = header.map(norm);
  const pick = (test: (x: string) => boolean) => { const i = h.findIndex(test); return i >= 0 ? i : undefined; };
  const only = (re: RegExp, not: RegExp) => { const all = h.map((x, i) => [x, i] as const).filter(([x]) => re.test(x) && !not.test(x)); return all.length === 1 ? all[0][1] : undefined; };
  const PIN = /\b(pin ?code|pin|zip|zip ?code|postal ?code|postcode)\b/, PHONE = /\b(phone|mobile|contact)( ?(no|number))?\b/;
  return {
    awb: pick((x) => /^(awb|awb (no|number|code)|awb no\.?|tracking (id|no|number)|waybill( no| number)?|airway ?bill( no| number)?)$/.test(x)),
    pincode: pick((x) => PIN.test(x) && BUYER.test(x) && !/pickup|origin|warehouse|seller|return|rto/.test(x)) ?? only(PIN, /pickup|origin|warehouse|seller|return|rto/),
    mobile: pick((x) => PHONE.test(x) && BUYER.test(x) && !/pickup|warehouse|seller/.test(x)) ?? only(PHONE, /pickup|warehouse|seller|alternate|alt/),
    payment: pick((x) => /^(payment( mode| method| type)?|cod|cod prepaid|order type|mode of payment)$/.test(x)),
    status: pick((x) => /^((current|shipment|order|delivery|latest) )?status$/.test(x)),
    courier: pick((x) => /^(courier|courier (name|partner|company)|carrier|carrier name|shipping partner|logistics partner)$/.test(x)),
    date: pick((x) => /^(order|created|booking|booked|shipped|pickup|awb assigned)( on)? date|^(created at|order date time|date)$/.test(x)),
  };
}

export type FileResult = { provider: Partner; rows: number; usable: number; saved: number; skipped: Record<string, number>; columns: Record<string, string | null>; sample: Array<{ awb: string; pincode: string; courier: string; outcome: Outcome; cod: boolean }>; error?: string };

/** Read a panel export. commit: false = check only (nothing saved). */
export async function importHistoryFile(provider: Partner, file: Buffer, commit: boolean): Promise<FileResult> {
  const table = file[0] === 0x50 && file[1] === 0x4b ? await parseXlsx(file) : parseCsv(file.toString("utf8"));
  const empty: FileResult = { provider, rows: 0, usable: 0, saved: 0, skipped: {}, columns: {}, sample: [] };
  const hi = table.findIndex((r) => { const c = findColumns(r); return c.awb !== undefined && c.status !== undefined; }); // header may sit below a title row
  if (hi < 0) return { ...empty, error: "No AWB and Status columns found. Download the shipments / orders report from the courier partner's panel and upload it as is." };
  const header = table[hi], cols = findColumns(header);
  const columns = Object.fromEntries((["awb", "pincode", "mobile", "payment", "status", "courier", "date"] as const).map((k) => [k, cols[k] !== undefined ? header[cols[k]!] : null]));
  if (cols.pincode === undefined) return { ...empty, columns, error: "No delivery PIN code column found (e.g. \"Customer Pincode\" / \"Shipping Pincode\")." };
  const get = (r: string[], k: keyof Cols) => (cols[k] !== undefined ? r[cols[k]!] ?? "" : "");
  const out: HistoryRow[] = [];
  const skipped: Record<string, number> = {};
  const body = table.slice(hi + 1).filter((r) => r.some((c) => String(c ?? "").trim()));
  for (const r of body) {
    const x = toRow(provider, { awb: get(r, "awb"), pincode: get(r, "pincode"), mobile: get(r, "mobile"), payment: get(r, "payment"), status: get(r, "status"), courier: get(r, "courier"), date: get(r, "date") }, "file");
    if ("skip" in x) skipped[x.skip] = (skipped[x.skip] ?? 0) + 1; else out.push(x);
  }
  const saved = commit ? await saveRows(out) : 0;
  return { provider, rows: body.length, usable: out.length, saved, skipped, columns, sample: out.slice(0, 5).map((r) => ({ awb: r.awb, pincode: r.pincode, courier: r.carrierName, outcome: r.outcome, cod: r.cod })) };
}

// ── Shiprocket order list (API) ──────────────────────────────────────────────────────────────────────────────
/** One order from GET /orders → history rows (one per shipment with an AWB). */
export function rowsFromShiprocketOrder(o: Record<string, unknown>): Array<HistoryRow | { skip: string }> {
  const sh = Array.isArray(o.shipments) ? (o.shipments as Array<Record<string, unknown>>) : o.shipments && typeof o.shipments === "object" ? [o.shipments as Record<string, unknown>] : [];
  const base = { pincode: firstString(o, ["customer_pincode"]), mobile: firstString(o, ["customer_phone"]), payment: firstString(o, ["payment_method"]), status: firstString(o, ["status"]), date: firstString(o, ["created_at"]) };
  if (!sh.length) return [{ skip: "no AWB" }];
  return sh.map((s) => toRow("shiprocket", { ...base, awb: firstString(s, ["awb", "awb_code"]), courier: firstString(s, ["courier", "courier_name", "sr_courier_name"]), status: firstString(s, ["status"]) && !/^\d+$/.test(firstString(s, ["status"])!) ? firstString(s, ["status"]) : base.status }, "api"));
}

const STATE_KEY = "partner_history";
export type SyncState = { at: string; ok: boolean; message: string; saved?: number; skipped?: number };

async function saveState(v: SyncState) {
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: STATE_KEY, value: v }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: v, updatedAt: new Date() } });
}

/** Pull every Shiprocket account's orders (newest first, up to maxPages × 100). */
export async function syncShiprocketHistory(opts: { maxPages?: number } = {}): Promise<SyncState> {
  const db = await getDb();
  const { providerContext } = await import("@/server/providers/registry");
  const { shiprocketOrdersPage } = await import("@/server/providers/shiprocket");
  const accounts = (await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "shiprocket"), ne(schema.providerAccounts.status, "archived")))).filter((a) => !!a.secretsEnc);
  if (!accounts.length) { const s = { at: new Date().toISOString(), ok: true, message: "No Shiprocket account with a saved API user" }; await saveState(s); return s; }
  let saved = 0, skipped = 0;
  const errors: string[] = [];
  for (const acct of accounts) {
    const ctx = await providerContext(acct);
    for (let page = 1; page <= (opts.maxPages ?? 30); page++) {
      const r = await shiprocketOrdersPage(ctx, page);
      if (!r.ok) { errors.push(r.error.message); break; }
      const rows = r.value.rows.flatMap(rowsFromShiprocketOrder);
      const good = rows.filter((x): x is HistoryRow => !("skip" in x));
      skipped += rows.length - good.length;
      saved += await saveRows(good);
      if (r.value.lastPage) break;
    }
  }
  const s: SyncState = { at: new Date().toISOString(), ok: !errors.length, message: errors.length ? errors[0].slice(0, 200) : `${saved} shipments read`, saved, skipped };
  await saveState(s);
  return s;
}

/** Admin: rows kept per courier partner, and the last Shiprocket pull. */
export async function historyStatus() {
  const db = await getDb();
  const P = schema.partnerShipments;
  const counts = await db.select({ provider: P.provider, n: sql<number>`count(*)::int`, delivered: sql<number>`count(*) filter (where ${P.outcome} = 'delivered')::int`, rto: sql<number>`count(*) filter (where ${P.outcome} = 'rto')::int` }).from(P).groupBy(P.provider);
  const [st] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, STATE_KEY));
  return { counts, last: (st?.value ?? null) as SyncState | null };
}
