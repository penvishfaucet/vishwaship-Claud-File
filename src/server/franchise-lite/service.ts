import "server-only";
import { and, desc, eq, inArray, max, ne } from "drizzle-orm";
import { formatAddress, type Addr } from "@/lib/company";
import { fyOf, type LiteMargin, type LiteReceiptData, type LiteSeller, marginOn, NO_MARGIN, receiptNumber } from "@/lib/franchise-lite";
import { gstinState, stateName } from "@/lib/gst";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { newId } from "@/server/util/ids";

const S = schema.shipments, O = schema.orders, R = schema.franchiseLiteReceipts, F = schema.franchiseLiteSettings;
export const LITE = "franchise_lite" as const;
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

async function row(orgId: string) {
  const [r] = await (await getDb()).select().from(F).where(eq(F.orgId, orgId));
  return r ?? null;
}

/** The account's margin, or null when Franchise Lite is off for it. */
export async function liteMargin(orgId: string): Promise<LiteMargin | null> {
  if (!(await hasFeature(orgId, LITE))) return null;
  const r = await row(orgId);
  return r ? { bps: r.marginBps, flatPaise: r.marginFlatPaise } : NO_MARGIN;
}

/** Margin kept with a new shipment. It never stops a booking: on any error the shipment has no margin. */
export async function liteMarginFor(orgId: string, paise: number) {
  try { const m = await liteMargin(orgId); return m ? marginOn(paise, m) : 0; }
  catch (e) { console.error("[franchise-lite margin]", (e as Error).message); return 0; }
}

export async function saveMargin(orgId: string, m: LiteMargin, userId: string) {
  const v = { marginBps: m.bps, marginFlatPaise: m.flatPaise, updatedBy: userId, updatedAt: new Date() };
  await (await getDb()).insert(F).values({ orgId, ...v }).onConflictDoUpdate({ target: F.orgId, set: v });
}
export async function saveSeller(orgId: string, seller: LiteSeller, userId: string) {
  const v = { seller, updatedBy: userId, updatedAt: new Date() };
  await (await getDb()).insert(F).values({ orgId, ...v }).onConflictDoUpdate({ target: F.orgId, set: v });
}

/** The account's own details on its receipts: what it saved, else its profile. */
export async function liteSeller(orgId: string): Promise<LiteSeller> {
  const r = await row(orgId);
  if (r?.seller) return r.seller as LiteSeller;
  const [org] = await (await getDb()).select().from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const a = (org?.address ?? null) as Addr | null;
  return { name: org?.businessName ?? "", gstin: org?.gstin ?? "", address: formatAddress(a), state: stateName(gstinState(org?.gstin)) || (a?.state ?? ""), phone: "", email: "", prefix: "FL", terms: "" };
}

/** What is stored with a bill: its contents and the seller's details as they were at the last save. */
type Stored = LiteReceiptData & { seller: LiteSeller };

const live = and(ne(S.bookingStatus, "cancelled"), ne(S.bookingStatus, "failed"), ne(S.status, "cancelled"));

/** One shipment of this account with its receipt (saved, or filled from the order), and the reason if none can be made. */
export async function receiptFor(orgId: string, shipmentId: string) {
  const db = await getDb();
  const [x] = await db.select({ s: S, o: O }).from(S).innerJoin(O, eq(O.id, S.orderId)).where(and(eq(S.id, shipmentId), eq(S.orgId, orgId)));
  if (!x) return null;
  const [[saved], charges] = await Promise.all([
    db.select().from(R).where(eq(R.shipmentId, shipmentId)),
    // a courier weight charge already taken from the wallet is part of what the account pays us
    db.select({ p: schema.weightDisputes.chargePaise, at: schema.weightDisputes.chargedAt, st: schema.weightDisputes.status }).from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, shipmentId)),
  ]);
  const { s, o } = x;
  const { seller, ...data } = (saved?.data ?? {}) as Partial<Stored>;
  const payablePaise = s.sellPaise + charges.filter((c) => c.at && c.st !== "waived").reduce((t, c) => t + (c.p ?? 0), 0);
  const c = o.consignee as Addr & { name?: string; mobile?: string };
  const draft: LiteReceiptData = {
    date: today(), name: c.name ?? "", gstin: (o.buyerGstin ?? "").toUpperCase(), address: formatAddress(c), state: c.state ?? "", phone: c.mobile ?? "",
    description: `Courier charges - ${s.carrierName}${s.awb ? ` - AWB ${s.awb}` : ""}`.slice(0, 200), sac: "996812",
    // freight the receiver pays to the courier (FOD) is not this account's bill: it types its own amount
    amountRupees: (payablePaise + s.liteMarginPaise) / 100, gstPercent: 18, payment: "Paid - Cash", note: "",
  };
  return {
    shipment: { id: s.id, awb: s.awb, carrier: s.carrierName, orderId: o.id, orderNumber: o.orderNumber, grams: s.chargeableWeightGrams, from: ((o.pickupSnapshot ?? null) as Addr | null)?.city ?? "", to: [c.city, c.pincode].filter(Boolean).join(" ") },
    payablePaise, marginPaise: s.liteMarginPaise, fod: s.freightPayer === "receiver",
    cancelled: s.bookingStatus === "cancelled" || s.bookingStatus === "failed" || s.status === "cancelled",
    number: saved?.number ?? null, data: saved ? (data as LiteReceiptData) : draft, seller: seller ?? null,
  };
}

