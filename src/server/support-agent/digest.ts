import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, like, lte, or, sql } from "drizzle-orm";
import { istClock } from "@/lib/pickup-guarantee";
import { type AgentSettings, CANCEL_BOT, HELPDESK_SENDERS, ISSUE_KEYS, NDR_BOT, PICKUP_BOT, knownSender, ownerCopies, parseEmails, partnerLabel } from "@/lib/support-agent";
import type { TicketAttachment } from "@/lib/support";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import type { RefundDue } from "@/server/finance/partner-refunds";
import { newId } from "@/server/util/ids";
import { accountLines, getAgentSettings, ingestPartnerReply, loadFiles, partnerMailbox, recipientsFor, staffAlert, storePartnerFiles, tellCustomerRaised } from "./agent";
import { type ShipmentFacts, shipmentFacts } from "./context";
import { amount, categoryOf, detailOf, DIGEST_CATEGORIES, type DigestCategory, digestAnswer, digestMail, type DigestIssue, type DigestRow, groupOf, DIGEST_GROUPS, isAutoAck, rowText, splitReply } from "./digest-mail";
import { type MailFile, newMessageId, sendFromMailbox } from "./mailbox";
import { pickupNotDue, PRE_PICKUP } from "./pickup-timing";

/**
 * Once a day to each courier partner, one mail per category: Pickup, Delivery, RTO, Other (owner 2026-12-29), only while
 * partnerMails is "digest". A category with nothing open sends no mail.
 *  - In it: every complaint whose mail waits ("held"), every complaint mailed before that is still not answered, and refunds
 *    their books still owe us. One row per AWB in a mail; a parcel with a delivery problem and a weight dispute
 *    stands in both mails, each with its own point. Two of our accounts at one address (Shipmozo and Plus) share the mails.
 *  - Just before sending the courier is asked for fresh tracking: solved ones are closed and left out, a parcel that is out for
 *    delivery or moved today is not complained about today.
 *  - What was sent is written on every complaint, so replies, tickets and weight disputes go on as with single mails.
 *  - The answer is taken apart by AWB (splitReply); what names no AWB goes to staff, never to customers.
 * Partners without an address stay in the panel flow. dailyPreview() shows the same mail and changes nothing.
 */
const E = schema.partnerEscalations, M = schema.supportAgentMessages, T = schema.tickets;
type Esc = typeof E.$inferSelect;
type Msg = typeof M.$inferSelect;
const H = 3600_000, DAY = 24 * H;
/** Asked for this many days; the partner was called long before (staff alert after maxFollowUps mails). */
const LIST_DAYS = 14;
const MAX_ROWS = 150, FILES_TOTAL = 10 * 1024 * 1024, TRIES = 4;
const REFRESH_MS = 60_000;
/** Still sent when the server was down at the set time, but not in the evening. */
const WINDOW_MIN = 240;
const CC_NOT_TO = (to: string[], cc: string[]) => parseEmails(cc).filter((x) => !to.includes(x));
const istDay = (d: Date) => istClock(d).toISOString().slice(0, 10);
const keyOf = (to: string[]) => createHash("sha256").update([...to].sort().join(",")).digest("hex").slice(0, 16);

/** Stands on its own next to the request what to do with the parcel; of those only the newest counts. */
const EXTRA = new Set<string>(["weight_dispute", "cod_remittance", "pod_request", "damaged", "delivered_not_received"]);

// ------------------------------------------------------------------ is it still a problem?

type State = "open" | "later" | "solved";
/** `since`: when it was reported. "later" = true, but nothing to ask today. */
export function issueState(issue: DigestIssue, f: ShipmentFacts, since: Date, now: Date): State {
  const st = f.status, cancelled = st === "cancelled" || f.bookingStatus !== "confirmed", rto = st.startsWith("rto"), done = st === "delivered";
  if (issue === "weight_dispute") return !f.weight.length || f.weight.some((w) => w.status === "disputed") ? "open" : "solved";
  if (["cod_remittance", "pod_request", "damaged", "delivered_not_received"].includes(issue)) return "open";
  if (cancelled) return "solved";
  if (issue === "pickup_delayed") return !PRE_PICKUP.includes(st) ? "solved" : pickupNotDue(f, now) ? "later" : "open";
  if (issue === "cancel_request") return PRE_PICKUP.includes(st) ? "open" : "solved";
  if (issue === "rto_delayed") return done || st === "rto_delivered" ? "solved" : "open";
  if (issue === "rto_request") return done || rto ? "solved" : "open";
  if (issue === "other") return (done && !!f.deliveredAt && f.deliveredAt > since) || st === "rto_delivered" ? "solved" : "open";
  if (done || rto) return "solved";
  if (st === "out_for_delivery") return "later";
  const last = f.lastEventAt ?? f.events[0]?.at;
  if (issue === "in_transit_delayed" && last && now.getTime() - last.getTime() < DAY && last > since) return "later";
  return "open";
}

