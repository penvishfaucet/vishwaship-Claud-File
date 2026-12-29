import "server-only";
import { randomBytes } from "node:crypto";
import { asc, desc, eq, ne } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { decryptJson, encryptJson } from "@/server/security/crypto";
import { newId } from "@/server/util/ids";
import { EMAIL_RE } from "@/lib/support-agent";

/**
 * The owner's own mailboxes (Admin → Support Agent → Mailboxes). Complaints to courier partners go out from here
 * over SMTP, so they arrive from the owner's real address and the partner's replies come back to the same inbox,
 * which the agent reads over IMAP (only mails whose subject carries our [VSE-…] reference or that answer our mails).
 * Gmail: smtp.gmail.com:465 + imap.gmail.com:993 with a Google App Password. The password is stored AES-GCM encrypted
 * and is never shown again.
 */
export type MailboxRow = typeof schema.supportMailboxes.$inferSelect;
export type MailboxInput = { label: string; email: string; displayName: string; kind: "gmail" | "smtp"; smtpHost?: string; smtpPort?: number; imapHost?: string; imapPort?: number; username?: string; password?: string };
type Secrets = { password: string };

export type MailFile = { filename: string; content: Buffer };
export type OutMail = { from: string; to: string[]; cc: string[]; subject: string; text: string; html?: string; messageId: string; inReplyTo?: string | null; references?: string[]; attachments?: MailFile[] };
export type SendOutcome = { ok: true; messageId: string } | { ok: false; error: string };
export type Transport = { send(m: OutMail): Promise<void>; verify(): Promise<void> };
export type InMail = { uid: number; messageId: string | null; inReplyTo: string | null; references: string[]; from: string; subject: string; text: string; date: Date | null; attachments?: MailFile[] };
export type Inbox = { open(): Promise<{ uidValidity: string; uidNext: number }>; fetchSince(uid: number, max: number): Promise<InMail[]>; close(): Promise<void> };

const PORTS_SMTP = [465, 587, 2525, 25];
const PORTS_IMAP = [993, 143];
/** A public mail host name: no IP literals, no localhost / internal names (the connection runs from our server). */
export const okHost = (h: string) => /^(?=.{4,200}$)([a-z0-9-]+\.)+[a-z]{2,}$/i.test(h) && !/^(localhost|.*\.local|.*\.internal|.*\.lan)$/i.test(h);

export function mailboxServers(m: Pick<MailboxRow, "kind" | "smtpHost" | "smtpPort" | "imapHost" | "imapPort" | "username" | "email">) {
  if (m.kind === "gmail") return { smtpHost: "smtp.gmail.com", smtpPort: 465, imapHost: "imap.gmail.com", imapPort: 993, user: m.username || m.email };
  return { smtpHost: m.smtpHost ?? "", smtpPort: m.smtpPort ?? 465, imapHost: m.imapHost ?? null, imapPort: m.imapPort ?? 993, user: m.username || m.email };
}

// ------------------------------------------------------------------ transports (replaceable in tests)

type Factory = { transport(m: MailboxRow, password: string): Transport; inbox(m: MailboxRow, password: string): Inbox | null };
let testFactory: Factory | null = null;
export const __setMailFactory = (f: Factory | null) => { testFactory = f; };

