import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Owner 2026-12-02: every shipment email to the client (picked up, out for delivery, delivered, NDR, RTO, FoD, weight
 * discrepancy …) shows which parcel it is about: AWB, LR, store (client business) name, the buyer's name and their
 * city + state — never the full address. Returned as email vars:
 *  - `details_block`: "Label: value" lines, drawn as a small table under the message (see renderEmail)
 *  - `subject_suffix`: " · Buyer (City, State)", added to the subject
 *  - `lr_number`, `store_name`, `buyer_name`, `buyer_city`, `buyer_state` for templates that want them inline
 */
export async function shipmentDetailVars(shipmentId: string): Promise<Record<string, string>> {
  const db = await getDb();
  const [r] = await db.select({ awb: schema.shipments.awb, lr: schema.shipments.lrNumber, consignee: schema.orders.consignee, order: schema.orders.orderNumber, store: schema.orgs.businessName })
    .from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId))
    .where(eq(schema.shipments.id, shipmentId));
  if (!r) return {};
  return detailVars({ awb: r.awb, lr: r.lr, order: r.order, store: r.store, consignee: r.consignee as { name?: string; city?: string; state?: string } | null });
}

export function detailVars(x: { awb?: string | null; lr?: string | null; order?: string | null; store?: string | null; consignee?: { name?: string; city?: string; state?: string } | null }) {
  const c = x.consignee ?? {};
  const name = (c.name ?? "").trim(), city = (c.city ?? "").trim(), state = (c.state ?? "").trim();
  const place = [city, state].filter(Boolean).join(", ");
  const lines: Array<[string, string]> = [
    ["AWB", x.awb ?? ""],
    ["LR", x.lr && x.lr !== x.awb ? x.lr : ""],
    ["Order", x.order ?? ""],
    ["Store", x.store ?? ""],
    ["Customer", name],
    ["City", city],
    ["State", state],
  ];
  return {
    details_block: lines.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n"),
    subject_suffix: name ? ` · ${name}${place ? ` (${place})` : ""}` : place ? ` · ${place}` : "",
    lr_number: x.lr ?? "", store_name: x.store ?? "", buyer_name: name, buyer_city: city, buyer_state: state,
  };
}
