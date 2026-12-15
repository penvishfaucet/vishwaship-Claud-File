import "server-only";
import { desc, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";

export const KYC_DOC_TYPES: Array<{ type: string; label: string; numberLabel: string }> = [
  { type: "pan", label: "PAN card", numberLabel: "PAN number" },
  { type: "aadhaar", label: "Aadhaar card", numberLabel: "Aadhaar number" },
  { type: "cancelled_cheque", label: "Cancelled cheque", numberLabel: "Bank account number" },
  { type: "gst_certificate", label: "GST certificate", numberLabel: "GSTIN" },
];
export type KycDecision = "approved" | "changes_requested" | "rejected";
export const isKycDecision = (s: string): s is KycDecision => ["approved", "changes_requested", "rejected"].includes(s);

/** One document reviewed (Admin → KYC and Sales360 → Customer profile): document, customer status, alert, email / WhatsApp, audit. */
export async function reviewKycDocument(docId: string, status: KycDecision, reason: string, staffId: string, onlyOrgId?: string): Promise<{ ok: true; orgStatus: string } | { ok: false; error: "reason" | "not_found" }> {
  if (status !== "approved" && reason.length < 5) return { ok: false, error: "reason" };
  const db = await getDb();
  const [doc] = await db.select().from(schema.kycDocuments).where(eq(schema.kycDocuments.id, docId));
  if (!doc || (onlyOrgId && doc.orgId !== onlyOrgId)) return { ok: false, error: "not_found" };
  await db.update(schema.kycDocuments).set({ status, reviewerId: staffId, reviewReason: reason || null, reviewedAt: new Date() }).where(eq(schema.kycDocuments.id, docId));
  // Org status: approved when every required doc's latest version is approved.
  const docs = await db.select().from(schema.kycDocuments).where(eq(schema.kycDocuments.orgId, doc.orgId)).orderBy(desc(schema.kycDocuments.createdAt));
  const latest = (t: string) => docs.find((d) => d.docType === t);
  const req = ["pan", "aadhaar", "cancelled_cheque"].map(latest);
  const computed = req.some((d) => d?.status === "rejected") ? "rejected" : req.some((d) => d?.status === "changes_requested") ? "changes_requested" : req.every((d) => d?.status === "approved") ? "approved" : "pending";
  const [before] = await db.select({ kycStatus: schema.orgs.kycStatus }).from(schema.orgs).where(eq(schema.orgs.id, doc.orgId));
  // A customer approved manually (without documents) stays approved when a document is reviewed later; only a reject / change request moves them back.
  const orgStatus = before?.kycStatus === "approved" && computed === "pending" ? "approved" : computed;
  await db.update(schema.orgs).set({ kycStatus: orgStatus }).where(eq(schema.orgs.id, doc.orgId));
  // KYC just became fully approved → email + WhatsApp "your KYC is approved and your best rates are active" (once; never blocks review).
  if (orgStatus === "approved" && before?.kycStatus !== "approved") {
    const { onKycApproved } = await import("@/server/kyc-approval");
    await onKycApproved(doc.orgId);
  }
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: doc.orgId, kind: "kyc", title: `KYC ${doc.docType.replace("_", " ")}: ${status.replace("_", " ")}${reason ? ` — ${reason}` : ""}`, href: "/portal/kyc/" });
  await audit({ actorUserId: staffId, actorKind: "staff", orgId: doc.orgId, action: `kyc.${status}`, targetType: "kyc_document", targetId: docId, details: { reason } });
  return { ok: true, orgStatus };
}
