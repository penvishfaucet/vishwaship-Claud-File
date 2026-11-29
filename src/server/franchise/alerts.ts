import "server-only";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";

/**
 * Franchise notifications (owner 2026-11-29): an in-app list on the franchise dashboard and an email to the owner.
 * Events: new customer signed up, KYC decision, first shipment, NDR, weight dispute, payout approved / paid, customer
 * moved in or out, lead follow-up due. Each event is sent once (dedupe key). Email is optional per event kind
 * (Admin → Settings → Email → "Franchise alert" switches the email off for everyone).
 */
export type AlertKind = "customer" | "kyc" | "shipment" | "ndr" | "weight" | "payout" | "lead";
export const ALERT_LABEL: Record<AlertKind, string> = { customer: "Customer", kyc: "KYC", shipment: "Shipment", ndr: "Delivery problem", weight: "Weight dispute", payout: "Payout", lead: "Lead" };

export async function notifyFranchise(franchiseId: string, a: { kind: AlertKind; title: string; href?: string; dedupeKey: string; email?: boolean }) {
  try {
    const db = await getDb();
    const r = await db.insert(schema.franchiseAlerts).values({ id: newId("fal"), franchiseId, kind: a.kind, title: a.title.slice(0, 300), href: a.href ?? null, dedupeKey: a.dedupeKey })
      .onConflictDoNothing().returning({ id: schema.franchiseAlerts.id });
    if (!r.length || a.email === false) return;
    const [f] = await db.select({ email: schema.franchises.email, name: schema.franchises.businessName, status: schema.franchises.status }).from(schema.franchises).where(eq(schema.franchises.id, franchiseId));
    if (!f?.email || f.status === "terminated") return;
    const { sendEmail } = await import("@/server/email/service");
    const { siteBase } = await import("./referral");
    await sendEmail({ event: "franchise_alert", to: f.email, toKind: "client", dedupeKey: `fal:${a.dedupeKey}`, vars: { franchise_name: f.name, title: a.title, link: `${await siteBase()}${a.href ?? "/franchise/"}` } });
  } catch (e) {
    console.error("[franchise alert]", (e as Error).message); // never break the event that triggered it
  }
}

export async function alertsOf(franchiseId: string, limit = 30) {
  const db = await getDb();
  return db.select().from(schema.franchiseAlerts).where(eq(schema.franchiseAlerts.franchiseId, franchiseId)).orderBy(desc(schema.franchiseAlerts.createdAt)).limit(limit);
}
export async function markAlertsRead(franchiseId: string) {
  const db = await getDb();
  await db.update(schema.franchiseAlerts).set({ readAt: new Date() }).where(and(eq(schema.franchiseAlerts.franchiseId, franchiseId), isNull(schema.franchiseAlerts.readAt)));
}

/**
 * Sweep (every 15 minutes): events that happen elsewhere in the system, found from the data so no other module has to
 * change. Looks back 2 days; dedupe keys make each alert once.
 */
