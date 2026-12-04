import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { decryptJson } from "@/server/security/crypto";
import { mailboxServers, type MailboxRow } from "@/server/support-agent/mailbox";
import { htmlToText } from "@/server/weight/inbound-mail";
import { parseCsv, parseXlsx } from "@/server/orders/bulk";
import { codRowsFromGrid, codRowsFromMail, importCodReceipts, mailRefs, type CodRow } from "./receipts";

/**
 * Delhivery (B2B and B2C) COD remittance e-mails, read straight from the owner's mailbox over IMAP (owner 2026-12-05:
 * "Delhivery B2B sends us an email as soon as a COD is received — capture it so we can pay clients Tuesday / Friday").
 * Delhivery has no COD remittance API for B2B (LTL); its mail is the only automatic source.
 *
 * Every hour (job cod.delhivery_mail_sync): each active mailbox saved in Admin → Support Agent → Mailboxes (Gmail App
 * Password or IMAP) is searched, read-only, for mails from delhivery.com in the last 45 days. A mail is acted on only
 * when the receiving mail server says it is really Delhivery's (DKIM or SPF pass for delhivery.com), so nobody can mark
 * COD as received by sending a look-alike mail. Its table in the body and any attached Excel / CSV sheet give the
 * LR / AWB, COD amount, UTR and date → importCodReceipts (matched by AWB or LR, amount compared with the order's COD,
 * mismatches held for staff). Only "Received in full" / staff-accepted COD goes into the Tuesday / Friday payout.
 * Safe to repeat: a mail is read once (Message-ID remembered) and an AWB is recorded once.
 * The support agent's own read position in the mailbox is never touched.
 */

const KEY = "delhivery_cod_mail";
const DAYS = 45;
const MAX_MAILS = 80;
const MAX_REMEMBERED = 3000;
const TRUSTED = /(^|[.@])delhivery\.com$/i;

export type CodMailAttachment = { filename: string; content: Buffer };
export type CodMail = { key: string; from: string; subject: string; text: string; html: string | null; auth: string[]; date: Date | null; attachments: CodMailAttachment[] };
/** Reads the Delhivery mails of one mailbox since a date, skipping the keys already read. Replaceable in tests. */
export type CodMailReader = (m: MailboxRow, password: string, since: Date, skip: Set<string>, max: number) => Promise<CodMail[]>;

export type DelhiveryMailOut = {
  at: string; ok: boolean; message: string; mailboxes: number; mails: number; codMails: number; untrusted: number; rows: number; matched: number; flagged: number; totalPaise: number;
  errors?: string[]; notes?: string[];
};
type State = { done?: string[]; last?: DelhiveryMailOut };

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
export async function delhiveryCodMailStatus() { return (await state()).last ?? null; }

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

const isCodMail = (subject: string, text: string) => /\bcod\b|cash on delivery/i.test(`${subject} ${text}`) && /remit|settle|transfer|credited|paid|payment/i.test(`${subject} ${text}`);

