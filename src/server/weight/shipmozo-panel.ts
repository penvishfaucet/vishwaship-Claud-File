import { SHIPMOZO_NAME, type ShipmozoAccount } from "@/lib/shipmozo-accounts";
import "server-only";
import { eq, inArray } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { decryptJson, encryptJson } from "@/server/security/crypto";
import { importWeightReport } from "./service";

/**
 * Shipmozo weight discrepancies, fetched from the Shipmozo panel (owner 2026-12-02).
 *
 * Shipmozo sends no discrepancy mail and its documented API (shipping-api.com: tracking, order detail) carries no
 * courier weight. The panel (panel.shipmozo.com → Tools → Weight Discrepancy) loads them from
 * webparex.in/public/api/customer/weight/discrepancy, which needs a panel login. The owner saves the Shipmozo panel
 * login once in Admin → Weight Disputes (encrypted); every 6 hours the server logs in, reads the last 30 days and
 * raises each discrepancy through the same path as the panel's CSV export (importWeightReport): matched by AWB,
 * GST basis read from the booked cost, settled rows skipped, client deadline before Shipmozo's window closes.
 * This API is not documented by Shipmozo and may change; every run's outcome is shown in Admin.
 */
const BASE = "https://webparex.in/public/api/customer";
/** Each Shipmozo account has its own panel login. */
const KEYS: Record<ShipmozoAccount, string> = { shipmozo: "shipmozo_panel_login", shipmozo_plus: "shipmozo_plus_panel_login" };
export type PanelLogin = { email: string; password: string };
export type SyncResult = { at: string; ok: boolean; message: string; rows?: number; created?: number; fields?: string[] };

async function settingRow(acct: ShipmozoAccount) {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEYS[acct]));
  return (r?.value ?? {}) as { enc?: string; email?: string; last?: SyncResult };
}
async function saveSetting(acct: ShipmozoAccount, v: Record<string, unknown>) {
  const db = await getDb();
  const value = { ...(await settingRow(acct)), ...v };
  await db.insert(schema.pricingSettings).values({ key: KEYS[acct], value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
}

/** What Admin sees: the saved email (never the password) and the last run. */
export async function panelStatus(acct: ShipmozoAccount = "shipmozo") {
  const r = await settingRow(acct);
  return { email: r.email ?? null, configured: !!r.enc, last: r.last ?? null };
}

export async function savePanelLogin(email: string, password: string, actorUserId: string, acct: ShipmozoAccount = "shipmozo") {
  const e = email.trim();
  if (!/^\S+@\S+\.\S+$/.test(e) && !/^\d{10}$/.test(e)) return { ok: false, message: "Enter the Shipmozo login email (or 10-digit mobile)" };
  if (password.length < 4) return { ok: false, message: "Enter the Shipmozo password" };
  await saveSetting(acct, { enc: encryptJson({ email: e, password } satisfies PanelLogin), email: e });
  await audit({ actorUserId, actorKind: "staff", action: "weight.shipmozo_panel_login_saved", targetType: "setting", targetId: KEYS[acct], details: { email: e } });
  return { ok: true, message: "Saved" };
}

export async function clearPanelLogin(actorUserId: string, acct: ShipmozoAccount = "shipmozo") {
  await saveSetting(acct, { enc: null, email: null });
  await audit({ actorUserId, actorKind: "staff", action: "weight.shipmozo_panel_login_cleared", targetType: "setting", targetId: KEYS[acct] });
}

/** First value in a nested reply whose key matches (depth-first). */
export function deepPick(o: unknown, re: RegExp, depth = 0): unknown {
  if (!o || typeof o !== "object" || depth > 6) return undefined;
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (re.test(k) && v != null && v !== "" && typeof v !== "object") return v;
  for (const v of Object.values(o as Record<string, unknown>)) { const x = deepPick(v, re, depth + 1); if (x !== undefined) return x; }
  return undefined;
}
/** The list of rows in a reply: the first array of objects found. */
export function rowsOf(o: unknown, depth = 0): Array<Record<string, unknown>> {
  if (Array.isArray(o)) return o.length && typeof o[0] === "object" && !Array.isArray(o[0]) ? (o as Array<Record<string, unknown>>) : o.flatMap((x) => rowsOf(x, depth + 1));
  if (!o || typeof o !== "object" || depth > 5) return [];
  for (const v of Object.values(o as Record<string, unknown>)) { const r = rowsOf(v, depth + 1); if (r.length) return r; }
  return [];
}
const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/[₹,\s]|rs\.?|inr|kgs?/gi, "")); return Number.isFinite(n) ? n : NaN; };
const kg = (v: unknown) => { const s = String(v ?? ""); const n = num(s.replace(/g(m|ms|rams?)?$/i, "")); if (!(n > 0)) return NaN; return /\d\s*g(m|ms|rams?)?\b/i.test(s) && !/kg/i.test(s) ? n / 1000 : n >= 1000 ? n / 1000 : n; };
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/**
 * One panel row → the aggregator-export columns importWeightReport understands. Shipmozo's fields (seen 2026-12-02):
 * awb_number, applied_weight, excess_weight, courier_parcel_weight, entered_weight_charge, courier_weight_charge,
 * excess_charge, weight_dispute_status, disputed_date / updated_on. Courier (charged) weight = applied + excess (the
 * panel's "Charged Wt"). Weights may come in kg or grams: `bookedGrams` (Vishwaship's booked chargeable weight for the
 * AWB) decides the unit; without it a value of 1000 or more is grams. Other names are still read loosely as a fallback.
 */
