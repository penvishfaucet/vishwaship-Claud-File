import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { staffHasGrant } from "@/server/sales360/access";
import { newKey, putPrivate, sniffUpload } from "@/server/storage";
import { newId } from "@/server/util/ids";

const RULES: Record<string, RegExp> = {
  pan: /^[A-Z]{5}\d{4}[A-Z]$/, aadhaar: /^\d{12}$/, cancelled_cheque: /^\d{9,18}$/, gst_certificate: /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
};
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const mask = (s: string) => `${"•".repeat(Math.max(0, s.length - 4))}${s.slice(-4)}`;

/**
 * Staff upload a KYC document for a customer (owner 2026-12-10), one file per call. The file is stored like a customer's own
 * upload (private, encrypted) and waits for review. The document number is optional here: staff often have only the photo.
 */
export async function POST(req: Request) {
  const s = await apiStaff();
  if (!s) return apiError(403, "forbidden", "You do not have permission for this action");
  let fd: FormData;
  try { fd = await req.formData(); } catch { return apiError(400, "validation_error", "Send the file as a form upload"); }
  const orgId = String(fd.get("orgId") ?? "");
  if (!can(s.role, "kyc.review") && !(await staffHasGrant(s, orgId, "kyc"))) return apiError(403, "forbidden", "You do not have permission for this action");
  const docType = String(fd.get("docType") ?? "");
  const number = String(fd.get("number") ?? "").replace(/\s/g, "").toUpperCase();
  const ifsc = String(fd.get("ifsc") ?? "").replace(/\s/g, "").toUpperCase();
  const file = fd.get("file");
  if (!RULES[docType]) return apiError(422, "validation_error", "Unknown document type");
  if (number && !RULES[docType].test(number)) return apiError(422, "validation_error", "Number format is invalid (leave it empty if you do not have it)");
  if (ifsc && !IFSC.test(ifsc)) return apiError(422, "validation_error", "IFSC format is invalid (leave it empty if you do not have it)");
  if (!(file instanceof File)) return apiError(422, "validation_error", "Choose a file");
  const db = await getDb();
  const [org] = await db.select({ id: schema.orgs.id, kycStatus: schema.orgs.kycStatus }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  if (!org) return apiError(404, "not_found", "Customer not found");
  const buf = Buffer.from(await file.arrayBuffer());
  const kind = sniffUpload(buf);
  if (!kind) return apiError(422, "validation_error", "Only PDF, JPG or PNG files up to 5 MB are accepted");
  const key = newKey(`kyc/${orgId}`, kind.ext);
  await putPrivate(key, buf);
  const id = newId("kyc");
  await db.insert(schema.kycDocuments).values({ id, orgId, docType, storageKey: key, mime: kind.mime, sizeBytes: buf.length, maskedNumber: number ? mask(number) : null, status: "pending" });
  if (docType === "cancelled_cheque" && number && ifsc) await db.update(schema.orgs).set({ bankAccountMasked: mask(number), bankIfsc: ifsc }).where(eq(schema.orgs.id, orgId));
  // An already approved customer stays approved (their rates must not change because staff added a file).
  if (org.kycStatus !== "approved") await db.update(schema.orgs).set({ kycStatus: "pending" }).where(eq(schema.orgs.id, orgId));
  await audit({ actorUserId: s.userId, actorKind: "staff", orgId, action: "kyc.staff_upload", targetType: "kyc_document", targetId: id, details: { docType } });
  return NextResponse.json({ ok: true, id }, { status: 201 });
}
