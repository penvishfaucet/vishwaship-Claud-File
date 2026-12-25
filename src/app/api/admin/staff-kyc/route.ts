import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { apiStaff, joiningStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { rateLimit } from "@/server/security/rate-limit";
import { JoiningError } from "@/server/staff-joining";
import { kycFileKey, saveKycFile, submitKyc } from "@/server/staff-kyc";
import { getPrivate, sniffUpload } from "@/server/storage";

export const dynamic = "force-dynamic";

/** GET ?kind=&user=: one KYC file. Your own, or anybody's for who manages staff (written to the audit log). */
export async function GET(req: Request) {
  const me = await joiningStaff();
  if (!me) return apiError(401, "unauthorized", "Please log in");
  const q = new URL(req.url).searchParams, user = q.get("user") ?? me.userId, kind = q.get("kind") ?? "";
  if (user !== me.userId && !can((await apiStaff())?.role, "staff.manage")) return apiError(404, "not_found", "File not found");
  const key = await kycFileKey(user, kind);
  const buf = key ? await getPrivate(key).catch(() => null) : null, f = buf && sniffUpload(buf);
  if (!buf || !f) return apiError(404, "not_found", "File not found");
  if (user !== me.userId) await audit({ actorUserId: me.userId, actorKind: "staff", action: "staff.kyc_viewed", targetType: "user", targetId: user, details: { kind } });
  return new Response(new Uint8Array(buf), { headers: { "content-type": f.mime, "content-disposition": `inline; filename="${kind}.${f.ext}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}

/** POST form data { kind, file } = one file; POST JSON = send the filled form. Always your own. */
export async function POST(req: Request) {
  const me = await joiningStaff();
  if (!me) return apiError(401, "unauthorized", "Please log in again");
  if (!(await rateLimit(`staffkyc:${me.userId}`, 60, 3600)).ok) return apiError(429, "rate_limited", "Too many tries. Please wait an hour.");
  if (Number(req.headers.get("content-length") ?? 0) > 6 * 1024 * 1024) return apiError(413, "validation_error", "The file is too large (up to 5 MB).");
  try {
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const fd = await req.formData().catch(() => null), file = fd?.get("file");
      if (!(file instanceof File) || !file.size) return apiError(400, "validation_error", "Choose a file");
      await saveKycFile(me.userId, fd!.get("kind"), Buffer.from(await file.arrayBuffer()));
    } else {
      const b = await req.json().catch(() => null);
      if (!b || typeof b !== "object") return apiError(400, "validation_error", "Please try again");
      await submitKyc(me.userId, b);
    }
    return Response.json({ ok: true });
  } catch (e) {
    if (e instanceof JoiningError) return apiError(422, "validation_error", e.message);
    throw e;
  }
}