/** Save or change a receipt. Its number is given once, at the first save, and never changes. */
export async function saveReceipt(orgId: string, shipmentId: string, data: LiteReceiptData, userId: string): Promise<{ ok: true; number: string } | { ok: false; message: string }> {
  const cur = await receiptFor(orgId, shipmentId);
  if (!cur) return { ok: false, message: "Shipment not found" };
  const seller = await liteSeller(orgId);
  if (seller.name.length < 2) return { ok: false, message: "First save your business name in Franchise Lite, under Details on my bills." };
  const db = await getDb(), totalPaise = Math.round(data.amountRupees * 100), fy = fyOf(data.date), stored: Stored = { ...data, seller };
  if (cur.number) {
    if (cur.number.split("/")[1] !== fy) return { ok: false, message: `Bill ${cur.number} belongs to financial year ${cur.number.split("/")[1]}. Choose a date in that year.` };
    await db.update(R).set({ data: stored, totalPaise, updatedBy: userId, updatedAt: new Date() }).where(and(eq(R.shipmentId, shipmentId), eq(R.orgId, orgId)));
    return { ok: true, number: cur.number };
  }
  if (cur.cancelled) return { ok: false, message: "This shipment is cancelled, so no bill can be made for it." };
  // two bills saved at the same moment ask for the same number: the unique index lets one in, the other takes the next
  for (let i = 0; i < 5; i++) {
    const [m] = await db.select({ n: max(R.seq) }).from(R).where(and(eq(R.orgId, orgId), eq(R.fy, fy)));
    const seq = (m?.n ?? 0) + 1, number = receiptNumber(seller.prefix, fy, seq);
    const done = await db.insert(R).values({ id: newId("flr"), orgId, shipmentId, fy, seq, number, data: stored, totalPaise, updatedBy: userId }).onConflictDoNothing().returning({ n: R.number });
    if (done.length) return { ok: true, number };
    const [same] = await db.select({ n: R.number }).from(R).where(eq(R.shipmentId, shipmentId));
    if (same) return { ok: false, message: `Bill ${same.n} was just made for this shipment. Reload the page to change it.` };
  }
  return { ok: false, message: "Could not give a bill number. Please try again." };
}

/** Latest shipments for the Franchise Lite page, each with its bill number if one was made. */
export async function liteShipments(orgId: string) {
  const db = await getDb();
  const list = await db.select({ id: S.id, awb: S.awb, carrier: S.carrierName, sell: S.sellPaise, margin: S.liteMarginPaise, at: S.createdAt, order: O.orderNumber, to: O.consignee })
    .from(S).innerJoin(O, eq(O.id, S.orderId)).where(and(eq(S.orgId, orgId), live)).orderBy(desc(S.createdAt)).limit(50);
  const bills = list.length ? await db.select({ s: R.shipmentId, n: R.number, t: R.totalPaise }).from(R).where(inArray(R.shipmentId, list.map((x) => x.id))) : [];
  return list.map((x) => { const b = bills.find((r) => r.s === x.id); return { id: x.id, awb: x.awb, carrier: x.carrier, order: x.order, at: x.at, name: (x.to as { name?: string }).name ?? "", pricePaise: x.sell + x.margin, number: b?.n ?? null, billPaise: b?.t ?? null }; });
}
