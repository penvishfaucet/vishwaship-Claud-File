import "server-only";
import { etaView } from "@/lib/eta";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { partnerName } from "@/server/admin/awb-lookup";

/**
 * Everything the support agent knows about one shipment, from our own database (tracking scans the pollers and
 * webhooks already stored, NDR cases, weight disputes, pickup, COD). `refresh` first asks the courier for the latest
 * scans through the provider adapter (best effort: a failure keeps the stored history).
 */
export type ShipmentFacts = {
  shipmentId: string; orgId: string; orderId: string;
  awb: string; lrNumber: string | null; orderNumber: string; providerOrderRef: string | null;
  provider: string; partner: string; carrierCode: string; courier: string; service: string; mode: string;
  status: string; bookingStatus: string; pickupStatus: string; bookedAt: Date; pickupDate: Date | null; pickupRef: string | null;
  etaDate: Date | null; deliveredAt: Date | null; lastEventAt: Date | null; lastLocation: string | null;
  paymentType: string; codAmountPaise: number; declaredValuePaise: number;
  receiverName: string; receiverCity: string; receiverState: string; receiverPincode: string;
  pickupCity: string; pickupPincode: string;
  bookedWeightGrams: number; carrierWeightGrams: number | null;
  events: Array<{ at: Date; status: string; raw: string | null; location: string | null; remark: string | null }>;
  ndr: Array<{ kind: string; reason: string | null; attempt: number; status: string; at: Date }>;
  weight: Array<{ declaredGrams: number; carrierGrams: number; status: string; at: Date }>;
  syncError: string | null;
};

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

