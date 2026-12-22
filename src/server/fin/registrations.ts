import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { gstinProblem, gstinState, isGstin, stateCodeOf, stateName } from "@/lib/gst";
import { FinError } from "./approvals";

/**
 * A customer's GST registrations. The default one is copied to the customer profile (orgs), which invoices read; issued
 * invoices keep their own copy, so a change here never touches them. "Verified" is set only by staff who looked the
 * GSTIN up on the GST portal: a correct check digit alone does not prove that a registration exists.
 */
export type Reg = typeof schema.orgGstRegistrations.$inferSelect;
export type RegInput = { gstin: string; legalName: string; tradeName?: string; line1: string; line2?: string; city: string; state: string; pincode: string; billingEmail?: string; contactName?: string; contactPhone?: string };

export async function registrations(orgId: string): Promise<Reg[]> {
  const db = await getDb(), T = schema.orgGstRegistrations;
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, orgId));
  let rows = await db.select().from(T).where(eq(T.orgId, orgId)).orderBy(desc(T.isDefault), asc(T.createdAt));
  // the profile can also be changed in Settings or by staff: the list follows it
  const g = isGstin(org?.gstin) ? org.gstin!.trim().toUpperCase() : null, def = rows.find((r) => r.isDefault);
  if (org && (def?.gstin ?? null) !== g) {
    await db.transaction(async (tx) => {
      await tx.update(T).set({ isDefault: false }).where(eq(T.orgId, orgId));
      if (g) await tx.insert(T).values({ id: newId("reg"), orgId, gstin: g, legalName: org.gstLegalName || org.businessName, address: org.address ?? {}, isDefault: true }).onConflictDoUpdate({ target: [T.orgId, T.gstin], set: { isDefault: true, active: true } });
    });
    rows = await db.select().from(T).where(eq(T.orgId, orgId)).orderBy(desc(T.isDefault), asc(T.createdAt));
  }
  return rows;
}

export async function saveRegistration(orgId: string, by: { userId: string; kind: "staff" | "customer" }, a: RegInput) {
  const gstin = a.gstin.trim().toUpperCase(), p = gstinProblem(gstin);
  if (!gstin || p) throw new FinError(p || "Enter the GSTIN");
  const st = stateCodeOf(a.state);
  if (!st) throw new FinError(`"${a.state}" is not an Indian State / UT name`);
  if (gstinState(gstin) !== st) throw new FinError(`This GSTIN is registered in ${stateName(gstinState(gstin))}, but the address is in ${stateName(st)}`);
  const db = await getDb(), T = schema.orgGstRegistrations, rows = await registrations(orgId);
  if (rows.length >= 40) throw new FinError("Too many registrations");
  const v = { legalName: a.legalName, tradeName: a.tradeName || null, address: { line1: a.line1, line2: a.line2 ?? "", city: a.city, state: stateName(st), pincode: a.pincode }, billingEmail: a.billingEmail || null, contactName: a.contactName || null, contactPhone: a.contactPhone || null, updatedAt: new Date() };
  // changed details have to be checked again
  await db.insert(T).values({ id: newId("reg"), orgId, gstin, ...v }).onConflictDoUpdate({ target: [T.orgId, T.gstin], set: { ...v, active: true, status: "unverified", verifiedBy: null, verifiedAt: null } });
  await audit({ actorUserId: by.userId, actorKind: by.kind, orgId, action: "billing.gst_registration", details: { gstin } });
  if (rows.find((r) => r.gstin === gstin)?.isDefault) await makeDefault(orgId, by, gstin);
}
export async function makeDefault(orgId: string, by: { userId: string; kind: "staff" | "customer" }, gstin: string) {
  const db = await getDb(), T = schema.orgGstRegistrations;
  const [r] = await db.select().from(T).where(and(eq(T.orgId, orgId), eq(T.gstin, gstin), eq(T.active, true)));
  if (!r) throw new FinError("Registration not found");
  const [org] = await db.select({ address: schema.orgs.address, gstin: schema.orgs.gstin }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  await db.transaction(async (tx) => {
    await tx.update(T).set({ isDefault: false }).where(eq(T.orgId, orgId));
    await tx.update(T).set({ isDefault: true }).where(eq(T.id, r.id));
    await tx.update(schema.orgs).set({ gstin: r.gstin, gstLegalName: r.legalName, address: { ...((org?.address ?? {}) as object), ...(r.address as object) } }).where(eq(schema.orgs.id, orgId));
  });
  await audit({ actorUserId: by.userId, actorKind: by.kind, orgId, action: "billing.gst_default", details: { from: org?.gstin ?? null, to: gstin } });
}
export async function verifyRegistration(staffId: string, id: string, status: "verified" | "invalid", businessStatus: string, note: string) {
  const db = await getDb(), T = schema.orgGstRegistrations;
  const [r] = await db.update(T).set({ status, businessStatus, verifyNote: note, verifiedBy: staffId, verifiedAt: new Date() }).where(eq(T.id, id)).returning();
  if (!r) throw new FinError("Registration not found");
  if (status === "invalid") await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.orgId, kind: "billing", title: `GSTIN ${r.gstin} could not be confirmed: ${note}`.slice(0, 200), href: "/portal/billing/gst/?tab=profile" });
  await audit({ actorUserId: staffId, actorKind: "staff", orgId: r.orgId, action: "gst.registration_check", targetType: "gst_registration", targetId: id, details: { gstin: r.gstin, status, note } });
}
