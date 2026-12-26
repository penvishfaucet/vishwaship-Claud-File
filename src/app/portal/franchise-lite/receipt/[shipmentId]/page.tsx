import Link from "next/link";
import { notFound } from "next/navigation";
import { LiteReveal } from "@/components/portal/lite/Lite";
import { LiteReceiptForm } from "@/components/portal/lite/LiteForms";
import { hasFeature } from "@/server/features";
import { LITE, liteSeller, receiptFor } from "@/server/franchise-lite/service";
import { portalContext } from "@/server/portal/context";

export const metadata = { title: "Customer receipt" };

/** The account's own bill to its customer for one shipment: filled from the order, every field can be changed. */
export default async function LiteReceiptPage({ params }: { params: Promise<{ shipmentId: string }> }) {
  const ctx = await portalContext();
  if (!(await hasFeature(ctx.org.id, LITE))) notFound();
  const [r, seller] = await Promise.all([receiptFor(ctx.org.id, (await params).shipmentId), liteSeller(ctx.org.id)]);
  if (!r) notFound();
  return (
    <div style={{ maxWidth: 860 }}>
      <div className="page-h">
        <div><h1>Customer receipt</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Order {r.shipment.orderNumber}{r.shipment.awb ? ` · AWB ${r.shipment.awb}` : ""} · {r.shipment.carrier} · to {r.shipment.to}</p></div>
        <div className="actions"><Link className="btn btn-sm btn-outline" href="/portal/franchise-lite/">All bills</Link></div>
      </div>
      <section className="card mb16 row between wrap" style={{ padding: "12px 18px", gap: 10 }}>
        <span className="small">Bill from <b>{seller.name || "your business"}</b>{seller.gstin ? <> · GSTIN <span className="mono">{seller.gstin}</span></> : " · no GSTIN, so a plain receipt without GST"}</span>
        <Link className="link-navy small" href="/portal/franchise-lite/#details">Change my details</Link>
      </section>
      {r.cancelled && !r.number ? <p className="card" style={{ padding: 18 }}>This shipment is cancelled, so no bill can be made for it.</p>
        : <LiteReceiptForm key={r.number ?? "new"} shipmentId={r.shipment.id} number={r.number} initial={r.data} seller={seller} fod={r.fod} />}
      {!r.fod && <section className="card mt16" style={{ padding: 18 }}><h2 className="b" style={{ fontSize: 15, margin: "0 0 8px" }}>Parcel price</h2><LiteReveal totalPaise={r.payablePaise + r.marginPaise} marginPaise={r.marginPaise} /></section>}
    </div>
  );
}
