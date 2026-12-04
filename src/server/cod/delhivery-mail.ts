import "server-only";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { decryptJson } from "@/server/security/crypto";
import { safeFetch } from "@/server/security/safe-fetch";
import { mailboxServers, type MailboxRow } from "@/server/support-agent/mailbox";
import { htmlToText } from "@/server/weight/inbound-mail";
import { parseCsv, parseXlsx } from "@/server/orders/bulk";
import { SETTLED, codRowsFromGrid, codRowsFromMail, importCodReceipts, mailRefs, parseDay, rupeesToPaise, type CodRow } from "./receipts";

/**
 * Delhivery (B2B and B2C) COD remittance e-mails, read straight from the owner's mailbox over IMAP (owner 2026-12-05:
 * "Delhivery B2B sends us an email as soon as a COD is received — capture it so we can pay clients Tuesday / Friday").
 * Delhivery has no COD remittance API for B2B (LTL); its mail is the only automatic source.
 *
 * The mail (seen 2026-12-05) comes from noreply@delhivery.com, subject "COD Reconciliation | <client> | <date>", and
 * carries Remittance Number, Remittance Date, Remittance Amount, Transaction ID (the bank UTR) and a short link
 * (u.dlhvr.in) to the remittance report — the Excel with one row per LR / AWB. It has no LR table in its body.
 *
 * Every hour (job cod.delhivery_mail_sync): each active mailbox saved in Admin → Support Agent → Mailboxes (Gmail App
 * Password or IMAP) is searched, read-only, for COD mails from delhivery.com in the last 45 days. A mail is acted on only
 * when the receiving mail server says it is really Delhivery's (DKIM or SPF pass for delhivery.com), so nobody can mark
 * COD as received by sending a look-alike mail. The report is downloaded from the link (Delhivery / AWS hosts only,
 * each redirect checked), or read from an attached sheet or the body → importCodReceipts (matched by LR or AWB,
 * amount compared with the order's COD, mismatches held for staff). Only "Received in full" / staff-accepted COD goes
 * into the Tuesday / Friday payout. Each remittance (number, amount, UTR, date, how much was matched to LRs) is kept for
 * Admin. Safe to repeat: a mail is done once its report is read (Message-ID remembered); a mail whose report could not
 * be read is tried again every run for 2 days, then shown in Admin to upload by hand. An AWB is recorded once.
 * The support agent's own read position in the mailbox is never touched.
 */

const KEY = "delhivery_cod_mail";
const DAYS = 45;
const MAX_MAILS = 60;
const MAX_REMEMBERED = 3000;
const MAX_TRIES = 48; // hourly → 2 days
const READ_VERSION = 3; // v3: each remittance keeps its AWB list (mails read before are read once more; staff decisions are kept)
const TRUSTED = /(^|[.@])delhivery\.com$/i;
/** Hosts the report link may lead to (the short link and each redirect are checked against these). */
export const REPORT_HOSTS = ["dlhvr.in", "delhivery.com", "amazonaws.com", "cloudfront.net", "googleapis.com"];

export type CodMailAttachment = { filename: string; content: Buffer };
export type CodMail = { key: string; from: string; subject: string; text: string; html: string | null; auth: string[]; date: Date | null; attachments: CodMailAttachment[] };
/** Reads the Delhivery COD mails of one mailbox since a date, skipping the keys already read. Replaceable in tests. */
export type CodMailReader = (m: MailboxRow, password: string, since: Date, skip: Set<string>, max: number) => Promise<CodMail[]>;
/** Downloads one report link: the file's bytes and name, or why not. Replaceable in tests. */
export type ReportFetcher = (url: string) => Promise<{ ok: true; content: Buffer; filename: string } | { ok: false; error: string }>;

