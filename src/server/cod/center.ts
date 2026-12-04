import "server-only";
import { inCodRange, type CodRange } from "@/lib/cod-period";
import { and, desc, eq, gt, inArray, ne, notInArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { payoutPreview, payoutSchedule } from "./payouts";

/**
 * COD Center (owner 2026-12-02) — one place that puts every COD order into exactly one bucket, for a client (portal)
 * or for all clients (Admin):
 *
 *   in_transit        booked, not delivered yet (pickup pending, in transit, out for delivery, NDR) — "COD in the market"
 *   awaiting_courier  delivered; the courier has not paid this AWB's COD to Vishwaship yet (or paid a different amount
 *                     that staff have not accepted — `check` is set)
 *   upcoming          courier has paid (or Early COD); paid to the client on `payOn` (next Wednesday / Saturday, D+N)
 *   ready             courier has paid; the payout day has come — goes into today's payout
 *   processing        inside a payout that is created but not transferred yet ("Pay to customer" pending)
 *   paid              transferred to the client (payout ref / UTR)
 *
 * RTO, cancelled and lost shipments carry no COD and are left out. A COD order is any order where the courier collects
 * cash (paymentType "cod", or "fod" with a COD amount — FOD + COD).
 * The money math (fees, Early COD, wallet dues) stays in payouts.ts; this file only reads.
 */

export type CodBucket = "in_transit" | "awaiting_courier" | "upcoming" | "ready" | "processing" | "paid";
export const BUCKET_LABEL: Record<CodBucket, string> = {
  in_transit: "In transit (not delivered yet)",
  awaiting_courier: "Delivered — courier has not paid yet",
  upcoming: "Courier paid — payout on a later date",
  ready: "Courier paid — due in today's payout",
  processing: "In a payout — transfer pending",
  paid: "Paid to the client",
};

export type CodLine = {
  shipmentId: string; orderId: string; orgId: string; client: string; orderNumber: string; awb: string | null; lr: string | null; carrier: string; status: string;
  codPaise: number; bookedAt: Date; deliveredAt: Date | null; bucket: CodBucket; check: string | null;
  courierPaidPaise: number | null; courierUtr: string | null; courierPaidOn: Date | null;
  payOn: string | null; payoutId: string | null; payoutRef: string | null; paidAt: Date | null;
};

const NO_COD = ["cancelled", "rto_initiated", "rto_in_transit", "rto_delivered", "lost"];
const ist = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** Every COD order of one client (orgId) or of all clients, each in its bucket. `paidSince` limits how far back "paid" goes. */
export async function codLines(opts: { orgId?: string; paidSince?: Date; now?: Date } = {}): Promise<CodLine[]> {
  const db = await getDb();
  const S = schema.shipments, O = schema.orders, R = schema.codReceipts, I = schema.codRemittanceItems, P = schema.codRemittances;
  const rows = await db.select({
    s: { id: S.id, orgId: S.orgId, awb: S.awb, lr: S.lrNumber, carrier: S.carrierName, status: S.status, createdAt: S.createdAt, deliveredAt: S.deliveredAt },
    o: { id: O.id, orderNumber: O.orderNumber, cod: O.codAmountPaise },
    client: schema.orgs.businessName,
    r: { amount: R.amountPaise, utr: R.utr, on: R.remittedOn, status: R.status },
    p: { id: P.id, status: P.status, reference: P.reference, paidAt: P.paidAt, expected: P.expectedPayoutAt },
  }).from(S).innerJoin(O, eq(O.id, S.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, S.orgId))
    .leftJoin(R, eq(R.shipmentId, S.id)).leftJoin(I, eq(I.shipmentId, S.id)).leftJoin(P, eq(P.id, I.remittanceId))
    .where(and(inArray(O.paymentType, ["cod", "fod"]), gt(O.codAmountPaise, 0), eq(S.bookingStatus, "confirmed"), notInArray(S.status, NO_COD), ...(opts.orgId ? [eq(S.orgId, opts.orgId)] : [])))
    .orderBy(desc(S.createdAt));

  // courier-paid / Early COD shipments not in a payout yet, with their pay date (the same math the payouts use)
  const preview = await payoutPreview(opts.now ?? new Date(), opts.orgId ? [opts.orgId] : undefined);
  const due = new Map<string, string>(), later = new Map<string, string>();
  for (const p of preview) { for (const x of p.shipments) due.set(x.shipmentId, x.payOn); for (const x of p.upcoming) later.set(x.shipmentId, x.payOn); }

  const out: CodLine[] = [];
  for (const { s, o, client, r, p } of rows) {
    const inPayout = p?.id && p.status !== "cancelled" ? p : null;
    let bucket: CodBucket, payOn: string | null = null, check: string | null = null;
    if (inPayout) { bucket = inPayout.status === "paid" ? "paid" : "processing"; payOn = ist(inPayout.expected ?? new Date()); }
    else if (s.status !== "delivered") bucket = "in_transit";
    else if (due.has(s.id)) { bucket = "ready"; payOn = due.get(s.id)!; }
    else if (later.has(s.id)) { bucket = "upcoming"; payOn = later.get(s.id)!; }
    else {
      bucket = "awaiting_courier";
      if (r?.status === "short") check = "Courier paid less — checking with the courier";
      else if (r?.status === "excess") check = "Courier paid more — checking";
    }
    if (bucket === "paid" && opts.paidSince && inPayout?.paidAt && inPayout.paidAt < opts.paidSince) continue;
    out.push({
      shipmentId: s.id, orderId: o.id, orgId: s.orgId, client, orderNumber: o.orderNumber, awb: s.awb, lr: s.lr, carrier: s.carrier, status: s.status,
      codPaise: o.cod, bookedAt: s.createdAt, deliveredAt: s.deliveredAt, bucket, check,
      courierPaidPaise: r && (r.status === "matched" || r.status === "accepted" || r.status === "short" || r.status === "excess") ? r.amount : null, courierUtr: r?.utr ?? null, courierPaidOn: r?.on ?? null,
      payOn, payoutId: inPayout?.id ?? null, payoutRef: inPayout?.reference ?? null, paidAt: inPayout?.paidAt ?? null,
    });
  }
  return out;
}

const sum = (ls: CodLine[]) => ls.reduce((t, l) => t + l.codPaise, 0);
const tile = (ls: CodLine[]) => ({ orders: ls.length, paise: sum(ls) });

/**
 * Tiles: COD in transit, delivered waiting for the courier, courier paid (to pay the client), next payout (date + net
 * amount after deductions), and paid so far. `next` is the earliest of: payouts created but not transferred, and the
 * schedule (today's due + each upcoming Wednesday / Saturday).
 */
export async function codSummary(opts: { orgId?: string; now?: Date; range?: CodRange | null } = {}) {
  const now = opts.now ?? new Date();
  // a period (this week / month / quarter …) keeps the orders delivered (or, not delivered yet, booked) in it
  const lines = (await codLines({ orgId: opts.orgId, now })).filter((l) => inCodRange(l, opts.range ?? null));
  const by = (b: CodBucket) => lines.filter((l) => l.bucket === b);
  const db = await getDb();
  const P = schema.codRemittances;
  const open = await db.select({ id: P.id, orgId: P.orgId, net: P.netPaise, gross: P.grossPaise, ded: P.deductionsPaise, due: P.expectedPayoutAt, name: schema.orgs.businessName })
    .from(P).innerJoin(schema.orgs, eq(schema.orgs.id, P.orgId)).where(and(eq(P.status, "scheduled"), ...(opts.orgId ? [eq(P.orgId, opts.orgId)] : [])));
  const paidRows = await db.select({ net: P.netPaise }).from(P).where(and(eq(P.status, "paid"), ne(P.reference, "Adjusted against dues"), ...(opts.orgId ? [eq(P.orgId, opts.orgId)] : [])));
  const schedule = await payoutSchedule(now, opts.orgId ? [opts.orgId] : undefined);

  // next payout day: payouts already created come first (they are being transferred), then the schedule
  const days = new Map<string, { net: number; orders: number; clients: Set<string> }>();
  const add = (day: string, net: number, orders: number, org: string) => { const d = days.get(day) ?? { net: 0, orders: 0, clients: new Set<string>() }; d.net += net; d.orders += orders; d.clients.add(org); days.set(day, d); };
  const today = ist(now);
  for (const o of open) { const n = lines.filter((l) => l.payoutId === o.id).length; add(ist(o.due) < today ? today : ist(o.due), o.net, n, o.orgId); }
  for (const s of schedule) add(s.payOn, s.netPaise, s.shipments.length, s.orgId);
  const nextDay = [...days.keys()].sort()[0] ?? null;
  const next = nextDay ? { day: nextDay, netPaise: days.get(nextDay)!.net, orders: days.get(nextDay)!.orders, clients: days.get(nextDay)!.clients.size } : null;

  return {
    lines,
    inTransit: tile(by("in_transit")),
    awaitingCourier: tile(by("awaiting_courier")),
    courierPaid: tile([...by("ready"), ...by("upcoming")]),
    processing: { ...tile(by("processing")), payouts: open.length, netPaise: open.reduce((t, o) => t + o.net, 0) },
    paid: opts.range ? { payouts: new Set(by("paid").map((l) => l.payoutId)).size, paise: sum(by("paid")) } : { payouts: paidRows.length, paise: paidRows.reduce((t, r) => t + r.net, 0) },
    delivered: tile(lines.filter((l) => l.bucket !== "in_transit" && l.bucket !== "paid")),
    next,
    upcomingDays: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, 8).map(([day, d]) => ({ day, netPaise: d.net, orders: d.orders, clients: d.clients.size })),
  };
}

