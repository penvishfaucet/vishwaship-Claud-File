import { publicOrigin } from "@/server/public-origin";
import { and, eq } from "drizzle-orm";
import { orgSetting } from "@/server/couriers";
import { apiCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { getSetting } from "@/server/quotes/service";
import { type PrintFormat, PRINT_FORMATS } from "@/lib/order-view";

/**
 * GET /api/portal/shipments/:id/label[?format=…] — one shipment's label.
 * Goes through the same validated PDF path as bulk downloads (/api/portal/labels), in the customer's saved size.
 * Always the Vishwaship label: the courier's original label is not given to customers (owner 2026-12-09).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const db = await getDb();
  const [row] = await db.select({ s: schema.shipments }).from(schema.shipments).where(and(eq(schema.shipments.id, id), eq(schema.shipments.orgId, s.orgId)));
  if (!row) return apiError(404, "not_found", "Shipment not found");
  if (!row.s.awb) return apiError(409, "conflict", "Label pending — the courier has not assigned the AWB / LRN yet. Try again in a few minutes.");
  const asked = new URL(req.url).searchParams.get("format");
  const own = (await orgSetting<{ format?: string }>(s.orgId, "label_settings"))?.format;
  const adminDefault = (await getSetting<PrintFormat>("orders_label_default", "a4_fit")).value;
  // never the courier's original label for a customer: an old link or saved choice falls through to the next size
  const pick = [asked, own, adminDefault, "a4_4up"].find((f) => f && f !== "original" && PRINT_FORMATS.some((p) => p.key === f))!;
  return Response.redirect(new URL(`/api/portal/labels?ids=${encodeURIComponent(id)}&format=${pick}`, publicOrigin(req)), 302);
}
