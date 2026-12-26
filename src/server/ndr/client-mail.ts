import "server-only";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import { plainReason, scanActivity, scanReason } from "@/lib/tracking-timeline";
import { getDb, schema } from "@/server/db/client";
import { hideProviders } from "@/server/customer-safe";
import { rule, retryEmail, sendEmail } from "@/server/email/service";
import { detailVars } from "@/server/email/shipment-details";

/**
 * Owner 2026-12-26: when a delivery fails, the customer gets a mail with the AWB, the courier's reason and what to do.
 * - Every courier partner: sent as soon as our tracking sees the failed attempt (job ndr.client_mail).
 * - Shipmozo's daily NDR report mail (ndr/shipmozo-report.ts) fills the gaps: a reason tracking did not have, or a parcel
 *   whose customer was never told. It never repeats a mail for the same attempt.
 */
const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
const NO_CAUSE = "Delivery attempt failed — courier has not given a reason";
const STALE_MS = 3 * 86400_000;
const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const ist = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });

/** The courier's words → short plain reason, the words themselves when they add something, and whether a cause is known. */
export function ndrReason(rawStatus: string | null | undefined, remark?: string | null): { reason: string; words: string; known: boolean } {
  const e = { status: "ndr", rawStatus, remark, occurredAt: new Date(0) };
  const words = rawStatus?.trim() || remark?.trim() ? hideProviders(scanActivity(e)).slice(0, 160) : "";
  const r = scanReason(e);
  const label = !words ? NO_CAUSE : (r && plainReason(e, r)) || words;
  return { reason: label, words: words && words.toLowerCase() !== label.toLowerCase() ? words : "", known: label !== NO_CAUSE };
}

/** What the customer should do next, by reason. */
export function ndrHint(reason: string): string {
  if (/finished its delivery attempts/i.test(reason)) return "The courier may send the parcel back soon. Please speak to your customer and tell us today whether to deliver again or return it.";
  if (/address/i.test(reason)) return "Please check the address with your customer and send us the correct one.";
  if (/refused|cancelled/i.test(reason)) return "Please call your customer. If they still want the parcel choose Reattempt, otherwise choose Return.";
  if (/payment/i.test(reason)) return "Please ask your customer to keep the payment ready, then choose Reattempt.";
  if (/otp|code/i.test(reason)) return "Please ask your customer to give the delivery code to the delivery person, then choose Reattempt.";
  if (/contacted|not available|closed/i.test(reason)) return "Please call your customer, check that the phone number is right and someone will be there, then choose Reattempt.";
  return "Please speak to your customer, then choose Reattempt, a new address, or Return.";
}

export type NdrMailResult = { status: "sent" | "failed" | "skipped" | "duplicate"; error?: string };

/** Mail the customer about the current failed delivery. `report`: called for a row of the partner's NDR report. */
export async function sendNdrMail(shipmentId: string, report?: { reason: string }): Promise<NdrMailResult> {
  const r = await rule("shipment_ndr");
  if (!r.enabled || !r.toClient) return { status: "skipped", error: "Rule is off" };
  const db = await getDb();
  const [row] = await db.select({ s: schema.shipments, o: schema.orders, org: schema.orgs }).from(schema.shipments)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId)).where(eq(schema.shipments.id, shipmentId));
  if (!row?.s.awb) return { status: "skipped", error: "No AWB" };
  if (row.s.provider === "demo" && process.env.NODE_ENV === "production") return { status: "skipped", error: "Demo" };
  if (row.s.status !== "ndr") return { status: "skipped", error: "No longer a failed delivery" };
  const { s, o, org } = row, E = schema.shipmentEvents, L = schema.emailLogs;
  const [ev] = await db.select().from(E).where(and(eq(E.shipmentId, s.id), eq(E.status, "ndr"))).orderBy(desc(E.occurredAt)).limit(1);
  const [last] = await db.select().from(L).where(and(eq(L.shipmentId, s.id), eq(L.event, "shipment_ndr"))).orderBy(desc(L.createdAt)).limit(1);
  const [cs] = await db.select().from(schema.ndrCases).where(and(eq(schema.ndrCases.shipmentId, s.id), eq(schema.ndrCases.kind, "ndr"))).orderBy(desc(schema.ndrCases.createdAt)).limit(1);
  let why = ndrReason(ev?.rawStatus, ev?.remark);
  if (report) {
    if (cs && cs.status !== "open") return { status: "skipped", error: "The customer has already decided" };
    if (!why.known) { const w = ndrReason(report.reason); if (w.known) why = w; }
    if (last && last.status !== "failed") {
      const [again] = await db.select({ id: E.id }).from(E).where(and(eq(E.shipmentId, s.id), eq(E.status, "out_for_delivery"), gt(E.occurredAt, last.createdAt))).limit(1);
      const told = (last.vars as Record<string, string>).reason_known === "yes" || !why.known;
      if (told && !again) return { status: "duplicate" };
    }
  } else if (ev && Date.now() - ev.occurredAt.getTime() > STALE_MS) return { status: "skipped", error: "Old scan" }; // an old parcel read for the first time

  const [u] = await db.select({ email: schema.users.email, name: schema.users.name }).from(schema.users)
    .where(and(eq(schema.users.orgId, org.id), eq(schema.users.kind, "customer"), eq(schema.users.active, true))).orderBy(asc(schema.users.createdAt)).limit(1);
  if (!u?.email) return { status: "skipped", error: "The customer has no email" };
  const slug = why.reason.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60);
  const dedupeKey = `shipment_ndr:${s.id}:${ev ? istDay(ev.occurredAt) : cs?.id ?? "x"}:${slug}`;
  const [old] = await db.select({ id: L.id, status: L.status }).from(L).where(eq(L.dedupeKey, dedupeKey));
  if (old) {
    if (old.status !== "failed") return { status: "duplicate" };
    const x = await retryEmail(old.id);
    return x.ok ? { status: "sent" } : { status: "failed", error: x.message };
  }
  const x = await sendEmail({
    event: "shipment_ndr", to: u.email, toKind: "client", orgId: org.id, shipmentId: s.id, dedupeKey,
    vars: {
      ...detailVars({ awb: s.awb, lr: s.lrNumber, order: o.orderNumber, store: org.businessName, consignee: o.consignee as { name?: string; city?: string; state?: string } }),
      customer_name: org.businessName || u.name, order_id: o.orderNumber, awb_number: s.awb!, courier_name: hideProviders(s.carrierName), ndr_reason: why.reason, reason_known: why.known ? "yes" : "no",
      reason_details: [`Reason: ${why.reason}`, why.words ? `Courier's words: ${why.words}` : "", ev ? `Failed on: ${ist(ev.occurredAt)}` : ""].filter(Boolean).join("\n"),
      ndr_hint: ndrHint(why.reason), tracking_link: `${appUrl()}/portal/ndr/`,
    },
  });
  return { status: x.status, error: x.error };
}