const realFactory: Factory = {
  transport(m, password) {
    const s = mailboxServers(m);
    let t: import("nodemailer").Transporter | null = null;
    const get = async () => {
      if (t) return t;
      const nodemailer = await import("nodemailer");
      t = nodemailer.createTransport({ host: s.smtpHost, port: s.smtpPort, secure: s.smtpPort === 465, requireTLS: s.smtpPort !== 465, auth: { user: s.user, pass: password }, connectionTimeout: 15_000, socketTimeout: 30_000 });
      return t;
    };
    return {
      async verify() { await (await get()).verify(); },
      async send(x) {
        await (await get()).sendMail({ from: x.from, to: x.to, cc: x.cc.length ? x.cc : undefined, subject: x.subject, text: x.text, ...(x.html ? { html: x.html } : {}), messageId: x.messageId,
          ...(x.inReplyTo ? { inReplyTo: x.inReplyTo } : {}), ...(x.references?.length ? { references: x.references } : {}), ...(x.attachments?.length ? { attachments: x.attachments } : {}) });
      },
    };
  },
  inbox(m, password) {
    const s = mailboxServers(m);
    if (!s.imapHost) return null;
    let c: import("imapflow").ImapFlow | null = null;
    return {
      async open() {
        const { ImapFlow } = await import("imapflow");
        c = new ImapFlow({ host: s.imapHost!, port: s.imapPort, secure: s.imapPort === 993, auth: { user: s.user, pass: password }, logger: false });
        await c.connect();
        const box = await c.mailboxOpen("INBOX", { readOnly: true });
        return { uidValidity: String(box.uidValidity), uidNext: box.uidNext };
      },
      async fetchSince(uid, max) {
        if (!c) throw new Error("Inbox not open");
        const { simpleParser } = await import("mailparser");
        const out: InMail[] = [];
        for await (const msg of c.fetch(`${uid + 1}:*`, { uid: true, envelope: true, source: true }, { uid: true })) {
          if (msg.uid <= uid) continue; // "N:*" always returns the last message even when nothing is newer
          if (out.length >= max) break;
          const p = await simpleParser(msg.source as Buffer);
          const refs = Array.isArray(p.references) ? p.references : p.references ? [p.references] : [];
          out.push({ uid: msg.uid, messageId: p.messageId ?? null, inReplyTo: p.inReplyTo ?? null, references: refs, from: p.from?.value?.[0]?.address?.toLowerCase() ?? "", subject: p.subject ?? "", text: p.text ?? "", date: p.date ?? null,
            // real attachments only: pictures inside the mail body are signatures and logos
            attachments: (p.attachments ?? []).filter((x) => !x.related && x.filename).slice(0, 5).map((x) => ({ filename: x.filename!, content: x.content })) });
        }
        return out;
      },
      async close() { try { await c?.logout(); } catch { /* already closed */ } c = null; },
    };
  },
};
const factory = () => testFactory ?? realFactory;
const passwordOf = (m: MailboxRow) => (m.secretsEnc ? decryptJson<Secrets>(m.secretsEnc).password : "");

// ------------------------------------------------------------------ CRUD

export async function listMailboxes() {
  const db = await getDb();
  return db.select().from(schema.supportMailboxes).orderBy(desc(schema.supportMailboxes.isDefault), asc(schema.supportMailboxes.email));
}
/** Safe for the browser: no secret, only whether a password is saved. */
export const publicMailbox = (m: MailboxRow) => {
  const { secretsEnc, ...rest } = m;
  return { ...rest, hasPassword: !!secretsEnc, servers: mailboxServers(m) };
};

export async function getMailbox(id: string | null | undefined) {
  const db = await getDb();
  if (id) { const [m] = await db.select().from(schema.supportMailboxes).where(eq(schema.supportMailboxes.id, id)); if (m) return m; }
  const [d] = await db.select().from(schema.supportMailboxes).where(eq(schema.supportMailboxes.active, true)).orderBy(desc(schema.supportMailboxes.isDefault), asc(schema.supportMailboxes.createdAt)).limit(1);
  return d ?? null;
}