const stamp = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" });
const kg = (g: number) => `${(g / 1000).toFixed(2)} kg`;
function problemText(issue: DigestIssue, f: ShipmentFacts): string {
  const last = f.lastEventAt ?? f.events[0]?.at, scan = last ? `Last scan ${stamp(last)}${f.lastLocation ? `, ${f.lastLocation}` : ""}.` : "No scan yet.";
  const ndr = f.ndr.find((n) => n.kind === "ndr"), w = f.weight.find((x) => x.status === "disputed") ?? f.weight[0];
  switch (issue) {
    case "cancel_request": return "Our customer cancelled this order, but it is still active in your system.";
    case "pickup_delayed": return `Not picked up. No pickup scan since the booking${f.pickupDate ? `, pickup was due on ${stamp(f.pickupDate)}` : ""}.`;
    case "reattempt": return `Delivery failed${ndr?.reason ? `: ${ndr.reason}` : ""}. The consignee wants the parcel. ${scan}`;
    case "fake_attempt": return `Failed attempt on record, but the consignee says nobody came. ${scan}`;
    case "delivered_not_received": return "Marked delivered, but the consignee has not received it.";
    case "in_transit_delayed": return `Not moving. ${scan}`;
    case "delivery_delayed": return `Delivery is late${f.etaDate ? `, promised for ${stamp(f.etaDate)}` : ""}. ${scan}`;
    case "lost": return `No movement, the parcel must be traced. ${scan}`;
    case "rto_delayed": return `The return has not reached the seller. ${scan}`;
    case "weight_dispute": return w ? `You billed ${kg(w.carrierGrams)}, the booked weight is ${kg(w.declaredGrams)}.` : "We dispute the charged weight.";
    case "damaged": return "The parcel arrived damaged or with items missing.";
    case "cod_remittance": return `COD amount not received${f.codAmountPaise ? ` (${amount(f.codAmountPaise)})` : ""}.`;
    case "pod_request": return "Proof of delivery needed.";
    case "rto_request": return `The seller wants this parcel back. ${scan}`;
    default: return `Open question from our customer. ${scan}`;
  }
}

// ------------------------------------------------------------------ what goes in

type Item = { esc: Esc; held: Msg[]; use: Msg[]; drop: Msg[] };
type Line = DigestRow["lines"][number] & { item: Item | null };
/** One parcel in one mail. `items[].use`: only the waiting mails about this category. */
type Entry = { category: DigestCategory; row: DigestRow; shipmentId: string; provider: string; items: Item[]; refund: RefundDue | null; files: TicketAttachment[]; cc: string[] };
export type Digest = { key: string; to: string[]; cc: string[]; providers: string[]; entries: Entry[]; later: string[]; solved: Array<Item & { why: string }>; shipmentIds: string[] };

const files = (m: Msg) => (m.attachments as TicketAttachment[] | null) ?? [];
/** Their mails are fixed texts: only the labelled lines (new address, phone, correct weight) are taken from them. */
const BOTS: string[] = [PICKUP_BOT, CANCEL_BOT, NDR_BOT];
const KNOWN = new Set<string>(ISSUE_KEYS);
const known = (i: string) => (KNOWN.has(i) ? i : "other") as DigestIssue;
const issueOf = (m: Msg, e: Esc) => known(m.issueType ?? e.issueType);

