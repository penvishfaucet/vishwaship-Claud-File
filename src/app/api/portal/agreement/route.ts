import { eq } from "drizzle-orm";
import { AGREEMENT_VERSION } from "@/lib/client-agreement";
import { apiCustomer } from "@/server/auth/session";
import { agreementInit, agreementState, type SignInput, signAgreement } from "@/server/client-agreement";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { clientIp } from "@/server/security/rate-limit";

export const dynamic = "force-dynamic";

/** GET: what the booking popup shows, read fresh from the account. `ask` false = nothing left to accept. */
export async function GET() {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (s.impersonatorId) return apiError(403, "forbidden", "Only the customer can accept this agreement, from their own login.");
  const db = await getDb();
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, s.orgId));
  if (!org) return apiError(404, "not_found", "Account not found");
  const state = await agreementState(org);
  return Response.json({ ask: state.ask, version: AGREEMENT_VERSION, updated: !!state.latest, ...(state.ask ? { init: await agreementInit(org, s.userId) } : {}) }, { headers: { "cache-control": "no-store" } });
}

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
