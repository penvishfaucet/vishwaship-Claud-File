import "server-only";
import { desc, eq, inArray, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/** The booking partner (aggregator / direct account) as staff call it. Customers never see this. */
export const PARTNER_NAME: Record<string, string> = {
  shipmozo: "Shipmozo", shipmozo_plus: "Shipmozo Plus", delhivery_b2c: "Delhivery B2C", delhivery_b2b: "Delhivery B2B", shiporax: "Shipora X",
  shiprocket: "Shiprocket", velocity: "Velocity", shypfy: "Shypfy", quickpost: "QuickPost B2C", quickpost_b2b: "QuickPost B2B", blitzshipz: "BlitzShipz", fship: "Fship", indiapost: "India Post", ekart: "Ekart", dtdc: "DTDC Direct", tci: "TCI Express", bluedart: "Blue Dart Direct", demo: "Demo network",
};

export function partnerName(provider: string, mode: string | null | undefined) {
  const base = PARTNER_NAME[provider] ?? provider;
  // Shipmozo, Shipora X, Shiprocket and Velocity book both kinds through one name: say which
  return ["shipmozo", "shipmozo_plus", "shiporax", "shiprocket", "velocity", "shypfy", "bluedart"].includes(provider) && (mode === "B2C" || mode === "B2B") ? `${base} ${mode}` : base;
}

export type SupportShipment = {
  shipmentId: string; orderId: string; orgId: string;
  awb: string | null; lrNumber: string | null; orderNumber: string;
  clientName: string; receiverName: string; receiverCity: string; receiverState: string; receiverPincode: string; receiverMobile: string;
  partner: string; accountLabel: string | null; courier: string; service: string;
  status: string; mode: string; paymentType: string; codAmountPaise: number; sellPaise: number; weightGrams: number;
  bookedAt: Date; deliveredAt: Date | null; lastLocation: string | null;
};

const s = schema.shipments;

/**
 * Admin Support: find shipments by AWB, LR number or Order ID (exact, case ignored), newest first.
 * Returns what support needs at a glance: client, receiver, courier and the partner it was booked through.
 */
export async function findSupportShipments(raw: string, limit = 10): Promise<SupportShipment[]> {
  const q = raw.trim().replace(/^#/, "").slice(0, 60);
  if (q.length < 4) return [];
  const db = await getDb();
  const up = q.toUpperCase();
  const rows = await db.select({ s, o: schema.orders, org: schema.orgs }).from(s)
    .innerJoin(schema.orders, eq(schema.orders.id, s.orderId))
    .innerJoin(schema.orgs, eq(schema.orgs.id, s.orgId))
    .where(or(sql`upper(${s.awb}) = ${up}`, sql`upper(${s.lrNumber}) = ${up}`, sql`upper(${schema.orders.orderNumber}) = ${up}`))
    .orderBy(desc(s.createdAt)).limit(limit);
  return withAccounts(rows);
}

/** One shipment by id (an opened ticket that names it). */
export async function supportShipmentById(shipmentId: string): Promise<SupportShipment | null> {
  const db = await getDb();
  const rows = await db.select({ s, o: schema.orders, org: schema.orgs }).from(s)
    .innerJoin(schema.orders, eq(schema.orders.id, s.orderId))
    .innerJoin(schema.orgs, eq(schema.orgs.id, s.orgId))
    .where(eq(s.id, shipmentId)).limit(1);
  return (await withAccounts(rows))[0] ?? null;
}

type Row = { s: typeof schema.shipments.$inferSelect; o: typeof schema.orders.$inferSelect; org: typeof schema.orgs.$inferSelect };

async function withAccounts(rows: Row[]): Promise<SupportShipment[]> {
  if (!rows.length) return [];
  const db = await getDb();
  const ids = [...new Set(rows.map((r) => r.s.providerAccountId))];
  const accts = await db.select({ id: schema.providerAccounts.id, label: schema.providerAccounts.label }).from(schema.providerAccounts).where(inArray(schema.providerAccounts.id, ids));
  const label = new Map(accts.map((a) => [a.id, a.label]));
  return rows.map(({ s: x, o, org }) => {
    const c = (o.consignee ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
    return {
      shipmentId: x.id, orderId: o.id, orgId: org.id,
      awb: x.awb, lrNumber: x.lrNumber, orderNumber: o.orderNumber,
      clientName: org.businessName ?? org.name, receiverName: str(c.name), receiverCity: str(c.city), receiverState: str(c.state), receiverPincode: str(c.pincode), receiverMobile: str(c.mobile ?? c.phone),
      partner: partnerName(x.provider, o.mode), accountLabel: label.get(x.providerAccountId) ?? null, courier: x.carrierName, service: x.serviceName,
      status: x.status, mode: o.mode, paymentType: o.paymentType, codAmountPaise: o.codAmountPaise, sellPaise: x.sellPaise, weightGrams: x.chargeableWeightGrams,
      bookedAt: x.createdAt, deliveredAt: x.deliveredAt, lastLocation: x.lastLocation,
    };
  });
}