/** Everything that is open now, per partner address. Reads only. */
export async function collectDigests(now = new Date(), settings?: AgentSettings): Promise<Digest[]> {
  const db = await getDb(), s = settings ?? (await getAgentSettings());
  const heldRows = await db.select({ e: E, m: M }).from(M).innerJoin(E, eq(E.id, M.escalationId)).where(eq(M.status, "held")).orderBy(M.createdAt);
  // mailed before, no answer: again, unless a person has to look in the partner's panel
  const chase = await db.select().from(E).where(and(eq(E.status, "awaiting_reply"), isNotNull(E.lastSentAt), or(lte(E.nextFollowUpAt, new Date(now.getTime() + 2 * H)), sql`${E.nextFollowUpAt} is null`),
    sql`${E.createdAt} > ${new Date(now.getTime() - LIST_DAYS * DAY).toISOString()}::timestamptz`,
    sql`exists (select 1 from support_agent_messages m where m.escalation_id = ${E.id} and m.kind in ('partner_email', 'partner_followup', 'partner_update') and m.status = 'sent' and jsonb_array_length(m.to_emails) > 0)`)).limit(1000);
  const items = new Map<string, Item>();
  for (const { e, m } of heldRows) { const x = items.get(e.id) ?? { esc: e, held: [], use: [], drop: [] }; x.held.push(m); items.set(e.id, x); }
  for (const e of chase) if (!items.has(e.id)) items.set(e.id, { esc: e, held: [], use: [], drop: [] });
  const refunds = await (await import("@/server/finance/partner-refunds")).refundsToAsk(now);

  const all = [...items.values()].filter((x) => x.esc.shipmentId), ids = all.map((x) => x.esc.id);
  const sentIssues = ids.length ? await db.selectDistinct({ id: M.escalationId, issue: M.issueType }).from(M).where(and(inArray(M.escalationId, ids), eq(M.status, "sent"), eq(M.direction, "out"), isNotNull(M.issueType), sql`${M.kind} <> 'customer_reply'`)) : [];
  const tids = [...new Set(all.map((x) => x.esc.ticketId).filter((x): x is string => !!x))];
  const doneTickets = new Set((tids.length ? await db.select({ id: T.id }).from(T).where(and(inArray(T.id, tids), inArray(T.status, ["resolved", "closed"]))) : []).map((t) => t.id));

  const out = new Map<string, Digest>(), routes = new Map<string, { to: string[]; cc: string[] }>();
  const route = async (provider: string, carrier: string | null) => {
    const k = `${provider}|${carrier ?? ""}`;
    let r = routes.get(k);
    if (!r) { r = await recipientsFor(provider, null); if (!r.to.length && carrier) r = await recipientsFor(provider, carrier); routes.set(k, r); }
    return r;
  };
  const digest = (to: string[], cc: string[], provider: string) => {
    const key = keyOf(to), d = out.get(key) ?? { key, to, cc: [], providers: [], entries: [], later: [], solved: [], shipmentIds: [] };
    d.cc = CC_NOT_TO(to, [...d.cc, ...cc]);
    if (!d.providers.includes(provider)) d.providers.push(provider);
    out.set(key, d);
    return d;
  };

  const byShip = new Map<string, Item[]>();
  for (const x of all) byShip.set(x.esc.shipmentId!, [...(byShip.get(x.esc.shipmentId!) ?? []), x]);
  for (const r of refunds) if (!byShip.has(r.shipmentId)) byShip.set(r.shipmentId, []);

  for (const [shipmentId, list] of byShip) {
    const f = await shipmentFacts(shipmentId), refund = refunds.find((r) => r.shipmentId === shipmentId) ?? null;
    if (!f) continue;
    const provider = f.provider, base = await route(provider, f.carrierCode);
    const own = parseEmails(list.flatMap((x) => x.held).flatMap((m) => m.toEmails as string[])), to = base.to.length ? base.to : own;
    if (!to.length) continue;
    const d = digest(to, base.cc, provider);
    d.shipmentIds.push(shipmentId);

    // every open point about this parcel, newest first
    type Point = { issue: DigestIssue; at: Date; item: Item; msg: Msg | null };
    const points: Point[] = [];
    for (const x of list) {
      for (const m of x.held) points.push({ issue: issueOf(m, x.esc), at: m.createdAt, item: x, msg: m });
      if (x.esc.lastSentAt) for (const issue of new Set([x.esc.issueType, ...sentIssues.filter((i) => i.id === x.esc.id).map((i) => i.issue!)].map(known)))
        if (!points.some((p) => p.item === x && p.issue === issue)) points.push({ issue, at: x.esc.lastSentAt, item: x, msg: null });
    }
    points.sort((a, b) => b.at.getTime() - a.at.getTime());
    const open: Point[] = [];
    let later = false, move = false;
    for (const p of points) {
      let st = issueState(p.issue, f, p.item.esc.createdAt, now);
      // the customer's ticket is solved: only money and a running cancellation go on
      if (st !== "solved" && !["weight_dispute", "cod_remittance", "cancel_request", "pickup_delayed"].includes(p.issue) && p.item.esc.ticketId && doneTickets.has(p.item.esc.ticketId)) st = "solved";
      const same = open.some((o) => o.issue === p.issue);
      if (st === "solved" || (!EXTRA.has(p.issue) && move)) { if (p.msg) p.item.drop.push(p.msg); continue; }
      if (!EXTRA.has(p.issue)) move = true;
      if (st === "later") { later = true; continue; }
      if (p.msg) p.item.use.push(p.msg);
      if (!same) open.push(p);
    }
    const live = new Set(open.map((p) => p.item));
    for (const x of list) if (!live.has(x) && x.held.every((m) => x.drop.includes(m))) {
      const waits = points.some((p) => p.item === x && !p.msg && issueState(p.issue, f, x.esc.createdAt, now) === "later");
      if (!waits) d.solved.push({ ...x, why: points.some((p) => p.item === x && issueState(p.issue, f, x.esc.createdAt, now) !== "solved") ? (x.esc.ticketId && doneTickets.has(x.esc.ticketId) ? "The customer's ticket is solved" : "Replaced by a newer request")
        : f.status === "delivered" ? "Delivered" : f.status === "cancelled" || f.bookingStatus !== "confirmed" ? "The booking was cancelled" : `Solved: ${f.status.replace(/_/g, " ")}` });
    }
    const lines: Line[] = open.map((p) => ({ issue: p.issue, problem: problemText(p.issue, f), item: p.item }));
    if (refund) lines.push({ issue: "refund", problem: `Cancelled, but the shipping charge of ${amount(refund.paise)} has not come back to our wallet.`, item: null });
    if (!lines.length) { if (later) d.later.push(f.awb); continue; }
    lines.sort((a, b) => rank(a.issue) - rank(b.issue));
    for (const { key: category } of DIGEST_CATEGORIES) {
      const here = lines.filter((l) => categoryOf(l.issue) === category);
      if (!here.length) continue;
      const mine = (x: Item) => x.use.filter((m) => categoryOf(issueOf(m, x.esc)) === category);
      const parts = [...live].filter((x) => here.some((l) => l.item === x) || mine(x).length).map((x) => ({ ...x, use: mine(x) })), use = parts.flatMap((x) => x.use);
      const details = use.map((m) => detailOf(m.body, f.awb, !BOTS.includes(m.createdBy ?? ""), [s.signature, accountLines(provider, s) ?? ""])).filter(Boolean);
      const attach = use.flatMap(files).filter((x, i, l) => l.findIndex((y) => y.key === x.key) === i);
      const from = Math.min(...parts.map((x) => x.esc.createdAt.getTime()), now.getTime());
      d.entries.push({
        category, shipmentId, provider, items: parts, refund: here.some((l) => l.issue === "refund") ? refund : null, files: attach, cc: CC_NOT_TO(to, use.flatMap((m) => m.toEmails as string[])),
        row: { awb: f.awb, aliases: [f.lrNumber, f.orderNumber, f.providerOrderRef].filter((x): x is string => !!x && x !== f.awb), courier: f.courier, orderNumber: f.orderNumber, orderRef: f.providerOrderRef, bookedAt: f.bookedAt,
          daysOpen: Math.round((Date.parse(istDay(now)) - Date.parse(istDay(new Date(from)))) / DAY), lines: here.map(({ issue, problem }) => ({ issue, problem })), detail: [...new Set(details)].join(" "), files: attach.length, theirRef: parts.map((x) => x.esc.partnerRef).find(Boolean) ?? null },
      });
    }
  }
  for (const d of out.values()) d.entries.sort((a, b) => rank(a.row.lines[0].issue) - rank(b.row.lines[0].issue) || b.row.daysOpen - a.row.daysOpen);
  return [...out.values()].sort((a, b) => b.entries.length - a.entries.length);
}
const rank = (i: DigestIssue) => DIGEST_GROUPS.findIndex((g) => g.key === groupOf(i));
/** The mails of one partner, one per category. A waiting mail meant for another desk (Delhivery's weight team) puts that desk in CC. */
function mailsOf(d: Digest) {
  return DIGEST_CATEGORIES.map((c) => { const all = d.entries.filter((x) => x.category === c.key), entries = all.slice(0, MAX_ROWS); return { ...c, entries, more: all.length - entries.length, cc: CC_NOT_TO(d.to, [...d.cc, ...entries.flatMap((x) => x.cc)]) }; }).filter((m) => m.entries.length);
}
type CategoryMail = ReturnType<typeof mailsOf>[number];
const accounts = (d: Digest, s: AgentSettings) => [...new Set(d.providers.map((p) => { const l = accountLines(p, s); return l && d.providers.length > 1 ? `${partnerLabel(p)}:\n${l}` : l; }).filter((x): x is string => !!x))].join("\n\n") || null;