export async function sweepFranchiseAlerts(now = new Date()) {
  const db = await getDb();
  const since = new Date(now.getTime() - 2 * 86400_000);
  let n = 0;
  const send = async (fid: string | null, a: Parameters<typeof notifyFranchise>[1]) => { if (fid) { await notifyFranchise(fid, a); n++; } };

  // new customers (referral, campaign, admin link)
  for (const o of await db.select({ id: schema.orgs.id, f: schema.orgs.franchiseId, name: schema.orgs.businessName, src: schema.orgs.franchiseLinkSource }).from(schema.orgs)
    .where(and(sql`${schema.orgs.franchiseId} is not null`, gte(schema.orgs.franchiseLinkedAt, since)))) {
    if (o.src === "transfer") continue; // the transfer decision sends its own alert
    await send(o.f, { kind: "customer", title: `New customer: ${o.name}`, href: `/franchise/customers/${o.id}/`, dedupeKey: `new:${o.id}:${o.f}` });
  }
  // KYC decisions of their customers
  // (decision time = the KYC document review time)
  for (const o of await db.selectDistinct({ id: schema.orgs.id, f: schema.orgs.franchiseId, name: schema.orgs.businessName, kyc: schema.orgs.kycStatus }).from(schema.orgs)
    .innerJoin(schema.kycDocuments, eq(schema.kycDocuments.orgId, schema.orgs.id))
    .where(and(sql`${schema.orgs.franchiseId} is not null`, inArray(schema.orgs.kycStatus, ["approved", "rejected"]), gte(schema.kycDocuments.reviewedAt, since)))) {
    await send(o.f, { kind: "kyc", title: `KYC ${o.kyc === "approved" ? "approved" : "rejected"}: ${o.name}`, href: `/franchise/customers/${o.id}/`, dedupeKey: `kyc:${o.id}:${o.kyc}` });
  }
  // first shipment of a customer with this franchise
  const firsts = await db.execute(sql`
    select s.franchise_id as f, s.org_id as org, o.business_name as name, min(s.created_at) as first
    from shipments s join orgs o on o.id = s.org_id
    where s.franchise_id is not null and s.booking_status = 'confirmed'
    group by s.franchise_id, s.org_id, o.business_name having min(s.created_at) >= ${since}`);
  for (const r of ((firsts as { rows?: Array<Record<string, string>> }).rows ?? (firsts as unknown as Array<Record<string, string>>))) {
    await send(r.f, { kind: "shipment", title: `First shipment booked: ${r.name}`, href: `/franchise/customers/${r.org}/`, dedupeKey: `first:${r.org}:${r.f}` });
  }
  // NDR (failed delivery attempt) on their shipments
  for (const s of await db.select({ id: schema.shipments.id, f: schema.shipments.franchiseId, org: schema.shipments.orgId, awb: schema.shipments.awb }).from(schema.shipments)
    .where(and(sql`${schema.shipments.franchiseId} is not null`, eq(schema.shipments.status, "ndr"), gte(schema.shipments.lastEventAt, since))).limit(500)) {
    await send(s.f, { kind: "ndr", title: `Delivery attempt failed — AWB ${s.awb ?? s.id}. Help your customer decide: re-attempt or return.`, href: `/franchise/customers/${s.org}/`, dedupeKey: `ndr:${s.id}`, email: false });
  }
  // weight disputes raised on their shipments
  for (const w of await db.select({ id: schema.weightDisputes.id, f: schema.shipments.franchiseId, org: schema.weightDisputes.orgId, awb: schema.shipments.awb, status: schema.weightDisputes.status }).from(schema.weightDisputes)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.weightDisputes.shipmentId))
    .where(and(sql`${schema.shipments.franchiseId} is not null`, gte(schema.weightDisputes.createdAt, since))).limit(500)) {
    await send(w.f, { kind: "weight", title: `Weight discrepancy on AWB ${w.awb ?? ""} — the customer can dispute it with proof`, href: `/franchise/customers/${w.org}/`, dedupeKey: `wd:${w.id}` });
  }
  // payout statements approved / paid
  for (const p of await db.select().from(schema.franchisePayouts).where(and(inArray(schema.franchisePayouts.status, ["approved", "paid"]), gte(schema.franchisePayouts.updatedAt, since)))) {
    await send(p.franchiseId, { kind: "payout", title: p.status === "paid" ? `Payout paid: statement ${p.statementNumber}, UTR ${p.utr}` : `Statement ${p.statementNumber} approved — payment is due`, href: "/franchise/earnings/", dedupeKey: `payout:${p.id}:${p.status}` });
  }
  // lead follow-ups due today
  const today = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  for (const l of await db.select({ f: schema.franchiseLeads.franchiseId, n: sql<number>`count(*)::int` }).from(schema.franchiseLeads)
    .where(and(sql`${schema.franchiseLeads.followUpOn} <= ${now}`, inArray(schema.franchiseLeads.status, ["new", "contacted", "interested"]))).groupBy(schema.franchiseLeads.franchiseId)) {
    await send(l.f, { kind: "lead", title: `${l.n} lead follow-up${l.n === 1 ? "" : "s"} due`, href: "/franchise/marketing/?tab=leads&due=1", dedupeKey: `leads:${l.f}:${today}`, email: false });
  }
  return n;
}