export type Remit = { ref: string | null; amountPaise: number | null; utr: string | null; day: string | null; subject: string; rows: number; matched: number; matchedPaise: number; status: "read" | "waiting" | "failed"; note?: string; awbs?: string[]; capturedPaise?: number };
export type DelhiveryMailOut = {
  at: string; ok: boolean; message: string; mailboxes: number; mails: number; codMails: number; untrusted: number; rows: number; matched: number; flagged: number; totalPaise: number;
  errors?: string[]; notes?: string[];
};
type State = { v?: number; seen?: string[]; tries?: Record<string, number>; remits?: Record<string, Remit & { at: string }>; last?: DelhiveryMailOut };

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
/** Last run and the latest remittances (newest first) for Admin → COD Remittance. */
export type RemitLine = { id: string; awb: string; amountPaise: number; expectedPaise: number | null; status: string; client: string | null; orderNumber: string | null; lr: string | null; note: string | null };
export async function delhiveryCodMailStatus() {
  const s = await state();
  const list = Object.values(s.remits ?? {}).sort((a, b) => (b.day ?? b.at).localeCompare(a.day ?? a.at)).slice(0, 15);
  // every AWB of each remittance, as recorded now (staff links / accepts show at once)
  const awbs = [...new Set(list.flatMap((r) => r.awbs ?? []))];
  const db = await getDb();
  const R = schema.codReceipts, S = schema.shipments, O = schema.orders;
  const rows = awbs.length ? await db.select({ r: R, client: schema.orgs.businessName, orderNumber: O.orderNumber, lr: S.lrNumber, sawb: S.awb }).from(R)
    .leftJoin(S, eq(S.id, R.shipmentId)).leftJoin(O, eq(O.id, S.orderId)).leftJoin(schema.orgs, eq(schema.orgs.id, R.orgId)).where(inArray(R.awb, awbs)) : [];
  const by = new Map(rows.map((x) => [x.r.awb, { id: x.r.id, awb: x.r.awb, amountPaise: x.r.amountPaise, expectedPaise: x.r.expectedPaise, status: x.r.status, client: x.client, orderNumber: x.orderNumber, lr: x.lr ?? x.sawb, note: x.r.note } satisfies RemitLine]));
  const remits = list.map((r) => {
    const lines = (r.awbs ?? []).map((a) => by.get(a)).filter((x): x is RemitLine => !!x);
    const capturedPaise = lines.reduce((t, l) => t + l.amountPaise, 0);
    const settled = lines.filter((l) => SETTLED.includes(l.status as never));
    return { ...r, lines, capturedPaise, settledPaise: settled.reduce((t, l) => t + l.amountPaise, 0), settled: settled.length, open: lines.length - settled.length };
  });
  return { last: s.last ?? null, remits };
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
export function remitFromMail(text: string): Pick<Remit, "ref" | "amountPaise" | "utr" | "day"> {
  const field = (re: RegExp) => text.match(re)?.[1]?.trim() ?? null;
  const ref = field(/remittance\s*(?:number|no\.?|id)\s*[:\-]\s*([A-Z0-9-]{2,40})/i);
  const amt = field(/remittance\s*amount\s*[:\-]\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
  const amountPaise = amt ? rupeesToPaise(amt) : NaN;
  const refs = mailRefs(text);
  const d = refs.day ?? parseDay(field(/remittance\s*date\s*[:\-]\s*([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}[-/.][0-9]{1,2}[-/.][0-9]{2,4})/i) ?? "");
  return { ref, amountPaise: Number.isFinite(amountPaise) ? amountPaise : null, utr: refs.utr, day: d ? new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : null };
}

/** The report links in the mail (text and html), only on Delhivery's own hosts. */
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

/** The real report download: follows up to 5 redirects, each on a REPORT_HOSTS host; a web page with a file link is followed once. */
const httpReport: ReportFetcher = async (start) => {
  let url = start, pageHops = 0;
  for (let hop = 0; hop < 7; hop++) {
    let r: Response;
    try { r = await safeFetch(url, { allowedHosts: REPORT_HOSTS, timeoutMs: 30_000, headers: { "user-agent": "Mozilla/5.0 (Vishwaship COD reader)", accept: "*/*" } }); }
    catch (e) { return { ok: false, error: `${new URL(url).hostname}: ${(e as Error).message.slice(0, 120)}` }; }
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get("location");
      if (!loc) return { ok: false, error: `redirect without a target (HTTP ${r.status})` };
      url = new URL(loc, url).toString();
      if (!REPORT_HOSTS.some((h) => new URL(url).hostname === h || new URL(url).hostname.endsWith(`.${h}`))) return { ok: false, error: `the link leads to ${new URL(url).hostname}, which is not a Delhivery / AWS host` };
      continue;
    }
    if (!r.ok) return { ok: false, error: `${new URL(url).hostname} answered HTTP ${r.status}${r.status === 401 || r.status === 403 ? " (the report may need a Delhivery login or the link has expired)" : ""}` };
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 15 * 1024 * 1024) return { ok: false, error: "report larger than 15 MB" };
    const type = (r.headers.get("content-type") ?? "").toLowerCase();
    const cd = r.headers.get("content-disposition") ?? "";
    const name = decodeURIComponent(cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1] ?? new URL(url).pathname.split("/").pop() ?? "report");
    if (/text\/html/.test(type) && buf[0] !== 0x50) {
      // a web page: follow one link to an Excel / CSV file on a report host
      const page = buf.toString("utf8");
      const file = (page.match(/https?:\/\/[^\s"'<>]+?\.(?:xlsx|csv)(?:\?[^\s"'<>]*)?/i)?.[0] ?? "").replace(/&amp;/g, "&");
      if (file && pageHops++ < 1) { url = file; continue; }
      const title = page.match(/<title[^>]*>([^<]{0,80})/i)?.[1]?.trim();
      return { ok: false, error: `the link opened a web page on ${new URL(url).hostname}${title ? ` ("${title}")` : ""}, not the Excel file — it may need a Delhivery login` };
    }
    return { ok: true, content: buf, filename: name || "report" };
  }
  return { ok: false, error: "too many redirects" };
};

/** Every worksheet of an .xlsx (the report's first sheet may be a summary; the LR list is on another). */
async function xlsxSheets(buf: Buffer): Promise<Array<{ name: string; grid: string[][] }>> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb.worksheets.slice(0, 10).map((ws) => {
    const grid: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (r) => {
      grid.push((r.values as unknown[]).slice(1).map((v) => {
        if (v === null || v === undefined) return "";
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        if (typeof v === "object" && v && "text" in v) return String((v as { text: unknown }).text);
        if (typeof v === "object" && v && "result" in v) return String((v as { result: unknown }).result);
        return String(v);
      }));
    });
    return { name: ws.name, grid };
  });
}

