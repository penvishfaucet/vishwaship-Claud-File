import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, lte, ne, notInArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { hideProviders } from "@/server/customer-safe";
import { queueOwnerCall } from "@/server/owner-call";
import { handledAt, watchPromise } from "@/server/owner-promise";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { categoryLabel, STATE_LABEL, type TicketCare, whyOpen } from "@/lib/support";
import { CHAT_CATEGORY } from "@/lib/support-chat";
import { ticketStates } from "@/server/support/state";
import { type IssueType, partnerLabel, reminderLimit } from "@/lib/support-agent";
import { aiReady, reviewTicket } from "./ai";
import { AGENT_USER, accountFacts, autoSend, complaintBrief, customerName, getAgentSettings, handleTicket, raiseWithPartner, setEscalationStatus, staffAlert } from "./agent";
import { cancelNote, factSheet, shipmentFacts } from "./context";
import { pickupNote } from "./pickup-timing";
import { ENDED_ISSUES, provedText, refreshForTickets, ticketProof, TRACKED_BOXES } from "./verify";

/**
 * Every ticket is carried to closed (owner 2026-12-16). A ticket nobody has written on for a day is read again with
 * today's tracking and the courier's mails: solved → the customer is told and it is marked Solved; not solved → the
 * agent chases whoever it waits for (customer or courier) and records why it is still open and the next step.
 * A Solved ticket the customer does not answer is Closed after three days. What only a person can do goes to staff.
 */
const H = 3600_000;
const IDLE_H = 24, CUSTOMER_H = 48, NEWS_H = 3, CLOSE_H = 72, MAX_NUDGES = 2, TALKING_H = 0.5, MAX_SOLVED = 30;
/** Money decisions: only staff (or their own flow) settle these. */
const STAFF_ONLY: Record<string, { why: string; next: string }> = {
  wallet_recharge: { why: "Manual recharge is waiting for approval", next: "Check the payment in Recharges and approve or reject it" },
  secure_claim: { why: "Insurance claim is waiting for a decision", next: "Open the claim on this ticket and settle or reject it" },
};
const T = schema.tickets, M = schema.ticketMessages, E = schema.partnerEscalations;
type Ticket = typeof T.$inferSelect;
const isNote = (clientId: string | null) => !!clientId && (clientId.startsWith("ack_") || clientId.startsWith("raised_"));

/** The messages without our automatic notes. A ticket our team opened may hold nothing but such a note: then the note is what is there. */
async function conversation(id: string) {
  const all = await (await getDb()).select().from(M).where(eq(M.ticketId, id)).orderBy(asc(M.createdAt));
  const real = all.filter((m) => !isNote(m.clientId));
  return real.length ? real : all;
}

const noAnswerText = (language: string, chat: boolean) => (chat ? noAnswerChat(language) : noAnswerTicket(language));
const noAnswerChat = (language: string) => /hinglish/i.test(language)
  ? "Aapka jawab nahi aaya, to abhi ke liye ise solved mark kar rahe hain.\n\nProblem abhi bhi ho to yahin likh dijiye, hum phir se dekh lenge."
  : /hindi/i.test(language)
    ? "आपका जवाब नहीं आया, तो अभी के लिए इसे solved कर रहे हैं।\n\nसमस्या अब भी हो तो यहीं लिख दीजिए, हम फिर से देख लेंगे।"
    : "We have not heard back from you, so we are marking this as solved for now.\n\nIf you still need help, just write here and we will pick it up again.";
const noAnswerTicket = (language: string) => /hinglish/i.test(language)
  ? "Namaste,\n\nIs ticket par aapse maangi gayi jaankari humein abhi tak nahi mili hai, isliye hum ise Solved mark kar rahe hain.\n\nAgar samasya abhi bhi hai, to bas isi ticket par reply kar dijiye. Ticket dobara khul jayega aur hum aage kaam karenge.\n\nWarm regards,\nVishwaship Support Team"
  : /hindi/i.test(language)
    ? "नमस्ते,\n\nहमें इस टिकट पर आपसे माँगी गई जानकारी अभी तक नहीं मिली है, इसलिए हम इसे Solved कर रहे हैं।\n\nअगर समस्या अब भी है, तो बस इसी टिकट पर जवाब लिख दीजिए। टिकट दोबारा खुल जाएगा और हम आगे काम करेंगे।\n\nसादर,\nVishwaship Support Team"
    : "Hello,\n\nWe have not received the details we asked for on this ticket, so we are marking it as Solved.\n\nIf you still need help, simply reply on this ticket. It will open again and we will continue from there.\n\nWarm regards,\nVishwaship Support Team";

