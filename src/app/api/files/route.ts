import { can } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { staffHasGrant } from "@/server/sales360/access";
import { getPrivate, verifyLink } from "@/server/storage";

/** Serves private documents only with a valid short-lived signature AND a staff session allowed to read KYC. */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const key = u.searchParams.get("key") ?? "", exp = u.searchParams.get("exp") ?? "", sig = u.searchParams.get("sig") ?? "";
  if (!verifyLink(key, exp, sig)) return apiError(403, "forbidden", "Link expired or invalid");
  const s = await apiStaff();
  // the owner may give a salesman the KYC switch for his own customers: only that customer's KYC files open for him
  const kycOrg = /^kyc\/([^/]+)\/[^/]+$/.exec(key)?.[1];
  if (!s || !(can(s.role, "kyc.documents.read") || (kycOrg && (await staffHasGrant(s, kycOrg, "kyc"))))) return apiError(403, "forbidden", "Not allowed");
  let buf: Buffer;
  try {
    buf = await getPrivate(key);
  } catch (e) {
    // Typically a file saved on the server disk before cloud storage was set up, lost on a redeploy.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return apiError(404, "not_found", "File not found — it was lost before cloud storage was set up. Ask the customer to upload it again.");
    throw e;
  }
  const type = key.endsWith(".pdf") ? "application/pdf" : key.endsWith(".png") ? "image/png" : "image/jpeg";
  return new Response(new Uint8Array(buf), { headers: { "content-type": type, "cache-control": "private, no-store", "content-disposition": "inline", "x-content-type-options": "nosniff" } });
}