/** A report's bytes → its sheets (xlsx by its zip signature, else CSV text). */
async function sheetsOf(content: Buffer, filename: string): Promise<{ sheets?: Array<{ name: string; grid: string[][] }>; error?: string }> {
  const name = filename.toLowerCase();
  if (content[0] === 0x50 && content[1] === 0x4b) return { sheets: await xlsxSheets(content) };
  const g = await gridOf(content, filename);
  return g.grid ? { sheets: [{ name: name || "csv", grid: g.grid }] } : { error: g.error };
}

/** A sheet's bytes → rows of cells (xlsx by its zip signature, else CSV text). */
async function gridOf(content: Buffer, filename: string): Promise<{ grid?: string[][]; error?: string }> {
  const name = filename.toLowerCase();
  if (content[0] === 0x50 && content[1] === 0x4b) return { grid: await parseXlsx(content) };
  if (content[0] === 0xd0 && content[1] === 0xcf) return { error: "old .xls format cannot be read — download it and upload it in Admin" };
  if (/\.(csv|txt)$/.test(name) || /^[\x09\x0a\x0d\x20-\x7e -￿]*$/.test(content.subarray(0, 2000).toString("utf8"))) return { grid: parseCsv(content.toString("utf8")) };
  return { error: "not an Excel or CSV file" };
}

/** Column names of a sheet whose AWB / amount columns were not found (no values), to fix the reader. */
const headerHint = (grid: string[][]) => (grid.find((r) => r.filter((c) => String(c).trim()).length >= 3) ?? []).map((c) => String(c).trim().slice(0, 30)).filter(Boolean).slice(0, 15).join(", ");

/**
 * The COD rows of one Delhivery mail: the linked report first, then attached sheets, then a table in the body.
 * `fetchReport` is for tests.
 */
