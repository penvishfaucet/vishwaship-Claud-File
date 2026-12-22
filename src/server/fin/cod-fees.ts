import "server-only";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Early COD fee (incl. GST) inside each PAID COD payout: total deductions − wallet dues recovered − Online Store fees of
 * that payout's orders. The fee is Vishwaship's service charge and needs a tax invoice; the COD principal never does.
 */
export async function earlyCodFees(f: { orgId?: string; from: Date; to: Date }) {
  const db = await getDb();
  const R = schema.codRemittances, I = schema.codRemittanceItems, O = schema.storeOrders;
  const rows = await db.select().from(R).where(and(eq(R.earlyCod, true), eq(R.status, "paid"), gte(R.paidAt, f.from), lte(R.paidAt, f.to), f.orgId ? eq(R.orgId, f.orgId) : undefined));
  if (!rows.length) return [];
  const fees = await db.select({ rem: I.remittanceId, fee: O.feePaise }).from(I).innerJoin(schema.shipments, eq(schema.shipments.id, I.shipmentId)).innerJoin(O, eq(O.shippingOrderId, schema.shipments.orderId))
    .where(and(inArray(I.remittanceId, rows.map((r) => r.id)), eq(O.feeVia, "cod")));
  return rows.map((r) => ({
    remittanceId: r.id, orgId: r.orgId, at: r.paidAt!,
    totalPaise: Math.max(0, r.deductionsPaise - r.walletOffsetPaise - fees.filter((x) => x.rem === r.id).reduce((t, x) => t + (x.fee ?? 0), 0)),
  })).filter((r) => r.totalPaise > 0);
}
