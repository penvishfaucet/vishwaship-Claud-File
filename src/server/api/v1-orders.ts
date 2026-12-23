import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { audit } from "@/server/audit";
import { pickCourier } from "@/server/auto-assign";
import { bookOrder } from "@/server/booking/service";
import { hideProviders } from "@/server/customer-safe";
import { getDb, schema } from "@/server/db/client";
import { rateLimit } from "@/server/security/rate-limit";

/** HTTP status for each booking outcome code. */
export const BOOK_STATUS: Record<string, number> = { not_found: 404, quote_expired: 409, quote_mismatch: 409, price_changed: 409, insufficient_balance: 402, wallet_negative: 402, cod_hold: 409, already_booked: 409, provider_failed: 502, not_serviceable: 409, ambiguous: 202, unsupported: 422, agreement_required: 422 };

/** India day (YYYY-MM-DD) — the daily order limit resets at IST midnight. */
export const istDay = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** Counts one more order for this key today; false when the key's daily limit is used up. */
export async function takeDailyOrderSlot(keyId: string, limit: number) {
  const r = await rateLimit(`api-orders:${keyId}:${istDay()}`, limit, 86_400);
  return r.ok;
}

/**
 * Book an order right away (store orders that should go straight to a courier). Same path as the portal's
 * "Ship now": courier by the customer's Auto-Assign rules or the cheapest; wallet is checked inside bookOrder
 * (no balance / negative wallet = not booked, the order stays in New with the reason).
 */
export async function apiBookNow(orgId: string, orderId: string, choice: string, keyId: string) {
  const actor = `api:${keyId}`;
  let pick = await pickCourier(orgId, orderId, choice);
  if (!pick.ok) return { ok: false as const, status: 409, code: "not_serviceable", message: hideProviders(pick.message) };
  let b = await bookOrder({ orgId, orderId, quoteId: pick.offer.quoteId, actorUserId: actor });
  // price moved or the courier refused the PIN: pick again once (same as store auto-ship)
  if (!b.ok && (b.code === "not_serviceable" || b.code === "price_changed")) {
    const again = await pickCourier(orgId, orderId, choice);
    if (again.ok) { pick = again; b = await bookOrder({ orgId, orderId, quoteId: again.offer.quoteId, actorUserId: actor }); }
  }
  if (!b.ok) return { ok: false as const, status: BOOK_STATUS[b.code] ?? 400, code: b.code, message: hideProviders(b.message) };
  return { ok: true as const, shipmentId: b.shipmentId, awb: b.awb, state: b.state, carrier: hideProviders(pick.offer.carrierName), service: hideProviders(pick.offer.serviceName), totalPaise: pick.offer.total };
}

/** One order as the API shows it (only this customer's orders). */
export async function apiOrderView(orgId: string, idOrNumber: string) {
  const db = await getDb();
  let [o] = await db.select().from(schema.orders).where(and(eq(schema.orders.orgId, orgId), eq(schema.orders.id, idOrNumber)));
  if (!o) [o] = await db.select().from(schema.orders).where(and(eq(schema.orders.orgId, orgId), eq(schema.orders.orderNumber, idOrNumber)));
  if (!o) return null;
  const ships = await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, o.id)).orderBy(desc(schema.shipments.createdAt));
  const s = ships.find((x) => x.bookingStatus !== "cancelled" && x.bookingStatus !== "failed") ?? ships[0];
  const reason = (o.meta as { walletHold?: { reason?: string } } | null)?.walletHold ? "Wallet balance is negative — recharge to book" : null;
  return {
    id: o.id, order_number: o.orderNumber, status: o.status, created_at: o.createdAt, shipment_type: o.mode, payment_type: o.paymentType,
    cod_amount_paise: o.codAmountPaise, declared_value_paise: o.declaredValuePaise, consignee: o.consignee,
    hold_reason: reason,
    shipment: s ? {
      id: s.id, awb: s.awb, lr_number: s.lrNumber, carrier: hideProviders(s.carrierName), service: hideProviders(s.serviceName), booking_state: s.bookingStatus,
      status: s.status, charge_paise: s.sellPaise, eta: s.etaDate, label_url: s.awb ? `/api/v1/labels/?ids=${s.id}&format=thermal_4x6` : null,
    } : null,
  };
}

export async function apiShipmentsOwned(orgId: string, ids: string[]) {
  if (!ids.length) return [];
  const db = await getDb();
  return db.select({ id: schema.shipments.id }).from(schema.shipments).where(and(eq(schema.shipments.orgId, orgId), inArray(schema.shipments.id, ids)));
}

export async function apiWarehouses(orgId: string) {
  const db = await getDb();
  const rows = await db.select().from(schema.warehouses).where(eq(schema.warehouses.orgId, orgId)).orderBy(asc(schema.warehouses.createdAt));
  return rows.filter((w) => w.active).map((w) => ({ id: w.id, name: w.label, pincode: w.pincode, city: w.city, state: w.state }));
}

export async function apiAudit(orgId: string, keyId: string, action: string, targetId: string | null, details?: Record<string, unknown>) {
  await audit({ actorUserId: `api:${keyId}`, actorKind: "api_key", orgId, action, targetType: "order", targetId: targetId ?? undefined, details }).catch(() => null);
}
