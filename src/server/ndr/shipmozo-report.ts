import "server-only";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { parseCsv } from "@/server/orders/bulk";
import { decryptJson } from "@/server/security/crypto";
import { mailboxServers, type MailboxRow } from "@/server/support-agent/mailbox";
import { sendNdrMail } from "./client-mail";

/**
 * Shipmozo's daily NDR report (owner 2026-12-26). Shipmozo mails "Report from Shipmozo" about 9 am with
 * ndrDeliveryReport.csv: one row per undelivered parcel (Courier AWB Number, Courier Status, Reason).
 * Every 30 minutes each mailbox saved in Admin → Support Agent → Mailboxes is searched, read-only. For each AWB of ours:
 *  - failed delivery the customer was not told about (or without a reason) → the NDR mail (client-mail.ts)
 *  - our tracking does not show the failure yet → tracking is refreshed, which sends the mail by itself
 *  - "lost" → staff are told; a customer is never told by itself that a parcel is lost
 * Only mails signed by Shipmozo's sending domain (DKIM) are read. The support agent's read position is not touched.
 */
const KEY = "shipmozo_ndr_report";
const SIGNER = "mb.maildesq.com";
const DAYS = 2;
const PROVIDERS = ["shipmozo", "shipmozo_plus"];
const MAX_REFRESH = 20;

export type ReportMail = { key: string; from: string; subject: string; auth: string[]; date: Date | null; files: Array<{ filename: string; content: Buffer }> };
export type ReportReader = (m: MailboxRow, password: string, since: Date, skip: Set<string>) => Promise<ReportMail[]>;
export type ReportOut = { at: string; ok: boolean; message: string; mailboxes: number; reports: number; rows: number; mailed: number; refreshed: number; lost: number; unknown: number };
type State = { seen?: string[]; last?: ReportOut; lastReportAt?: string };

/** From Shipmozo's address, and our own mail server (the top-most result) confirms the signature. */
export function isGenuineShipmozo(from: string, auth: string[]): boolean {
  if (from.trim().toLowerCase().split("@")[1] !== SIGNER) return false;
  const top = (auth[0] ?? "").toLowerCase().replace(/\s+/g, " ");
  return [...top.matchAll(/dkim=pass[^;]*?header\.(?:d|i)=(?:[^@\s;]*@)?([a-z0-9.-]+)/g)].some((x) => x[1].replace(/\.$/, "") === SIGNER);
}

