import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, like, ne, not, notInArray, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { categoryLabel } from "@/lib/support";
import { OWNER_CALL_QUIET_H, OWNER_CALL_REASONS, OWNER_CALL_STRONG, ownerCallMobile, type OwnerCallReason, ownerCallWhatsApp } from "@/lib/owner-call";

/**
 * Mail to the owner about a customer he should talk to himself: upset, asks for a person, needs something only the team
 * can do, waits too long, rated badly, a missed or requested call. Address: Admin → Support Agent → Settings.
 * Runs as job "owner.call", so a slow mail server never slows a customer's answer; a failed mail is tried again.
 */
const T = schema.tickets, M = schema.ticketMessages, L = schema.emailLogs;
const H = 3600_000;
const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");

export type OwnerCall = { reason: OwnerCallReason; ticketId?: string; careCallId?: string; callbackId?: string; why?: string; next?: string };
const subjectOf = (n: OwnerCall) => n.ticketId ?? n.careCallId ?? n.callbackId ?? "";

/** Never throws: the mail must not fail the ticket or the call. */
export async function queueOwnerCall(n: OwnerCall, now = new Date()) {
  try {
    const { enqueue } = await import("@/server/jobs/runner");
    await enqueue("owner.call", n as unknown as Record<string, unknown>, { dedupeKey: `owner.call:${n.reason}:${subjectOf(n)}:${Math.floor(now.getTime() / (OWNER_CALL_QUIET_H * H))}` });
  } catch (e) { console.error("[owner call] queue", (e as Error).message); }
}

