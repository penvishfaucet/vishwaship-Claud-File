import { CopyBtn } from "@/components/portal/orders/ui";
import { AwbLink, OrderIdLink, portalOrderHref, portalTrackHref } from "@/components/IdLinks";
import Link from "next/link";
import { and, desc, eq, or } from "drizzle-orm";
import { RefreshTracking } from "@/components/portal/RefreshTracking";
import { carrierLogo } from "@/lib/site";
import { statusLabel } from "@/lib/status";
import { t } from "@/server/content";
import { getDb, schema } from "@/server/db/client";
import { requireFeature } from "@/server/features";
import { portalContext } from "@/server/portal/context";
import { ensurePublicRef, timeline } from "@/server/tracking/service";
import { refreshOnView } from "@/server/tracking/on-view";
import { OneShipment } from "@/components/tracking/ShipmentTracking";
import { buildMilestones, buildScans } from "@/lib/tracking-timeline";
import { hideProviders } from "@/server/customer-safe";
import { podView } from "@/server/tracking/pod";
import { ShareTracking } from "@/components/portal/ShareTracking";

/** No estimated delivery once the shipment is finished. */
const ENDED = new Set(["delivered", "cancelled", "lost", "rto_initiated", "rto_in_transit", "rto_delivered", "reverse_delivered"]);

export default async function PortalTrack({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  const ctx = await portalContext();
  await requireFeature(ctx.org.id, "tracking");
  const help = await t("portal.tracking.help");
  const db = await getDb();
  let found: Array<{ s: typeof schema.shipments.$inferSelect; o: typeof schema.orders.$inferSelect }> = [];
  if (q?.trim()) {
    const v = q.trim();
    found = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
      .where(and(eq(schema.shipments.orgId, ctx.org.id), or(eq(schema.shipments.awb, v.toUpperCase()), eq(schema.shipments.lrNumber, v.toUpperCase()), eq(schema.orders.orderNumber, v))))
      .orderBy(desc(schema.shipments.createdAt)).limit(5);
  }
  const [page] = await db.select().from(schema.trackingPages).where(eq(schema.trackingPages.orgId, ctx.org.id));
  const appUrl = (process.env.APP_URL ?? "").replace(/\/$/, "");
  return (
    <>
      <div className="page-h"><div><h1>Track Order</h1><p className="small muted" style={{ margin: "4px 0 0" }}>{help}</p></div></div>
      <form className="card row wrap" style={{ padding: 16, gap: 8, maxWidth: 680 }} role="search">
        <label htmlFor="tq" className="sr-only">AWB, LR or order ID</label>
        <input id="tq" name="q" className="input" defaultValue={q} placeholder="AWB / LR number or order ID" required style={{ flex: 1, minWidth: 220 }} />
        <button className="btn btn-orange">Track</button>
      </form>
      {q && found.length === 0 && <p className="mt12 muted" role="status">No shipment in your account matches “{q}”.</p>}
      {await Promise.all(found.map(async ({ s: before, o }) => {
        const s = (await refreshOnView(before)) ? (await db.select().from(schema.shipments).where(eq(schema.shipments.id, before.id)))[0] : before;
        const events = await timeline(s.id);
        const ref = await ensurePublicRef(s.id);
        const shareUrl = page?.isPublished && !page.disabledByAdmin ? `${appUrl}/t/${page.slug}/${ref}` : `${appUrl}/t/${ref}`;
        return (
          <section key={s.id} className="card mt16" style={{ padding: 18 }}>
            {carrierLogo(s.carrierCode) && <div style={{ textAlign: "center", marginBottom: 8 }}><img src={carrierLogo(s.carrierCode)!} alt="" style={{ height: 30 }} /></div>}
            <dl className="trk-facts">
              <div><dt>Courier:</dt><dd>{s.carrierName}{s.serviceName ? ` · ${s.serviceName}` : ""}</dd></div>
              <div><dt>AWB number:</dt><dd><AwbLink value={s.awb} href={portalTrackHref(s.awb)} />{s.awb && <CopyBtn value={s.awb} label="AWB" />}</dd></div>
              <div><dt>Order ID:</dt><dd><OrderIdLink value={o.orderNumber} href={portalOrderHref(o.id)} /></dd></div>
              {!ENDED.has(s.status) && <div><dt>Estimated delivery:</dt><dd>{s.etaDate ? s.etaDate.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "Not given by the courier"}</dd></div>}
            </dl>
            <div className="trk-acts">
              <RefreshTracking shipmentId={s.id} />
            </div>
            <div className="st-dialog mt12">
              <OneShipment labelled={false} s={{ id: s.id, awb: s.awb, carrierName: s.carrierName, statusLabel: statusLabel(s.status), milestones: buildMilestones(events, s.status, s.createdAt), scans: buildScans(events, (x) => hideProviders(x)),
                pod: await (async () => { const v = await podView(s.id, ctx.org.id); return v ? { ...v, href: `/api/portal/shipments/${s.id}/pod` } : null; })() }} />
            </div>
            <ShareTracking url={shareUrl} orderNumber={o.orderNumber} business={ctx.org.businessName} buyerMobile={(o.consignee as { mobile?: string } | null)?.mobile ?? null} />
          </section>
        );
      }))}
    </>
  );
}
