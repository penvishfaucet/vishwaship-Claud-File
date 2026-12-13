import "server-only";
import { and, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { newId } from "@/server/util/ids";
import { DEFAULT_QUOTE_SETTINGS, OPEN_QUOTE, PLANS, QUOTE_SETTING, type QuoteSettings, cleanQuoteSettings, istDate, pts, quoteGuard } from "@/lib/sales360-quote";
import { forwardStage } from "@/lib/sales360";
import { type Actor, S360Error, isMgr, leadFor, namesOf, salesPeople, setStage } from "./core";

/**
 * Sales360 → Quotations (phase 4). A quotation = the existing customised rate link (Rate Studio page + PDF +
 * calculator at the default rates ± points, never below cost) for one lead, stored in the team portal's sales_quotes
 * table so both portals show the same quotes. Profit guard in lib/sales360-quote.ts; discounts over the role's limit
 * wait for the owner, and nothing below the minimum margin can be made at all.
 * Status keys stay compatible with the team portal: draft = ready to send, lost = rejected by the client.
 */
type Quote = typeof schema.salesQuotes.$inferSelect;

export async function quoteSettings(): Promise<QuoteSettings> {
  return cleanQuoteSettings((await getSetting<Partial<QuoteSettings> | null>(QUOTE_SETTING, null)).value ?? DEFAULT_QUOTE_SETTINGS);
}
export async function saveQuoteSettings(a: Actor, v: Partial<QuoteSettings>) {
  if (a.s360 !== "owner") throw new S360Error("Only the owner can change the discount limits", "forbidden");
  const value = cleanQuoteSettings(v);
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: QUOTE_SETTING, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.quote_rules", targetType: "setting", targetId: QUOTE_SETTING, details: value });
  return value;
}

const defaults = async () => (await import("@/server/rate-studio")).defaultMarginTable();
const brandOf = (l: { company: string | null; name: string }) => (l.company?.trim() || l.name).slice(0, 80);
const planLabel = (p: string | null) => PLANS.find((x) => x.key === p)?.label ?? "Rates";
const adjText = (bps: number) => (bps === 0 ? "standard rates" : bps < 0 ? `${pts(-bps)} discount` : `${pts(bps)} above standard`);

async function makeLink(q: Pick<Quote, "plan" | "origin" | "adjBps" | "coverBps">, brand: string, by: string) {
  const { createCustomerRateLink } = await import("@/server/customer-rate-links");
  const link = await createCustomerRateLink({ brand, origin: q.origin!, plan: (q.plan ?? "zone") as "zone" | "flat" | "net", adjBps: q.adjBps ?? 0, coverBps: q.coverBps ?? 2000 }, by);
  return link.id;
}
async function dropLink(linkId: string | null) {
  if (linkId) await (await import("@/server/customer-rate-links")).deleteCustomerRateLink(linkId).catch(() => null);
}
async function note(leadId: string, body: string, by: string | null, meta: Record<string, unknown> = {}) {
  const db = await getDb();
  await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId, kind: "note", body: body.slice(0, 1000), byUserId: by, meta });
  await db.update(schema.crmLeads).set({ lastActivityAt: new Date(), updatedAt: new Date() }).where(eq(schema.crmLeads.id, leadId));
}

export async function createQuotation(a: Actor, leadId: string, input: { plan: string; origin: string; adjBps: number; coverPct?: number; note?: string; validDays?: number }) {
  const l = await leadFor(a, leadId);
  if (!PLANS.some((p) => p.key === input.plan)) throw new S360Error("Choose the rates to quote");
  if (!/^[1-9]\d{5}$/.test(input.origin)) throw new S360Error("Enter the 6-digit pickup PIN code");
  const s = await quoteSettings();
  const g = quoteGuard(Math.round(input.adjBps), a.s360, await defaults(), s);
  if (!g.ok) throw new S360Error(g.reason, a.s360 === "finance" ? "forbidden" : "validation_error");
  const db = await getDb();
  const open = await db.select({ id: schema.salesQuotes.id }).from(schema.salesQuotes).where(and(eq(schema.salesQuotes.leadId, l.id), inArray(schema.salesQuotes.status, ["pending_approval"])));
  if (open.length) throw new S360Error("This lead already has a quotation waiting for the owner's approval");
  const days = Math.max(1, Math.min(90, Math.round(input.validDays ?? s.validDays)));
  const q = { plan: input.plan, origin: input.origin, adjBps: Math.round(input.adjBps), coverBps: input.plan === "net" ? Math.max(200, Math.min(6000, Math.round((input.coverPct ?? 20) * 100))) : null };
  const linkId = g.needsApproval ? null : await makeLink(q, brandOf(l), a.userId);
  const id = newId("qt");
  const { nextCounter } = await import("@/server/team/hiring/core");
  let number = "";
  await db.transaction(async (tx) => {
    const n = await nextCounter(tx as never, "sales_quote");
    number = `Q-${String(n).padStart(5, "0")}`;
    await tx.insert(schema.salesQuotes).values({ id, number, leadId: l.id, title: `${planLabel(q.plan)} for ${brandOf(l)}`.slice(0, 160),
      offerText: `${planLabel(q.plan)} from PIN ${q.origin}, ${adjText(q.adjBps)}${input.note?.trim() ? `\n${input.note.trim().slice(0, 1000)}` : ""}`,
      validUntil: istDate(new Date(Date.now() + days * 86400_000)), status: g.needsApproval ? "pending_approval" : "draft", createdBy: a.userId,
      linkId, plan: q.plan, origin: q.origin, adjBps: q.adjBps, coverBps: q.coverBps, ...(g.needsApproval ? {} : { approvedBy: a.userId, approvedAt: new Date() }) });
  });
  await note(l.id, `Quotation ${number}: ${planLabel(q.plan)}, ${adjText(q.adjBps)}${g.needsApproval ? " — waiting for the owner's approval" : ""}`, a.userId, { quote: id });
  const to = forwardStage(l.stage, "follow_up");
  if (to !== l.stage && a.s360 !== "finance") await setStage(a, l.id, to).catch(() => null);
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.quote_create", targetType: "sales_quote", targetId: id, details: { leadId: l.id, ...q, needsApproval: g.needsApproval } });
  if (g.needsApproval) await tellOwner(number, brandOf(l), q.adjBps, a.userId);
  return { id, number, needsApproval: g.needsApproval };
}

