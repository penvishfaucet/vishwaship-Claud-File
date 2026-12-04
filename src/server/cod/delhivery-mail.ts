import "server-only";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { decryptJson } from "@/server/security/crypto";
import { mailboxServers, type MailboxRow } from "@/server/support-agent/mailbox";
import { htmlToText } from "@/server/weight/inbound-mail";
import { mailRefs, parseDay, rupeesToPaise } from "./receipts";

/**
 * Delhivery COD remittance e-mails: which ones still wait for their report to be uploaded (owner 2026-12-05: "show me
 * only the mails whose file I have not uploaded yet, date-wise; I download the file from the mail's link and upload it
 * in the courier COD box — only this").
 *
 * The mail (seen 2026-12-05) comes from noreply@delhivery.com, subject "COD Reconciliation | <client> | <date>", and
 * carries Remittance Number, Remittance Date, Remittance Amount, Transaction ID (the bank UTR) and a short link
 * (u.dlhvr.in) to the remittance report (CSV, one row per box waybill).
 *
 * Every hour (job cod.delhivery_mail_sync) and on "Sync" in Admin, each active mailbox saved in Admin → Support Agent →
 * Mailboxes is searched, read-only, for Delhivery COD mails of the last 45 days. Only mails the receiving server says are
 * really Delhivery's (DKIM / SPF pass for delhivery.com) and that carry a remittance number are listed. Nothing is
 * downloaded or recorded here: COD is recorded only when staff upload the report (api/admin/cod/receipts), which records
 * just the AWBs of our portal not recorded before, and marks the remittance's mail as uploaded.
 * The support agent's own read position in the mailbox is never touched.
 */

const KEY = "delhivery_cod_mail";
const DAYS = 45;
const MAX_MAILS = 60;
const MAX_REMEMBERED = 3000;
const VERSION = 4; // v4: list only (no download / import)
const TRUSTED = /(^|[.@])delhivery\.com$/i;

export type CodMail = { key: string; from: string; subject: string; text: string; html: string | null; auth: string[]; date: Date | null };
/** Reads the Delhivery COD mails of one mailbox since a date, skipping the keys already read. Replaceable in tests. */
export type CodMailReader = (m: MailboxRow, password: string, since: Date, skip: Set<string>, max: number) => Promise<CodMail[]>;

/** One remittance mail: what Delhivery paid and where its report is. */
export type RemitMail = { ref: string; day: string | null; amountPaise: number | null; utr: string | null; link: string | null; subject: string; received: string | null; at: string };
export type DelhiveryMailOut = { at: string; ok: boolean; message: string; mailboxes: number; newMails: number; untrusted: number; errors?: string[] };
type State = { v?: number; seen?: string[]; mails?: Record<string, RemitMail>; uploaded?: string[]; last?: DelhiveryMailOut };

