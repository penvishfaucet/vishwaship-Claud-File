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
 * Owner 2026-12-13 (second step): shipments already booked but NOT picked up yet (booked / pickup_pending) are cancelled
 * with the courier automatically (cancelForNegativeWallet, every 5 minutes and before each COD payout run); the normal
 * cancel refund goes back into the wallet and covers the loss. Owner 2026-12-26 (Ekkam: five shipments cancelled for
 * −₹120.12): only as many as the dues need — the balance is read again before every cancel and it stops at ₹0. Those orders go back on hold ("Cancelled: wallet was
 * negative — recharge and book again") and "Book held orders" books them again once the wallet is ≥ ₹0. Picked-up
 * shipments are never touched; the customer sees them in a popup with a time limit to recharge (walletDue below). What is still negative after that is recovered from COD payouts (src/server/cod/payouts.ts).
 * Owner switch: module "negative_wallet_credit" (Admin → Customers → customer → Features), off by default, lets one
 * trusted account keep booking on credit.
 */

export type WalletHold = { at: string; balancePaise: number; quoteId?: string | null; totalPaise?: number | null;
  /** set when a booked shipment was cancelled automatically because the wallet was negative */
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

/** Time to recharge before the parcels already with the courier may be put on hold (owner 2026-12-26). */
export const RECHARGE_HOURS = 24;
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
    db.select({ at: schema.inAppAlerts.createdAt }).from(schema.inAppAlerts).where(eq(schema.inAppAlerts.id, `al_wdue_${spell}`)),
    db.select({ orderId: schema.shipments.orderId, orderNumber: schema.orders.orderNumber, awb: schema.shipments.awb, courier: schema.shipments.carrierName, status: schema.shipments.status, consignee: schema.orders.consignee })
      .from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
      .where(and(eq(schema.shipments.orgId, orgId), eq(schema.shipments.bookingStatus, "confirmed"), inArray(schema.shipments.status, MOVING))).orderBy(schema.shipments.createdAt),
  ]);
  const deadline = (n?.at.getTime() ?? now) + RECHARGE_HOURS * 3600_000;
  return { spell, noticeAt: n?.at.toISOString() ?? null, deadline: new Date(deadline).toISOString(), over: now >= deadline,
    moving: rows.map(({ consignee, ...x }) => ({ ...x, city: (consignee as { city?: string } | null)?.city ?? "" })) };
}

const istTime = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/**
 * Once per negative spell: the customer's bell (+ app push) starts the time limit. Past it and still negative with parcels
 * on the way → the owner's bell. The parcels are not stopped at the courier by this software: no partner API can do it.
 */
