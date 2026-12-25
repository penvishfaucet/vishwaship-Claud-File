import { can } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { rateLimit } from "@/server/security/rate-limit";
import { AttendanceError, photoKey, punch } from "@/server/staff-attendance";
import { getPrivate, sniffUpload } from "@/server/storage";

export const dynamic = "force-dynamic";
const MAX = 4 * 1024 * 1024;

/** GET ?id=&side=in|out: one selfie, for the person and for who looks after attendance. */
export async function GET(req: Request) {
  const me = await apiStaff();
  if (!me) return apiError(401, "unauthorized", "Please log in");
  const q = new URL(req.url).searchParams;
  const p = await photoKey(q.get("id") ?? "", q.get("side") === "out" ? "out" : "in");
  if (!p || (p.userId !== me.userId && !can(me.role, "staff.attendance"))) return apiError(404, "not_found", "Picture not found");
  const buf = await getPrivate(p.key).catch(() => null), f = buf && sniffUpload(buf);
  if (!buf || !f) return apiError(404, "not_found", "Picture not found");
  return new Response(new Uint8Array(buf), { headers: { "content-type": f.mime, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } });
}

/** POST form data { side, via, note, photo? }: start or end the day with a selfie. Never for somebody else. */
export async function POST(req: Request) {
  const me = await apiStaff();
  if (!me || me.impersonatorId) return apiError(401, "unauthorized", "Please log in again");
  if (!(await rateLimit(`attendance:${me.userId}`, 20, 600)).ok) return apiError(429, "rate_limited", "Too many tries. Please wait a few minutes.");
  if (Number(req.headers.get("content-length") ?? 0) > MAX) return apiError(413, "validation_error", "The picture is too large.");
  const fd = await req.formData().catch(() => null);
  if (!fd) return apiError(400, "validation_error", "Please try again");
  const file = fd.get("photo");
  try {
    const r = await punch(me.userId, { side: fd.get("side"), via: fd.get("via"), note: fd.get("note"), photo: file instanceof File && file.size ? Buffer.from(await file.arrayBuffer()) : null });
    return Response.json({ ok: true, message: r.message });
  } catch (e) {
    if (e instanceof AttendanceError) return apiError(422, "validation_error", e.message);
    throw e;
  }
}