/** Admin → Support Agent → Daily mail: the mails as they would leave now, from the tracking already stored. Sends and saves nothing. */
export async function dailyPreview(now = new Date()) {
  const s = await getAgentSettings();
  return (await collectDigests(now, s)).map((d) => ({ key: d.key, name: d.providers.map(partnerLabel).join(" + "), to: d.to, rows: new Set(d.entries.map((x) => x.shipmentId)).size, solved: d.solved.length, later: d.later,
    mails: mailsOf(d).map((m) => ({ category: m.key, title: m.title, rows: m.entries.length, more: m.more, cc: [...m.cc, ...ownerCopies(s, [...d.to, ...m.cc])],
      ...digestMail({ category: m.key, rows: m.entries.map((x) => x.row), ref: "VSD-PREVIEW", now, account: accounts(d, s), signature: s.signature }) })) }));
}

// ------------------------------------------------------------------ sending

const on = (s: AgentSettings) => s.enabled && s.mode === "auto" && s.partnerMails === "digest";

/** Is the daily mail due? From the set time for four hours, and never on the switch itself: the next set time after it. */
export function digestDue(s: Pick<AgentSettings, "digestAt" | "digestSince">, now: Date) {
  const at = new Date(`${istDay(now)}T${s.digestAt}:00+05:30`).getTime();
  return now.getTime() >= at && now.getTime() < at + WINDOW_MIN * 60_000 && (!s.digestSince || new Date(s.digestSince).getTime() <= at);
}