async function isHeld(messageId: string) {
  const X = schema.supportAgentMessages;
  const [m] = await (await getDb()).select({ s: X.status }).from(X).where(eq(X.id, messageId));
  return m?.s === "held";
}

/** `hindi`: the same reason for the owner's mail. */
async function save(t: Ticket, care: TicketCare, hindi?: { why: string; next: string }) {
  const db = await getDb();
  const was = (t.care as TicketCare | null)?.on;
  await db.update(T).set({ care }).where(eq(T.id, t.id));
  if (care.on === "team" && was !== "team") await staffAlert(`Ticket ${t.number} needs you: ${care.why}`.slice(0, 200), `/admin/tickets/?open=${t.id}`);
  if (care.on === "team" && was !== "team" && t.category !== "wallet_recharge") await queueOwnerCall({ reason: "team", ticketId: t.id, ...hindi });
  if (care.on === "team") await watchPromise(t.id, { force: true });
}

async function post(t: Ticket, body: string, status?: "resolved") {
  const { addMessage } = await import("@/server/support/tickets");
  await addMessage({ ticketId: t.id, userId: AGENT_USER, authorKind: "staff", body: hideProviders(body), clientId: newId("carry"), status });
  const db = await getDb();
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: t.orgId, kind: "ticket", title: `Ticket ${t.number} ${status ? "is solved" : "has an update"}`, href: `/portal/support/${t.id}/` });
}

/** What else is going on with this customer: their other tickets of the last 30 days and their newest shipments. */
async function otherNews(t: Ticket, now: Date) {
  const db = await getDb(), S = schema.shipments;
  const tickets = await db.select().from(T).where(and(eq(T.orgId, t.orgId), ne(T.id, t.id), sql`${T.updatedAt} > ${new Date(now.getTime() - 30 * 24 * H).toISOString()}::timestamptz`)).orderBy(desc(T.updatedAt)).limit(6);
  const states = await ticketStates(tickets);
  const ships = await db.select({ awb: S.awb, courier: S.carrierName, status: S.status, at: S.createdAt }).from(S).where(eq(S.orgId, t.orgId)).orderBy(desc(S.createdAt)).limit(6);
  const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" });
  return [
    ...tickets.map((x) => `- Ticket ${x.number} (${categoryLabel(x.category)}${x.awb ? `, AWB ${x.awb}` : ""}): ${STATE_LABEL[states.get(x.id)!]}${whyOpen(x, states.get(x.id)!) ? `. ${whyOpen(x, states.get(x.id)!)!.why}` : ""}`),
    ...ships.map((s) => `- Shipment ${s.awb ?? "(no AWB)"} · ${s.courier} · booked ${day(s.at)} · ${s.status.replace(/_/g, " ")}`),
  ].join("\n") || null;
}

/**
 * The AWB's own tracking shows that the problem is gone: the customer is told and the ticket is Solved, whatever the courier
 * partner has or has not answered (owner 2026-12-31). Null when the tracking does not settle it.
 */
export async function solveByTracking(t: Ticket, now = new Date()) {
  if (t.status === "resolved" || t.status === "closed" || STAFF_ONLY[t.category]) return null;
  const db = await getDb();
  const msgs = await conversation(t.id);
  const p = await ticketProof(t, msgs);
  if (p?.verdict !== "solved") return null;
  // somebody of our team is writing with the customer right now
  const last = msgs.at(-1);
  if (last?.authorKind === "staff" && !last.authorUserId.startsWith("system:") && now.getTime() - last.createdAt.getTime() < TALKING_H * H) return null;
  const said = msgs.filter((m) => m.authorKind === "customer").slice(-3).map((m) => m.body).join("\n");
  const { addMessage } = await import("@/server/support/tickets");
  const r = await addMessage({ ticketId: t.id, userId: AGENT_USER, authorKind: "staff", body: provedText(p, t.awb ?? "", said), clientId: `proof_${p.kind}_${p.at.getTime()}`, status: "resolved" });
  if (r.replay) return null;
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: t.orgId, kind: "ticket", title: `Ticket ${t.number} is solved`, href: `/portal/support/${t.id}/` });
  const why = p.kind === "picked_up" ? "Tracking shows the parcel was picked up" : p.kind === "status_fixed" ? "Our status now shows Delivered" : "Tracking shows the parcel was delivered";
  await db.update(T).set({ care: { at: now.toISOString(), on: "customer", why, next: "Closes by itself after 3 days", nudges: 0, ship: p.status } satisfies TicketCare }).where(eq(T.id, t.id));
  // no more reminders to the courier partner about it
  const open = await db.select({ id: E.id }).from(E).where(and(eq(E.shipmentId, t.shipmentId!), inArray(E.status, ["awaiting_reply", "replied"]), inArray(E.issueType, ENDED_ISSUES[p.kind])));
  for (const e of open) await setEscalationStatus(e.id, "resolved", AGENT_USER);
  await audit({ actorKind: "system", orgId: t.orgId, action: "support_agent.ticket_solved", targetType: "ticket", targetId: t.id, details: { why, by: "tracking", at: p.at.toISOString() } });
  return p.kind;
}

