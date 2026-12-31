import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, like, lt, ne, not, notInArray, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { categoryLabel } from "@/lib/support";
import { OWNER_CALL_MUTED, OWNER_CALL_QUIET_H, OWNER_CALL_REASONS, OWNER_CALL_STRONG, ownerCallMobile, type OwnerCallReason, ownerCallWhatsApp } from "@/lib/owner-call";

/**
 * Mail to the owner about a customer he should talk to himself: asks for a person, needs something only the team can do,
 * waits too long, a missed or requested call (not for OWNER_CALL_MUTED). Address: Admin → Support Agent → Settings.
 * Runs as job "owner.call", so a slow mail server never slows a customer's answer; a failed mail is tried again.
 */
const T = schema.tickets, M = schema.ticketMessages, L = schema.emailLogs;
const H = 3600_000;
const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");

export type OwnerCall = { reason: OwnerCallReason; ticketId?: string; careCallId?: string; callbackId?: string; why?: string; next?: string; /** src/server/owner-promise.ts: which promise, which reminder, how long the customer waits. */ promise?: { key: string; step: number; hours: number } };
const subjectOf = (n: OwnerCall) => n.ticketId ?? n.careCallId ?? n.callbackId ?? "";

/** Never throws: the mail must not fail the ticket or the call. */
export async function queueOwnerCall(n: OwnerCall, now = new Date()) {
  if (OWNER_CALL_MUTED.includes(n.reason)) return;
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
  return { business: o?.b || u?.name || "Grahak", person: u?.name ?? "", mobile: ownerCallMobile(u?.mobile) };
}

type Msg = typeof M.$inferSelect;
/** `ticket`: the conversation the problem is explained from. */
type Facts = { ticket?: typeof T.$inferSelect; msgs?: Msg[]; key: string; orgId: string | null; business: string; person: string; mobile: string; said: string; ref: string; about: string[]; chat?: string; list?: string };
/** Null = nothing to do any more (solved, answered by a person, already called back). */
async function factsOf(n: OwnerCall): Promise<Facts | null> {
  const db = await getDb();
  if (n.ticketId) {
    const [t] = await db.select().from(T).where(eq(T.id, n.ticketId));
    if (!t || (n.reason !== "rating" && (t.status === "closed" || t.status === "resolved"))) return null;
    const msgs = await conversation(t.id), last = msgs.filter((m) => m.authorKind === "customer").at(-1);
    if (n.reason === "waiting" && msgs.at(-1)?.authorKind === "staff") return null;
    const who = await contact(t.orgId, last?.authorUserId ?? null);
    const said = n.reason === "rating" && t.feedback ? t.feedback : lastWords(msgs) || t.subject;
    return { ticket: t, msgs, key: t.id, orgId: t.orgId, ...who, said, ref: `ticket ${t.number}`, chat: `${appUrl()}/admin/tickets/?open=${t.id}`,
      about: [`Ticket: ${t.number} (${categoryLabel(t.category)})`, t.awb ? `AWB: ${t.awb}` : "", t.orderNumber ? `Order: ${t.orderNumber}` : ""] };
  }
  if (n.careCallId) {
    const [c] = await db.select().from(schema.careCalls).where(eq(schema.careCalls.id, n.careCallId));
    if (!c || c.status !== "missed" || c.backAt || !c.mobile) return null;
    const { asTopic, CARE_TOPICS } = await import("@/lib/care-line");
    const topic = CARE_TOPICS.find((x) => x.key === asTopic(c.topic));
    return { ...(await lastTicket(c.orgId)), key: c.mobile, orgId: c.orgId, business: c.name || "Naya number", person: "", mobile: ownerCallMobile(c.mobile), ref: "", list: `${appUrl()}/admin/customer-care/`,
      about: [topic ? `Kis baare mein: ${TOPIC[topic.key] ?? topic.key}` : "", c.closed ? "Kab: office band hone ke time" : ""] };
  }
  if (n.callbackId) {
    const [c] = await db.select().from(schema.callbackRequests).where(eq(schema.callbackRequests.id, n.callbackId));
    if (!c || c.status !== "open") return null;
    const { callTopicLabel } = await import("@/lib/pickup-guarantee");
    const who = await contact(c.orgId, c.userId);
    const t = await lastTicket(c.orgId);
    return { ...t, key: c.id, orgId: c.orgId, business: who.business, person: c.name, mobile: ownerCallMobile(c.mobile) || who.mobile, said: c.note || t.said, ref: "", list: `${appUrl()}/admin/callbacks/`,
      about: [`Kis baare mein: ${callTopicLabel(c.topic as never)}`] };
  }
  return null;
}
const conversation = (ticketId: string) => getDb().then((db) => db.select().from(M).where(and(eq(M.ticketId, ticketId), notNote())).orderBy(asc(M.createdAt)));
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
/** The customer's last three messages, with their time. */
const lastWords = (msgs: Msg[]) => msgs.filter((m) => m.authorKind === "customer").slice(-3).map((m) => `${when(m.createdAt)}: “${m.body.trim() ? m.body.trim().slice(0, 400) : "file ya voice message"}”`).join("\n");
/** A caller's problem is most likely the one they wrote about in the last two weeks: an open ticket first. */
async function lastTicket(orgId: string | null): Promise<Pick<Facts, "ticket" | "msgs" | "said" | "chat">> {
  if (!orgId) return { said: "" };
  const list = await (await getDb()).select().from(T).where(and(eq(T.orgId, orgId), ne(T.category, "wallet_recharge"), gt(T.updatedAt, new Date(Date.now() - 14 * 24 * H)))).orderBy(desc(T.updatedAt)).limit(20);
  const t = list.find((x) => x.status !== "resolved" && x.status !== "closed") ?? list[0];
  if (!t) return { said: "" };
  const msgs = await conversation(t.id);
  return { ticket: t, msgs, said: lastWords(msgs), chat: `${appUrl()}/admin/tickets/?open=${t.id}` };
}