/** Job support.digest, once a day: one job for each partner that has something open. */
export async function startDigests(now = new Date()) {
  const s = await getAgentSettings();
  if (!on(s) || !digestDue(s, now)) return 0;
  const { enqueue } = await import("@/server/jobs/runner"), day = istDay(now);
  const list = await collectDigests(now, s);
  for (const d of list) await enqueue("support.digest_send", { key: d.key, day }, { dedupeKey: `support.digest_send:${day}:${d.key}` });
  return list.length;
}

/** The parcels of this mail, asked from the courier again: five at a time, as many as fit in a minute (the rest is polled all day anyway). */
async function refresh(ids: string[]) {
  const { refreshFromCarrier } = await import("@/server/tracking/service"), until = Date.now() + REFRESH_MS, q = [...new Set(ids)];
  const lane = async () => { while (q.length && Date.now() < until) { const id = q.shift()!; try { await Promise.race([refreshFromCarrier(id), new Promise((r) => setTimeout(r, 12_000))]); } catch (e) { console.error("[daily mail] refresh", id, (e as Error).message); } } };
  await Promise.all(Array.from({ length: process.env.DATABASE_URL ? 5 : 1 }, lane));
}

type Outcome = "sent" | "nothing" | "off" | "already" | "retry" | "failed";
/** Job support.digest_send: the mails of one partner. "retry" = the mailbox did not take one of them, try that one again soon. */
export async function sendDigest(key: string, day: string, now = new Date()): Promise<Outcome> {
  const s = await getAgentSettings();
  if (!on(s) || day !== istDay(now)) return "off";
  const first = (await collectDigests(now, s)).find((d) => d.key === key);
  if (!first) return "nothing";
  await refresh(first.shipmentIds);
  await (await import("./pickup-watch")).closeCollected(now); // collected meanwhile: its ticket is solved with the good news
  const d = (await collectDigests(now, s)).find((x) => x.key === key);
  if (!d) return "nothing";
  for (const x of d.solved) await closeSolved(x, now);
  // a complaint that stands in two of the mails is counted as asked once
  const asked = new Set<string>(), done: Outcome[] = [];
  for (const m of mailsOf(d)) done.push(await sendCategory(d, m, day, s, now, asked));
  return (["retry", "failed", "sent", "already"] as const).find((o) => done.includes(o)) ?? "nothing";
}