/** Every open ticket about a parcel against the parcel's status today. No AI: it works when Claude is down too. */
export async function verifyTickets(now = new Date()) {
  const db = await getDb();
  const rows = await db.select().from(T).where(and(notInArray(T.status, ["resolved", "closed"]), isNotNull(T.shipmentId), inArray(T.box, TRACKED_BOXES))).orderBy(asc(T.updatedAt)).limit(500);
  const asked = await refreshForTickets([...new Set(rows.map((t) => t.shipmentId!))], now);
  let solved = 0;
  for (const t of rows) {
    if (solved >= MAX_SOLVED) break;
    try { if (await solveByTracking(t, now)) solved++; } catch (e) { console.error("[verify]", t.number, (e as Error).message); }
  }
  return { checked: rows.length, asked, solved };
}

/** One ticket, one step towards closed. `force` (staff pressed "Check now") does not wait for the quiet period. */
export async function carryTicket(id: string, opts: { force?: boolean; now?: Date } = {}): Promise<string> {
  const now = opts.now ?? new Date(), settings = await getAgentSettings(), db = await getDb();
  const [t] = await db.select().from(T).where(eq(T.id, id));
  if (!t || t.status === "closed" || t.status === "resolved") return "done";
  const old = t.care as TicketCare | null, at = now.toISOString();
  const fixed = STAFF_ONLY[t.category];
  if (fixed) {
    if (old?.why !== fixed.why) await save(t, { at, on: "team", ...fixed, nudges: 0 });
    return "team";
  }
  const msgs = await conversation(id);
  const last = msgs.at(-1);
  if (!last) return "empty";

  if ((settings.mode === "auto" || settings.customerAutoReply) && (await solveByTracking(t, now))) return "solved";

  // the customer is waiting for an answer: that comes before everything else
  if (last.authorKind === "customer") {
    if (!opts.force && now.getTime() - last.createdAt.getTime() < 20 * 60_000) return "fresh";
    let r = "failed";
    try { r = (await handleTicket(id)).status; } catch (e) { console.error("[carry] answer", t.number, (e as Error).message); }
    if (r === "sent" || r === "superseded" || r === "waiting" || r === "answered") return r;
    await save(t, { at, on: "team", why: "The customer is waiting and the AI answer did not go out", next: "Read the ticket and reply, or check Support Agent → To approve", nudges: 0 }, { why: "Grahak intezaar kar raha hai aur AI ka jawab us tak nahi pahuncha.", next: "Support chat kholkar jawab dijiye ya grahak ko call kar lijiye." });
    return "team";
  }

  const [esc] = await db.select().from(E).where(t.shipmentId ? sql`(${E.ticketId} = ${id} or ${E.shipmentId} = ${t.shipmentId})` : eq(E.ticketId, id)).orderBy(desc(E.createdAt)).limit(1);
  const [ship] = t.shipmentId ? await db.select({ status: schema.shipments.status }).from(schema.shipments).where(eq(schema.shipments.id, t.shipmentId)) : [];
  const idleH = (now.getTime() - last.createdAt.getTime()) / H, sinceH = old ? (now.getTime() - Date.parse(old.at)) / H : Infinity;
  const news = !!old && ((old.ship ?? null) !== (ship?.status ?? null) || (old.esc ?? null) !== (esc?.status ?? null));
  // the tracking says it is over but the customer said more: read now, once for this status
  const look = (old?.ship ?? null) !== (ship?.status ?? null) && (await ticketProof(t, msgs))?.verdict === "look";
  const wait = look ? TALKING_H : news ? NEWS_H : old?.on === "customer" ? CUSTOMER_H : IDLE_H;
  if (!opts.force && (idleH < wait || sinceH < wait)) return "not_due";
  if (!(await aiReady())) return "no_ai";

  // claimed before the AI call: two runs never work on the same ticket
  const claim = { ...(old ?? { on: "courier" as const, why: "", next: "", nudges: 0 }), at };
  const won = await db.update(T).set({ care: claim }).where(and(eq(T.id, id), sql`coalesce(${T.care}->>'at', '') = ${old?.at ?? ""}`)).returning({ id: T.id });
  if (!won.length) return "busy";
  let wrote = false; // once something has been sent, a later failure must not make the next run send it again
  try {
    const f = t.shipmentId ? await shipmentFacts(t.shipmentId, { refresh: true }) : null;
    const lastCustomer = msgs.filter((m) => m.authorKind === "customer").at(-1);
    const called = await handledAt(id);
    const nudges = old && lastCustomer && lastCustomer.createdAt.getTime() < Date.parse(old.at) ? old.nudges : 0;
    const r = await reviewTicket({
      partnerMails: settings.mode === "auto" ? settings.partnerMails : "each", chat: t.category === CHAT_CATEGORY, now, category: categoryLabel(t.category), knowledge: settings.knowledge, facts: f ? factSheet(f) : null, cancelled: f ? await cancelNote(f) : null, pickup: f ? pickupNote(f, now) : null,
      partner: f ? partnerLabel(f.provider) : null, complaint: esc ? await complaintBrief(esc) : null, nudges,
      customerName: await customerName(t, lastCustomer?.authorUserId ?? null), account: await accountFacts(t.orgId), others: await otherNews(t, now),
      messages: msgs.filter((m) => m.body.trim() || (m.attachments as unknown[]).length).map((m) => ({ who: m.authorKind === "customer" ? "customer" as const : "support" as const, at: m.createdAt, text: m.body.trim() || "(sent a file)" }))
        .concat(called ? [{ who: "support" as const, at: called, text: "(Internal note, not seen by the customer: our team spoke to this customer on the phone now. Every call or answer promised before this is done; never say that a call is still pending.)" }] : []).sort((x, y) => x.at.getTime() - y.at.getTime()),
    });
    // the customer wrote while the AI was reading: their message gets its own answer
    const [newest] = await db.select({ id: M.id }).from(M).where(and(eq(M.ticketId, id), eq(M.authorKind, "customer"))).orderBy(desc(M.createdAt)).limit(1);
    if (newest && newest.id !== lastCustomer?.id) { await db.update(T).set({ care: old }).where(eq(T.id, id)); return "superseded"; }
    const care: TicketCare = { at, on: "team", why: r.why, next: r.next, nudges, ship: f?.status ?? ship?.status ?? null, esc: esc?.status ?? null };
    const speaks = settings.mode === "auto" || settings.customerAutoReply;
    const say = async (body: string, status?: "resolved") => { wrote = true; await post(t, body, status); };
    const solve = async (body: string, why: string) => {
      await say(body, "resolved");
      if (esc && (esc.status === "awaiting_reply" || esc.status === "replied")) await setEscalationStatus(esc.id, "resolved", AGENT_USER);
      await db.update(T).set({ care: { ...care, on: "customer", why, next: "Closes by itself after 3 days" } }).where(eq(T.id, id));
      await audit({ actorKind: "system", orgId: t.orgId, action: "support_agent.ticket_solved", targetType: "ticket", targetId: id, details: { why } });
      return "solved";
    };

    if (r.verdict === "solved" && r.customerMessage && speaks) return await solve(r.customerMessage, r.why);
    if (r.verdict === "customer" && speaks) {
      if (nudges >= MAX_NUDGES) return await solve(noAnswerText(r.language, t.category === CHAT_CATEGORY), `No answer from the customer after ${nudges} reminders`);
      if (r.customerMessage) await say(r.customerMessage);
      await save(t, { ...care, on: "customer", nudges: nudges + (r.customerMessage ? 1 : 0) });
      return "customer";
    }
    if (r.verdict === "courier" && f) {
      const silent = esc?.status === "awaiting_reply" && !esc.nextFollowUpAt && esc.followUps >= reminderLimit(esc.issueType, settings.maxFollowUps);
      let on: TicketCare["on"] = "courier", { why, next } = r, hindi: { why: string; next: string } | undefined;
      if (silent) {
        on = "team"; why = `${partnerLabel(f.provider)} has not answered ${esc!.followUps} reminders (complaint ${esc!.ref})`;
        next = `Call ${partnerLabel(f.provider)} about AWB ${f.awb}, then paste their answer on the complaint`;
        hindi = { why: `${partnerLabel(f.provider)} ne ${esc!.followUps} reminder ke baad bhi jawab nahi diya.`, next: `${partnerLabel(f.provider)} se AWB ${f.awb} ke baare mein baat kijiye aur grahak ko bata dijiye ki aap khud dekh rahe hain.` };
      } else if (r.partnerBody && esc?.status !== "awaiting_reply") {
        // no complaint yet, or the courier answered without fixing it: the next mail goes now
        wrote = true;
        const mail = await raiseWithPartner({ f, ticketId: id, issueType: r.issueType as IssueType, mail: { subject: r.partnerSubject, body: r.partnerBody } });
        const note = mail ? await autoSend(mail, settings) : "";
        const later = mail && !note && settings.partnerMails !== "each" ? await isHeld(mail) : false;
        if (later) { why = settings.partnerMails === "hold" ? "The courier complaint is saved but not sent: mails to courier partners are paused" : "The courier complaint goes with the next daily mail"; next = settings.partnerMails === "hold" ? "Call the courier partner or use their panel if it is urgent" : "Nothing to do, it goes by itself"; }
        if (note) { on = "team"; why = `The courier mail is not sent yet${note}`; next = "Check it in Support Agent → To approve"; hindi = { why: "Courier ko complaint ki mail abhi nahi gayi hai.", next: "Admin mein Support Agent → To approve kholkar mail bhej dijiye." }; }
      }
      if (r.customerMessage && speaks) await say(r.customerMessage);
      const [e2] = await db.select({ status: E.status }).from(E).where(and(eq(E.shipmentId, f.shipmentId), isNotNull(E.lastSentAt))).orderBy(desc(E.createdAt)).limit(1);
      await save(t, { ...care, on, why, next, esc: e2?.status ?? care.esc }, hindi);
      return on;
    }
    if (r.customerMessage && speaks && r.verdict === "team") await say(r.customerMessage);
    await save(t, care, { why: r.ownerWhy, next: r.ownerNext });
    return "team";
  } catch (e) {
    if (!wrote) await db.update(T).set({ care: old }).where(eq(T.id, id)); // the next run tries again
    throw e;
  }
}

