import "server-only";
import { and, asc, eq, gt, inArray, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { CHAT_CATEGORY } from "@/lib/support-chat";
import { NOT_THE_PARCEL } from "@/lib/support-boxes";
import type { TicketCare } from "@/lib/support";
import { PRE_PICKUP } from "./pickup-timing";

/**
 * Has the problem of an open ticket already gone away (owner 2026-12-31)? Looked up from the AWB's own tracking, without
 * waiting for a reply from the courier and without AI.
 *  - "solved": the courier's scan came AFTER everything the customer wrote, and it is exactly what they were waiting for.
 *  - "look": the status says so too, but the customer wrote after the scan, or about more than this parcel's delivery. The AI
 *    reads the conversation at once instead of after a quiet day. A customer who says "not received" is never closed by rule.
 * Money, weight, loss, damage and account tickets are never judged from the tracking.
 */
type Ticket = typeof schema.tickets.$inferSelect;
type Message = { authorKind: string; body: string; attachments?: unknown; createdAt: Date };
export type Proof = { verdict: "solved" | "look"; kind: "picked_up" | "delivered" | "status_fixed" | "returned"; /** the proving scan */ at: Date; /** the date the customer is told */ on: Date; status: string };

/** Boxes whose problem the tracking can settle. */
export const TRACKED_BOXES = ["pickup", "delivery", "ndr", "wrong_transit", "not_received", "rto"];
/** Courier complaints that are over once this has happened. */
export const ENDED_ISSUES: Record<Proof["kind"], string[]> = {
  picked_up: ["pickup_delayed"],
  delivered: ["pickup_delayed", "in_transit_delayed", "delivery_delayed", "fake_attempt", "reattempt"],
  status_fixed: ["pickup_delayed", "in_transit_delayed", "delivery_delayed", "fake_attempt", "reattempt"],
  returned: ["rto_delayed", "rto_request"],
};
/** They want something besides the parcel arriving. */
const ASKS_MORE = /\bpod\b|proof|signature|sign copy|cancel|training|पीओडी|प्रूफ|कैंसल|कैंसिल|रद्द/i;
/** "5 shipments not picked up": one AWB does not speak for all of them. */
const SEVERAL = /\b([2-9]|\d{2,3}|two|three|four|five|all|both|dono|sabhi|teen|char|paanch)\s+(of\s+)?(the\s+|my\s+|our\s+)?(shipments?|parcels?|orders?|awbs?|consignments?|pickups?|packets?)\b|(दोनों|सभी|[2-9]|[०-९]+)\s*(पार्सल|ऑर्डर|शिपमेंट)/i;
/** A longer chat than this is about more than one thing: the AI reads it. */
const SHORT_CHAT = 6;

export async function ticketProof(t: Ticket, msgs: Message[]): Promise<Proof | null> {
  if (!t.shipmentId || !t.box || !TRACKED_BOXES.includes(t.box)) return null;
  // a person of our team decided that the receiver did not get it
  if (t.box === "not_received" && t.boxBy === "staff") return null;
  const db = await getDb(), S = schema.shipments, V = schema.shipmentEvents;
  const [s] = await db.select({ status: S.status, booking: S.bookingStatus, deliveredAt: S.deliveredAt }).from(S).where(and(eq(S.id, t.shipmentId), eq(S.orgId, t.orgId)));
  if (!s || s.booking !== "confirmed" || s.status === "cancelled") return null;
  // our own lines ("Pickup scheduled") are not the courier's word
  const scans = await db.select({ status: V.status, at: V.occurredAt, seen: V.createdAt }).from(V).where(and(eq(V.shipmentId, t.shipmentId), ne(V.source, "manual"))).orderBy(asc(V.occurredAt));

  const mine = msgs.filter((m) => m.authorKind === "customer");
  // opened by our own team, the customer wrote nothing: what counts is what happened after it was opened
  const asked = mine.at(-1)?.createdAt ?? t.createdAt;
  let kind: Proof["kind"], at: Date | null | undefined, on: Date | null | undefined;
  if (t.box === "pickup") {
    if (PRE_PICKUP.includes(s.status)) return null;
    const moved = scans.filter((x) => !PRE_PICKUP.includes(x.status) && x.status !== "cancelled");
    // "still not collected" written after a wrong pickup scan is answered by the next scan: the parcel really is on its way
    kind = "picked_up"; on = moved[0]?.at; at = moved.find((x) => x.at > asked)?.at ?? on;
  } else if (t.box === "rto") {
    if (s.status !== "rto_delivered") return null;
    kind = "returned"; at = scans.find((x) => x.status === "rto_delivered")?.at;
  } else {
    if (s.status !== "delivered") return null;
    const scan = scans.find((x) => x.status === "delivered");
    // "it is delivered, you still show in transit": solved when our status followed, not when the parcel arrived
    if (t.box === "wrong_transit") { kind = "status_fixed"; at = scan?.seen; }
    // "not received" too: written before the delivery scan it only meant "not here yet"; written after it, only the AI or a person decides
    else { kind = "delivered"; at = scan?.at ?? s.deliveredAt; }
  }
  if (!at) return null;

  // the AI has read this ticket and something else is owed to the customer: with this same status nothing has changed
  const care = t.care as TicketCare | null, owed = care?.on === "team" && mine.length > 0;
  if (owed && (care.ship ?? null) === s.status) return null;
  const text = [t.category === CHAT_CATEGORY ? "" : t.subject, ...mine.map((m) => m.body)].join("\n");
  const clear = !owed && kind !== "returned" && t.category !== "pod" && at > asked
    && !(t.category === CHAT_CATEGORY && mine.length > SHORT_CHAT)
    && !NOT_THE_PARCEL.test(text) && !ASKS_MORE.test(text) && !SEVERAL.test(text) && !(await namesAnother(t, mine.map((m) => m.body)));
  return { verdict: clear ? "solved" : "look", kind, at, on: on ?? at, status: s.status };
}

/** Another of the customer's parcels is named too: one parcel's good news does not end the conversation. */
async function namesAnother(t: Ticket, said: string[]) {
  const { refsInText } = await import("./agent");
  const { resolveRef } = await import("@/server/support/tickets");
  for (const ref of new Set(said.flatMap(refsInText))) {
    const r = await resolveRef(t.orgId, ref);
    if (r?.shipmentId && r.shipmentId !== t.shipmentId) return true;
  }
  return false;
}

const FRESH_MIN = 30;
/** The courier is asked again for open tickets whose parcel was not checked lately (old parcels leave the normal round). */
export async function refreshForTickets(shipmentIds: string[], now: Date, budgetMs = 15_000, max = 15) {
  if (!shipmentIds.length) return 0;
  const db = await getDb(), S = schema.shipments, start = Date.now();
  const rows = await db.select({ id: S.id, status: S.status, sync: S.lastSyncAt }).from(S).where(and(inArray(S.id, shipmentIds), eq(S.bookingStatus, "confirmed"), gt(S.createdAt, new Date(now.getTime() - 90 * 86_400_000))));
  const old = rows.filter((r) => !["delivered", "rto_delivered", "cancelled"].includes(r.status) && (!r.sync || now.getTime() - r.sync.getTime() > FRESH_MIN * 60_000));
  // a different few every time: a courier that does not answer never keeps the others waiting
  const few = old.map((r) => ({ r, k: Math.random() })).sort((a, b) => a.k - b.k).slice(0, max);
  let n = 0;
  const { refreshFromCarrier } = await import("@/server/tracking/service");
  for (const { r } of few) {
    if (Date.now() - start > budgetMs) break;
    try { await refreshFromCarrier(r.id); n++; } catch (e) { console.error("[verify] refresh", r.id, (e as Error).message); }
  }
  return n;
}

const HINGLISH = /\b(hai|hain|nahi|nhi|nahin|kab|kya|abhi|mera|meri|bhai|kaha|kahan|gaya|gya|hua|karo|kar|ho|ka|ki)\b/i;
/** What the customer reads. Same language as theirs, with the date, and always a way back. */
export function provedText(p: Proof, awb: string, said: string) {
  const day = p.on.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const lang = /[\u0900-\u097F]/.test(said) ? "hi" : HINGLISH.test(said) ? "hg" : "en";
  const done = {
    en: { picked_up: `Good news: the courier picked up your parcel AWB ${awb} on ${day}.`, delivered: `Good news: your parcel AWB ${awb} was delivered on ${day}.`, status_fixed: `The status of your parcel AWB ${awb} is now updated: it shows Delivered.` },
    hg: { picked_up: `Good news! Aapka parcel AWB ${awb} courier ne ${day} ko pickup kar liya hai.`, delivered: `Good news! Aapka parcel AWB ${awb} ${day} ko deliver ho gaya hai.`, status_fixed: `Aapke parcel AWB ${awb} ka status update ho gaya hai, ab Delivered dikh raha hai.` },
    hi: { picked_up: `खुशखबरी! आपका पार्सल AWB ${awb} courier ने ${day} को pickup कर लिया है।`, delivered: `खुशखबरी! आपका पार्सल AWB ${awb} ${day} को deliver हो गया है।`, status_fixed: `आपके पार्सल AWB ${awb} का status update हो गया है, अब Delivered दिख रहा है।` },
  }[lang][p.kind === "returned" ? "delivered" : p.kind];
  const end = {
    en: "Your issue is resolved, so we are marking this as solved.\n\nIf anything is still not right, just write here and it opens again.",
    hg: "Aapki problem solve ho gayi hai, isliye hum ise solved mark kar rahe hain.\n\nAgar abhi bhi koi dikkat ho to yahin likh dijiye, ye dobara khul jayega.",
    hi: "आपकी समस्या हल हो गई है, इसलिए हम इसे solved कर रहे हैं।\n\nअगर अब भी कोई दिक्कत हो तो यहीं लिख दीजिए, यह दोबारा खुल जाएगा।",
  }[lang];
  return `${done}\n\n${end}`;
}
