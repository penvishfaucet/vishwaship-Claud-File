import { can } from "@/server/auth/rbac";
import { apiStaff, joiningStaff } from "@/server/auth/session";
import { pdfResponse } from "@/server/client-agreement-pdf";
import { apiError } from "@/server/http";
import { ipFromHeaders, rateLimit } from "@/server/security/rate-limit";
import { draftAgreement, JoiningError, type SignInput, signStaffAgreement, staffAgreementFile } from "@/server/staff-joining";
import { staffAgreementPdf } from "@/server/staff-joining-pdf";

export const dynamic = "force-dynamic";

/** GET: a signed copy by its id, or "draft" = the unsigned agreement. Your own, or anybody's for who manages staff (?user= for a draft). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await joiningStaff();
  if (!me) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params, q = new URL(req.url).searchParams, download = !!q.get("download");
  // a new person who has not signed yet is not "signed in" for apiStaff, so a manager is always a full staff session
  const manager = can((await apiStaff())?.role, "staff.manage");
  if (id === "draft") {
    const d = await draftAgreement(manager && q.get("user") ? q.get("user")! : me.userId);
    return d ? pdfResponse(await staffAgreementPdf(d.text, null), "Staff-Agreement-to-read", download) : apiError(404, "not_found", "No agreement is ready yet");
  }
  const f = await staffAgreementFile(id, manager ? undefined : me.userId);
  return f ? pdfResponse(f.pdf, f.number, download) : apiError(404, "not_found", "Agreement not found");
}

/** POST /sign/: the staff member signs their own agreement. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if ((await params).id !== "sign") return apiError(404, "not_found", "Not found");
  const me = await joiningStaff();
  if (!me) return apiError(401, "unauthorized", "Please log in again");
  if (!(await rateLimit(`staffjoin:sign:${me.userId}`, 20, 3600)).ok) return apiError(429, "rate_limited", "Too many tries. Please wait an hour.");
  const body = (await req.json().catch(() => null)) as SignInput | null;
  if (!body || typeof body !== "object") return apiError(400, "validation_error", "Please try again");
  try {
    const r = await signStaffAgreement(me.userId, body, { ip: ipFromHeaders(req.headers), ua: req.headers.get("user-agent") ?? "" });
    return Response.json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof JoiningError) return apiError(422, "validation_error", e.message);
    throw e;
  }
}
