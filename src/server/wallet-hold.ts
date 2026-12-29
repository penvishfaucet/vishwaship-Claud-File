import "server-only";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { formatINR } from "@/lib/money";

/**
 * Owner 2026-12-13 (E Cam): a wallet below zero (usually after a weight-discrepancy debit) is money the customer owes
 * Vishwaship. Until it is recharged back to zero or above, NO new shipment is booked for that account — manual, bulk,
 * API, store / auto-assign, prepaid, COD and FoD alike (FoD reserves nothing, so the old balance check never stopped it).
 * The order is not failed silently: it is marked "on hold" in orders.meta.walletHold with the reason, shown in the
 * portal, and "Book held orders" books them once the wallet is back to ₹0 or more.
 * OWNER RULE 2026-12-29: a shipment that is already booked is NEVER cancelled, held or stopped because of a negative wallet
 * (the automatic cancel of 13 Dec is gone). The customer is only warned: popup, bell and WhatsApp with a time limit to
 * recharge (walletDue / noticeWalletDue below). What stays negative is recovered from COD payouts (src/server/cod/payouts.ts).
 * Owner switch: module "negative_wallet_credit" (Admin → Customers → customer → Features), off by default, lets one
 * trusted account keep booking on credit.
 */

export type WalletHold = { at: string; balancePaise: number; quoteId?: string | null; totalPaise?: number | null;
  /** old orders only (13 to 29 Dec 2026): the booked shipment was cancelled automatically because the wallet was negative */
  cancelled?: { awb: string | null; at: string; refundedPaise: number } };
export type WalletGate =
  | { blocked: false; balancePaise: number; credit: boolean }
  | { blocked: true; balancePaise: number; duePaise: number; message: string };

/** Customer-facing reason (also used by the API and the booking screen). */
export function negativeWalletMessage(balancePaise: number) {
  const due = formatINR(-balancePaise);
  return `Your wallet is negative (−${due}) because of a weight discrepancy / charges. New shipments are on hold: recharge at least ${due} to book new shipments.`;
}

