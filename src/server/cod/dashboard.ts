import "server-only";
import { and, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { payoutSchedule } from "./payouts";

/**
 * COD Remittance page (portal for one client, Admin for all) — owner 2026-12-02, laid out like the courier panel:
 * four tiles (remittance generated, paid, next remittance with its date, due) and one row per payout (date, ref,
 * COD, Early COD / fees, wallet dues used, net, paid amount + date, bank UTR, orders, status). Admin also sees how
 * many COD orders and clients there are, what the couriers have paid Vishwaship and what is still owed to clients.
 */
export type RemitRow = {
  id: string; ref: string; orgId: string; client: string; generatedAt: Date; grossPaise: number; feesPaise: number; walletUsedPaise: number; netPaise: number;
  paidPaise: number; paidAt: Date | null; dueAt: Date; utr: string | null; orders: number; status: string; early: boolean; note: string | null;
};

const ref = (id: string) => id.replace(/^rem_?/, "").slice(-8).toUpperCase();

export async function codDashboard(opts: { orgId?: string; from?: Date; to?: Date; q?: string }) {
  const db = await getDb();
  const R = schema.codRemittances;
  const where = [ne(R.status, "cancelled"), ...(opts.orgId ? [eq(R.orgId, opts.orgId)] : [])];
  const all = await db.select({ r: R, name: schema.orgs.businessName }).from(R).innerJoin(schema.orgs, eq(schema.orgs.id, R.orgId)).where(and(...where)).orderBy(desc(R.createdAt)).limit(2000);
  const counts = all.length ? await db.select({ id: schema.codRemittanceItems.remittanceId, n: sql<number>`count(*)::int` }).from(schema.codRemittanceItems).where(inArray(schema.codRemittanceItems.remittanceId, all.map((x) => x.r.id))).groupBy(schema.codRemittanceItems.remittanceId) : [];
  const nOrders = new Map(counts.map((c) => [c.id, Number(c.n)]));
  let rows: RemitRow[] = all.map(({ r, name }) => ({
    id: r.id, ref: ref(r.id), orgId: r.orgId, client: name, generatedAt: r.createdAt, grossPaise: r.grossPaise,
    feesPaise: Math.max(0, r.deductionsPaise - r.walletOffsetPaise), walletUsedPaise: r.walletOffsetPaise, netPaise: r.netPaise,
    paidPaise: r.status === "paid" ? r.netPaise : 0, paidAt: r.paidAt, dueAt: r.expectedPayoutAt, utr: r.reference, orders: nOrders.get(r.id) ?? 0, status: r.status, early: r.earlyCod, note: r.deductionNote,
  }));
  const totals = {
    generated: rows.reduce((t, r) => t + r.grossPaise, 0),
    paid: rows.reduce((t, r) => t + r.paidPaise, 0),
    scheduled: rows.filter((r) => r.status === "scheduled").reduce((t, r) => t + r.netPaise, 0),
  };
  // what is still owed: delivered COD not yet in any payout, plus payouts created but not paid
  const S = schema.shipments, O = schema.orders;
  const [open] = await db.select({ n: sql<number>`count(*)::int`, cod: sql<number>`coalesce(sum(${O.codAmountPaise}), 0)::bigint` }).from(S).innerJoin(O, eq(O.id, S.orderId))
    .leftJoin(schema.codRemittanceItems, eq(schema.codRemittanceItems.shipmentId, S.id))
    .where(and(gt(O.codAmountPaise, 0), eq(S.status, "delivered"), sql`${schema.codRemittanceItems.shipmentId} is null`, ...(opts.orgId ? [eq(S.orgId, opts.orgId)] : [])));
  const schedule = await payoutSchedule(new Date(), opts.orgId ? [opts.orgId] : undefined);
  const nextDay = schedule[0]?.payOn ?? null;
  const next = { day: nextDay, amount: schedule.filter((x) => x.payOn === nextDay).reduce((t, x) => t + x.netPaise, 0) };
  const due = Number(open?.cod ?? 0) + totals.scheduled;

  // Admin only: COD orders, clients, courier receipts
  let admin: null | { codOrders: number; clients: number; delivered: number; inTransit: number; receivedFromCourier: number; awaitingCourier: number } = null;
  if (!opts.orgId) {
    const [o] = await db.select({ n: sql<number>`count(*)::int`, clients: sql<number>`count(distinct ${S.orgId})::int`, delivered: sql<number>`count(*) filter (where ${S.status} = 'delivered')::int`,
      transit: sql<number>`count(*) filter (where ${S.status} not in ('delivered','cancelled','rto_initiated','rto_in_transit','rto_delivered','lost'))::int` })
      .from(S).innerJoin(O, eq(O.id, S.orderId)).where(and(gt(O.codAmountPaise, 0), eq(S.bookingStatus, "confirmed"), ne(S.status, "cancelled")));
    const [rc] = await db.select({ amt: sql<number>`coalesce(sum(${schema.codReceipts.amountPaise}), 0)::bigint` }).from(schema.codReceipts).where(inArray(schema.codReceipts.status, ["matched", "accepted"]));
    const [aw] = await db.select({ cod: sql<number>`coalesce(sum(${O.codAmountPaise}), 0)::bigint` }).from(S).innerJoin(O, eq(O.id, S.orderId)).leftJoin(schema.codReceipts, eq(schema.codReceipts.shipmentId, S.id))
      .where(and(gt(O.codAmountPaise, 0), eq(S.status, "delivered"), sql`(${schema.codReceipts.id} is null or ${schema.codReceipts.status} not in ('matched','accepted'))`));
    admin = { codOrders: Number(o?.n ?? 0), clients: Number(o?.clients ?? 0), delivered: Number(o?.delivered ?? 0), inTransit: Number(o?.transit ?? 0), receivedFromCourier: Number(rc?.amt ?? 0), awaitingCourier: Number(aw?.cod ?? 0) };
  }

  // filters for the table (tiles stay overall)
  if (opts.from) rows = rows.filter((r) => r.generatedAt >= opts.from!);
  if (opts.to) rows = rows.filter((r) => r.generatedAt <= opts.to!);
  const q = (opts.q ?? "").trim().toLowerCase();
  if (q) rows = rows.filter((r) => r.ref.toLowerCase().includes(q) || (r.utr ?? "").toLowerCase().includes(q) || r.client.toLowerCase().includes(q));
  return { rows, totals: { ...totals, due, deliveredUnpaid: Number(open?.cod ?? 0), deliveredUnpaidOrders: Number(open?.n ?? 0) }, next, schedule, admin };
}

/** CSV of the orders inside one payout (Orders ⤓ on the page). `orgId` limits it to the client's own payouts. */
export async function payoutOrdersCsv(remittanceId: string, orgId?: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.codRemittances).where(eq(schema.codRemittances.id, remittanceId));
  if (!r || (orgId && r.orgId !== orgId)) return null;
  const items = await db.select({ awb: schema.shipments.awb, order: schema.orders.orderNumber, cod: schema.codRemittanceItems.codPaise, delivered: schema.shipments.deliveredAt })
    .from(schema.codRemittanceItems).innerJoin(schema.shipments, eq(schema.shipments.id, schema.codRemittanceItems.shipmentId)).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(eq(schema.codRemittanceItems.remittanceId, remittanceId));
  const cell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [["Payout Ref", "Order", "AWB", "COD (₹)", "Delivered"].join(","), ...items.map((i) => [ref(r.id), i.order, i.awb ?? "", (i.cod / 100).toFixed(2), i.delivered ? i.delivered.toISOString().slice(0, 10) : ""].map(cell).join(","))];
  return { name: `cod-payout-${ref(r.id)}.csv`, csv: lines.join("\r\n") + "\r\n" };
}
