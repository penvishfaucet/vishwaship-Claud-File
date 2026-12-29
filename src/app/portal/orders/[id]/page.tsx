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
import { ConfirmPartnerCancel } from "@/components/portal/ConfirmPartnerCancel";
import { ParcelPhotos } from "@/components/portal/ParcelPhotos";
import { type PhotoKind, canAddPhotos } from "@/lib/parcel-photos";
import { photosOf } from "@/server/weight/parcel-photos";
import { CancelOrder } from "@/components/portal/CancelOrder";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileText, LogIn, Ticket } from "lucide-react";
import { loginAsCustomer } from "@/server/admin/impersonate";
import { NeedHelpButton } from "@/components/support-chat/PortalChat";
import { BookExisting } from "@/components/portal/BookExisting";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { AwbWaiter } from "@/components/portal/AwbWaiter";
import { labelFormatsFor } from "@/server/labels/formats";
import { portalContext } from "@/server/portal/context";
import { ShipmentTracking } from "@/components/tracking/ShipmentTracking";
import { trackingForOrder } from "@/server/tracking/view";
import { OrderSummary } from "@/components/orders/OrderSummary";
import { orderSummary } from "@/server/orders/summary";
import { isAdminView, isStaffSession, partnersForShipments } from "@/server/finance/admin-view-costs";
import { PartnerTag } from "@/components/portal/PartnerTag";
import { AdminOrderCost } from "@/components/portal/AdminOrderCost";

/** Whose order this is (Admin view only): org, business name and order number, nothing else. */
async function orderOwner(orderId: string) {
  const db = await getDbTags();
  const [r] = await db.select({ orgId: schemaTags.orders.orgId, orderNumber: schemaTags.orders.orderNumber, business: schemaTags.orgs.businessName })
    .from(schemaTags.orders).innerJoin(schemaTags.orgs, eqTags(schemaTags.orgs.id, schemaTags.orders.orgId))
    .where(eqTags(schemaTags.orders.id, orderId)).limit(1);
  return r ? { ...r, business: r.business || "this customer" } : null;
}

