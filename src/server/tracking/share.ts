import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { hideProviders } from "@/server/customer-safe";
import { appUrl } from "@/server/payments/settings";
import { ensurePublicRef } from "@/server/tracking/service";

export type ShareLink = { url: string; awb: string | null; orderNumber: string; carrier: string; buyerName: string | null; buyerMobile: string | null; message: string };

/** Indian mobile as 91XXXXXXXXXX for wa.me, or null. */
export function waNumber(mobile: unknown): string | null {
  const d = String(mobile ?? "").replace(/\D/g, "").replace(/^0+/, "");
  if (/^[6-9]\d{9}$/.test(d)) return `91${d}`;
  if (/^91[6-9]\d{9}$/.test(d)) return d;
  return null;
}

/** The ready-to-send WhatsApp / SMS text for a tracking link. Never names an aggregator. */
export function shareMessage(x: { buyerName?: string | null; orderNumber: string; carrier: string; awb: string | null; url: string }): string {
  const hi = x.buyerName?.trim() ? `Hi ${x.buyerName.trim().split(/\s+/)[0]},` : "Hi,";
  const via = x.carrier ? ` via ${x.carrier}` : "";
  return `${hi} your order ${x.orderNumber} has been shipped${via}${x.awb ? ` (AWB ${x.awb})` : ""}.\nTrack it live here: ${x.url}`;
}

/**
 * Public tracking link for one shipment: the account's own branded tracking page when it is published, else the
 * generic Vishwaship page. orgId limits it to that account (customer); null = staff (any shipment). Null = no such shipment.
 */
export async function shareLinkFor(shipmentId: string, orgId: string | null): Promise<ShareLink | null> {
  const db = await getDb();
  const [row] = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(orgId ? and(eq(schema.shipments.id, shipmentId), eq(schema.shipments.orgId, orgId)) : eq(schema.shipments.id, shipmentId));
  if (!row) return null;
  const ref = await ensurePublicRef(row.s.id);
  const [page] = await db.select().from(schema.trackingPages).where(eq(schema.trackingPages.orgId, row.s.orgId));
  const url = page?.isPublished && !page.disabledByAdmin ? `${appUrl()}/t/${page.slug}/${ref}` : `${appUrl()}/t/${ref}`;
  const c = (row.o.consignee ?? {}) as { name?: string; mobile?: string };
  const carrier = hideProviders(row.s.carrierName);
  const base = { url, awb: row.s.awb, orderNumber: row.o.orderNumber, carrier, buyerName: c.name ?? null };
  return { ...base, buyerMobile: waNumber(c.mobile), message: shareMessage(base) };
}