async function state(): Promise<State> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  const s = (r?.value ?? {}) as State;
  return s.v === VERSION ? s : { uploaded: s.uploaded }; // older versions kept a different shape: read the mails once more
}
async function saveState(v: State) {
  const db = await getDb();
  const value = { ...(await state()), ...v, v: VERSION };
  await db.insert(schema.pricingSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
}

const norm = (ref: string) => ref.trim().toUpperCase();

/**
 * The mails for Admin → COD Remittance, newest first, each marked uploaded when a file of that remittance was recorded
 * (its number is in an uploaded file's name or remittance column, or in a report read by the older automatic reader).
 */
export async function delhiveryCodMails() {
  const s = await state();
  const db = await getDb();
  const files = await db.select({ f: schema.codReceiptImports.fileName }).from(schema.codReceiptImports)
    .where(isNotNull(schema.codReceiptImports.fileName)).orderBy(desc(schema.codReceiptImports.createdAt)).limit(1000);
  const names = files.map((x) => (x.f ?? "").toUpperCase());
  const up = new Set((s.uploaded ?? []).map(norm));
  const mails = Object.values(s.mails ?? {})
    .map((m) => ({ ...m, uploaded: up.has(norm(m.ref)) || names.some((n) => n.includes(norm(m.ref))) }))
    .sort((a, b) => (b.day ?? b.received ?? "").localeCompare(a.day ?? a.received ?? ""));
  return { last: s.last ?? null, mails, pending: mails.filter((m) => !m.uploaded) };
}

/** Staff uploaded the report of these remittances: their mails leave the pending list. */
export async function markRemitsUploaded(refs: string[]) {
  if (!refs.length) return;
  const s = await state();
  await saveState({ uploaded: [...new Set([...(s.uploaded ?? []), ...refs.map(norm)])].slice(-1000) });
}

/** Remittance numbers in an uploaded report: its "remittance number" column and its file name (R2839782026120400000_….csv). */
export function remitRefsOfFile(grid: string[][], fileName: string | null): string[] {
  const out = new Set<string>();
  for (let h = 0; h < Math.min(grid.length, 40); h++) {
    const c = grid[h].findIndex((x) => /^remittance[\s_]*(number|no\.?|id)$/i.test(String(x ?? "").trim()));
    if (c < 0) continue;
    for (const r of grid.slice(h + 1)) { const v = String(r[c] ?? "").trim().replace(/^=\s*"?|"$/g, ""); if (/^[A-Z0-9-]{4,40}$/i.test(v)) out.add(norm(v)); }
    break;
  }
  for (const x of (fileName ?? "").matchAll(/(?:^|[^A-Z0-9])(R\d{10,30})/gi)) out.add(norm(x[1]));
  return [...out].slice(0, 50);
}

/**
 * True when the receiving server's Authentication-Results say the mail really came from delhivery.com: DKIM pass for a
 * delhivery.com signature, or SPF pass for a delhivery.com envelope sender. The From address alone is never trusted.
 */
export function isGenuineDelhivery(from: string, auth: string[]): boolean {
  const addr = ((from.match(/<([^>]+)>/)?.[1] ?? from).trim()).toLowerCase();
  if (!TRUSTED.test(addr.split("@")[1] ? `@${addr.split("@")[1]}` : "")) return false;
  // only the first (top-most) result is written by our own receiving server; later ones travel with the mail
  const top = (auth[0] ?? "").toLowerCase().replace(/\s+/g, " ");
  if (!top) return false;
  const ours = (re: RegExp) => [...top.matchAll(re)].some((x) => TRUSTED.test(`@${x[1].replace(/\.$/, "")}`));
  const dkim = ours(/dkim=pass[^;]*?header\.(?:d|i)=(?:[^@\s;]*@)?([a-z0-9.-]+)/g);
  const spf = ours(/spf=pass[^;]*?smtp\.mailfrom=(?:[^@\s;]*@)?([a-z0-9.-]+)/g);
  return dkim || spf;
}

/** A COD remittance mail ("COD Reconciliation | …", "COD Remittance …"); not Delhivery's "LRN … Update payment mode / COD amount" mails. */
export const isCodMail = (subject: string, text: string) => {
  if (/\bupdate\b.*\b(payment mode|cod amount|shipment details)\b|\blrn\s*:/i.test(subject)) return false;
  const s = `${subject} ${text}`;
  return /\bcod\b|cash on delivery/i.test(s) && /remit|settle|reconcil/i.test(s);
};

/** The remittance written in the mail: "Remittance Number / Date / Amount", "Transaction ID" (the UTR). */
export function remitFromMail(text: string): { ref: string | null; amountPaise: number | null; utr: string | null; day: string | null } {
  const field = (re: RegExp) => text.match(re)?.[1]?.trim() ?? null;
  const ref = field(/remittance\s*(?:number|no\.?|id)\s*[:\-]\s*([A-Z0-9-]{2,40})/i);
  const amt = field(/remittance\s*amount\s*[:\-]\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
  const amountPaise = amt ? rupeesToPaise(amt) : NaN;
  const refs = mailRefs(text);
  const d = refs.day ?? parseDay(field(/remittance\s*date\s*[:\-]\s*([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}[-/.][0-9]{1,2}[-/.][0-9]{2,4})/i) ?? "");
  return { ref, amountPaise: Number.isFinite(amountPaise) ? amountPaise : null, utr: refs.utr, day: d ? new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : null };
}

/** The report link in the mail (text and html), only on Delhivery's own hosts. */
export function reportLinks(text: string, html: string | null): string[] {
  const all = `${text}\n${html ?? ""}`.match(/https:\/\/[^\s"'<>)\]]+/gi) ?? [];
  const out: string[] = [];
  for (const raw of all) {
    const u = raw.replace(/&amp;/g, "&").replace(/[.,;]+$/, "");
    let host = "";
    try { host = new URL(u).hostname.toLowerCase(); } catch { continue; }
    if (!/(^|\.)(dlhvr\.in|delhivery\.com)$/.test(host)) continue;
    if (/^mailto:|unsubscribe|\.(png|jpe?g|gif|svg)(\?|$)/i.test(u)) continue;
    if (!out.includes(u)) out.push(u);
  }
  return out.slice(0, 3);
}

/** One genuine mail → its remittance, or null (not a COD mail, or a notice such as a bank-holiday delay: no remittance number). */
export function remitMail(m: CodMail, at: string): RemitMail | null {
  const text = (m.text?.trim() ? m.text : htmlToText(m.html ?? "")).slice(0, 200_000);
  if (!isCodMail(m.subject, text)) return null;
  const r = remitFromMail(text);
  if (!r.ref) return null;
  return { ref: norm(r.ref), day: r.day, amountPaise: r.amountPaise, utr: r.utr, link: reportLinks(text, m.html)[0] ?? null, subject: m.subject.slice(0, 120), received: m.date ? m.date.toISOString() : null, at };
}

/** The real IMAP reader: read-only, searches the whole mailbox (Gmail "All Mail", so filtered / archived mail is found too). */
const imapReader: CodMailReader = async (m, password, since, skip, max) => {
  const s = mailboxServers(m);
  if (!s.imapHost) return [];
  const { ImapFlow } = await import("imapflow");
  const { simpleParser } = await import("mailparser");
  const c = new ImapFlow({ host: s.imapHost, port: s.imapPort, secure: s.imapPort === 993, auth: { user: s.user, pass: password }, logger: false });
  await c.connect();
  const out: CodMail[] = [];
  try {
    let box = "INBOX";
    if (m.kind === "gmail") {
      const all = (await c.list()).find((x) => x.specialUse === "\\All");
      if (all) box = all.path;
    }
    await c.mailboxOpen(box, { readOnly: true });
    // only Delhivery's COD mails ("COD Reconciliation | …", "COD Remittance …"), not its tracking / invoice mails
    const uids = ((await c.search({ since, from: "delhivery.com", or: [{ subject: "COD" }, { subject: "remittance" }, { subject: "cash on delivery" }] }, { uid: true })) || []) as number[];
    for (const uid of uids.sort((a, b) => b - a)) {
      if (out.length >= max) break;
      const msg = await c.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg || !msg.source) continue;
      const p = await simpleParser(msg.source as Buffer);
      const key = p.messageId || `${m.id}:${uid}`;
      if (skip.has(key)) continue;
      const ar = p.headers.get("authentication-results");
      const auth = (Array.isArray(ar) ? ar : ar ? [ar] : []).map((x) => String(x));
      out.push({ key, from: p.from?.value?.[0]?.address?.toLowerCase() ?? "", subject: p.subject ?? "", text: p.text ?? "", html: typeof p.html === "string" ? p.html : null, auth, date: p.date ?? null });
    }
  } finally { try { await c.logout(); } catch { /* closed */ } }
  return out;
};

/** One run: new Delhivery COD mails are added to the list. Nothing is downloaded or recorded. `reader` is for tests. */
export async function syncDelhiveryCodMail(opts: { now?: Date; reader?: CodMailReader } = {}): Promise<DelhiveryMailOut> {
  const now = opts.now ?? new Date();
  const read = opts.reader ?? imapReader;
  const db = await getDb();
  const at = now.toISOString();
  const boxes = await db.select().from(schema.supportMailboxes).where(and(eq(schema.supportMailboxes.active, true), isNotNull(schema.supportMailboxes.secretsEnc)));
  const usable = boxes.filter((b) => !!mailboxServers(b).imapHost);
  if (!usable.length) {
    const out = { at, ok: false, message: "No mailbox to read: add the mailbox that receives Delhivery's COD mails in Admin → Support Agent → Mailboxes (Gmail App Password)", mailboxes: 0, newMails: 0, untrusted: 0 };
    await saveState({ last: out });
    return out;
  }
  const st = await state();
  const done = new Set(st.seen ?? []);
  const mails = { ...(st.mails ?? {}) };
  const since = new Date(now.getTime() - DAYS * 86400_000);
  const errors: string[] = [], newlyDone: string[] = [];
  let newMails = 0, untrusted = 0;
  for (const b of usable) {
    let got: CodMail[];
    try { got = await read(b, decryptJson<{ password: string }>(b.secretsEnc!).password, since, done, MAX_MAILS); }
    catch (e) { errors.push(`${b.email}: ${(e as Error).message.slice(0, 200)}`); continue; }
    for (const m of got) {
      if (done.has(m.key)) continue;
      // a look-alike mail is never listed; not remembered, so it is listed if the mailbox later shows it as genuine
      if (!isGenuineDelhivery(m.from, m.auth)) { if (isCodMail(m.subject, m.text || m.html || "")) untrusted++; continue; }
      newlyDone.push(m.key); done.add(m.key);
      const r = remitMail(m, at);
      if (!r || mails[r.ref]) continue;
      mails[r.ref] = r; newMails++;
    }
  }
  const ok = errors.length < usable.length;
  const message = !ok ? `Could not read the mailbox: ${errors.join("; ")}`
    : `${newMails ? `${newMails} new Delhivery COD mail(s)` : "No new Delhivery COD mail"}${untrusted ? ` · ${untrusted} not verified as Delhivery's (not listed)` : ""}`;
  const out: DelhiveryMailOut = { at, ok, message, mailboxes: usable.length, newMails, untrusted, ...(errors.length ? { errors } : {}) };
  // mails older than the window drop off the list
  const keep = Object.fromEntries(Object.entries(mails).filter(([, m]) => (m.received ?? m.at) >= since.toISOString()).sort((a, b) => (b[1].received ?? b[1].at).localeCompare(a[1].received ?? a[1].at)).slice(0, 200));
  await saveState({ seen: [...(st.seen ?? []), ...newlyDone].slice(-MAX_REMEMBERED), mails: keep, last: out });
  return out;
}