export async function findShipmentByAwb(raw: string) {
  const q = raw.trim().replace(/^#/, "").toUpperCase().slice(0, 60);
  if (q.length < 4) return null;
  const db = await getDb();
  const s = schema.shipments;
  const [row] = await db.select({ id: s.id }).from(s).where(or(sql`upper(${s.awb}) = ${q}`, sql`upper(${s.lrNumber}) = ${q}`)).orderBy(desc(s.createdAt)).limit(1);
  return row?.id ?? null;
}

/** The customer's latest parcels, one line each, so the AI can tell which one a message or screenshot is about. No phone numbers. */
export async function recentShipments(orgId: string, limit = 25): Promise<string | null> {
  const db = await getDb();
  const s = schema.shipments, o = schema.orders;
  const rows = await db.select({ awb: s.awb, lr: s.lrNumber, courier: s.carrierName, status: s.status, at: s.createdAt, n: o.orderNumber, c: o.consignee }).from(s).innerJoin(o, eq(o.id, s.orderId))
    .where(and(eq(s.orgId, orgId), eq(s.bookingStatus, "confirmed"), sql`${s.awb} is not null`, sql`${s.status} <> 'cancelled'`, sql`${s.createdAt} > now() - interval '60 days'`))
    .orderBy(desc(s.createdAt)).limit(limit);
  if (!rows.length) return null;
  return rows.map((r) => {
    const c = (r.c ?? {}) as Record<string, unknown>;
    return `- AWB ${r.awb}${r.lr && r.lr !== r.awb ? ` (LR ${r.lr})` : ""} · order ${r.n} · ${r.courier} · to ${[str(c.name), str(c.city)].filter(Boolean).join(", ") || "—"} · ${r.status.replace(/_/g, " ")} · booked ${day(r.at)}`;
  }).join("\n");
}

/** Who cancelled a cancelled shipment, when and why (from the audit log). For the customer's answer only: it can name their wallet. */
export async function cancelNote(f: Pick<ShipmentFacts, "status" | "orderId">): Promise<string | null> {
  if (f.status !== "cancelled") return null;
  const db = await getDb(), L = schema.auditLog;
  const [r] = await db.select().from(L).where(and(eq(L.targetId, f.orderId), eq(L.action, "shipment.cancel"))).orderBy(desc(L.createdAt)).limit(1);
  if (!r) return "Cancelled: not cancelled through Vishwaship (the courier's system reported it as cancelled)";
  const who = r.actorKind === "customer" ? "by the customer themself" : r.actorKind === "staff" ? "by the Vishwaship team" : "automatically by Vishwaship";
  const reason = (r.details as { reason?: string } | null)?.reason;
  return `Cancelled: on ${ist(r.createdAt)}, ${who}${reason ? ` · reason: ${reason}` : ""} · shipping charge refunded to the wallet`;
}

export async function shipmentFacts(shipmentId: string, opts: { refresh?: boolean } = {}): Promise<ShipmentFacts | null> {
  if (opts.refresh) {
    try { const { refreshFromCarrier } = await import("@/server/tracking/service"); await refreshFromCarrier(shipmentId); }
    catch (e) { console.error("[support-agent] refresh", shipmentId, (e as Error).message); }
  }
  const db = await getDb();
  const [r] = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.shipments.id, shipmentId));
  if (!r || !r.s.awb) return null;
  const { s, o } = r;
  const c = (o.consignee ?? {}) as Record<string, unknown>;
  const p = (o.pickupSnapshot ?? {}) as Record<string, unknown>;
  const events = await db.select().from(schema.shipmentEvents).where(eq(schema.shipmentEvents.shipmentId, s.id)).orderBy(desc(schema.shipmentEvents.occurredAt)).limit(25);
  const ndr = await db.select().from(schema.ndrCases).where(eq(schema.ndrCases.shipmentId, s.id)).orderBy(desc(schema.ndrCases.createdAt)).limit(5);
  const weight = await db.select().from(schema.weightDisputes).where(and(eq(schema.weightDisputes.shipmentId, s.id))).orderBy(desc(schema.weightDisputes.createdAt)).limit(3);
  return {
    shipmentId: s.id, orgId: s.orgId, orderId: o.id,
    awb: s.awb!, lrNumber: s.lrNumber, orderNumber: o.orderNumber, providerOrderRef: s.providerOrderRef,
    provider: s.provider, partner: partnerName(s.provider, o.mode), carrierCode: s.carrierCode, courier: s.carrierName, service: s.serviceName, mode: o.mode,
    status: s.status, bookingStatus: s.bookingStatus, pickupStatus: s.pickupStatus, bookedAt: s.createdAt, pickupDate: s.pickupDate, pickupRef: s.pickupRef,
    etaDate: s.etaDate, deliveredAt: s.deliveredAt, lastEventAt: s.lastEventAt, lastLocation: s.lastLocation,
    paymentType: o.paymentType, codAmountPaise: o.codAmountPaise, declaredValuePaise: o.declaredValuePaise,
    receiverName: str(c.name), receiverCity: str(c.city), receiverState: str(c.state), receiverPincode: str(c.pincode),
    pickupCity: str(p.city), pickupPincode: str(p.pincode ?? p.pin),
    bookedWeightGrams: s.chargeableWeightGrams, carrierWeightGrams: s.carrierWeightGrams,
    events: events.map((e) => ({ at: e.occurredAt, status: e.status, raw: e.rawStatus, location: e.location, remark: e.remark })),
    ndr: ndr.map((n) => ({ kind: n.kind, reason: n.reason, attempt: n.attempt, status: n.status, at: n.createdAt })),
    weight: weight.map((w) => ({ declaredGrams: w.declaredGrams, carrierGrams: w.carrierGrams, status: w.status, at: w.createdAt })),
    syncError: s.lastSyncError,
  };
}