export default async function OrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await portalContext();
  const s = await orderSummary(id, { orgId: ctx.org.id, customerSafe: true }); // tenant-scoped: other orgs' ids 404
  if (!s) {
    // Admin view (owner 2026-12-18): staff opened another customer's order while logged in as someone else —
    // say whose order it is and offer to switch, instead of a bare 404. Customers and franchises still get 404.
    const other = isStaffSession(ctx.session) ? await orderOwner(id) : null;
    if (!other || other.orgId === ctx.org.id) notFound();
    return (
      <section className="card" style={{ padding: 20, maxWidth: 620 }} role="status">
        <h1 style={{ fontSize: 18, margin: "0 0 6px" }}>This order belongs to another customer</h1>
        <p className="small" style={{ margin: "0 0 4px" }}>Order <b>{other.orderNumber}</b> is in <b>{other.business}</b>&apos;s account.</p>
        <p className="small muted" style={{ margin: "0 0 14px" }}>Admin view is open for <b>{ctx.org.businessName}</b> right now — one customer at a time.</p>
        <div className="row wrap" style={{ gap: 8 }}>
          <form action={loginAsCustomer}>
            <input type="hidden" name="orgId" value={other.orgId} />
            <input type="hidden" name="next" value={`/portal/orders/${id}/`} />
            <button className="btn btn-orange btn-sm"><LogIn size={14} aria-hidden /> Open in {other.business}&apos;s account</button>
          </form>
          <Link className="btn btn-outline btn-sm" href="/portal/orders/">Stay in {ctx.org.businessName}</Link>
        </div>
      </section>
    );
  }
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
  const partner = shipment && isAdminView(ctx.session) ? (await partnersForShipments(ctx.org.id, [shipment.id]).catch(() => null))?.[shipment.id] ?? null : null;

  // Owner 2026-12-17: Pickup Guarantee and "Call me", only for accounts that have them
  const guarantee = shipment ? await guaranteeFor(ctx.org.id, order.id).catch(() => null) : null;

  // Owner 2026-12-29: weight and size photos on every order
  const photos = shipment ? (await photosOf(shipment.id)).map((p) => ({ id: p.id, kind: p.kind as PhotoKind })) : [];
  const showPhotos = !!shipment && order.direction === "forward" && (canAddPhotos(shipment) || photos.length > 0);
  const boxes = showPhotos ? await (await getDbTags()).select().from(schemaTags.packages).where(eqTags(schemaTags.packages.orderId, order.id)) : [];

  const liteOn = await hasFeature(ctx.org.id, "franchise_lite");
  const actions = <>
    {shipment
      ? <NeedHelpButton shipmentId={shipment.id} awb={shipment.awb} orderNumber={order.orderNumber} label="Need Help / Support" />
      : <Link className="btn btn-sm btn-navy" href={`/portal/support/new/?order=${order.orderNumber}`}><Ticket size={15} /> Need Help</Link>}
    {shipment && <a className="btn btn-sm btn-outline" href={`/api/portal/shipments/${shipment.id}/invoice`}><FileText size={15} /> Invoice</a>}
    {shipment && liteOn && <Link className="btn btn-sm btn-outline" href={`/portal/franchise-lite/receipt/${shipment.id}/`}><FileText size={15} /> Customer receipt</Link>}
    {shipment && shipment.bookingStatus === "confirmed" && shipment.pickupStatus === "not_scheduled" && <SchedulePickup shipmentId={shipment.id} defaultDate={new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)} />}
    {(!shipment ? ["draft", "ready", "cod_hold", "booking_failed"].includes(order.status) : shipment.bookingStatus === "confirmed" && ["booked", "pickup_pending", "cancelled"].includes(shipment.status)) && <CancelOrder orderId={order.id} booked={!!shipment} />}
  </>;

  return (
    <>
      {(order.status === "booking" || order.status === "needs_reconcile" || (shipment && !["delivered", "rto_delivered", "cancelled", "lost"].includes(shipment.status))) && <AutoRefresh active everyMs={60_000} />}
      {shipment && order.status !== "cancelled" && !!(order.meta as { cancelRequest?: unknown } | null)?.cancelRequest && (
        <section className="card mb12" role="status" style={{ padding: "10px 14px" }}><b className="t-debit">Not cancelled by the courier yet.</b> <span className="small">We keep asking the courier automatically. As soon as it is cancelled there, your refund comes to your wallet by itself. Please do not hand over this parcel.</span>{isAdminView(ctx.session) && shipment.bookingStatus === "confirmed" && <ConfirmPartnerCancel shipmentId={shipment.id} />}</section>
      )}
      {!shipment && order.status === "draft" && <section className="card mb12 row between wrap" style={{ padding: 16, gap: 8 }}><span><b>Draft</b> <span className="small muted">— finish the details, then save it to assign a courier.</span></span><Link className="btn btn-orange btn-sm" href={`/portal/orders/new/?draft=${order.id}`}>Edit draft</Link></section>}
      {!shipment && !!(order.meta as { walletHold?: unknown } | null)?.walletHold && !["booked", "cancelled"].includes(order.status) && (
        <section className="card mb12 bl-red" role="status" style={{ padding: "10px 14px" }}>
          {(order.meta as { walletHold?: { cancelled?: { awb: string | null } } }).walletHold?.cancelled
            ? <><b>On hold: it was cancelled while your wallet was negative.</b> <span className="small">This shipment{(order.meta as { walletHold: { cancelled: { awb: string | null } } }).walletHold.cancelled.awb ? ` (AWB ${(order.meta as { walletHold: { cancelled: { awb: string | null } } }).walletHold.cancelled.awb})` : ""} was not picked up yet, so it was cancelled with the courier and its charge was refunded to your wallet to cover the dues. Once your wallet is ₹0 or more, book it here or use &quot;Book held orders&quot; at the top.</span></>
            : <><b>On hold: wallet negative.</b> <span className="small">This order was not booked because your wallet balance was below zero (weight discrepancy / charges). Once your wallet is ₹0 or more, book it here or use &quot;Book held orders&quot; at the top.</span></>}
        </section>
      )}
      {!shipment && ["ready", "booking_failed", "cod_hold"].includes(order.status) && <div className="mb12"><BookExisting orderId={order.id} pin={String((order.consignee as { pincode?: string })?.pincode ?? "")} mobile={String((order.consignee as { mobile?: string })?.mobile ?? "")} cod={order.paymentType === "cod" || order.codAmountPaise > 0} held={order.status === "cod_hold"} sellerConfirmId={sellerConfirmId} storeName={ctx.org.businessName} autoAssign={await hasFeature(ctx.org.id, "auto_assign")} /></div>}
      {shipment?.bookingStatus === "pending" && <section className="card mb12" style={{ padding: "10px 14px" }}><AwbWaiter orderId={order.id} /></section>}
      <OrderSummary
        s={s}
        liteMargin={liteOn && shipment?.freightPayer !== "receiver" ? shipment?.liteMarginPaise ?? 0 : undefined}
        back={<Link className="btn btn-sm btn-soft" href="/portal/orders/" aria-label="Back to orders"><ArrowLeft size={15} /></Link>}
        actions={actions}
        trackHref={trackHref}
        awbHref={trackHref}
        left={<>
          {partner && <section className="card" style={{ padding: 14, borderStyle: "dashed", borderColor: "#f59e0b", background: "#fffbf5" }} aria-label="Courier partner (Admin view)"><span className="small b" style={{ marginRight: 8 }}>Booked via</span><PartnerTag p={partner} /></section>}
          {pnl && <AdminOrderCost x={pnl} />}
          {guarantee && <PickupGuaranteeCard key={`${guarantee.shipmentId}-${guarantee.status}`} v={guarantee} />}
          <CallMeSlot orgId={ctx.org.id} userId={ctx.session.userId} orderId={order.id} topic={guarantee ? "pickup" : "delivery"} />
          {shipment?.awb && shipment.status !== "cancelled" && <section className="card" style={{ padding: 14 }} aria-label="Label and manifest"><ShipmentDocs shipmentId={shipment.id} awb={shipment.awb} formats={labelFormatsFor(shipment.provider, { customer: true })} /></section>}
          {showPhotos && <section className="card" style={{ padding: 14 }} aria-label="Weight photos"><ParcelPhotos orderId={order.id} initial={{ photos, canAdd: canAddPhotos(shipment) }} bookedGrams={shipment.chargeableWeightGrams} boxes={boxes.map((b) => ({ count: b.count, l: b.lengthMm / 10, b: b.breadthMm / 10, h: b.heightMm / 10 }))} heading /></section>}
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