export async function saveMailbox(id: string | null, a: MailboxInput, by: string): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const email = a.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { ok: false, message: "Enter a valid email address" };
  const displayName = a.displayName.trim().slice(0, 80) || "Vishwaship";
  const label = a.label.trim().slice(0, 60) || email;
  let smtpHost: string | null = null, smtpPort: number | null = null, imapHost: string | null = null, imapPort: number | null = null;
  if (a.kind === "smtp") {
    smtpHost = (a.smtpHost ?? "").trim().toLowerCase(); smtpPort = Number(a.smtpPort) || 465;
    if (!okHost(smtpHost)) return { ok: false, message: "Enter the SMTP server name, e.g. smtp.hostinger.com" };
    if (!PORTS_SMTP.includes(smtpPort)) return { ok: false, message: "SMTP port is usually 465 (SSL) or 587 (STARTTLS)" };
    imapHost = (a.imapHost ?? "").trim().toLowerCase() || null; imapPort = imapHost ? Number(a.imapPort) || 993 : null;
    if (imapHost && !okHost(imapHost)) return { ok: false, message: "Enter the IMAP server name, e.g. imap.hostinger.com (or leave it empty)" };
    if (imapPort && !PORTS_IMAP.includes(imapPort)) return { ok: false, message: "IMAP port is usually 993 (SSL)" };
  } else if (a.kind !== "gmail") return { ok: false, message: "Choose the mailbox type" };
  const password = (a.password ?? "").replace(a.kind === "gmail" ? /\s+/g : /^$/, "");
  const db = await getDb();
  const values = { label, email, displayName, kind: a.kind, smtpHost, smtpPort, imapHost, imapPort, username: (a.username ?? "").trim() || null,
    ...(password ? { secretsEnc: encryptJson({ password } satisfies Secrets), lastTestOk: null, lastTestMessage: null } : {}) };
  try {
    if (id) {
      const [cur] = await db.select().from(schema.supportMailboxes).where(eq(schema.supportMailboxes.id, id));
      if (!cur) return { ok: false, message: "Mailbox not found" };
      // a new address or server means the old inbox position no longer applies
      const moved = cur.email !== email || cur.imapHost !== imapHost || cur.kind !== a.kind;
      await db.update(schema.supportMailboxes).set({ ...values, ...(moved ? { imapLastUid: 0, imapUidValidity: null } : {}) }).where(eq(schema.supportMailboxes.id, id));
    } else {
      if (!password) return { ok: false, message: a.kind === "gmail" ? "Paste the Google App Password" : "Enter the mailbox password" };
      const first = (await listMailboxes()).length === 0;
      id = newId("mbx");
      await db.insert(schema.supportMailboxes).values({ id, ...values, isDefault: first, createdBy: by });
    }
  } catch (e) {
    if (/unique|duplicate/i.test((e as Error).message) || (e as { cause?: { code?: string } }).cause?.code === "23505") return { ok: false, message: "This email address is already added" };
    throw e;
  }
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.mailbox_saved", targetType: "support_mailbox", targetId: id, details: { email, kind: a.kind, password: !!password } });
  return { ok: true, id };
}

export async function setDefaultMailbox(id: string, by: string) {
  const db = await getDb();
  await db.update(schema.supportMailboxes).set({ isDefault: false }).where(ne(schema.supportMailboxes.id, id));
  await db.update(schema.supportMailboxes).set({ isDefault: true, active: true }).where(eq(schema.supportMailboxes.id, id));
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.mailbox_default", targetType: "support_mailbox", targetId: id });
}
export async function setMailboxActive(id: string, active: boolean, by: string) {
  const db = await getDb();
  await db.update(schema.supportMailboxes).set({ active }).where(eq(schema.supportMailboxes.id, id));
  await audit({ actorUserId: by, actorKind: "staff", action: active ? "support_agent.mailbox_on" : "support_agent.mailbox_off", targetType: "support_mailbox", targetId: id });
}

