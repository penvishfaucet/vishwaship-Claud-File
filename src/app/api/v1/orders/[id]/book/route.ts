import { z } from "zod";
import { apiKeyAuth, withIdempotency } from "@/server/api/auth";
import { BOOK_STATUS, apiAudit, apiBookNow } from "@/server/api/v1-orders";
import { bookOrder } from "@/server/booking/service";
import { hideProviders } from "@/server/customer-safe";

/** Book an order: with a quote_id from POST /quotes, or courier "rules" / "cheapest" to let Vishwaship choose. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await apiKeyAuth(req, "shipments:write");
  if (!a.ok) return a.res;
  const { id } = await params;
  const raw = await req.text();
  return withIdempotency(req, a.orgId, a.keyId, raw, async () => {
    let json: unknown;
    try { json = JSON.parse(raw || "{}"); } catch { return { status: 400, body: { error: { code: "validation_error", message: "Body must be JSON" } } }; }
    const p = z.union([z.object({ quote_id: z.string().min(4).max(80) }), z.object({ courier: z.enum(["rules", "cheapest"]) })]).safeParse(json);
    if (!p.success) return { status: 422, body: { error: { code: "validation_error", message: "Send quote_id, or courier: \"rules\" / \"cheapest\"" } } };
    if ("courier" in p.data) {
      const b = await apiBookNow(a.orgId, id, p.data.courier, a.keyId);
      await apiAudit(a.orgId, a.keyId, b.ok ? "order.book" : "order.book_failed", id, { courier: p.data.courier, ...(b.ok ? { awb: b.awb } : { code: b.code }) });
      if (b.ok) return { status: 201, body: { data: { shipment_id: b.shipmentId, awb: b.awb, booking_state: b.state, carrier: b.carrier, service: b.service, total_paise: b.totalPaise } } };
      return { status: b.status, body: { error: { code: b.code, message: b.message } } };
    }
    const r = await bookOrder({ orgId: a.orgId, orderId: id, quoteId: p.data.quote_id, actorUserId: `api:${a.keyId}` });
    await apiAudit(a.orgId, a.keyId, r.ok ? "order.book" : "order.book_failed", id, r.ok ? { awb: r.awb } : { code: r.code });
    if (r.ok) return { status: 201, body: { data: { shipment_id: r.shipmentId, awb: r.awb, booking_state: r.state } } };
    return { status: BOOK_STATUS[r.code] ?? 400, body: { error: { code: r.code, message: hideProviders(r.message), ...(r.code === "price_changed" ? { new_quote_id: r.newQuoteId, old_total_paise: r.oldTotal, new_total_paise: r.newTotal } : {}) } } };
  });
}
