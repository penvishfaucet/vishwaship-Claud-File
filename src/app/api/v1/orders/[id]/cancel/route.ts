import { z } from "zod";
import { apiKeyAuth, withIdempotency } from "@/server/api/auth";
import { apiAudit } from "@/server/api/v1-orders";
import { hideProviders } from "@/server/customer-safe";
import { cancelOrder } from "@/server/shipments/cancel";

const STATUS = { not_found: 404, not_allowed: 409, failed: 502 } as const;

/** Cancel an order (before pickup). A booked shipment is cancelled with the courier and the charge refunded to the wallet. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await apiKeyAuth(req, "orders:write");
  if (!a.ok) return a.res;
  const { id } = await params;
  const raw = await req.text();
  return withIdempotency(req, a.orgId, a.keyId, raw, async () => {
    let json: unknown = {};
    try { json = JSON.parse(raw || "{}"); } catch { return { status: 400, body: { error: { code: "validation_error", message: "Body must be JSON" } } }; }
    const p = z.object({ reason: z.string().trim().max(200).optional() }).safeParse(json);
    const reason = p.success ? p.data.reason : undefined;
    const r = await cancelOrder({ orgId: a.orgId, orderId: id, actorUserId: `api:${a.keyId}`, actorKind: "customer", reason: reason ? `API: ${reason}` : "API", keepTrying: true });
    await apiAudit(a.orgId, a.keyId, r.ok ? "order.cancel" : r.state === "requested" ? "order.cancel_requested" : "order.cancel_failed", id, { reason });
    if (r.ok) return { status: 200, body: { data: { id, status: "cancelled", refunded_paise: r.refundedPaise, message: hideProviders(r.message) } } };
    if (r.state === "requested") return { status: 202, body: { data: { id, status: "cancel_requested", refunded_paise: 0, message: hideProviders(r.message) } } };
    return { status: STATUS[r.state], body: { error: { code: r.state, message: hideProviders(r.message) } } };
  });
}