/** Test connection: SMTP login (nothing is sent) and, when set, IMAP login to the inbox. */
export async function testMailbox(id: string, by: string): Promise<{ ok: boolean; message: string }> {
  const m = await getMailbox(id);
  if (!m || m.id !== id) return { ok: false, message: "Mailbox not found" };
  if (!m.secretsEnc) return { ok: false, message: "Save the password first" };
  const pw = passwordOf(m);
  let res: { ok: boolean; message: string };
  try {
    await factory().transport(m, pw).verify();
    const inbox = factory().inbox(m, pw);
    if (inbox) {
      try { await inbox.open(); } finally { await inbox.close(); }
      res = { ok: true, message: "Sending works and the inbox can be read (partner replies will be picked up)." };
    } else res = { ok: true, message: "Sending works. No IMAP server is set, so partner replies will not be read automatically." };
  } catch (e) {
    const msg = (e as Error).message ?? "";
    res = { ok: false, message: /auth|535|534|credentials|login|password/i.test(msg)
      ? (m.kind === "gmail" ? "Google rejected the login. Use a Google App Password (Google Account → Security → 2-Step Verification → App passwords), not your normal password." : "The mail server rejected the login — check the username and password.")
      : `Could not connect: ${msg}`.slice(0, 240) };
  }
  const db = await getDb();
  await db.update(schema.supportMailboxes).set({ lastTestAt: new Date(), lastTestOk: res.ok, lastTestMessage: res.message }).where(eq(schema.supportMailboxes.id, id));
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.mailbox_tested", targetType: "support_mailbox", targetId: id, details: { ok: res.ok } });
  return res;
}

// ------------------------------------------------------------------ send / read

/** RFC 5322 Message-ID on the mailbox's own domain, carrying the escalation reference. */
export const newMessageId = (email: string, ref: string) => `<${ref.toLowerCase()}.${randomBytes(6).toString("hex")}@${email.split("@")[1] ?? "vishwaship.in"}>`;

export async function sendFromMailbox(m: MailboxRow, mail: Omit<OutMail, "from">): Promise<SendOutcome> {
  if (!m.active) return { ok: false, error: `Mailbox ${m.email} is switched off` };
  if (!m.secretsEnc) return { ok: false, error: `No password saved for ${m.email}` };
  const from = `"${m.displayName.replace(/["\\\r\n]/g, "")}" <${m.email}>`;
  try {
    await factory().transport(m, passwordOf(m)).send({ ...mail, from });
    return { ok: true, messageId: mail.messageId };
  } catch (e) {
    return { ok: false, error: `Mail not sent: ${(e as Error).message}`.slice(0, 300) };
  }
}

/** New mails in the mailbox's INBOX since the last read (first read only remembers the position: old mail is skipped). */
export async function readNewMail(m: MailboxRow, max = 40): Promise<InMail[]> {
  if (!m.secretsEnc || !m.active) return [];
  const inbox = factory().inbox(m, passwordOf(m));
  if (!inbox) return [];
  const db = await getDb();
  try {
    const box = await inbox.open();
    if (m.imapUidValidity !== box.uidValidity || m.imapLastUid === 0) {
      await db.update(schema.supportMailboxes).set({ imapUidValidity: box.uidValidity, imapLastUid: Math.max(0, box.uidNext - 1), imapCheckedAt: new Date(), imapError: null }).where(eq(schema.supportMailboxes.id, m.id));
      return [];
    }
    const mails = await inbox.fetchSince(m.imapLastUid, max);
    const last = mails.reduce((x, y) => Math.max(x, y.uid), m.imapLastUid);
    await db.update(schema.supportMailboxes).set({ imapLastUid: last, imapCheckedAt: new Date(), imapError: null }).where(eq(schema.supportMailboxes.id, m.id));
    return mails;
  } catch (e) {
    await db.update(schema.supportMailboxes).set({ imapCheckedAt: new Date(), imapError: (e as Error).message.slice(0, 300) }).where(eq(schema.supportMailboxes.id, m.id));
    return [];
  } finally { await inbox.close(); }
}

/** The new part of a reply: cuts the quoted earlier mail ("On … wrote:", "-----Original Message-----", "> " lines). */
export function stripQuoted(text: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const l of lines) {
    if (/^\s*On .{5,200} wrote:\s*$/i.test(l) || /^-{2,}\s*Original Message\s*-{2,}/i.test(l) || /^\s*From:\s.+@/i.test(l) || /^_{10,}$/.test(l.trim())) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