export async function walletGate(orgId: string): Promise<WalletGate> {
  const db = await getDb();
  const [w] = await db.select({ posted: schema.wallets.postedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  const balancePaise = w?.posted ?? 0;
  if (balancePaise >= 0) return { blocked: false, balancePaise, credit: false };
  if (await hasFeature(orgId, "negative_wallet_credit")) return { blocked: false, balancePaise, credit: true };
  return { blocked: true, balancePaise, duePaise: -balancePaise, message: negativeWalletMessage(balancePaise) };
}

/** Mark the order as held (idempotent: the first hold time is kept, the latest quote / balance is stored). */
export async function holdOrder(orderId: string, balancePaise: number, quoteId?: string | null) {
  const db = await getDb();
  const [o] = await db.select({ meta: schema.orders.meta }).from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!o) return;
  const meta = (o.meta ?? {}) as Record<string, unknown>;
  const prev = meta.walletHold as WalletHold | undefined;
  let totalPaise: number | null = null;
  if (quoteId) {
    const [q] = await db.select({ total: schema.quotes.totalPaise, priced: schema.quotes.priced }).from(schema.quotes).where(eq(schema.quotes.id, quoteId));
    totalPaise = q ? ((q.priced as { payer?: { sender?: number } }).payer?.sender ?? q.total) : null;
  }
  const hold: WalletHold = { at: prev?.at ?? new Date().toISOString(), balancePaise, quoteId: quoteId ?? prev?.quoteId ?? null, totalPaise: totalPaise ?? prev?.totalPaise ?? null };
  await db.update(schema.orders).set({ meta: { ...meta, walletHold: hold } }).where(eq(schema.orders.id, orderId));
}

/** Booked (or cancelled): the hold is over. */
export async function clearHold(orderId: string) {
  const db = await getDb();
  await db.update(schema.orders).set({ meta: sql`${schema.orders.meta} - 'walletHold'` })
    .where(and(eq(schema.orders.id, orderId), sql`${schema.orders.meta} ? 'walletHold'`));
}

export type HeldOrder = { id: string; orderNumber: string; status: string; paymentType: string; heldAt: string; quoteId: string | null; totalPaise: number | null; cancelledAwb: string | null; cancelled: boolean };

/** Orders of one account still waiting because of the negative wallet (not booked, not cancelled). */
export async function heldOrders(orgId: string): Promise<HeldOrder[]> {
  const db = await getDb();
  const rows = await db.select({ id: schema.orders.id, orderNumber: schema.orders.orderNumber, status: schema.orders.status, paymentType: schema.orders.paymentType, meta: schema.orders.meta })
    .from(schema.orders)
    .where(and(eq(schema.orders.orgId, orgId), sql`${schema.orders.meta} ? 'walletHold'`, inArray(schema.orders.status, ["draft", "ready", "cod_hold", "booking_failed"])));
  return rows.map((r) => {
    const h = (r.meta as { walletHold: WalletHold }).walletHold;
    return { id: r.id, orderNumber: r.orderNumber, status: r.status, paymentType: r.paymentType, heldAt: h.at, quoteId: h.quoteId ?? null, totalPaise: h.totalPaise ?? null, cancelled: !!h.cancelled, cancelledAwb: h.cancelled?.awb ?? null };
  }).sort((a, b) => a.heldAt.localeCompare(b.heldAt));
}

/** Customer banner: how much is owed, the held orders, and the recharge amount to prefill (whole rupees). */
export async function walletHoldSummary(orgId: string) {
  const [gate, held] = await Promise.all([walletGate(orgId), heldOrders(orgId)]);
  if (!gate.blocked && !held.length) return null;
  const duePaise = gate.blocked ? gate.duePaise : 0;
  const heldPaise = held.reduce((s, h) => s + (h.totalPaise ?? 0), 0);
  // prefill: the negative amount plus the held orders' shipping charges, so they can all be booked right after
  const rechargeRupees = Math.ceil((duePaise + heldPaise) / 100);
  // wallet fine again but too small for every held order: what is still missing (reserved money cannot be used)
  const [w] = await (await getDb()).select({ reserved: schema.wallets.reservedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  const shortPaise = gate.blocked ? 0 : Math.max(0, heldPaise - (gate.balancePaise - (w?.reserved ?? 0)));
  return { blocked: gate.blocked, balancePaise: gate.balancePaise, duePaise, shortPaise, credit: gate.blocked ? false : gate.credit, held, heldPaise, rechargeRupees, message: gate.blocked ? gate.message : null,
    due: gate.blocked ? await walletDue(orgId) : null };
}

/** Time to recharge named in the warning (owner 2026-12-29: 6 to 7 hours; it was 24). Nothing is held when it ends. */
export const RECHARGE_HOURS = 6;
const MOVING = ["picked_up", "in_transit", "at_delivery_center", "out_for_delivery", "ndr"];

export type WalletDue = { spell: string; noticeAt: string | null; deadline: string; over: boolean;
  moving: Array<{ orderId: string; orderNumber: string; awb: string | null; courier: string; status: string; city: string }> };

/** The debit that took the wallet below zero. Recharging a part does not start the time limit again. */
async function negativeSpell(orgId: string) {
  const L = schema.ledgerEntries;
  const [e] = await (await getDb()).select({ id: L.id }).from(L).innerJoin(schema.wallets, eq(schema.wallets.id, L.walletId))
    .where(and(eq(schema.wallets.orgId, orgId), lt(L.balanceAfterPaise, 0),
      sql`not exists (select 1 from ledger_entries p where p.wallet_id = ${L.walletId} and p.balance_after_paise >= 0 and p.created_at > ${L.createdAt})`))
    .orderBy(L.createdAt).limit(1);
  return e?.id ?? orgId;
}

/** A negative account: its parcels on the way and the time limit, counted from the notice (the bell message) of this spell. */
export async function walletDue(orgId: string, now = Date.now()): Promise<WalletDue> {
  const db = await getDb();
  const spell = await negativeSpell(orgId);
  const [[n], rows] = await Promise.all([
    db.select({ at: schema.inAppAlerts.createdAt }).from(schema.inAppAlerts).where(eq(schema.inAppAlerts.id, `al_wdue6_${spell}`)),
    db.select({ orderId: schema.shipments.orderId, orderNumber: schema.orders.orderNumber, awb: schema.shipments.awb, courier: schema.shipments.carrierName, status: schema.shipments.status, consignee: schema.orders.consignee })
      .from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
      .where(and(eq(schema.shipments.orgId, orgId), eq(schema.shipments.bookingStatus, "confirmed"), inArray(schema.shipments.status, MOVING))).orderBy(schema.shipments.createdAt),
  ]);
  const deadline = (n?.at.getTime() ?? now) + RECHARGE_HOURS * 3600_000;
  return { spell, noticeAt: n?.at.toISOString() ?? null, deadline: new Date(deadline).toISOString(), over: now >= deadline,
    moving: rows.map(({ consignee, ...x }) => ({ ...x, city: (consignee as { city?: string } | null)?.city ?? "" })) };
}

const istTime = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** A warning with a 6-hour limit starts only when the customer is awake: 9 AM to 8 PM. */
const awake = (now: number) => { const h = new Date(now + 5.5 * 3600_000).getUTCHours(); return h >= 9 && h < 20; };

/**
 * Once per negative spell: the customer's bell (+ app push) and WhatsApp start the time limit. Past it and still negative →
 * the owner's bell, once, so that somebody calls. No parcel is held or cancelled (owner 2026-12-29).
 */
export async function noticeWalletDue(orgId: string, now = Date.now()) {
  const gate = await walletGate(orgId);
  if (!gate.blocked) return;
  const db = await getDb();
  const d = await walletDue(orgId, now);
  const n = d.moving.length;
  if (awake(now)) {
    if (!d.noticeAt) {
      await db.insert(schema.inAppAlerts).values({ id: `al_wdue6_${d.spell}`, orgId, kind: "billing", href: `/portal/recharge/?amount=${Math.ceil(gate.duePaise / 100)}`, createdAt: new Date(now),
        title: `Your wallet is negative (−${formatINR(gate.duePaise)}). Please add money by ${istTime(d.deadline)}${n ? `, otherwise your ${n} shipment(s) on the way may be put on hold` : " to book new shipments"}.` }).onConflictDoNothing();
    }
    await warnOnWhatsApp(orgId, gate.duePaise, d, now).catch((e) => console.error("[wallet due whatsapp]", orgId, (e as Error).message));
  }
  if (d.noticeAt && d.over) {
    const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
    await db.insert(schema.staffAlerts).values({ id: `sal_wdue6_${d.spell}`, kind: "wallet_negative", href: `/admin/customers/${orgId}/`, perm: "finance.read",
      title: `${org?.name ?? orgId}: wallet still −${formatINR(gate.duePaise)}, ${RECHARGE_HOURS} h after the warning. Please call the customer. ${n} shipment(s) on the way keep moving.`.slice(0, 250) }).onConflictDoNothing();
  }
}

/**
 * The same warning on WhatsApp, once per spell. The template is used once Meta has approved it; before that a normal message
 * goes only when the customer wrote to us in the last 24 hours. Not possible yet → tried again on the next round.
 */
async function warnOnWhatsApp(orgId: string, duePaise: number, d: WalletDue, now: number) {
  const { crmWaConfig, sendSession, sendTemplate } = await import("@/server/crm/whatsapp");
  if (!(await crmWaConfig())) return;
  const db = await getDb();
  const A = schema.crmActivities;
  const [sent] = await db.select({ id: A.id }).from(A).innerJoin(schema.crmLeads, eq(schema.crmLeads.id, A.leadId))
    .where(and(eq(schema.crmLeads.orgId, orgId), eq(A.kind, "wa_out"), sql`${A.meta}->>'walletDue' = ${d.spell}`)).limit(1);
  if (sent) return;
  const { CRM_EXTRA_TEMPLATES, leadForOrg } = await import("@/server/crm/onboarding-wa");
  const leadId = await leadForOrg(orgId, "Wallet negative");
  if (!leadId) return;
  // sent late (template approved hours after the bell): the customer still gets the full time, on every screen
  const late = Date.parse(d.deadline) - now < (RECHARGE_HOURS - 2) * 3600_000;
  const values = { due: formatINR(duePaise), deadline: istTime(late ? new Date(now + RECHARGE_HOURS * 3600_000).toISOString() : d.deadline) };
  const t = CRM_EXTRA_TEMPLATES.walletNegative, meta = { walletDue: d.spell };
  let r = await sendTemplate(leadId, t.name, "", undefined, meta, values);
  if (!r.ok) {
    const { getLead } = await import("@/server/crm/leads");
    const first = ((await getLead(leadId))?.name ?? "").trim().split(/\s+/)[0] || "there";
    const text = Object.entries({ name: first, ...values }).reduce((x, [k, v]) => x.replaceAll(`{{${k}}}`, v), t.body);
    r = await sendSession(leadId, `${text}\n\n${t.button.url}`, "", undefined, meta);
  }
  if (r.ok && late) await db.update(schema.inAppAlerts).set({ createdAt: new Date(now) }).where(eq(schema.inAppAlerts.id, `al_wdue6_${d.spell}`));
}

export type HeldBookResult = { id: string; orderNumber: string; ok: boolean; message: string };

/** One click "Book held orders": books each held order on its saved courier choice, oldest first. */
export async function bookHeldOrders(orgId: string, actorUserId: string): Promise<{ ok: boolean; message: string; results: HeldBookResult[] }> {
  const gate = await walletGate(orgId);
  if (gate.blocked) return { ok: false, message: gate.message, results: [] };
  const { bookOrder } = await import("@/server/booking/service");
  const results: HeldBookResult[] = [];
  for (const h of await heldOrders(orgId)) {
    if (!h.quoteId) { results.push({ id: h.id, orderNumber: h.orderNumber, ok: false, message: "Open the order and choose a courier to book it" }); continue; }
    let r = await bookOrder({ orgId, orderId: h.id, quoteId: h.quoteId, actorUserId, awbWaitMs: 4_000 });
    // the same courier became cheaper meanwhile: book at the lower price, there is nothing to ask the customer
    if (!r.ok && r.code === "price_changed" && r.newTotal <= r.oldTotal) r = await bookOrder({ orgId, orderId: h.id, quoteId: r.newQuoteId, actorUserId, awbWaitMs: 4_000 });
    if (r.ok) results.push({ id: h.id, orderNumber: h.orderNumber, ok: true, message: r.awb ? `Booked (AWB ${r.awb})` : "Booked; waiting for the courier's AWB" });
    else {
      results.push({ id: h.id, orderNumber: h.orderNumber, ok: false, message: r.code === "price_changed" || r.code === "quote_expired" ? "Rate changed — open the order and choose the courier again" : r.message });
      if (r.code === "wallet_negative") break; // the rest would fail the same way; a too small balance may still cover a cheaper order
    }
  }
  const n = results.filter((r) => r.ok).length;
  return { ok: n > 0 || !results.length, message: results.length ? `${n} of ${results.length} held order(s) booked` : "No held orders", results };
}

/** Admin: every account below zero, plus accounts that still have held orders, with whether credit is allowed. */
export async function negativeWalletAccounts() {
  const db = await getDb();
  const rows = await db.select({ orgId: schema.wallets.orgId, posted: schema.wallets.postedPaise, name: schema.orgs.businessName })
    .from(schema.wallets).innerJoin(schema.orgs, eq(schema.orgs.id, schema.wallets.orgId))
    .where(sql`${schema.wallets.postedPaise} < 0 or exists (select 1 from orders o where o.org_id = ${schema.wallets.orgId} and o.meta ? 'walletHold' and o.status in ('draft', 'ready', 'cod_hold', 'booking_failed'))`)
    .orderBy(schema.wallets.postedPaise);
  const out = [];
  for (const r of rows) {
    const held = await heldOrders(r.orgId);
    out.push({ orgId: r.orgId, name: r.name, balancePaise: r.posted, held: held.length, cancelled: held.filter((h) => h.cancelled).length, credit: await hasFeature(r.orgId, "negative_wallet_credit") });
  }
  return out;
}

/** Every 5 minutes: warn every account below zero (accounts with the credit switch are skipped inside). */
export async function sweepNegativeWallets() {
  const db = await getDb();
  for (const r of await db.select({ orgId: schema.wallets.orgId }).from(schema.wallets).where(lt(schema.wallets.postedPaise, 0))) {
    try { await noticeWalletDue(r.orgId); } catch (e) { console.error("[wallet due notice]", r.orgId, (e as Error).message); }
  }
}
