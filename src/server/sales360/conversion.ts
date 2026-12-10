import "server-only";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { QUALIFIED_STAGES } from "@/lib/sales360";

/**
 * Lead-to-customer checklist (design p.10). Every tick is read from the records — the lead timeline, the customer
 * account, KYC, the wallet recharges and shipments — never typed in. Conversion = first verified recharge.
 */
export type Milestone = { key: string; label: string; done: boolean; at: Date | null; detail: string };
const QUAL: string[] = [...QUALIFIED_STAGES, "qualified", "requirement", "quotation", "negotiation", "signup_sent", "registered", "kyc_pending", "activated"];

export async function milestones(lead: { id: string; orgId: string | null; stage: string }): Promise<Milestone[]> {
  const db = await getDb();
  const A = schema.crmActivities;
  const acts = await db.select({ at: A.createdAt, meta: A.meta }).from(A).where(and(eq(A.leadId, lead.id), eq(A.kind, "status"))).orderBy(asc(A.createdAt));
  const firstTo = (stages: string[]) => acts.find((x) => stages.includes(String((x.meta as Record<string, unknown> | null)?.to ?? "")))?.at ?? null;
  const qualAt = firstTo(QUAL);
  const inviteAt = firstTo(["signup_sent", "interested", "recharge_pending", "converted"]);
  let org: { createdAt: Date; kyc: string; name: string } | null = null, rech: Date | null = null, ship: Date | null = null;
  if (lead.orgId) {
    const [o] = await db.select({ createdAt: schema.orgs.createdAt, kyc: schema.orgs.kycStatus, name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, lead.orgId));
    org = o ?? null;
    const [r] = await db.select({ at: sql<Date | null>`min(coalesce(${schema.recharges.paidAt}, ${schema.recharges.createdAt}))` }).from(schema.recharges)
      .where(and(eq(schema.recharges.orgId, lead.orgId), eq(schema.recharges.status, "credited"), ne(schema.recharges.method, "demo")));
    rech = r?.at ? new Date(r.at) : null;
    const [s] = await db.select({ at: sql<Date | null>`min(${schema.shipments.createdAt})` }).from(schema.shipments)
      .where(and(eq(schema.shipments.orgId, lead.orgId), sql`${schema.shipments.status} not in ('cancelled', 'booking_failed')`));
    ship = s?.at ? new Date(s.at) : null;
  }
  const kycSubmitted = !!org && ["pending", "approved", "changes_requested"].includes(org.kyc);
  return [
    { key: "qualified", label: "Lead qualified", done: !!qualAt || QUAL.includes(lead.stage), at: qualAt, detail: "" },
    { key: "invite", label: "Sign-up link sent", done: !!inviteAt || !!org, at: inviteAt, detail: "" },
    { key: "registered", label: "Customer registered", done: !!org, at: org?.createdAt ?? null, detail: org ? org.name : "Waiting for sign-up" },
    { key: "kyc_submitted", label: "KYC submitted", done: kycSubmitted, at: null, detail: org ? (org.kyc === "changes_requested" ? "Changes asked" : org.kyc === "rejected" ? "Rejected" : "") : "" },
    { key: "kyc_approved", label: "KYC approved / account active", done: org?.kyc === "approved", at: null, detail: "" },
    { key: "recharge", label: "First verified recharge (conversion)", done: !!rech, at: rech, detail: rech ? "" : "Waiting for a verified payment" },
    { key: "shipment", label: "First shipment booked", done: !!ship, at: ship, detail: ship ? "" : "Waiting for the first booking" },
  ];
}