export function panelRowToCsv(r: Record<string, unknown>, bookedGrams?: number) {
  const awb = deepPick(r, /^(awb|awb_?n(o|umber)|awb_code|tracking_?(id|number)|waybill)$/i);
  const applied = num(deepPick(r, /^applied_?(wt|weight)$/i));
  const excess = num(deepPick(r, /^excess_?(wt|weight)$/i));
  const courierW = num(deepPick(r, /^(courier_?parcel_?weight|charged_?(wt|weight)|new_?(wt|weight)|courier_?(wt|weight)|revised_?(wt|weight)|final_?(wt|weight))$/i));
  const raw = applied > 0 && excess > 0 ? applied + excess : courierW > 0 ? courierW : NaN;
  // unit: the reading (grams or kg) whose applied weight is nearest the weight booked with Vishwaship
  const ref = applied > 0 ? applied : raw;
  const asKg = (factor: number) => raw * factor;
  let kgv = NaN;
  if (raw > 0) {
    if (bookedGrams && bookedGrams > 0) kgv = Math.abs(ref * 1000 - bookedGrams) <= Math.abs(ref - bookedGrams) ? asKg(1) : asKg(1 / 1000);
    else kgv = kg(raw);
  }
  const oldC = deepPick(r, /^(entered_?weight_?charges?|wt_?charge|weight_?charges?|old_?charges?|applied_?charges?|initial_?charges?)$/i);
  const newC = deepPick(r, /^(courier_?weight_?charges?|new_?charges?|revised_?charges?|final_?charges?)$/i);
  const status = deepPick(r, /^(weight_?dispute_?status|dispute_?status|discrepancy_?status|status_?text|dispute_?status_?text)$/i);
  const date = deepPick(r, /^(disputed_?date|dispute_?date|discrepancy_?date|updated_?on|created_?at|raised_?(at|on|date)|date)$/i);
  const d = date ? new Date(String(date)) : null;
  return { awb: awb != null ? String(awb).trim() : "", kg: Math.round(kgv * 1000) / 1000, oldC: num(oldC), newC: num(newC), status: status != null ? String(status) : "", date: d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : "" };
}

async function login(l: PanelLogin, f: typeof fetch) {
  // the panel login takes the email / mobile as "username" (Shipmozo: "The username field is required")
  // and asks where the login comes from ("The requested from field is required")
  const fields = { username: l.email, email: l.email, password: l.password, from: "WEB", requested_from: "WEB" };
  const bodies: Array<[string, Record<string, string>]> = [["json", fields], ["form", fields]];
  let last = "";
  for (const [kind, b] of bodies) {
    const r = await f(`${BASE}/login`, kind === "json"
      ? { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(b) }
      : { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(b).toString() });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    const token = deepPick(j, /^(auth_?key|access_?token|token|api_?token)$/i);
    if (token) return { token: String(token) };
    last = String(j.message ?? `HTTP ${r.status}`);
  }
  return { error: `Shipmozo login failed: ${last}` };
}

async function fetchPage(token: string, from: string, to: string, page: number, f: typeof fetch) {
  const q = new URLSearchParams({ page: String(page), date: `${from} to ${to}`, from: "WEB", requested_from: "WEB", auth_key: token });
  const r = await f(`${BASE}/weight/discrepancy?${q}`, { headers: { accept: "application/json", authorization: `Bearer ${token}`, auth_key: token } });
  return (await r.json().catch(() => ({}))) as Record<string, unknown>;
}

/**
 * Log in, read the last `days` of discrepancies (all pages), raise the new ones. `commit: false` = only read and
 * report (Admin → Test). Safe to repeat: a shipment's discrepancy is raised once.
 */