async function sendCategory(d: Digest, c: CategoryMail, day: string, s: AgentSettings, now: Date, asked: Set<string>): Promise<Outcome> {
  const db = await getDb(), dedupeKey = `digest:${day}:${d.key}:${c.key}`, name = `${d.providers.map(partnerLabel).join(" + ")} (${c.title})`;
  const [was] = await db.select().from(M).where(eq(M.dedupeKey, dedupeKey));
  // "sending" = a run stopped half way: nobody knows whether it left, so it is not sent twice
  if (was && was.status !== "failed") {
    if (was.status === "sending") { await db.update(M).set({ status: "discarded", error: "Stopped while sending: check the Sent folder" }).where(eq(M.id, was.id)); await staffAlert(`The daily mail to ${name} stopped while sending. Check the Sent folder of the mailbox`); }
    return "already";
  }
  const mailbox = await partnerMailbox(s);
  if (!mailbox) { await staffAlert(`The daily mail to ${name} could not be sent: no mailbox is connected`); return "failed"; }

  const attachments: MailFile[] = [];
  let size = 0;
  for (const x of c.entries) {
    let n = 0;
    for (const file of x.files) {
      if (size + file.size > FILES_TOTAL) continue;
      try { const [f] = await loadFiles([file]); attachments.push({ filename: `${x.row.awb}-${file.name}`, content: f.content }); size += file.size; n++; }
      catch (e) { console.error("[daily mail] file", x.row.awb, (e as Error).message); } // one lost photo never stops the mail
    }
    if (n < x.files.length) x.row.detail = `${x.row.detail} ${x.files.length - n} more file(s) on request.`.trim();
    x.row.files = n;
  }
  const ref = /VSD-[A-Z0-9]{6}/.exec(was?.subject ?? "")?.[0] ?? newDigestRef();
  const mail = digestMail({ category: c.key, rows: c.entries.map((x) => x.row), ref, now, account: accounts(d, s), signature: s.signature });
  const id = was?.id ?? newId("sam"), messageId = newMessageId(mailbox.email, ref), tries = Number(/try (\d+)/.exec(was?.aiNote ?? "")?.[1] ?? 0) + 1;
  const set = { status: "sending", toEmails: d.to, ccEmails: c.cc, subject: mail.subject, body: mail.text, mailboxId: mailbox.id, fromEmail: mailbox.email, messageId, aiNote: `${name}: ${c.entries.length} shipment(s), try ${tries}`, error: null };
  const claimed = was ? await db.update(M).set(set).where(and(eq(M.id, id), eq(M.status, "failed"))).returning({ id: M.id })
    : await db.insert(M).values({ id, kind: "partner_digest", language: "English", dedupeKey, createdBy: "system:digest", approvedBy: "system:digest", ...set }).onConflictDoNothing().returning({ id: M.id });
  if (!claimed.length) return "already";
  const copies = ownerCopies(s, [mailbox.email, ...d.to, ...c.cc]);
  const r = await sendFromMailbox(mailbox, { to: d.to, cc: [...c.cc, ...copies], subject: mail.subject, text: mail.text, html: mail.html, messageId, attachments });
  if (!r.ok) {
    await db.update(M).set({ status: "failed", error: r.error }).where(eq(M.id, id));
    if (tries < TRIES) return "retry";
    await staffAlert(`The daily mail to ${name} did not leave (${r.error.slice(0, 80)}): everything goes with tomorrow's mail`);
    return "failed";
  }
  await db.update(M).set({ status: "sent", sentAt: new Date() }).where(eq(M.id, id));
  await audit({ actorKind: "system", action: "support_agent.daily_mail_sent", targetType: "support_agent_message", targetId: id, details: { partners: d.providers, category: c.key, rows: c.entries.length, to: d.to, cc: c.cc, copies } });
  await recordSent(d, c, id, mailbox, s, now, asked);
  return "sent";
}
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newDigestRef = () => `VSD-${[...randomBytes(6)].map((b) => ALPHA[b % ALPHA.length]).join("")}`;

async function closeSolved(x: Item & { why: string }, now: Date) {
  const db = await getDb();
  if (x.held.length) await db.update(M).set({ status: "discarded", error: "Solved before the daily mail" }).where(and(inArray(M.id, x.held.map((m) => m.id)), eq(M.status, "held")));
  await db.update(E).set({ status: x.esc.lastSentAt ? "resolved" : "closed", nextFollowUpAt: null, replySummary: x.esc.replySummary ?? x.why, updatedAt: now }).where(and(eq(E.id, x.esc.id), inArray(E.status, ["draft", "awaiting_reply", "replied"])));
  await audit({ actorKind: "system", action: "support_agent.solved_without_mail", targetType: "partner_escalation", targetId: x.esc.id, details: { awb: x.esc.awb, why: x.why } });
}

