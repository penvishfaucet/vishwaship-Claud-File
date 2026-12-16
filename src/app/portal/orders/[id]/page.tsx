import { ShipmentDocs } from "@/components/portal/ManifestActions";
import { portalTrackHref } from "@/components/IdLinks";
import { SchedulePickup } from "@/components/portal/SchedulePickup";
import { OrderTagsEditor } from "@/components/portal/OrderTagsEditor";
import { tagsForOrders } from "@/server/orders/extras";
import { asc as ascTags, eq as eqTags } from "drizzle-orm";
import { getDb as getDbTags, schema as schemaTags } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { CallMeSlot } from "@/components/portal/CallMeSlot";
import { PickupGuaranteeCard } from "@/components/portal/PickupGuaranteeCard";
import { guaranteeFor } from "@/server/pickup-guarantee";
import { CancelOrder } from "@/components/portal/CancelOrder";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileText, Ticket } from "lucide-react";
import { NeedHelpButton } from "@/components/support-chat/PortalChat";
import { BookExisting } from "@/components/portal/BookExisting";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { labelFormatsFor } from "@/server/labels/formats";
import { portalContext } from "@/server/portal/context";
import { ShipmentTracking } from "@/components/tracking/ShipmentTracking";
import { trackingForOrder } from "@/server/tracking/view";
import { OrderSummary } from "@/components/orders/OrderSummary";
import { orderSummary } from "@/server/orders/summary";
import { isAdminView } from "@/server/finance/admin-view-costs";
import { AdminOrderCost } from "@/components/portal/AdminOrderCost";