export async function syncShipmozoPanel(opts: { commit: boolean; account?: ShipmozoAccount; days?: number; now?: Date; fetchImpl?: typeof fetch } = { commit: true }): Promise<SyncResult> {
  const f = opts.fetchImpl ?? fetch, acct = opts.account ?? "shipmozo";
  const s = await settingRow(acct);
  const at = new Date().toISOString();
  if (!s.enc) return { at, ok: false, message: "Shipmozo panel login not saved" };
  let res: SyncResult;
  try {
    const l = decryptJson<PanelLogin>(s.enc);
    const lg = await login(l, f);
    if ("error" in lg) res = { at, ok: false, message: lg.error ?? "Shipmozo login failed" };
    else {
      const now = opts.now ?? new Date();
      const day = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
      const from = day(new Date(now.getTime() - (opts.days ?? 30) * 86400_000)), to = day(new Date(now.getTime() + 86400_000));
      const rows: Array<Record<string, unknown>> = [];
      let msg = "";
      for (let page = 1; page <= 20; page++) {
        const j = await fetchPage(lg.token, from, to, page, f);
        const got = rowsOf(j.data ?? j);
        if (!got.length) { if (page === 1) msg = String(j.message ?? ""); break; }
        rows.push(...got);
        if (got.length < 10) break;
      }
      // booked chargeable weight per AWB decides whether Shipmozo's weights are kg or grams
      const awbs = [...new Set(rows.map((r) => String(deepPick(r, /^(awb|awb_?n(o|umber)|awb_code|tracking_?(id|number)|waybill)$/i) ?? "").trim()).filter(Boolean))];
      const db = await getDb();
      const booked = new Map((awbs.length ? await db.select({ awb: schema.shipments.awb, g: schema.shipments.chargeableWeightGrams }).from(schema.shipments).where(inArray(schema.shipments.awb, awbs)) : []).map((x) => [String(x.awb), x.g]));
      const parsed = rows.map((r) => panelRowToCsv(r, booked.get(String(deepPick(r, /^(awb|awb_?n(o|umber)|awb_code|tracking_?(id|number)|waybill)$/i) ?? "").trim()))).filter((x) => x.awb && x.kg > 0);
      const fields = rows[0] ? Object.keys(rows[0]).slice(0, 40) : [];
      if (!rows.length) res = { at, ok: /^(success|ok)?$/i.test(msg) || msg === "", message: msg ? `No discrepancies returned (${msg})` : "No discrepancies in the last 30 days", rows: 0, created: 0 };
      else if (!parsed.length) res = { at, ok: false, message: `Read ${rows.length} row(s) but could not find the AWB / courier weight fields — fields: ${fields.join(", ")}`, rows: rows.length, created: 0, fields };
      else {
        const csv = ["awb_number,courier_weight (kg),entered_weight_charges,courier_weight_charges,dispute_status,updated_date",
          ...parsed.map((x) => [x.awb, x.kg, x.oldC > 0 ? x.oldC : "", x.newC > 0 ? x.newC : "", x.status, x.date].map(csvCell).join(","))].join("\n");
        const r = await importWeightReport(csv, { commit: opts.commit, actorUserId: null });
        const okRows = r.rows.filter((x) => x.status === "ok").length;
        res = { at, ok: !r.error, message: r.error ?? `${parsed.length} discrepanc${parsed.length === 1 ? "y" : "ies"} on Shipmozo · ${opts.commit ? `${r.created} new raised` : `${okRows} would be raised`}${r.revised ? ` · ${r.revised} revised by Shipmozo again (difference ${opts.commit ? "debited" : "would be debited"})` : ""}${r.pending ? ` · ${r.pending} revised again — waiting for approval in the list below` : ""} · ${r.rows.filter((x) => x.status === "exists").length} already here · ${r.rows.filter((x) => x.status === "not_found").length} not Vishwaship shipments`, rows: rows.length, created: r.created, fields };
      }
    }
  } catch (e) { res = { at, ok: false, message: (e as Error).message.slice(0, 300) }; }
  await saveSetting(acct, { last: res });
  return res;
}

/** A logged-in Shipmozo panel session for other readers (COD remittance). Never returns the password. */
export async function panelSession(f: typeof fetch = fetch, acct: ShipmozoAccount = "shipmozo"): Promise<{ token: string } | { error: string; missing?: boolean }> {
  const s = await settingRow(acct);
  if (!s.enc) return { missing: true, error: `${SHIPMOZO_NAME[acct]} panel login not saved (Admin → Weight Disputes → ${SHIPMOZO_NAME[acct]})` };
  try {
    const lg = await login(decryptJson<PanelLogin>(s.enc), f);
    return "error" in lg ? { error: lg.error ?? "Shipmozo login failed" } : { token: lg.token };
  } catch (e) { return { error: (e as Error).message.slice(0, 200) }; }
}
export const PANEL_BASE = BASE;