/** The COD rows of one Delhivery mail: attached Excel / CSV sheets first, else the table in the body. */
export async function codRowsFromDelhiveryMail(m: Pick<CodMail, "subject" | "text" | "html" | "attachments">): Promise<{ rows: CodRow[]; notes: string[] }> {
  const text = (m.text?.trim() ? m.text : htmlToText(m.html ?? "")).slice(0, 200_000);
  const notes: string[] = [];
  if (!isCodMail(m.subject, text)) return { rows: [], notes };
  const refs = mailRefs(text);
  const rows: CodRow[] = [];
  for (const a of m.attachments) {
    const name = a.filename.toLowerCase();
    let grid: string[][] | null = null;
    try {
      if (a.content[0] === 0x50 && a.content[1] === 0x4b && /\.(xlsx|xlsm)$|^[^.]*$/.test(name)) grid = await parseXlsx(a.content);
      else if (/\.(csv|txt)$/.test(name)) grid = parseCsv(a.content.toString("utf8"));
      else if (/\.xls$/.test(name)) notes.push(`${a.filename}: old .xls format cannot be read — paste or upload it in Admin`);
    } catch (e) { notes.push(`${a.filename}: ${(e as Error).message.slice(0, 120)}`); }
    if (!grid) continue;
    const r = codRowsFromGrid(grid);
    if (r.error) { notes.push(`${a.filename}: ${r.error}`); continue; }
    rows.push(...r.rows.map((x) => ({ ...x, utr: x.utr ?? refs.utr, remittedOn: x.remittedOn ?? refs.day })));
  }
  if (!rows.length) rows.push(...codRowsFromMail(/remit|settle/i.test(`${m.subject} ${text}`) ? m.subject : `${m.subject} COD remittance`, text));
  // one AWB once per mail (the first sheet row wins)
  const seen = new Set<string>();
  return { rows: rows.filter((r) => (seen.has(r.awb) ? false : (seen.add(r.awb), true))).map((r, i) => ({ ...r, line: i + 1 })), notes };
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
    const uids = ((await c.search({ since, from: "delhivery.com" }, { uid: true })) || []) as number[];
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
 * `reader` is for tests.
 */
export async function syncDelhiveryCodMail(opts: { commit?: boolean; now?: Date; reader?: CodMailReader } = {}): Promise<DelhiveryMailOut> {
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
  const done = new Set(st.done ?? []);
  const since = new Date(now.getTime() - DAYS * 86400_000);
  const errors: string[] = [], notes: string[] = [], newlyDone: string[] = [];
  const t = { ...zero };
  for (const b of usable) {
    let mails: CodMail[];
    try { mails = await read(b, decryptJson<{ password: string }>(b.secretsEnc!).password, since, done, MAX_MAILS); }
    catch (e) { errors.push(`${b.email}: ${(e as Error).message.slice(0, 200)}`); continue; }
    for (const m of mails) {
      if (done.has(m.key)) continue;
      t.mails++;
      const parsed = await codRowsFromDelhiveryMail(m);
      if (!parsed.rows.length) { if (parsed.notes.length) notes.push(...parsed.notes.map((n) => `"${m.subject.slice(0, 60)}": ${n}`)); newlyDone.push(m.key); done.add(m.key); continue; }
      t.codMails++;
      if (!isGenuineDelhivery(m.from, m.auth)) {
        // not remembered: if the mailbox later shows it as genuine it is read then; until then staff can paste it in Admin
        t.untrusted++; notes.push(`"${m.subject.slice(0, 60)}" from ${m.from}: not verified as Delhivery's (DKIM / SPF) — not recorded; check it and paste it in Admin if genuine`);
        continue;
      }
      const r = await importCodReceipts(parsed.rows, { source: "delhivery_mail", fileName: m.subject.slice(0, 200) || "Delhivery COD mail", actorUserId: null, commit });
      t.rows += parsed.rows.length; t.matched += r.matched; t.flagged += r.flagged; t.totalPaise += r.totalPaise;
      notes.push(...parsed.notes.map((n) => `"${m.subject.slice(0, 60)}": ${n}`));
      newlyDone.push(m.key); done.add(m.key);
    }
  }
  const ok = errors.length < usable.length;
  const message = !ok ? `Could not read the mailbox: ${errors.join("; ")}`
    : t.codMails ? `${t.codMails} Delhivery COD mail(s): ${t.rows} AWB/LR, ${t.matched} received in full, ${t.flagged} to check, ₹${(t.totalPaise / 100).toFixed(2)}${t.untrusted ? ` · ${t.untrusted} not verified` : ""}`
    : t.mails ? `${t.mails} new Delhivery mail(s), none is a COD remittance` : "No new Delhivery COD mail";
  const out: DelhiveryMailOut = { at, ok, message, ...t, ...(errors.length ? { errors } : {}), ...(notes.length ? { notes: notes.slice(0, 20) } : {}) };
  if (commit) await saveState({ done: [...(st.done ?? []), ...newlyDone].slice(-MAX_REMEMBERED), last: out });
  return out;
}