/** Solved and quiet for three days: Closed, without another mail to the customer. */
export async function closeSolved(now = new Date()) {
  const db = await getDb();
  const rows = await db.update(T).set({ status: "closed" }).where(and(eq(T.status, "resolved"), lte(T.updatedAt, new Date(now.getTime() - CLOSE_H * H)))).returning({ id: T.id, orgId: T.orgId });
  for (const r of rows) await audit({ actorKind: "system", orgId: r.orgId, action: "support_agent.ticket_closed", targetType: "ticket", targetId: r.id, details: { afterHours: CLOSE_H } });
  return rows.length;
}

/** Every 10 minutes: takes each open ticket one step further. Customers and couriers are written to from 9 AM to 8 PM IST only. */
export async function carryTickets(now = new Date(), budgetMs = 50_000) {
  const settings = await getAgentSettings(), steps: Record<string, number> = {};
  if (!settings.enabled || !settings.carry) return { steps, closed: 0 };
  const closed = await closeSolved(now), hour = new Date(now.getTime() + 5.5 * H).getUTCHours();
  if (hour < 9 || hour >= 20) return { steps, closed };
  const db = await getDb(), start = Date.now();
  const verified = settings.mode === "auto" || settings.customerAutoReply ? await verifyTickets(now) : null;
  if (verified?.solved) steps.solved_by_tracking = verified.solved;
  const open = await db.select({ id: T.id }).from(T).where(notInArray(T.status, ["resolved", "closed"])).orderBy(asc(T.updatedAt)).limit(500);
  for (const t of open) {
    if (Date.now() - start > budgetMs) break;
    let s = "error";
    try { s = await carryTicket(t.id, { now }); } catch (e) { console.error("[carry]", t.id, (e as Error).message); }
    steps[s] = (steps[s] ?? 0) + 1;
    if (steps.error >= 3) break; // Claude is down: the next run goes on
  }
  return { steps, closed };
}