export async function codRowsFromDelhiveryMail(m: Pick<CodMail, "subject" | "text" | "html" | "attachments">, fetchReport: ReportFetcher = httpReport): Promise<{ cod: boolean; rows: CodRow[]; notes: string[]; remit: Pick<Remit, "ref" | "amountPaise" | "utr" | "day">; pending: boolean }> {
  const text = (m.text?.trim() ? m.text : htmlToText(m.html ?? "")).slice(0, 200_000);
  const remit = remitFromMail(text);
  const notes: string[] = [];
  if (!isCodMail(m.subject, text)) return { cod: false, rows: [], notes, remit, pending: false };
  // a notice ("COD Remittance Delay Due to Bank Holiday"): no remittance number, no sheet, no LR table → not a remittance
  if (!remit.ref && !m.attachments.some((a) => /\.(xlsx|xlsm|xls|csv)$/i.test(a.filename)) && !codRowsFromMail(`${m.subject} COD remittance`, text).length) return { cod: false, rows: [], notes, remit, pending: false };
  const rows: CodRow[] = [];
  /** The sheet with the most LR rows wins; when none has any, say what each sheet looked like (column names only). */
  const add = (sheets: Array<{ name: string; grid: string[][] }>, label: string) => {
    let best: CodRow[] = [];
    const seenCols: string[] = [];
    for (const s of sheets) {
      const r = codRowsFromGrid(s.grid);
      const good = r.rows.filter((x) => Number.isFinite(x.amountPaise));
      if (good.length > best.length) best = good;
      if (!good.length) seenCols.push(`sheet "${s.name}" ${s.grid.length} row(s)${r.error ? ", no LR + COD amount columns" : r.rows.length ? ", COD amount not a number" : ", no LR values"} [${headerHint(s.grid) || "empty"}]`);
    }
    if (!best.length) { notes.push(`${label}: no LR rows read — ${seenCols.join("; ").slice(0, 600)}`); return; }
    rows.push(...best.map((x) => ({ ...x, utr: x.utr ?? remit.utr, remittedOn: x.remittedOn ?? (remit.day ? parseDay(remit.day) : null) })));
  };
  let pending = false;
  const links = reportLinks(text, m.html);
  for (const link of links) {
    if (rows.length) break;
    const f = await fetchReport(link);
    if (!f.ok) { notes.push(`report link: ${f.error}`); pending = true; continue; }
    try { const g = await sheetsOf(f.content, f.filename); if (g.sheets) add(g.sheets, `report ${f.filename} (${Math.round(f.content.length / 1024)} KB)`); else notes.push(`report ${f.filename}: ${g.error}`); }
    catch (e) { notes.push(`report ${f.filename}: ${(e as Error).message.slice(0, 120)}`); }
  }
  if (rows.length) pending = false;
  for (const a of m.attachments) {
    if (rows.length) break;
    if (!/\.(xlsx|xlsm|xls|csv)$/i.test(a.filename)) continue;
    try { const g = await sheetsOf(a.content, a.filename); if (g.sheets) add(g.sheets, a.filename); else notes.push(`${a.filename}: ${g.error}`); }
    catch (e) { notes.push(`${a.filename}: ${(e as Error).message.slice(0, 120)}`); }
  }
  if (!rows.length) rows.push(...codRowsFromMail(/remit|settle/i.test(`${m.subject} ${text}`) ? m.subject : `${m.subject} COD remittance`, text));
  if (!rows.length && !links.length && !notes.length) notes.push("no report link, sheet or LR table in the mail");
  // one AWB once per mail (the first row wins)
  const seen = new Set<string>();
  return { cod: true, rows: rows.filter((r) => (seen.has(r.awb) ? false : (seen.add(r.awb), true))).map((r, i) => ({ ...r, line: i + 1 })), notes, remit, pending: pending && !rows.length };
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
      out.push({
        key, from: p.from?.value?.[0]?.address?.toLowerCase() ?? "", subject: p.subject ?? "", text: p.text ?? "", html: typeof p.html === "string" ? p.html : null, auth, date: p.date ?? null,
        attachments: (p.attachments ?? []).filter((a) => a.size < 15 * 1024 * 1024).map((a) => ({ filename: a.filename ?? "attachment", content: a.content })),
      });
    }
  } finally { try { await c.logout(); } catch { /* closed */ } }
  return out;
};

/**
 * One run. `commit: false` (Admin → Test) reads and reports without recording COD or remembering mails.
 * `reader` / `fetchReport` are for tests.
 */