export type ReportRow = { awb: string; status: string; reason: string };
export function reportRows(csv: string): ReportRow[] {
  const grid = parseCsv(csv);
  const head = (grid[0] ?? []).map((x) => x.trim().toLowerCase());
  const awb = head.findIndex((h) => /awb/.test(h)), reason = head.lastIndexOf("reason"), status = head.findIndex((h) => /^(courier )?status$/.test(h));
  if (awb < 0 || reason < 0) return [];
  const clean = (v: string | undefined) => (v ?? "").trim().replace(/^=?\s*["']|["']$/g, "").trim();
  return grid.slice(1).map((r) => ({ awb: clean(r[awb]), status: status < 0 ? "" : clean(r[status]), reason: clean(r[reason]).slice(0, 200) })).filter((r) => /^[A-Z0-9-]{6,40}$/i.test(r.awb));
}

async function state(): Promise<State> {
  const [r] = await (await getDb()).select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  return (r?.value ?? {}) as State;
}
async function save(value: State) {
  await (await getDb()).insert(schema.pricingSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
}
export async function shipmozoReportStatus() { const s = await state(); return { last: s.last ?? null, lastReportAt: s.lastReportAt ?? null }; }

const imapReader: ReportReader = async (m, password, since, skip) => {
  const s = mailboxServers(m);
  if (!s.imapHost) return [];
  const { ImapFlow } = await import("imapflow");
  const { simpleParser } = await import("mailparser");
  const c = new ImapFlow({ host: s.imapHost, port: s.imapPort, secure: s.imapPort === 993, auth: { user: s.user, pass: password }, logger: false });
  await c.connect();
  const out: ReportMail[] = [];
  try {
    const all = m.kind === "gmail" ? (await c.list()).find((x) => x.specialUse === "\\All") : undefined;
    await c.mailboxOpen(all?.path ?? "INBOX", { readOnly: true });
    const uids = ((await c.search({ since, from: SIGNER, subject: "Report from Shipmozo" }, { uid: true })) || []) as number[];
    for (const uid of uids.sort((a, b) => b - a).slice(0, 10)) {
      const msg = await c.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg || !msg.source) continue;
      const p = await simpleParser(msg.source as Buffer);
      const key = p.messageId || `${m.id}:${uid}`;
      if (skip.has(key)) continue;
      const ar = p.headers.get("authentication-results");
      out.push({ key, from: p.from?.value?.[0]?.address ?? "", subject: p.subject ?? "", auth: (Array.isArray(ar) ? ar : ar ? [ar] : []).map(String), date: p.date ?? null,
        files: (p.attachments ?? []).map((f) => ({ filename: f.filename ?? "", content: f.content })) });
    }
  } finally { try { await c.logout(); } catch { /* closed */ } }
  return out;
};

const OVER = (st: string) => ["delivered", "cancelled", "lost"].includes(st) || st.startsWith("rto");

/** Act on the rows of one report. A failed mail throws, so the report is read again on the next run. */
export async function applyReport(rows: ReportRow[], refresh?: (shipmentId: string) => Promise<unknown>) {
  const db = await getDb();
  const n = { mailed: 0, refreshed: 0, lost: 0, unknown: 0 };
  if (!rows.length) return n;
  const ships = await db.select({ id: schema.shipments.id, awb: schema.shipments.awb, status: schema.shipments.status }).from(schema.shipments)
    .where(and(inArray(schema.shipments.awb, rows.map((r) => r.awb)), inArray(schema.shipments.provider, PROVIDERS))).orderBy(desc(schema.shipments.createdAt));
  const failed: string[] = [];
  for (const r of new Map(rows.map((x) => [x.awb, x])).values()) {
    const s = ships.find((x) => x.awb === r.awb);
    if (!s) { n.unknown++; continue; } // booked in the Shipmozo panel, not on our site
    if (OVER(s.status)) continue;
    if (/\blost\b/i.test(`${r.status} ${r.reason}`)) {
      n.lost++;
      await db.insert(schema.staffAlerts).values({ id: `ndrlost_${s.id}`, kind: "tracking_differs", perm: "shipments.read", href: `/admin/shipments/${s.id}/`,
        title: `Shipmozo's NDR report says "lost" for AWB ${r.awb}. The customer was not told by mail: ask the courier to trace and deliver it.` }).onConflictDoNothing();
      continue;
    }
    if (s.status !== "ndr") {
      if (n.refreshed < MAX_REFRESH) { n.refreshed++; await (refresh ?? (await import("@/server/tracking/service")).refreshFromCarrier)(s.id).catch((e: Error) => console.error("[ndr report refresh]", e.message)); }
      continue;
    }
    const x = await sendNdrMail(s.id, { reason: r.reason });
    if (x.status === "sent") n.mailed++;
    if (x.status === "failed") failed.push(`${r.awb}: ${x.error ?? "not sent"}`);
  }
  if (failed.length) throw new Error(`NDR mail not sent for ${failed.join("; ")}`.slice(0, 400));
  return n;
}

export async function syncShipmozoNdrReport(opts: { now?: Date; reader?: ReportReader; refresh?: (id: string) => Promise<unknown> } = {}): Promise<ReportOut> {
  const now = opts.now ?? new Date();
  const db = await getDb();
  const boxes = (await db.select().from(schema.supportMailboxes).where(and(eq(schema.supportMailboxes.active, true), isNotNull(schema.supportMailboxes.secretsEnc)))).filter((b) => !!mailboxServers(b).imapHost);
  const st = await state(), seen = new Set(st.seen ?? []), errors: string[] = [];
  const out: ReportOut = { at: now.toISOString(), ok: true, message: "", mailboxes: boxes.length, reports: 0, rows: 0, mailed: 0, refreshed: 0, lost: 0, unknown: 0 };
  let lastReportAt = st.lastReportAt;
  for (const b of boxes) {
    let mails: ReportMail[];
    try { mails = await (opts.reader ?? imapReader)(b, decryptJson<{ password: string }>(b.secretsEnc!).password, new Date(now.getTime() - DAYS * 86400_000), seen); }
    catch (e) { errors.push(`${b.email}: ${(e as Error).message.slice(0, 200)}`); continue; }
    for (const m of mails) {
      if (seen.has(m.key) || !isGenuineShipmozo(m.from, m.auth)) continue;
      const file = m.files.find((f) => /ndr.*\.csv$/i.test(f.filename));
      if (file) {
        const rows = reportRows(file.content.toString("utf8"));
        try {
          const n = await applyReport(rows, opts.refresh);
          out.reports++; out.rows += rows.length; out.mailed += n.mailed; out.refreshed += n.refreshed; out.lost += n.lost; out.unknown += n.unknown;
        } catch (e) { errors.push((e as Error).message); continue; }
        const at = (m.date ?? now).toISOString();
        if (!lastReportAt || at > lastReportAt) lastReportAt = at;
      }
      seen.add(m.key);
    }
  }
  out.ok = !errors.length;
  out.message = !boxes.length ? "No mailbox is connected" : errors.length ? errors.join("; ") : out.reports ? `${out.reports} report(s), ${out.rows} parcel(s), ${out.mailed} customer mail(s)` : "No new report";
  await save({ seen: [...seen].slice(-300), last: out, lastReportAt });
  return out;
}