const ist = (d: Date | null | undefined) => (d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const day = (d: Date | null | undefined) => (d ? d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—");
const rs = (p: number) => `Rs ${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const kg = (g: number | null) => (g == null ? "—" : `${(g / 1000).toFixed(2)} kg`);

/** Days since the last scan (or booking when there is none). */
export function staleDays(f: ShipmentFacts, now = new Date()) {
  const last = f.lastEventAt ?? f.events[0]?.at ?? f.bookedAt;
  return Math.floor((now.getTime() - last.getTime()) / 86_400_000);
}

/**
 * Plain-text fact sheet for the model and for the partner mail. `forPartner` adds the partner's own order reference;
 * the receiver's mobile number and street address are never included (the owner adds them by hand if needed).
 */
export function factSheet(f: ShipmentFacts, now = new Date()) {
  const lines = [
    `AWB: ${f.awb}${f.lrNumber ? ` (LR ${f.lrNumber})` : ""}`,
    `Courier: ${f.courier} (${f.service}), ${f.mode}`,
    `Order ID: ${f.orderNumber}${f.providerOrderRef ? ` · partner order ref ${f.providerOrderRef}` : ""}`,
    `Booked on: ${ist(f.bookedAt)}`,
    `Current status: ${f.status.replace(/_/g, " ")} · pickup: ${f.pickupStatus.replace(/_/g, " ")}${f.pickupDate ? ` (pickup date ${day(f.pickupDate)})` : ""}`,
    `Last scan: ${ist(f.lastEventAt ?? f.events[0]?.at)}${f.lastLocation ? ` at ${f.lastLocation}` : ""} (${staleDays(f, now)} day(s) ago)`,
    `Expected delivery date (EDD): ${day(f.etaDate)}${f.etaDate && !f.deliveredAt && f.etaDate < now ? " — PAST DUE" : ""}`,
    etaView(f, now)?.revised ? `New date shown to the customer (our own estimate, not the courier's): ${day(new Date(etaView(f, now)!.iso))}` : null,
    f.deliveredAt ? `Delivered on: ${ist(f.deliveredAt)}` : null,
    `From: ${f.pickupCity || "—"} ${f.pickupPincode} → To: ${f.receiverName ? `${f.receiverName}, ` : ""}${f.receiverCity} ${f.receiverState} ${f.receiverPincode}`.trim(),
    `Payment: ${f.paymentType.toUpperCase()}${f.paymentType === "cod" ? ` · COD amount ${rs(f.codAmountPaise)}` : ""} · declared value ${rs(f.declaredValuePaise)}`,
    `Weight: booked ${kg(f.bookedWeightGrams)}${f.carrierWeightGrams ? ` · courier weighed ${kg(f.carrierWeightGrams)}` : ""}`,
    ...f.ndr.map((n) => `${n.kind.toUpperCase()} (attempt ${n.attempt}, ${ist(n.at)}): ${n.reason ?? "no reason given"} · ${n.status.replace(/_/g, " ")}`),
    ...f.weight.map((w) => `Weight discrepancy (${ist(w.at)}): declared ${kg(w.declaredGrams)}, courier ${kg(w.carrierGrams)} · ${w.status}`),
    f.events.length ? "Tracking history (newest first):" : "Tracking history: no scans recorded yet.",
    ...f.events.slice(0, 15).map((e) => `- ${ist(e.at)} · ${e.raw || e.status.replace(/_/g, " ")}${e.location ? ` · ${e.location}` : ""}${e.remark ? ` · ${e.remark}` : ""}`),
  ];
  return lines.filter((l): l is string => !!l).join("\n");
}

/**
 * What the facts say the issue is, without AI (used when Claude is off and as a hint to it):
 * not picked up 2+ days after booking, no scan for 3+ days, past EDD, NDR / RTO, delivered.
 */
export function guessIssue(f: ShipmentFacts, now = new Date()): string {
  const st = f.status;
  if (st === "delivered") return "delivered_not_received";
  if (st.startsWith("rto")) return "rto_delayed";
  if (st === "ndr" || f.ndr.some((n) => n.kind === "ndr" && n.status !== "closed")) return "fake_attempt";
  const ageDays = (now.getTime() - f.bookedAt.getTime()) / 86_400_000;
  if (["booked", "pickup_pending"].includes(st) && ageDays >= 2) return "pickup_delayed";
  if (f.etaDate && f.etaDate < now) return "delivery_delayed";
  if (staleDays(f, now) >= 3) return "in_transit_delayed";
  return "other";
}