/** Excel columns for COD order lists (portal leaves out the client column). */
export function codLineSheet(lines: CodLine[], admin: boolean) {
  const d = (x: Date | null) => (x ? ist(x) : "");
  const headers = [...(admin ? ["Client"] : []), "Order", "AWB", "LR", "Courier", "Shipment status", "COD (Rs)", "Booked on", "Delivered on", "Stage", "Courier paid (Rs)", "Courier UTR", "Courier paid on", "Pay to client on", "Payout ref / UTR", "Paid on", "Note"];
  const rows = lines.map((l) => [
    ...(admin ? [l.client] : []), l.orderNumber, l.awb ?? "", l.lr && l.lr !== l.awb ? l.lr : "", l.carrier, l.status.replace(/_/g, " "), (l.codPaise / 100).toFixed(2),
    d(l.bookedAt), d(l.deliveredAt), BUCKET_LABEL[l.bucket], l.courierPaidPaise != null ? (l.courierPaidPaise / 100).toFixed(2) : "", admin ? (l.courierUtr ?? "") : "", d(l.courierPaidOn),
    l.payOn ?? "", l.payoutRef ?? "", d(l.paidAt), l.check ?? "",
  ]);
  return { headers, rows };
}

/** Which lines an export button asks for. "next" = the orders of the next payout day. */
export function pickLines(lines: CodLine[], which: string, nextDay: string | null) {
  switch (which) {
    case "in_transit": return lines.filter((l) => l.bucket === "in_transit");
    case "delivered": return lines.filter((l) => l.bucket !== "in_transit" && l.bucket !== "paid");
    case "awaiting_courier": return lines.filter((l) => l.bucket === "awaiting_courier");
    case "courier_paid": return lines.filter((l) => l.bucket === "ready" || l.bucket === "upcoming" || l.bucket === "processing");
    case "next": return nextDay ? lines.filter((l) => (l.bucket === "ready" || l.bucket === "upcoming" || l.bucket === "processing") && (l.payOn ?? "") <= nextDay) : [];
    case "paid": return lines.filter((l) => l.bucket === "paid");
    default: return lines;
  }
}