async function tellOwner(number: string, brand: string, adjBps: number, by: string) {
  const owners = (await salesPeople()).filter((p) => p.role === "owner" && p.email);
  if (!owners.length) return;
  const names = await namesOf([by]);
  const { sendEmail } = await import("@/server/email/service");
  const base = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  for (const o of owners) await sendEmail({ event: "crm_lead_alert", to: o.email!, toKind: "client", dedupeKey: `s360-quote:${number}:${o.id}`,
    vars: { staff_name: o.name.split(" ")[0] || "there", count: "1", lead_list: `Quotation ${number} for ${brand}: ${adjText(adjBps)}, asked by ${names.get(by) ?? "staff"}. It waits for your approval.`, link: `${base}/admin/sales360/quotations/?status=pending_approval` } }).catch(() => null);
}

async function quoteFor(a: Actor, id: string) {
  const db = await getDb();
  const [q] = await db.select().from(schema.salesQuotes).where(eq(schema.salesQuotes.id, id));
  if (!q) throw new S360Error("Quotation not found", "not_found");
  const l = await leadFor(a, q.leadId); // executives: own leads only
  return { q, l };
}

/** Owner: approve (the rate link is made now) or decline a quotation above the discount limit. */
export async function decideQuotation(a: Actor, id: string, approve: boolean, reason = "") {
  if (a.s360 !== "owner") throw new S360Error("Only the owner can approve a discount above the limit", "forbidden");
  const { q, l } = await quoteFor(a, id);
  if (q.status !== "pending_approval") throw new S360Error("This quotation is not waiting for approval", "conflict");
  if (approve) {
    const g = quoteGuard(q.adjBps ?? 0, "owner", await defaults(), await quoteSettings());
    if (!g.ok) throw new S360Error(g.reason);
  }
  const db = await getDb();
  const claimed = await db.update(schema.salesQuotes).set({ status: approve ? "draft" : "declined", approvedBy: a.userId, approvedAt: new Date(), decisionNote: reason.slice(0, 300) || null })
    .where(and(eq(schema.salesQuotes.id, q.id), eq(schema.salesQuotes.status, "pending_approval"))).returning({ id: schema.salesQuotes.id });
  if (!claimed.length) throw new S360Error("Someone else decided it just now", "conflict");
  if (approve) await db.update(schema.salesQuotes).set({ linkId: await makeLink(q, brandOf(l), a.userId) }).where(eq(schema.salesQuotes.id, q.id));
  await note(l.id, `Quotation ${q.number} ${approve ? "approved by the owner — ready to send" : `not approved${reason ? `: ${reason}` : ""}`}`, a.userId, { quote: q.id });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: approve ? "sales360.quote_approve" : "sales360.quote_decline", targetType: "sales_quote", targetId: q.id, details: { adjBps: q.adjBps, reason } });
}

/** The words + link to send; sent from the business WhatsApp when the 24-hour window is open, else marked as shared. */
export async function shareText(q: Pick<Quote, "linkId" | "validUntil" | "plan">, name: string) {
  const { customerLinkPath } = await import("@/server/customer-rate-links");
  const base = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  const first = name.trim().split(/\s+/)[0];
  return `Hello${first ? ` ${first}` : ""} 👋\nHere are your customised Vishwaship rates (${planLabel(q.plan)}) 📦:\n${base}${customerLinkPath(q.linkId!)}\n\n🧮 This page also has a rate calculator and a PDF rate list.${q.validUntil ? `\n📅 These rates are valid until ${q.validUntil}.` : ""}\n\nThank you for choosing Vishwaship 🙏`;
}