/** Name and mobile: whoever wrote, else the account's first login with a mobile. */
async function contact(orgId: string, userId: string | null) {
  const db = await getDb(), U = schema.users;
  const [o] = await db.select({ b: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const list = await db.select({ id: U.id, name: U.name, mobile: U.mobile }).from(U).where(and(eq(U.orgId, orgId), eq(U.kind, "customer"), eq(U.active, true))).orderBy(asc(U.createdAt)).limit(50);
  const me = list.find((u) => u.id === userId);
  const u = me && ownerCallMobile(me.mobile) ? me : list.find((x) => ownerCallMobile(x.mobile)) ?? me ?? list[0];
  return { business: o?.b || u?.name || "ग्राहक", person: u?.name ?? "", mobile: ownerCallMobile(u?.mobile) };
}

type Facts = { key: string; orgId: string | null; business: string; person: string; mobile: string; said: string; ref: string; about: string[]; chat?: string; list?: string };
/** Null = nothing to do any more (solved, answered by a person, already called back). */
async function factsOf(n: OwnerCall): Promise<Facts | null> {
  const db = await getDb();
  if (n.ticketId) {
    const [t] = await db.select().from(T).where(eq(T.id, n.ticketId));
    if (!t || (n.reason !== "rating" && (t.status === "closed" || t.status === "resolved"))) return null;
    const [last] = await db.select().from(M).where(and(eq(M.ticketId, t.id), eq(M.authorKind, "customer"))).orderBy(desc(M.createdAt)).limit(1);
    if (n.reason === "waiting" && last) {
      const [ours] = await db.select({ id: M.id }).from(M).where(and(eq(M.ticketId, t.id), eq(M.authorKind, "staff"), gt(M.createdAt, last.createdAt), notNote())).limit(1);
      if (ours) return null;
    }
    const who = await contact(t.orgId, last?.authorUserId ?? null);
    const said = n.reason === "rating" ? t.feedback ?? "" : last?.body.trim() || (last ? "(फ़ाइल या आवाज़ वाला मैसेज)" : t.subject);
    return { key: t.id, orgId: t.orgId, ...who, said, ref: `टिकट ${t.number}`, chat: `${appUrl()}/admin/tickets/?open=${t.id}`,
      about: [`टिकट: ${t.number} (${categoryLabel(t.category)})`, t.awb ? `AWB: ${t.awb}` : "", t.orderNumber ? `ऑर्डर: ${t.orderNumber}` : ""] };
  }
  if (n.careCallId) {
    const [c] = await db.select().from(schema.careCalls).where(eq(schema.careCalls.id, n.careCallId));
    if (!c || c.status !== "missed" || c.backAt || !c.mobile) return null;
    const { asTopic, CARE_TOPICS } = await import("@/lib/care-line");
    const topic = CARE_TOPICS.find((x) => x.key === asTopic(c.topic));
    return { key: c.mobile, orgId: c.orgId, business: c.name || "नया नंबर", person: "", mobile: ownerCallMobile(c.mobile), said: "", ref: "", list: `${appUrl()}/admin/customer-care/`,
      about: [topic ? `किस बारे में: ${topic.label}` : "", c.closed ? "कब: ऑफिस बंद होने के समय" : ""] };
  }
  if (n.callbackId) {
    const [c] = await db.select().from(schema.callbackRequests).where(eq(schema.callbackRequests.id, n.callbackId));
    if (!c || c.status !== "open") return null;
    const { callTopicLabel } = await import("@/lib/pickup-guarantee");
    const who = await contact(c.orgId, c.userId);
    return { key: c.id, orgId: c.orgId, business: who.business, person: c.name, mobile: ownerCallMobile(c.mobile) || who.mobile, said: c.note ?? "", ref: "", list: `${appUrl()}/admin/callbacks/`,
      about: [`किस बारे में: ${callTopicLabel(c.topic as never)}`] };
  }
  return null;
}
/** The automatic "we received it" notes are not answers. */
const notNote = () => or(isNull(M.clientId), and(not(like(M.clientId, "ack\\_%")), not(like(M.clientId, "raised\\_%"))));

/** Job "owner.call". Throws when a mail failed, so the job runs again. */
export async function sendOwnerCall(n: OwnerCall, now = new Date()): Promise<string> {
  const { getAgentSettings } = await import("@/server/support-agent/agent");
  const to = (await getAgentSettings()).ownerCallEmails;
  if (!to.length || !(n.reason in OWNER_CALL_REASONS)) return "off";
  const f = await factsOf(n);
  if (!f) return "not needed";
  const db = await getDb();
  const prefix = `owner_call:${f.key}:`;
  const recent = await db.select({ k: L.dedupeKey, status: L.status }).from(L).where(and(eq(L.event, "owner_call"), like(L.dedupeKey, `${prefix.replace(/_/g, "\\_")}%`), gt(L.createdAt, new Date(now.getTime() - OWNER_CALL_QUIET_H * H))));
  const gone = recent.filter((r) => r.status === "sent").map((r) => r.k!.slice(prefix.length).split(":")[0]);
  if (gone.includes(n.reason) || (gone.length && !OWNER_CALL_STRONG.includes(n.reason))) return "told already";

  const r = OWNER_CALL_REASONS[n.reason];
  const { retryEmail, sendEmail } = await import("@/server/email/service");
  const slot = Math.floor(now.getTime() / (OWNER_CALL_QUIET_H * H));
  const vars: Record<string, string> = {
    customer_name: f.business, reason: r.title, why: n.why?.trim().slice(0, 500) || r.title, next_step: n.next?.trim().slice(0, 400) || r.next,
    message_block: f.said ? `ग्राहक ने लिखा:\n“${f.said.slice(0, 600)}${f.said.length > 600 ? "…" : ""}”` : "",
    call_link: f.mobile ? `tel:+91${f.mobile}` : "", whatsapp_link: f.mobile ? ownerCallWhatsApp(f.mobile, f.ref) : "", chat_link: f.chat ?? "", list_link: f.list ?? "",
    details_title: "ग्राहक की जानकारी",
    details_block: [`कंपनी: ${f.business}`, f.person && f.person !== f.business ? `नाम: ${f.person}` : "", `मोबाइल: ${f.mobile ? `+91 ${f.mobile}` : "नंबर नहीं मिला"}`, ...f.about].filter(Boolean).map((x) => x.replace(/[\r\n]+/g, " ")).join("\n"),
  };
  let failed = "";
  for (const mail of to) {
    const dedupeKey = `${prefix}${n.reason}:${slot}:${mail}`;
    const s = await sendEmail({ event: "owner_call", to: mail, toKind: "client", orgId: f.orgId, dedupeKey, vars });
    if (s.status === "failed") failed = s.error ?? "mail failed";
    if (s.status === "duplicate") {
      const [old] = await db.select({ id: L.id, status: L.status }).from(L).where(eq(L.dedupeKey, dedupeKey));
      if (old?.status === "failed") { const again = await retryEmail(old.id); if (!again.ok) failed = again.message; }
    }
  }
  if (failed) throw new Error(failed);
  return "sent";
}

/** Every 5 minutes: an open ticket whose last word has been the customer's for an hour (AI down, off, or its draft not approved). */
export async function sweepWaitingCustomers(now = new Date()) {
  const db = await getDb();
  const from = new Date(now.getTime() - 24 * H), till = new Date(now.getTime() - H);
  // a repeated complaint is worked on in its other ticket; recharges have their own approval screen
  const open = await db.select({ id: T.id }).from(T).where(and(notInArray(T.status, ["resolved", "closed"]), ne(T.category, "wallet_recharge"), isNull(T.duplicateOf), gt(T.updatedAt, from))).limit(500);
  if (!open.length) return 0;
  const last = await db.selectDistinctOn([M.ticketId], { ticketId: M.ticketId, kind: M.authorKind, at: M.createdAt }).from(M)
    .where(and(inArray(M.ticketId, open.map((t) => t.id)), notNote())).orderBy(M.ticketId, desc(M.createdAt), desc(M.id));
  const late = last.filter((m) => m.kind === "customer" && m.at > from && m.at <= till);
  for (const m of late) await queueOwnerCall({ reason: "waiting", ticketId: m.ticketId }, now);
  return late.length;
}
