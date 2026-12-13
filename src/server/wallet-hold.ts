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
 * Already-booked shipments are left alone (their freight is already paid; pickups go on) and the negative balance is
 * still recovered from COD payouts (src/server/cod/payouts.ts).
 * Owner switch: module "negative_wallet_credit" (Admin → Customers → customer → Features), off by default, lets one
 * trusted account keep booking on credit.
 */

export type WalletHold = { at: string; balancePaise: number; quoteId?: string | null; totalPaise?: number | null };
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

export type HeldOrder = { id: string; orderNumber: string; status: string; paymentType: string; heldAt: string; quoteId: string | null; totalPaise: number | null };

/** Orders of one account still waiting because of the negative wallet (not booked, not cancelled). */
export async function heldOrders(orgId: string): Promise<HeldOrder[]> {
  const db = await getDb();
  const rows = await db.select({ id: schema.orders.id, orderNumber: schema.orders.orderNumber, status: schema.orders.status, paymentType: schema.orders.paymentType, meta: schema.orders.meta })
    .from(schema.orders)
    .where(and(eq(schema.orders.orgId, orgId), sql`${schema.orders.meta} ? 'walletHold'`, inArray(schema.orders.status, ["draft", "ready", "cod_hold", "booking_failed"])));
  return rows.map((r) => {
    const h = (r.meta as { walletHold: WalletHold }).walletHold;
    return { id: r.id, orderNumber: r.orderNumber, status: r.status, paymentType: r.paymentType, heldAt: h.at, quoteId: h.quoteId ?? null, totalPaise: h.totalPaise ?? null };
  }).sort((a, b) => a.heldAt.localeCompare(b.heldAt));
}

/** Customer banner: how much is owed, the held orders, and the recharge amount to prefill (whole rupees). */
export async function walletHoldSummary(orgId: string) {
  const gate = await walletGate(orgId);
  const held = await heldOrders(orgId);
  if (!gate.blocked && !held.length) return null;
  const duePaise = gate.blocked ? gate.duePaise : 0;
  const heldPaise = held.reduce((s, h) => s + (h.totalPaise ?? 0), 0);
  // prefill: the negative amount plus the held orders' shipping charges, so they can all be booked right after
  const rechargeRupees = Math.ceil((duePaise + heldPaise) / 100);
  return { blocked: gate.blocked, balancePaise: gate.balancePaise, duePaise, credit: gate.blocked ? false : gate.credit, held, heldPaise, rechargeRupees, message: gate.blocked ? gate.message : null };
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
    const r = await bookOrder({ orgId, orderId: h.id, quoteId: h.quoteId, actorUserId });
    if (r.ok) results.push({ id: h.id, orderNumber: h.orderNumber, ok: true, message: r.awb ? `Booked (AWB ${r.awb})` : "Booked; waiting for the courier's AWB" });
    else {
      results.push({ id: h.id, orderNumber: h.orderNumber, ok: false, message: r.code === "price_changed" || r.code === "quote_expired" ? "Rate changed — open the order and choose the courier again" : r.message });
      if (r.code === "wallet_negative" || r.code === "insufficient_balance") break; // no money left: the rest would fail the same way
    }
  }
  const n = results.filter((r) => r.ok).length;
  return { ok: n > 0 || !results.length, message: results.length ? `${n} of ${results.length} held order(s) booked` : "No held orders", results };
}

/** Admin: every account below zero, with how many orders are held and whether credit is allowed. */
export async function negativeWalletAccounts() {
  const db = await getDb();
  const rows = await db.select({ orgId: schema.wallets.orgId, posted: schema.wallets.postedPaise, name: schema.orgs.businessName })
    .from(schema.wallets).innerJoin(schema.orgs, eq(schema.orgs.id, schema.wallets.orgId))
    .where(lt(schema.wallets.postedPaise, 0)).orderBy(schema.wallets.postedPaise);
  const out = [];
  for (const r of rows) {
    const held = await heldOrders(r.orgId);
    out.push({ orgId: r.orgId, name: r.name, balancePaise: r.posted, held: held.length, credit: await hasFeature(r.orgId, "negative_wallet_credit") });
  }
  return out;
}