export async function sendQuotation(a: Actor, id: string, via: "whatsapp_business" | "shared") {
  if (a.s360 === "finance") throw new S360Error("Finance cannot send quotations", "forbidden");
  const { q, l } = await quoteFor(a, id);
  if (!["draft", "sent"].includes(q.status) || !q.linkId) throw new S360Error(q.status === "pending_approval" ? "Waiting for the owner's approval" : "This quotation cannot be sent", "conflict");
  if (via === "whatsapp_business") {
    const { sendSession } = await import("@/server/crm/whatsapp");
    const r = await sendSession(l.id, await shareText(q, l.name), a.userId);
    if (!r.ok) throw new S360Error(r.message);
  }
  const db = await getDb();
  if (q.status === "draft") await db.update(schema.salesQuotes).set({ status: "sent", sentAt: new Date() }).where(and(eq(schema.salesQuotes.id, q.id), eq(schema.salesQuotes.status, "draft")));
  await note(l.id, `Quotation ${q.number} sent${via === "whatsapp_business" ? " on WhatsApp (business number)" : ""}`, a.userId, { quote: q.id });
}

export async function closeQuotation(a: Actor, id: string, outcome: "accepted" | "lost" | "withdrawn", lostReason = "") {
  if (a.s360 === "finance") throw new S360Error("Finance cannot change quotations", "forbidden");
  const { q, l } = await quoteFor(a, id);
  if (outcome === "withdrawn" ? !OPEN_QUOTE.includes(q.status) : q.status !== "sent") throw new S360Error(outcome === "withdrawn" ? "Only an open quotation can be withdrawn" : "Mark it sent first", "conflict");
  if (outcome === "lost" && !lostReason) throw new S360Error("Pick why the client said no");
  const db = await getDb();
  await db.update(schema.salesQuotes).set({ status: outcome, lostReason: outcome === "lost" ? lostReason.slice(0, 40) : null, closedAt: new Date() }).where(eq(schema.salesQuotes.id, q.id));
  if (outcome !== "accepted") await dropLink(q.linkId);
  await note(l.id, `Quotation ${q.number} ${outcome === "accepted" ? "accepted by the client 🎉" : outcome === "lost" ? `rejected by the client (${lostReason})` : "withdrawn"}`, a.userId, { quote: q.id });
  if (outcome === "accepted") { const to = forwardStage(l.stage, "interested"); if (to !== l.stage) await setStage(a, l.id, to).catch(() => null); }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: `sales360.quote_${outcome}`, targetType: "sales_quote", targetId: q.id, details: { lostReason: lostReason || null } });
}

/** Daily-ish sweep: open quotations past their valid-until day expire and their rate page stops working. */
export async function sweepQuotes(now = new Date()) {
  const db = await getDb();
  const Q = schema.salesQuotes;
  const due = await db.select().from(Q).where(and(inArray(Q.status, ["draft", "sent"]), sql`${Q.linkId} is not null`, lt(Q.validUntil, istDate(now)))).limit(200);
  for (const q of due) {
    const done = await db.update(Q).set({ status: "expired", closedAt: now }).where(and(eq(Q.id, q.id), inArray(Q.status, ["draft", "sent"]))).returning({ id: Q.id });
    if (!done.length) continue;
    await dropLink(q.linkId);
    await note(q.leadId, `Quotation ${q.number} expired (valid until ${q.validUntil})`, null, { quote: q.id });
  }
  return due.length;
}

export async function listQuotations(a: Actor, f: { status?: string; leadId?: string } = {}) {
  const db = await getDb();
  const Q = schema.salesQuotes, L = schema.crmLeads;
  const c: Array<SQL | undefined> = [sql`${Q.plan} is not null`]; // Sales360 quotations (rate links); team-portal text quotes stay in the team portal
  if (a.s360 === "executive") c.push(eq(L.assignedTo, a.userId));
  if (f.status) c.push(eq(Q.status, f.status));
  if (f.leadId) c.push(eq(Q.leadId, f.leadId));
  const rows = await db.select({ q: Q, leadName: L.name, company: L.company, leadNo: L.leadNo, owner: L.assignedTo, mobile: L.mobile, lastWaInAt: L.lastWaInAt })
    .from(Q).innerJoin(L, eq(L.id, Q.leadId)).where(and(...c)).orderBy(desc(Q.createdAt)).limit(200);
  const names = await namesOf(rows.flatMap((r) => [r.q.createdBy, r.owner]));
  return rows.map((r) => ({ ...r, by: r.q.createdBy ? names.get(r.q.createdBy) ?? "Staff" : "", ownerName: r.owner ? names.get(r.owner) ?? "" : "" }));
}

export const canDecide = (a: Actor) => a.s360 === "owner";
export const canQuote = (a: Actor) => a.s360 !== "finance";
export { isMgr };