/** The mail left: every complaint in it gets its own line of the story, exactly as if it had been mailed alone. */
async function recordSent(d: Digest, c: CategoryMail, digestId: string, mailbox: { id: string; email: string }, s: AgentSettings, now: Date, asked: Set<string>) {
  const db = await getDb(), { enqueue } = await import("@/server/jobs/runner"), called: string[] = [], ndr: string[] = [];
  for (const x of c.entries) {
    try {
      const text = rowText(x.row);
      for (const it of x.items) {
        const mine = it.use.find((m) => m.kind === "partner_email") ?? it.use[0], rest = it.held.filter((m) => m !== mine && (it.use.includes(m) || it.drop.includes(m)));
        const base = { status: "sent", sentAt: now, body: text, toEmails: d.to, ccEmails: c.cc, mailboxId: mailbox.id, fromEmail: mailbox.email, approvedBy: "system:digest", error: null, dedupeKey: `vsd:${digestId}:${it.esc.id}` };
        if (mine) await db.update(M).set({ ...base, attachments: x.row.files ? x.files : [] }).where(eq(M.id, mine.id));
        else await db.insert(M).values({ id: newId("sam"), kind: "partner_followup", escalationId: it.esc.id, ticketId: it.esc.ticketId, subject: it.esc.subject, language: "English", issueType: x.row.lines[0].issue, createdBy: "system:digest", ...base }).onConflictDoNothing();
        if (rest.length) await db.update(M).set({ status: "discarded", error: "Part of the same row in the daily mail" }).where(and(inArray(M.id, rest.map((m) => m.id)), eq(M.status, "held")));
        ndr.push(...it.use.map((m) => m.id));
        if (asked.has(it.esc.id)) continue;
        asked.add(it.esc.id);
        const again = !!it.esc.lastSentAt, n = it.esc.followUps + (again ? 1 : 0);
        // the next daily mail asks again, unless they answer
        await db.update(E).set({ status: "awaiting_reply", mailboxId: mailbox.id, lastSentAt: now, followUps: n, nextFollowUpAt: new Date(now.getTime() + 20 * H), updatedAt: now }).where(and(eq(E.id, it.esc.id), inArray(E.status, ["draft", "awaiting_reply", "replied"])));
        if (again && s.maxFollowUps > 0 && n === s.maxFollowUps) called.push(it.esc.awb);
        // a first mail: the customer is told now, not before
        if (!again) await enqueue("support.raised_notice", { id: it.esc.id }, { dedupeKey: `support.raised_notice:${it.esc.id}` });
      }
      if (x.row.lines.some((l) => l.issue === "weight_dispute")) await (await import("@/server/weight/courier-dispute")).noteDisputeInDailyMail(x.shipmentId, [...d.to, ...c.cc]);
      if (x.refund) await (await import("@/server/finance/partner-refunds")).markRefundAsked([x.refund]);
    } catch (e) { console.error("[daily mail] record", x.row.awb, (e as Error).message); }
  }
  try { await (await import("@/server/ndr/courier-mail")).ackNdrInDailyMail(ndr); } catch (e) { console.error("[daily mail] ndr", (e as Error).message); }
  if (called.length) await staffAlert(`${d.providers.map(partnerLabel).join(" + ")} has not answered after ${s.maxFollowUps} reminders, please call them: ${called.join(", ")}`);
}

/** Job support.raised_notice */
export const raisedNotice = (escalationId: string) => tellCustomerRaised(escalationId);

// ------------------------------------------------------------------ answers

type InMailLike = { uid: number; messageId: string | null; inReplyTo: string | null; references: string[]; from: string; subject: string; text: string; attachments?: MailFile[] };
const DREF = /\bVSD-([A-Z0-9]{6})\b/i;

