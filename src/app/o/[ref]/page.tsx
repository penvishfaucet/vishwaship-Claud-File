import { notFound, redirect } from "next/navigation";
import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { ensurePublicRef } from "@/server/tracking/service";
import { orderLinkSig } from "@/server/whatsapp/service";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your order", robots: { index: false } };

/**
 * /o/<orderId>.<signature> — the tracking link in the buyer's "order placed" WhatsApp. It is sent before the courier
 * booking, so: booked → the shipment's tracking page; not booked yet → a short "order received" page.
 */
export default async function OrderLink({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  const [orderId, sig] = decodeURIComponent(ref).split(".");
  if (!orderId || !sig) notFound();
  const want = Buffer.from(orderLinkSig(orderId)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) notFound();
  const db = await getDb();
  const [o] = await db.select({ id: schema.orders.id, orgId: schema.orders.orgId, number: schema.orders.orderNumber, status: schema.orders.status, consignee: schema.orders.consignee, cod: schema.orders.codAmountPaise, value: schema.orders.declaredValuePaise })
    .from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!o) notFound();
  const [ship] = await db.select({ id: schema.shipments.id }).from(schema.shipments)
    .where(and(eq(schema.shipments.orderId, o.id), eq(schema.shipments.bookingStatus, "confirmed"), sql`${schema.shipments.status} <> 'cancelled'`)).orderBy(desc(schema.shipments.createdAt)).limit(1);
  if (ship) redirect(`/t/${await ensurePublicRef(ship.id)}`);
  const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, o.orgId));
  const name = String((o.consignee as { name?: string }).name ?? "").split(" ")[0];
  const cancelled = o.status === "cancelled";
  const amount = `₹${((o.cod > 0 ? o.cod : o.value) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f6f7fb", padding: 16, fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif" }}>
      <section style={{ background: "#fff", borderRadius: 16, boxShadow: "0 6px 24px rgba(0,0,0,.08)", padding: 28, maxWidth: 440, width: "100%" }}>
        <p style={{ margin: 0, color: "#6b7280", fontSize: 14 }}>{org?.name ?? "Your order"}</p>
        <h1 style={{ margin: "6px 0 14px", fontSize: 24 }}>{cancelled ? "Order cancelled" : `Thank you${name ? `, ${name}` : ""}!`}</h1>
        <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "auto 1fr", gap: "8px 16px", fontSize: 15 }}>
          <dt style={{ color: "#6b7280" }}>Order ID</dt><dd style={{ margin: 0, fontWeight: 600 }}>{o.number}</dd>
          <dt style={{ color: "#6b7280" }}>Amount</dt><dd style={{ margin: 0 }}>{amount} {o.cod > 0 ? "· Cash on Delivery" : "· Paid"}</dd>
          <dt style={{ color: "#6b7280" }}>Status</dt><dd style={{ margin: 0 }}>{cancelled ? "Cancelled" : o.status === "cod_hold" ? "Waiting for your COD confirmation on WhatsApp" : "Order received, being packed"}</dd>
        </dl>
        {!cancelled && <p style={{ margin: "18px 0 0", color: "#374151", fontSize: 14, lineHeight: 1.5 }}>As soon as the courier picks up your parcel, this page shows its live tracking. We will also update you on WhatsApp.</p>}
      </section>
    </main>
  );
}
