import { NextResponse } from "next/server";
import { AUTO_BOOK, apiKeyAuth, v1Error, withIdempotency } from "@/server/api/auth";
import { apiAudit, apiBookNow, apiWarehouses, takeDailyOrderSlot } from "@/server/api/v1-orders";
import { OrderInput, createOrder } from "@/server/orders/create";
import { listOrders } from "@/server/portal/queries";
import { rupeesToPaise } from "@/lib/money";
import { hideProviders } from "@/server/customer-safe";

const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => ({ status, body: { error: { code, message, ...extra } } });

/**
 * POST /api/v1/orders — a client's store sends its new order here. With auto_book ("rules" or "cheapest", from the
 * request or the key's setting) the order is booked with a courier at once and the AWB comes back in the answer.
 * Safety: Idempotency-Key (a retry never makes a second order), daily order limit and max order value per key,
 * the order number must be new, the wallet is checked before any booking.
 */
export async function POST(req: Request) {
  const a = await apiKeyAuth(req, "orders:write");
  if (!a.ok) return a.res;
  const raw = await req.text();
  if (raw.length > 200_000) return v1Error(413, "too_large", "Request body is too large");
  return withIdempotency(req, a.orgId, a.keyId, raw, async () => {
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { return err(400, "validation_error", "Body must be JSON"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return err(400, "validation_error", "Body must be a JSON object");
    // pickup address: optional when the account has exactly one (or the first active one is used)
    if (!body.warehouseId) {
      const wh = await apiWarehouses(a.orgId);
      if (!wh.length) return err(422, "validation_error", "Add a pickup address in your Vishwaship account first");
      body.warehouseId = wh[0].id;
    }
    const p = OrderInput.safeParse(body);
    if (!p.success) return { status: 422, body: { error: { code: "validation_error", message: "Invalid request", issues: p.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) } } };
    const autoBook = body.auto_book === undefined ? a.key.autoBook : String(body.auto_book);
    if (!(AUTO_BOOK as readonly string[]).includes(autoBook)) return err(422, "validation_error", "auto_book must be off, rules or cheapest");
    if (rupeesToPaise(p.data.declaredValueRupees) > a.key.maxOrderValuePaise) return err(422, "limit_exceeded", `Order value is above this key's limit of Rs ${(a.key.maxOrderValuePaise / 100).toLocaleString("en-IN")}. Raise the limit in Profile > API Keys.`);
    if (!(await takeDailyOrderSlot(a.keyId, a.key.dailyOrderLimit))) return err(429, "daily_limit", `This key's daily limit of ${a.key.dailyOrderLimit} orders is used up. It resets at midnight (IST); raise it in Profile > API Keys.`);
    const r = await createOrder(a.orgId, { ...p.data, saveAs: p.data.saveAs ?? "ready" }, "api");
    if (!r.ok) return err(409, "conflict", r.message, "duplicateOf" in r && r.duplicateOf ? { existing_order_id: r.duplicateOf } : {});
    await apiAudit(a.orgId, a.keyId, "order.create", r.orderId, { orderNumber: r.orderNumber, autoBook });
    const data: Record<string, unknown> = { id: r.orderId, order_number: r.orderNumber, status: r.codHold ? "cod_hold" : p.data.saveAs === "draft" ? "draft" : "ready" };
    if (autoBook !== "off" && !r.codHold && p.data.saveAs !== "draft") {
      const b = await apiBookNow(a.orgId, r.orderId, autoBook, a.keyId);
      data.booking = b.ok
        ? { booked: true, shipment_id: b.shipmentId, awb: b.awb, booking_state: b.state, carrier: b.carrier, service: b.service, total_paise: b.totalPaise }
        : { booked: false, code: b.code, message: b.message };
      if (b.ok) data.status = "booked";
    }
    return { status: 201, body: { data } };
  });
}

export async function GET(req: Request) {
  const a = await apiKeyAuth(req, "orders:read");
  if (!a.ok) return a.res;
  const u = new URL(req.url);
  const page = Number(u.searchParams.get("page") ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 10_000) return v1Error(422, "validation_error", "page must be a positive integer");
  const d = await listOrders(a.orgId, { q: (u.searchParams.get("q") ?? "").slice(0, 60) || undefined, page, pageSize: 50 });
  return NextResponse.json({
    data: d.rows.map((r) => ({ id: r.orderId, order_number: r.orderNumber, created_at: r.createdAt, shipment_type: r.mode, payment_type: r.paymentType, awb: r.awb, carrier: r.carrierName ? hideProviders(r.carrierName) : null, status: r.status ?? r.orderStatus })),
    page: d.page, total: d.total,
  });
}