export async function syncDelhiveryCodMail(opts: { commit?: boolean; now?: Date; reader?: CodMailReader; fetchReport?: ReportFetcher } = {}): Promise<DelhiveryMailOut> {
  const commit = opts.commit ?? true;
  const now = opts.now ?? new Date();
  const read = opts.reader ?? imapReader;
  const db = await getDb();
  const at = now.toISOString();
  const boxes = await db.select().from(schema.supportMailboxes).where(and(eq(schema.supportMailboxes.active, true), isNotNull(schema.supportMailboxes.secretsEnc)));
  const usable = boxes.filter((b) => !!mailboxServers(b).imapHost);
  const zero = { mailboxes: usable.length, mails: 0, codMails: 0, untrusted: 0, rows: 0, matched: 0, flagged: 0, totalPaise: 0 };
  if (!usable.length) {
    const out = { at, ok: false, message: "No mailbox to read: add the mailbox that receives Delhivery's COD mails in Admin → Support Agent → Mailboxes (Gmail App Password)", ...zero };
    if (commit) await saveState({ last: out });
    return out;
  }
  const st = await state();
  // v2 (2026-12-05): reports are read sheet by sheet — mails read before are read once more
  const fresh = st.v !== READ_VERSION;
  const done = new Set(fresh ? [] : st.seen ?? []);
  const tries = { ...(fresh ? {} : st.tries ?? {}) };
  // notices read as remittances by an earlier version (no remittance number, nothing read) are dropped
  const remits = Object.fromEntries(Object.entries(st.remits ?? {}).filter(([, r]) => (!fresh || !!r.ref) && (!!r.ref || r.status === "read")));
  const since = new Date(now.getTime() - DAYS * 86400_000);
  const errors: string[] = [], notes: string[] = [], newlyDone: string[] = [];
  const t = { ...zero };
  const finish = (key: string) => { newlyDone.push(key); done.add(key); delete tries[key]; };
  for (const b of usable) {
    let mails: CodMail[];
    try { mails = await read(b, decryptJson<{ password: string }>(b.secretsEnc!).password, since, done, MAX_MAILS); }
    catch (e) { errors.push(`${b.email}: ${(e as Error).message.slice(0, 200)}`); continue; }
    for (const m of mails) {
      if (done.has(m.key)) continue;
      t.mails++;
      const subj = `"${m.subject.slice(0, 70)}"`;
      if (!isGenuineDelhivery(m.from, m.auth)) {
        // never downloaded or recorded; not remembered, so it is read if the mailbox later shows it as genuine
        if (isCodMail(m.subject, m.text || m.html || "")) { t.codMails++; t.untrusted++; notes.push(`${subj} from ${m.from}: not verified as Delhivery's (DKIM / SPF) — not recorded; check it and upload the report in Admin if genuine`); }
        continue;
      }
      const parsed = await codRowsFromDelhiveryMail(m, opts.fetchReport ?? httpReport);
      if (!parsed.cod) { finish(m.key); continue; }
      t.codMails++;
      const rkey = parsed.remit.ref ?? m.key;
      const base = { ...parsed.remit, subject: m.subject.slice(0, 120), at };
      if (!parsed.rows.length) {
        const n = (tries[m.key] ?? 0) + 1;
        const giveUp = !parsed.pending || n >= MAX_TRIES;
        notes.push(`${subj}: ${parsed.notes.join("; ") || "no LR rows"}${giveUp ? " — download the report from the mail and upload it in Admin → COD Remittance" : " — will try again next hour"}`);
        remits[rkey] = { ...base, rows: 0, matched: 0, matchedPaise: 0, status: giveUp ? "failed" : "waiting", note: parsed.notes.join("; ").slice(0, 300) };
        if (giveUp) finish(m.key); else tries[m.key] = n;
        continue;
      }
      const r = await importCodReceipts(parsed.rows, { source: "delhivery_mail", fileName: `${parsed.remit.ref ? `${parsed.remit.ref} · ` : ""}${m.subject}`.slice(0, 200), actorUserId: null, commit });
      t.rows += parsed.rows.length; t.matched += r.matched; t.flagged += r.flagged; t.totalPaise += r.totalPaise;
      const matchedPaise = r.rows.filter((x) => x.status === "matched" || x.status === "accepted").reduce((s, x) => s + x.amountPaise, 0);
      const valid = r.rows.filter((x) => x.status !== "invalid");
      remits[rkey] = { ...base, rows: parsed.rows.length, matched: r.matched, matchedPaise, status: "read", awbs: valid.map((x) => x.awb), capturedPaise: valid.reduce((s, x) => s + x.amountPaise, 0), ...(parsed.notes.length ? { note: parsed.notes.join("; ").slice(0, 300) } : {}) };
      if (parsed.notes.length) notes.push(`${subj}: ${parsed.notes.join("; ")}`);
      finish(m.key);
    }
  }
  const ok = errors.length < usable.length;
  const waiting = Object.values(remits).filter((x) => x.status !== "read").length;
  const message = !ok ? `Could not read the mailbox: ${errors.join("; ")}`
    : t.codMails ? `${t.codMails} Delhivery COD mail(s): ${t.rows} AWB/LR, ${t.matched} received in full, ${t.flagged} to check, ₹${(t.totalPaise / 100).toFixed(2)}${t.untrusted ? ` · ${t.untrusted} not verified` : ""}${waiting ? ` · ${waiting} report(s) not read yet` : ""}`
    : "No new Delhivery COD mail";
  const out: DelhiveryMailOut = { at, ok, message, ...t, ...(errors.length ? { errors } : {}), ...(notes.length ? { notes: notes.slice(0, 20) } : {}) };
  if (commit) {
    const keep = Object.fromEntries(Object.entries(remits).sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, 200));
    await saveState({ v: READ_VERSION, seen: [...(fresh ? [] : st.seen ?? []), ...newlyDone].slice(-MAX_REMEMBERED), tries, remits: keep, last: out });
  }
  return out;
}