export async function noticeWalletDue(orgId: string, now = Date.now()) {
  const gate = await walletGate(orgId);
  if (!gate.blocked) return;
  const db = await getDb();
  const d = await walletDue(orgId, now);
  const n = d.moving.length;
  if (!d.noticeAt) {
    await db.insert(schema.inAppAlerts).values({ id: `al_wdue_${d.spell}`, orgId, kind: "billing", href: `/portal/recharge/?amount=${Math.ceil(gate.duePaise / 100)}`, createdAt: new Date(now),
      title: `Your wallet is negative (−${formatINR(gate.duePaise)}). Please add money by ${istTime(d.deadline)}${n ? `, otherwise your ${n} shipment(s) on the way may be put on hold` : " to book new shipments"}.` }).onConflictDoNothing();
  } else if (d.over && n) {
    const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
    await db.insert(schema.staffAlerts).values({ id: `sal_wdue_${d.spell}`, kind: "wallet_negative", href: `/admin/customers/${orgId}/`, perm: "finance.read",
      title: `${org?.name ?? orgId}: wallet still −${formatINR(gate.duePaise)} after ${RECHARGE_HOURS} h. ${n} shipment(s) on the way can be put on hold with the courier [${d.moving.map((m) => m.awb ?? m.orderNumber).join(", ")}]`.slice(0, 250) }).onConflictDoNothing();
  }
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

export type AutoCancelResult = { orgId: string; cancelled: Array<{ orderId: string; orderNumber: string; awb: string | null; refundedPaise: number }>; failed: Array<{ orderId: string; orderNumber: string; awb: string | null; message: string }>; balanceBefore: number; balanceAfter: number };

const RETRY_FAILED_AFTER_MS = 6 * 3600_000;

/**
 * Wallet below zero (and no credit switch): cancel shipments the courier has not picked up yet, through the normal cancel
 * flow (refund to wallet), and put their orders back on hold to be booked again after a recharge. Only what the dues need:
 * the balance is read before each cancel, and the cheapest shipment that covers the rest goes first (none covers it alone:
 * the biggest). A wallet back at ₹0 or more keeps every other booking.
 * A shipment the courier refuses to cancel (e.g. already picked up) is left as it is, logged, and tried again only after 6 h.
 */
export async function cancelForNegativeWallet(orgId: string): Promise<AutoCancelResult | null> {
  const gate = await walletGate(orgId);
  if (!gate.blocked) return null; // ≥ ₹0, or the owner allowed credit for this account
  const db = await getDb();
  const ships = await db.select({ id: schema.shipments.id, orderId: schema.shipments.orderId, awb: schema.shipments.awb, quoteId: schema.shipments.quoteId, sellPaise: schema.shipments.sellPaise,
    orderNumber: schema.orders.orderNumber, meta: schema.orders.meta })
    .from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(and(eq(schema.shipments.orgId, orgId), eq(schema.shipments.bookingStatus, "confirmed"), inArray(schema.shipments.status, ["booked", "pickup_pending"]), eq(schema.orders.status, "booked")))
    .orderBy(schema.shipments.createdAt);
  const out: AutoCancelResult = { orgId, cancelled: [], failed: [], balanceBefore: gate.balancePaise, balanceAfter: gate.balancePaise };
  if (!ships.length) return out;
  const { cancelOrder } = await import("@/server/shipments/cancel");
  const { audit } = await import("@/server/audit");
  const reason = "Wallet negative: not picked up yet, cancelled automatically (refund covers the dues)";
  const left = ships.filter((sh) => {
    const at = (sh.meta as { walletCancelFailedAt?: unknown } | null)?.walletCancelFailedAt;
    return !(typeof at === "string" && Date.now() - Date.parse(at) < RETRY_FAILED_AFTER_MS);
  }).sort((x, y) => x.sellPaise - y.sellPaise);
  while (left.length) {
    const now = await walletGate(orgId);
    if (!now.blocked) break;
    const covers = left.findIndex((x) => x.sellPaise >= now.duePaise);
    const [sh] = left.splice(covers >= 0 ? covers : left.length - 1, 1);
    const meta = (sh.meta ?? {}) as Record<string, unknown>;
    const r = await cancelOrder({ orgId, orderId: sh.orderId, actorUserId: null, actorKind: "system", reason, notifyBuyer: false });
    if (!r.ok) {
      out.failed.push({ orderId: sh.orderId, orderNumber: sh.orderNumber, awb: sh.awb, message: r.message });
      await db.update(schema.orders).set({ meta: { ...meta, walletCancelFailedAt: new Date().toISOString() } }).where(eq(schema.orders.id, sh.orderId));
      continue;
    }
    // back on hold (bookable again after a recharge) instead of staying cancelled
    const [w] = await db.select({ posted: schema.wallets.postedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
    const [cur] = await db.select({ meta: schema.orders.meta }).from(schema.orders).where(eq(schema.orders.id, sh.orderId));
    const m = { ...((cur?.meta ?? {}) as Record<string, unknown>) };
    delete m.walletCancelFailedAt;
    const hold: WalletHold = { at: new Date().toISOString(), balancePaise: w?.posted ?? 0, quoteId: sh.quoteId, totalPaise: sh.sellPaise || null, cancelled: { awb: sh.awb, at: new Date().toISOString(), refundedPaise: r.refundedPaise } };
    await db.update(schema.orders).set({ status: "ready", meta: { ...m, walletHold: hold } }).where(and(eq(schema.orders.id, sh.orderId), eq(schema.orders.status, "cancelled")));
    out.cancelled.push({ orderId: sh.orderId, orderNumber: sh.orderNumber, awb: sh.awb, refundedPaise: r.refundedPaise });
  }
  const [w] = await db.select({ posted: schema.wallets.postedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  out.balanceAfter = w?.posted ?? 0;
  if (out.cancelled.length || out.failed.length) {
    await audit({ actorKind: "system", orgId, action: "wallet.negative_auto_cancel", details: out as unknown as Record<string, unknown> });
    await notifyAutoCancel(out).catch((e) => console.error("[wallet auto-cancel notice]", (e as Error).message));
  }
  return out;
}

/** Customer: bell (+ app push) and email. Owner: staff alert. */
async function notifyAutoCancel(r: AutoCancelResult) {
  const db = await getDb();
  const { newId } = await import("@/server/util/ids");
  const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, r.orgId));
  const refunded = r.cancelled.reduce((t, c) => t + c.refundedPaise, 0);
  const list = r.cancelled.map((c) => `${c.orderNumber}${c.awb ? ` (AWB ${c.awb})` : ""}`).join(", ");
  if (r.cancelled.length) {
    const after = r.balanceAfter < 0 ? `still −${formatINR(-r.balanceAfter)}: recharge to book them again` : `now ${formatINR(r.balanceAfter)}: book them again`;
    await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.orgId, kind: "billing",
      title: `${r.cancelled.length} shipment(s) not picked up yet were cancelled because your wallet was negative (−${formatINR(-r.balanceBefore)}). ${formatINR(refunded)} refunded; wallet ${after}.`.slice(0, 250), href: "/portal/orders/" });
    try {
      const { clientEmail } = await import("@/server/client-email");
      const to = await clientEmail(r.orgId);
      if (to) {
        const { sendEmail } = await import("@/server/email/service");
        await sendEmail({ event: "wallet_negative_cancel", to, toKind: "client", orgId: r.orgId, dedupeKey: `wallet_negative_cancel:${r.orgId}:${r.cancelled.map((c) => c.orderId).sort().join(",")}`.slice(0, 250),
          vars: { customer_name: org?.name ?? "", balance_before: `−${formatINR(-r.balanceBefore)}`, refunded: formatINR(refunded), balance_after: r.balanceAfter < 0 ? `−${formatINR(-r.balanceAfter)}` : formatINR(r.balanceAfter),
            shipment_list: r.cancelled.map((c) => `• ${c.orderNumber}${c.awb ? ` — AWB ${c.awb}` : ""}`).join("\n"), tracking_link: `${(process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "")}/portal/recharge/` } });
      }
    } catch (e) { console.error("[wallet auto-cancel email]", (e as Error).message); }
  }
  await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "wallet_negative", href: `/admin/customers/${r.orgId}/`, perm: "finance.read",
    title: `Negative wallet ${org?.name ?? r.orgId} (−${formatINR(-r.balanceBefore)}): ${r.cancelled.length} pickup-pending shipment(s) cancelled, ${formatINR(refunded)} refunded${list ? ` [${list}]` : ""}${r.failed.length ? `; ${r.failed.length} could not be cancelled` : ""}`.slice(0, 200) });
}

/** Sweep: every account below zero (credit-switch accounts are skipped inside). */
export async function sweepNegativeWallets() {
  const db = await getDb();
  const rows = await db.select({ orgId: schema.wallets.orgId }).from(schema.wallets).where(lt(schema.wallets.postedPaise, 0));
  const out: AutoCancelResult[] = [];
  for (const r of rows) {
    try { const x = await cancelForNegativeWallet(r.orgId); if (x) out.push(x); }
    catch (e) { console.error("[wallet auto-cancel]", r.orgId, (e as Error).message); }
    try { await noticeWalletDue(r.orgId); } catch (e) { console.error("[wallet due notice]", r.orgId, (e as Error).message); }
  }
  return out;
}