/** null = not an answer to a daily mail. false = seen before, or nothing in it. */
export async function handleDigestReply(mailboxId: string, mail: InMailLike): Promise<boolean | null> {
  const db = await getDb();
  const sent = and(eq(M.kind, "partner_digest"), eq(M.status, "sent"));
  const byRef = async (r: string | undefined) => (r ? (await db.select().from(M).where(and(sent, like(M.subject, `%[VSD-${r.toUpperCase()}]%`))).limit(1))[0] : undefined);
  let dig: Msg | undefined = await byRef(DREF.exec(mail.subject)?.[1]);
  const ids = [mail.inReplyTo, ...mail.references].filter((x): x is string => !!x);
  if (!dig && ids.length) [dig] = await db.select().from(M).where(and(sent, inArray(M.messageId, ids))).orderBy(desc(M.sentAt)).limit(1);
  // a helpdesk that opens its own thread: our reference stands in the quoted mail
  const trusts = async (x: Msg) => {
    const provs = await db.selectDistinct({ p: E.provider }).from(M).innerJoin(E, eq(E.id, M.escalationId)).where(like(M.dedupeKey, `vsd:${x.id}:%`));
    return knownSender(mail.from, [...(x.toEmails as string[]), ...(x.ccEmails as string[]), ...provs.flatMap((r) => HELPDESK_SENDERS[r.p] ?? [])]);
  };
  if (!dig) { const x = await byRef(DREF.exec(mail.text)?.[1]); if (x && (await trusts(x))) dig = x; }
  if (!dig) return null;
  const trusted = await trusts(dig), ref = DREF.exec(dig.subject ?? "")![0].toUpperCase(), answer = digestAnswer(mail.text, ref), name = (dig.aiNote ?? "").split(":")[0] || "The courier partner";
  const logId = newId("sam");
  // the same mail in our second mailbox is not a second answer
  const mark = `digest-in:${dig.id}:${mail.messageId ?? `${mailboxId}:${mail.uid}`}`;
  const saved = await db.insert(M).values({ id: logId, kind: "partner_reply", direction: "in", mailboxId, fromEmail: mail.from || null, subject: mail.subject.slice(0, 300), body: (answer || mail.text).slice(0, 20000) || "(empty mail)", status: "received", messageId: mail.messageId, inReplyTo: mail.inReplyTo, dedupeKey: mark, createdBy: null }).onConflictDoNothing().returning({ id: M.id });
  if (!saved.length) return false;
  if (!trusted) { await staffAlert(`An unknown sender (${mail.from || "no address"}) answered the daily mail to ${name}: read it in the Activity log`, "/admin/support-agent/?tab=log"); return true; }

  const linked = await db.select({ e: E }).from(M).innerJoin(E, eq(E.id, M.escalationId)).where(like(M.dedupeKey, `vsd:${dig.id}:%`)).orderBy(desc(E.createdAt));
  const S = schema.shipments, O = schema.orders, sids = linked.map((l) => l.e.shipmentId).filter((x): x is string => !!x);
  const nums = sids.length ? await db.select({ id: S.id, lr: S.lrNumber, ref: S.providerOrderRef, no: O.orderNumber }).from(S).innerJoin(O, eq(O.id, S.orderId)).where(inArray(S.id, sids)) : [];
  const rows = [...new Set(linked.map((l) => l.e.awb))].map((awb) => { const n = nums.find((x) => x.id === linked.find((l) => l.e.awb === awb)!.e.shipmentId); return { awb, aliases: [n?.lr, n?.no, n?.ref].filter((x): x is string => !!x) }; });
  let { parts, rest } = splitReply(answer, rows);
  if (!parts.length && rows.length === 1 && answer && !isAutoAck(answer)) { parts = [{ awb: rows[0].awb, text: answer }]; rest = ""; }

  const { enqueue } = await import("@/server/jobs/runner");
  let left = mail.attachments ?? [];
  for (const p of parts) {
    const [main, ...others] = linked.filter((l) => l.e.awb === p.awb).map((l) => l.e);
    const mine = parts.length === 1 ? left : left.filter((x) => x.filename.toUpperCase().includes(p.awb.toUpperCase()));
    left = left.filter((x) => !mine.includes(x));
    const stored = await storePartnerFiles(main.id, mine);
    await enqueue("support.digest_reply", { escId: main.id, text: p.text.slice(0, 8000), from: mail.from, subject: mail.subject.slice(0, 300), mailboxId, messageId: mail.messageId, logId, stored }, { dedupeKey: `support.digest_reply:${logId}:${main.id}` });
    if (others.length) await staffAlert(`The answer on AWB ${p.awb} may also settle complaint ${others.map((o) => o.ref).join(", ")}: please check`, `/admin/support-agent/?esc=${others[0].id}`);
  }
  const files = left.length ? await storePartnerFiles(dig.id, left) : [];
  if (files.length) await db.update(M).set({ attachments: files }).where(eq(M.id, logId));
  await db.update(M).set({ aiNote: `Answer to ${ref}: ${parts.length ? `passed on for ${parts.map((p) => p.awb).join(", ")}` : "names no AWB"}`.slice(0, 600) }).where(eq(M.id, logId));
  if ((!parts.length && !isAutoAck(answer)) || files.length) await staffAlert(`${name} answered the daily mail ${parts.length ? "with files" : "without an AWB"}: please read it (${(rest || answer).replace(/\s+/g, " ").slice(0, 90)})`, "/admin/support-agent/?tab=log");
  return true;
}

/** Job support.digest_reply: what the partner said about one AWB goes the way of every partner answer (ticket, customer, weight dispute). */
export async function digestReplyPart(p: { escId: string; text: string; from: string; subject: string; mailboxId: string; messageId: string | null; logId: string; stored?: TicketAttachment[] }) {
  const db = await getDb();
  const [esc] = await db.select().from(E).where(eq(E.id, p.escId));
  if (!esc) return false;
  return ingestPartnerReply(esc, { text: p.text, from: p.from || null, subject: p.subject, mailboxId: p.mailboxId, messageId: p.messageId, inReplyTo: null, dedupeKey: `vsdr:${p.logId}:${esc.id}`, stored: p.stored ?? [], trusted: true });
}
