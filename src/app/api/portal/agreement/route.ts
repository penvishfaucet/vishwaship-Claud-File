import { apiCustomer } from "@/server/auth/session";
import { type SignInput, signAgreement } from "@/server/client-agreement";
import { apiError } from "@/server/http";
import { clientIp } from "@/server/security/rate-limit";

export const dynamic = "force-dynamic";

/** POST: the customer accepts and signs the Client Services Agreement. */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const body = (await req.json().catch(() => null)) as SignInput | null;
  if (!body || typeof body !== "object") return apiError(400, "validation_error", "Please try again");
  const r = await signAgreement(body, { orgId: s.orgId, userId: s.userId, impersonatorId: s.impersonatorId, ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? "" });
  if (!r.ok) return apiError(r.code === "forbidden" ? 403 : r.code === "conflict" ? 409 : 422, r.code, r.message, { field: r.field });
  return Response.json({ ok: true, id: r.id, number: r.number });
}