const TOPIC: Record<string, string> = { pickup: "Pickup", delivery: "Delivery", rto: "RTO", account: "Account", sales: "Sales / naya account" };
const STATUS_HI: Record<string, string> = {
  booked: "Book hai, pickup baaki", pickup_pending: "Pickup baaki", picked_up: "Pickup ho gaya", in_transit: "Raaste mein", at_delivery_center: "Delivery center par", out_for_delivery: "Delivery ke liye nikla", delivered: "Delivered dikha raha hai",
  ndr: "Delivery nahi ho payi", rto: "Wapas aa raha hai", rto_initiated: "Wapsi shuru", rto_in_transit: "Wapas aa raha hai", rto_delivered: "Wapas pahunch gaya", cancelled: "Cancel", lost: "Gum ho gaya", damaged: "Damage hua",
};
/**
 * One explanation per ticket, used again while nothing has changed on it: every reminder of an open promise asked Claude for
 * the same text again (from 2026-12-28). After a day it is written anew, as "4 din se" grows old.
 */
const BRIEF_H = 24, briefKey = (ticketId: string) => `owner_brief:${ticketId}`;
type SavedBrief = { state: string; at: string; brief: { problem: string; soFar: string; say: string } };
async function savedBrief(ticketId: string, state: string, now: Date) {
  const S = schema.pricingSettings;
  const [r] = await (await getDb()).select({ v: S.value }).from(S).where(eq(S.key, briefKey(ticketId)));
  const v = r?.v as SavedBrief | undefined;
  return v && v.state === state && now.getTime() - Date.parse(v.at) < BRIEF_H * H ? v.brief : null;
}
async function saveBrief(ticketId: string, value: SavedBrief, now: Date) {
  try {
    const db = await getDb(), S = schema.pricingSettings;
    await db.insert(S).values({ key: briefKey(ticketId), value, updatedAt: now }).onConflictDoUpdate({ target: S.key, set: { value, updatedAt: now } });
    await db.delete(S).where(and(like(S.key, "owner\\_brief:%"), lt(S.updatedAt, new Date(now.getTime() - 7 * 24 * H))));
  } catch (e) { console.error("[owner call] save brief", (e as Error).message); }
}
/** The whole problem for the call: parcel lines for the table, and the AI's explanation when it is available. */
async function explain(n: OwnerCall, f: Facts, now: Date): Promise<{ parcel: string[]; brief: { problem: string; soFar: string; say: string } | null }> {
  if (!f.orgId) return { parcel: [], brief: null };
  const { factSheet, recentShipments, shipmentFacts } = await import("@/server/support-agent/context");
  const s = f.ticket?.shipmentId ? await shipmentFacts(f.ticket.shipmentId) : null;
  const date = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" });
  const scan = s ? s.lastEventAt ?? s.events[0]?.at ?? null : null, reason = s?.ndr.find((x) => x.reason)?.reason;
  const parcel = s ? [
    `Courier: ${s.courier}`, `Parcel: ${STATUS_HI[s.status] ?? s.status.replace(/_/g, " ")}`,
    `Kahan jaana hai: ${[s.receiverName, s.receiverCity].filter(Boolean).join(", ") || "-"}`, `Booking: ${date(s.bookedAt)}`,
    scan ? `Aakhri scan: ${when(scan)}${s.lastLocation ? `, ${s.lastLocation}` : ""}` : "Aakhri scan: abhi koi scan nahi",
    s.etaDate && !s.deliveredAt ? `Delivery ki date: ${date(s.etaDate)}${s.etaDate < now ? " (nikal chuki hai)" : ""}` : "",
    reason ? `Delivery na hone ki wajah: ${reason}` : "", s.paymentType === "cod" ? `COD: ₹${(s.codAmountPaise / 100).toLocaleString("en-IN")}` : "",
  ] : [];
  try {
    const { aiReady, ownerBrief } = await import("@/server/support-agent/ai");
    if (!(await aiReady())) return { parcel, brief: null };
    const { accountFacts, complaintBrief } = await import("@/server/support-agent/agent");
    const E = schema.partnerEscalations;
    const [esc] = s ? await (await getDb()).select().from(E).where(eq(E.shipmentId, s.shipmentId)).orderBy(desc(E.createdAt)).limit(1) : [];
    // a call or a call-back has its own reason: only mails about the ticket itself share the text
    const ticketId = n.ticketId && f.ticket ? n.ticketId : null, newest = f.msgs?.at(-1);
    const state = [newest?.id, f.msgs?.length, s?.status, s?.lastEventAt?.getTime(), s?.lastLocation, esc?.id, esc?.status].map((x) => x ?? "").join("|");
    const before = ticketId ? await savedBrief(ticketId, state, now) : null;
    if (before) return { parcel, brief: before };
    const ask = ownerBrief({
      reason: OWNER_CALL_REASONS[n.reason].title, note: [n.why, ...f.about].filter(Boolean).join(" · ") || null, now, category: f.ticket ? categoryLabel(f.ticket.category) : null,
      facts: s ? factSheet(s, now) : null, complaint: esc ? await complaintBrief(esc) : null, account: await accountFacts(f.orgId), recent: s ? null : await recentShipments(f.orgId, 10),
      messages: (f.msgs ?? []).map((m) => ({ who: m.authorKind === "customer" ? "customer" as const : "support" as const, at: m.createdAt, text: m.body.trim() || "(sent a file or a voice message)" })),
    });
    // the mail is urgent: without an explanation in a minute it goes with the parcel and the customer's words
    let t: ReturnType<typeof setTimeout> | undefined;
    const brief = await Promise.race([ask, new Promise<null>((r) => { t = setTimeout(() => r(null), 60_000); })]).finally(() => clearTimeout(t));
    if (brief && ticketId) await saveBrief(ticketId, { state, at: now.toISOString(), brief }, now);
    return { parcel, brief };
  } catch (e) { console.error("[owner call] brief", (e as Error).message); return { parcel, brief: null }; }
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
  // a promise to the customer has its own plan of mails: never held back by another mail
  if (n.promise) { /* always */ }
  else if (gone.includes(n.reason) || (gone.length && !OWNER_CALL_STRONG.includes(n.reason))) return "told already";

  const base = OWNER_CALL_REASONS[n.reason], again = n.promise && n.promise.step > 0 ? n.promise : null;
  const r = again ? { ...base, title: `Reminder ${again.step}: ${again.hours} ghante se grahak aapke jawab ka intezaar kar raha hai` } : base;
  // the phone rings at once; the mail with the whole problem follows. The key keeps a retried mail from ringing again.
  const slot = n.promise ? `${n.promise.key}_${n.promise.step}` : Math.floor(now.getTime() / (OWNER_CALL_QUIET_H * H));
  try {
    const { enqueue } = await import("@/server/jobs/runner");
    const words = (n.why?.trim() || f.msgs?.filter((m) => m.authorKind === "customer").at(-1)?.body.trim() || f.about.filter(Boolean).join(" · ") || r.next).replace(/\s+/g, " ");
    await enqueue("owner.alert", { title: `🔔 ${f.business}: ${r.title}`, body: words.slice(0, 220), url: (f.ticket && n.ticketId ? f.chat : f.list ?? f.chat ?? "/admin/")!.replace(/^https?:\/\/[^/]+/, ""), id: f.key }, { dedupeKey: `owner.alert:${f.key}:${n.reason}:${slot}` });
  } catch (e) { console.error("[owner alert] queue", (e as Error).message); }
  const { parcel, brief } = await explain(n, f, now);
  const unknown = !brief && !n.ticketId && !f.said;
  const { retryEmail, sendEmail } = await import("@/server/email/service");
  const vars: Record<string, string> = {
    customer_name: f.business, reason: r.title, why: brief?.problem || `${n.why?.trim().slice(0, 500) || `${r.title}.`}${unknown ? " Grahak ne abhi problem nahi batayi hai." : ""}`,
    so_far_block: brief?.soFar ? `Ab tak kya hua:\n${brief.soFar}` : "", next_step: brief?.say || n.next?.trim().slice(0, 400) || r.next,
    message_block: f.said ? `Grahak ne likha:\n${f.said.slice(0, 1400)}` : "",
    call_link: f.mobile ? `tel:+91${f.mobile}` : "", whatsapp_link: f.mobile ? ownerCallWhatsApp(f.mobile, f.ref) : "", chat_link: f.chat ?? "", list_link: f.list ?? "",
    done_link: n.promise && f.ticket ? (await import("@/server/owner-promise")).promiseDoneLink(appUrl(), f.ticket.id) : "",
    reminder_note: n.promise ? "Jab tak grahak ko jawab nahi milta, reminder aate rahenge: 2, 3 aur 4 ghante par, phir har 2 ghante par (raat 10 se subah 8 tak nahi). Support chat mein jawab dete hi reminder apne aap band ho jayenge. Phone par baat kar li ho to “Ho gaya” dabaiye." : "",
    details_title: "Grahak ki jaankari",
    details_block: [`Company: ${f.business}`, f.person && f.person !== f.business ? `Naam: ${f.person}` : "", `Mobile: ${f.mobile ? `+91 ${f.mobile}` : "number nahi mila"}`, ...f.about, ...parcel].filter(Boolean).map((x) => x.replace(/[\r\n]+/g, " ")).join("\n"),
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
