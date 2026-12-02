import "server-only";
import { eq, inArray, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { safeFetch } from "@/server/security/safe-fetch";
import { PANEL_BASE, deepPick, panelSession, rowsOf } from "@/server/weight/shipmozo-panel";
import { parseCsv, parseXlsx } from "@/server/orders/bulk";
import { codRowsFromGrid, importCodReceipts, parseDay, rupeesToPaise, type CodRow } from "./receipts";

/**
 * Shipmozo COD the courier has paid to Vishwaship — read automatically from the Shipmozo panel (owner 2026-12-02:
 * "everything automatic, no step may be skipped"). Shipmozo has no COD API; its panel works like this (seen 2026-12-02):
 *   1. GET  customer/cod-remittance?page&date=FROM to TO   → one row per remittance (ref id, COD, paid, bank txn id)
 *   2. GET  customer/cod-remittance/export?type=COD_REMITTANCE_ORDER&reference_id=REF → queues an "orders" report
 *   3. GET  customer/report/export?page&date=…               → the Reports Download list; a COMPLETED row has the file
 * Each run (every 2 hours, job cod.shipmozo_sync): log in with the panel login saved in Admin, ask for the orders report
 * of every remittance not read yet, then read every completed COD report file not read yet → importCodReceipts (the same
 * path as an uploaded file: matched by AWB, amount compared with the order's COD, mismatches held for staff). Safe to
 * repeat: a report file is read once and an AWB is recorded once. Remittance-level UTR and date fill the rows when the
 * file has none. Each run's result and a reconciliation (Shipmozo paid vs matched to AWBs) is kept for Admin.
 * These panel endpoints are not documented by Shipmozo and may change: a run that cannot read them says so in Admin
 * and raises a staff alert, and the file upload in Admin keeps working as the fallback.
 */

const KEY = "shipmozo_cod_sync";
const DAYS = 60;
type Remit = { ref: string; paidPaise: number; codPaise: number; utr: string | null; paidOn: Date | null; status: string; orders: number | null };
type State = { requested?: Record<string, string>; readReports?: string[]; last?: SyncOut; remits?: Remit[] };
export type SyncOut = {
  at: string; ok: boolean; message: string; remittances?: number; requested?: number; reportsRead?: number; rows?: number; matched?: number; flagged?: number;
  shipmozoPaidPaise?: number; matchedPaise?: number; fields?: { remittance?: string[]; report?: string[] };
  /** What the panel answered (keys, row counts, statuses) — no amounts of other people, no tokens — to fix the reader if Shipmozo changes. */
  seen?: { remReply?: string[]; remMessage?: string; remRows?: number; statuses?: string[]; repReply?: string[]; repRows?: number; reportTypes?: string[] };
};

async function state(): Promise<State> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  return (r?.value ?? {}) as State;
}
async function saveState(v: State) {
  const db = await getDb();
  const value = { ...(await state()), ...v };
  await db.insert(schema.pricingSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
}
export async function shipmozoCodStatus() { const s = await state(); return { last: s.last ?? null, remits: (s.remits ?? []).slice(0, 30) }; }

const ist = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const str = (v: unknown) => (v == null ? "" : String(v).trim());

async function get(path: string, token: string, q: Record<string, string>, f: typeof fetch) {
  const qs = new URLSearchParams({ ...q, from: "WEB", requested_from: "WEB", auth_key: token });
  const r = await f(`${PANEL_BASE}/${path}?${qs}`, { headers: { accept: "application/json", authorization: `Bearer ${token}`, auth_key: token } });
  return (await r.json().catch(() => ({}))) as Record<string, unknown>;
}

/** One remittance row of the panel list (field names read loosely; the panel shows Ref ID, Generated COD, Amount Paid, Bank Transaction ID, Status). */
export function remitFromRow(r: Record<string, unknown>): Remit | null {
  const ref = str(deepPick(r, /^(reference_?id|ref_?id|remittance_?id|remittance_?no|ref_?no)$/i) ?? deepPick(r, /^id$/i));
  if (!ref) return null;
  const paid = rupeesToPaise(str(deepPick(r, /^(paid_?cod|amount_?paid|paid_?amount|remitted_?amount|net_?amount_?paid)$/i)));
  const cod = rupeesToPaise(str(deepPick(r, /^(generated_?cod|cod_?amount|total_?cod|gross_?amount)$/i)));
  const utr = str(deepPick(r, /^(bank_?transaction_?(id|ref(erence)?)|utr|utr_?no|bank_?ref(erence)?(_?no)?|transaction_?id)$/i)) || null;
  const date = str(deepPick(r, /^(paid_?(on|date|at)|remittance_?date|payment_?date|remitted_?(on|at)|updated_?(on|at))$/i) ?? deepPick(r, /^(generated_?(on|date|at)|created_?(on|at)|date)$/i));
  const status = str(deepPick(r, /^(payment_?status|status|remittance_?status|status_?text)$/i)).toLowerCase();
  const orders = Number(str(deepPick(r, /^(orders?|orders?_?count|total_?orders|no_?of_?orders)$/i)));
  return { ref, paidPaise: Number.isFinite(paid) ? paid : 0, codPaise: Number.isFinite(cod) ? cod : 0, utr, paidOn: date ? parseDay(date) : null, status, orders: Number.isFinite(orders) && orders > 0 ? orders : null };
}
/** A remittance Shipmozo has transferred: status says paid / completed, or an amount paid with a bank transaction id. */
export const isPaidRemit = (r: Remit) => /paid|complete|success|settled|remitted/.test(r.status) || (r.paidPaise > 0 && !!r.utr);

/** One Reports Download row: its id, whether it is a COD remittance report, whether it is ready, and the file link. */
export function reportFromRow(r: Record<string, unknown>) {
  const id = str(deepPick(r, /^(id|report_?id|export_?id)$/i));
  const text = JSON.stringify(r).toLowerCase();
  const isCod = /cod[_\s-]?remittance/.test(text);
  const done = /complete|success|ready|done/.test(str(deepPick(r, /^(status|report_?status)$/i)).toLowerCase());
  const urls = (JSON.stringify(r).match(/https?:\\?\/\\?\/[^"\s]+/g) ?? []).map((u) => u.replace(/\\\//g, "/"));
  const file = urls.find((u) => /\.(xlsx|xls|csv)(\?|$)/i.test(u)) ?? urls.find((u) => !/\.(png|jpe?g|svg|gif)(\?|$)/i.test(u)) ?? null;
  const created = str(deepPick(r, /^(created_?(at|on)|generated_?(at|on)|report_?generated_?on|date)$/i));
  const fileName = str(deepPick(r, /^(file_?name)$/i)) || null;
  const type = str(deepPick(r, /^(type|report_?type)$/i)) || null;
  return { id: id || file || fileName || "", isCod, done, file, fileName, type, created };
}

async function readFile(url: string): Promise<string[][]> {
  const r = await safeFetch(url, { timeoutMs: 30_000 });
  if (!r.ok) throw new Error(`report file HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error("report file larger than 15 MB");
  return buf[0] === 0x50 && buf[1] === 0x4b ? parseXlsx(buf) : parseCsv(buf.toString("utf8").replace(/^﻿/, ""));
}

/**
 * One sync run. `commit: false` (Admin → Test) reads and reports without asking Shipmozo for reports or recording COD.
 * `fetchImpl` / `fileReader` are for tests.
 */
export async function syncShipmozoCod(opts: { commit?: boolean; now?: Date; fetchImpl?: typeof fetch; fileReader?: (url: string) => Promise<string[][]> } = {}): Promise<SyncOut> {
  const commit = opts.commit ?? true;
  const f = opts.fetchImpl ?? fetch;
  const now = opts.now ?? new Date();
  const at = now.toISOString();
  const st = await state();
  let out: SyncOut;
  try {
    const s = await panelSession(f);
    if ("error" in s) out = { at, ok: false, message: s.error };
    else {
      const date = `${ist(new Date(now.getTime() - DAYS * 86400_000))} to ${ist(new Date(now.getTime() + 86400_000))}`;
      // 1 · remittances
      const remRows: Array<Record<string, unknown>> = [];
      let remFirst: Record<string, unknown> = {};
      for (let page = 1; page <= 30; page++) {
        const j = await get("cod-remittance", s.token, { page: String(page), date }, f);
        if (page === 1) remFirst = j;
        const got = rowsOf(j.data ?? j);
        remRows.push(...got);
        if (got.length < 10) break;
      }
      const remits = remRows.map(remitFromRow).filter((x): x is Remit => !!x);
      const paid = remits.filter(isPaidRemit);
      // 2 · ask for the orders report of each paid remittance not asked yet (again after 12 h if no file came)
      const requested = { ...(st.requested ?? {}) };
      let asked = 0;
      if (commit) for (const r of paid) {
        const prev = requested[r.ref];
        if (prev === "done" || (prev && now.getTime() - Date.parse(prev) < 12 * 3600_000)) continue;
        await get("cod-remittance/export", s.token, { type: "COD_REMITTANCE_ORDER", reference_id: r.ref }, f);
        requested[r.ref] = now.toISOString(); asked++;
      }
      // 3 · read each completed COD report not read yet
      const repRows: Array<Record<string, unknown>> = [];
      let repFirst: Record<string, unknown> = {};
      for (let page = 1; page <= 10; page++) {
        const jr = await get("report/export", s.token, { page: String(page), date }, f);
        if (page === 1) repFirst = jr;
        const got = rowsOf(jr.data ?? jr);
        repRows.push(...got);
        if (got.length < 10) break;
      }
      const reports = repRows.map(reportFromRow).filter((r) => r.isCod && r.done && (r.file || r.fileName) && r.id);
      const seen = new Set(st.readReports ?? []);
      const fresh = reports.filter((r) => !seen.has(r.id));
      const rows: CodRow[] = [];
      const utrOf = new Map(paid.filter((p) => p.utr).map((p) => [p.ref, p]));
      const errors: string[] = [];
      for (const r of fresh) {
        try {
          // the panel's Download button: GET report/download?file_name=&type=REPORT_EXPORT → { data: { url } } (an S3 link)
          let url = r.file;
          if (!url && r.fileName) {
            const d = await get("report/download", s.token, { file_name: r.fileName, type: "REPORT_EXPORT" }, f);
            const raw = deepPick(d, /^(url|file_url|link|download_?url|file|path|file_path)$/i) ?? (typeof d.data === "string" ? d.data : undefined);
            url = str(raw) || null;
            if (url && url.startsWith("//")) url = `https:${url}`;
            if (url && url.startsWith("http://")) url = `https://${url.slice(7)}`;
            if (!url || !/^https:\/\//.test(url)) {
              // what came back (keys and short values, query strings cut) so the reader can be fixed
              const shape = (o: unknown): string => (o && typeof o === "object" ? `{${Object.entries(o as Record<string, unknown>).slice(0, 8).map(([k, v]) => `${k}:${v && typeof v === "object" ? shape(v) : typeof v === "string" ? `"${v.replace(/[?#].*$/, "").slice(0, 40)}"` : String(v)}`).join(",")}}` : String(o));
              errors.push(`${r.id}: Shipmozo gave no download link for ${r.fileName ?? "the report"} — reply ${shape(d).slice(0, 300)}`); continue;
            }
          }
          if (!url) { errors.push(`${r.id}: no file for this report`); continue; }
          const grid = await (opts.fileReader ?? readFile)(url);
          const parsed = codRowsFromGrid(grid);
          if (parsed.error) { errors.push(`${r.id}: ${parsed.error} (columns: ${(grid.find((row) => row.filter(Boolean).length > 2) ?? []).slice(0, 15).join(", ")})`); continue; }
          // the remittance a file belongs to: its "Ref ID" column if present → its UTR / paid date fill empty cells
          const head = (grid.find((row) => row.some((c) => /awb/i.test(c))) ?? []).map((c) => c.toLowerCase());
          const iRef = head.findIndex((c) => /ref(erence)?\s*_?id|remittance\s*id/.test(c));
          for (const x of parsed.rows) {
            const ref = iRef >= 0 ? str(grid[x.line - 1]?.[iRef]) : "";
            const p = ref ? utrOf.get(ref) : undefined;
            rows.push({ ...x, utr: x.utr ?? p?.utr ?? null, remittedOn: x.remittedOn ?? p?.paidOn ?? null });
          }
        } catch (e) { errors.push(`${r.id}: ${(e as Error).message}`); }
      }
      // the Shipmozo account also carries shipments not booked through Vishwaship: those AWBs are counted, not flagged
      const dbm = await getDb();
      const wanted = [...new Set(rows.map((r) => r.awb))];
      const ours = new Set<string>();
      for (let i = 0; i < wanted.length; i += 500) {
        const part = wanted.slice(i, i + 500);
        for (const x of await dbm.select({ awb: schema.shipments.awb, lr: schema.shipments.lrNumber }).from(schema.shipments).where(or(inArray(schema.shipments.awb, part), inArray(schema.shipments.lrNumber, part)))) {
          if (x.awb) ours.add(x.awb.toUpperCase()); if (x.lr) ours.add(x.lr.toUpperCase());
        }
      }
      const mine = rows.filter((r) => ours.has(r.awb.toUpperCase()));
      const notOurs = rows.length - mine.length;
      let imp = { matched: 0, flagged: 0, totalPaise: 0 };
      if (mine.length) imp = await importCodReceipts(mine, { source: "courier_file", fileName: `Shipmozo panel (auto) ${ist(now)}`, actorUserId: null, commit });
      // a remittance asked for in an earlier run is done once a later run has read its report file(s)
      if (commit && fresh.length && !errors.length) for (const [ref, t] of Object.entries(requested)) if (t !== "done" && now.getTime() - Date.parse(t) > 20 * 60_000) requested[ref] = "done";
      const readIds = commit ? [...seen, ...fresh.filter((r) => !errors.some((e) => e.startsWith(`${r.id}:`))).map((r) => r.id)].slice(-500) : [...seen];
      // reconciliation: what Shipmozo says it paid vs what is matched to AWBs in Vishwaship
      const db = await getDb();
      const rec = await db.select({ amount: schema.codReceipts.amountPaise, status: schema.codReceipts.status, carrier: schema.shipments.provider }).from(schema.codReceipts)
        .innerJoin(schema.shipments, eq(schema.shipments.id, schema.codReceipts.shipmentId));
      const matchedPaise = rec.filter((x) => x.carrier === "shipmozo" && (x.status === "matched" || x.status === "accepted")).reduce((t, x) => t + x.amount, 0);
      const shipmozoPaidPaise = paid.reduce((t, p) => t + (p.paidPaise || p.codPaise), 0);
      const fields = { remittance: remRows[0] ? Object.keys(remRows[0]).slice(0, 40) : [], report: repRows[0] ? Object.keys(repRows[0]).slice(0, 40) : [] };
      const okRead = !remRows.length || remits.length > 0;
      out = {
        at, ok: okRead && !errors.length,
        message: !okRead ? `Read ${remRows.length} remittance row(s) but could not find the Ref ID field — fields: ${fields.remittance.join(", ")}`
          : errors.length ? `Some report files could not be read: ${errors.slice(0, 3).join(" · ")}`
          : `${remRows.length} remittance row(s) read, ${paid.length} paid remittance${paid.length === 1 ? "" : "s"} on Shipmozo (last ${DAYS} days) · ${asked} orders report${asked === 1 ? "" : "s"} requested · ${fresh.length} report file${fresh.length === 1 ? "" : "s"} read · ${imp.matched} AWB${imp.matched === 1 ? "" : "s"} matched${imp.flagged ? ` · ${imp.flagged} to check` : ""}${notOurs ? ` · ${notOurs} not booked through Vishwaship (skipped)` : ""}`,
        seen: { remReply: Object.keys(remFirst).slice(0, 20), remMessage: str(remFirst.message).slice(0, 120), remRows: remRows.length, statuses: [...new Set(remits.map((r) => r.status))].slice(0, 10),
          repReply: Object.keys(repFirst).slice(0, 20), repRows: repRows.length, reportTypes: [...new Set(repRows.map((r) => str(deepPick(r, /^(report_?type|type)$/i))))].slice(0, 10) },
        remittances: paid.length, requested: asked, reportsRead: fresh.length, rows: rows.length, matched: imp.matched, flagged: imp.flagged, shipmozoPaidPaise, matchedPaise, fields,
      };
      if (commit) await saveState({ requested, readReports: readIds, remits: remits.slice(0, 60) });
    }
  } catch (e) { out = { at, ok: false, message: (e as Error).message.slice(0, 300) }; }
  await saveState({ last: commit ? out : { ...out, message: `Test (read only): ${out.message}` } });
  return out;
}