export default async function OrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await portalContext();
  const s = await orderSummary(id, { orgId: ctx.org.id, customerSafe: true }); // tenant-scoped: other orgs' ids 404
  if (!s) notFound();
  const { order, shipment } = s;
  const tagList = await (await getDbTags()).select({ id: schemaTags.orderTags.id, name: schemaTags.orderTags.name, color: schemaTags.orderTags.color }).from(schemaTags.orderTags).where(eqTags(schemaTags.orderTags.orgId, ctx.org.id)).orderBy(ascTags(schemaTags.orderTags.name));
  const trackHref = shipment?.awb ? portalTrackHref(shipment.awb) : null;
  // COD hold still waiting for the buyer: the seller may confirm it themselves (e.g. after a call) and ship
  const [codConf] = !shipment && order.status === "cod_hold"
    ? await (await getDbTags()).select({ id: schemaTags.codConfirmations.id, status: schemaTags.codConfirmations.status, cancellationStatus: schemaTags.codConfirmations.cancellationStatus }).from(schemaTags.codConfirmations).where(eqTags(schemaTags.codConfirmations.orderId, order.id))
    : [];
  const sellerConfirmId = codConf && !codConf.cancellationStatus && ["pending", "needs_review", "send_failed", "no_response", "expired", "confirmed"].includes(codConf.status) ? codConf.id : null;

  // Admin view only (staff "Login as customer", owner 2026-12-12): courier cost and profit on this order
  const pnl = shipment && isAdminView(ctx.session)
    ? (await (await import("@/server/finance/pnl")).pnlShipments(null, ctx.org.id, undefined, shipment.id).catch(() => null))?.rows[0] ?? null : null;

  // Owner 2026-12-17: Pickup Guarantee and "Call me", only for accounts that have them
  const guarantee = shipment ? await guaranteeFor(ctx.org.id, order.id).catch(() => null) : null;

  const actions = <>
    {shipment
      ? <NeedHelpButton shipmentId={shipment.id} awb={shipment.awb} orderNumber={order.orderNumber} label="Need Help / Support" />
      : <Link className="btn btn-sm btn-navy" href={`/portal/support/new/?order=${order.orderNumber}`}><Ticket size={15} /> Need Help</Link>}
    {shipment && <a className="btn btn-sm btn-outline" href={`/api/portal/shipments/${shipment.id}/invoice`}><FileText size={15} /> Invoice</a>}
    {shipment && shipment.bookingStatus === "confirmed" && shipment.pickupStatus === "not_scheduled" && <SchedulePickup shipmentId={shipment.id} defaultDate={new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)} />}
    {(!shipment ? ["draft", "ready", "cod_hold", "booking_failed"].includes(order.status) : shipment.bookingStatus === "confirmed" && ["booked", "pickup_pending"].includes(shipment.status)) && <CancelOrder orderId={order.id} booked={!!shipment} />}
  </>;

  return (
    <>
      {(order.status === "booking" || order.status === "needs_reconcile" || (shipment && !["delivered", "rto_delivered", "cancelled", "lost"].includes(shipment.status))) && <AutoRefresh active everyMs={60_000} />}
      {!shipment && order.status === "draft" && <section className="card mb12 row between wrap" style={{ padding: 16, gap: 8 }}><span><b>Draft</b> <span className="small muted">— finish the details, then save it to assign a courier.</span></span><Link className="btn btn-orange btn-sm" href={`/portal/orders/new/?draft=${order.id}`}>Edit draft</Link></section>}
      {!shipment && !!(order.meta as { walletHold?: unknown } | null)?.walletHold && !["booked", "cancelled"].includes(order.status) && (
        <section className="card mb12 bl-red" role="status" style={{ padding: "10px 14px" }}>
          {(order.meta as { walletHold?: { cancelled?: { awb: string | null } } }).walletHold?.cancelled
            ? <><b>Cancelled: wallet was negative — recharge and book again.</b> <span className="small">This shipment{(order.meta as { walletHold: { cancelled: { awb: string | null } } }).walletHold.cancelled.awb ? ` (AWB ${(order.meta as { walletHold: { cancelled: { awb: string | null } } }).walletHold.cancelled.awb})` : ""} was not picked up yet, so it was cancelled with the courier and its charge was refunded to your wallet to cover the dues. Recharge your wallet to ₹0 or more, then book it here or use &quot;Book held orders&quot; at the top.</span></>
            : <><b>On hold: wallet negative.</b> <span className="small">This order was not booked because your wallet balance was below zero (weight discrepancy / charges). Recharge your wallet to ₹0 or more, then book it here or use &quot;Book held orders&quot; at the top.</span></>}
        </section>
      )}
      {!shipment && ["ready", "booking_failed", "cod_hold"].includes(order.status) && <div className="mb12"><BookExisting orderId={order.id} pin={String((order.consignee as { pincode?: string })?.pincode ?? "")} mobile={String((order.consignee as { mobile?: string })?.mobile ?? "")} cod={order.paymentType === "cod" || order.codAmountPaise > 0} held={order.status === "cod_hold"} sellerConfirmId={sellerConfirmId} storeName={ctx.org.businessName} autoAssign={await hasFeature(ctx.org.id, "auto_assign")} /></div>}
      <OrderSummary
        s={s}
        back={<Link className="btn btn-sm btn-soft" href="/portal/orders/" aria-label="Back to orders"><ArrowLeft size={15} /></Link>}
        actions={actions}
        trackHref={trackHref}
        awbHref={trackHref}
        left={<>
          {pnl && <AdminOrderCost x={pnl} />}
          {guarantee && <PickupGuaranteeCard key={`${guarantee.shipmentId}-${guarantee.status}`} v={guarantee} />}
          <CallMeSlot orgId={ctx.org.id} userId={ctx.session.userId} orderId={order.id} topic={guarantee ? "pickup" : "delivery"} />
          {shipment?.awb && shipment.status !== "cancelled" && <section className="card" style={{ padding: 14 }} aria-label="Label and manifest"><ShipmentDocs shipmentId={shipment.id} awb={shipment.awb} formats={labelFormatsFor(shipment.provider, { customer: true })} /></section>}
          <section className="card" style={{ padding: 14 }}><span className="small b" style={{ marginRight: 8 }}>Tags</span><OrderTagsEditor orderId={order.id} all={tagList} initial={(await tagsForOrders([order.id])).get(order.id)?.map((t) => t.id) ?? []} /></section>
          {shipment && (
            <div>
              <ShipmentTracking shipments={await trackingForOrder(order.id, ctx.org.id, { customerSafe: true, podBase: "portal" })} />
              <p className="tiny muted mt8">Scans update automatically from the courier (every 30 minutes, or instantly when the courier pushes them).</p>
            </div>
          )}
        </>}
      />
    </>
  );
}
