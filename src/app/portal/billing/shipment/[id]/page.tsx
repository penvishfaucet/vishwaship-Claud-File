import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { BrandLogo } from "@/components/BrandLogo";
import { PrintButton } from "@/components/PrintButton";
import { formatINR } from "@/lib/money";
import { getDb, schema } from "@/server/db/client";
import { portalContext } from "@/server/portal/context";
import { getSetting } from "@/server/quotes/service";
import { shipmentInvoiceState } from "@/server/gst/shipment-invoice";
import { companyTax } from "@/server/gst/posting";
import { formatAddress, type Addr } from "@/lib/company";

/**
 * Vishwaship GST invoice for one shipment (Orders → ⋯ → Vishwaship GST invoice).
 * GST tax invoices are issued per billing period and list every shipment by AWB, so a shipment is never
 * invoiced twice: when its period's tax invoice exists we open it; until then this page shows the shipment's
 * charge (taxable value + GST) and the period whose tax invoice will include it.
 */
export default async function ShipmentGstInvoice({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string }> }) {
  const { id } = await params;
  const { err } = await searchParams;
  const ctx = await portalContext();
  const db = await getDb();
  const [row] = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(and(eq(schema.shipments.id, id), eq(schema.shipments.orgId, ctx.org.id)));
  if (!row) notFound();
  const { s, o } = row;

  // already on a tax invoice (per-shipment or period) → open it
  const state = await shipmentInvoiceState(ctx.org.id, s.id);
  if (state.kind === "issued") redirect(`/portal/billing/document/${state.docId}/`);

  const co = await companyTax();
  const gstBps = (await getSetting<number>("gst_bps", 1800)).value;
  const total = s.sellPaise;
  const taxable = Math.round((total * 10_000) / (10_000 + gstBps));
  const cancelled = s.status === "cancelled" || s.bookingStatus === "cancelled";
  const d = (x: Date) => x.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const month = s.createdAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", month: "long", year: "numeric" });
  const to = o.consignee as { name?: string; city?: string; state?: string; pincode?: string };

  return (
    <div className="doc-print">
      <div className="row between no-print mb12"><Link className="link-navy small" href="/portal/orders/">← Back to orders</Link><PrintButton /></div>
      <article className="card doc" style={{ padding: 28 }}>
        <header className="row between" style={{ alignItems: "flex-start", gap: 16 }}>
          <div>
            <BrandLogo height={72} />
            <p className="small" style={{ margin: "8px 0 0", whiteSpace: "pre-line" }}><b>{co.tradeName || co.legalName}</b>{co.address ? `\n${co.address}` : ""}{co.gstin ? `\nGSTIN: ${co.gstin}` : ""}{`\n${co.email}`}</p>
          </div>
          <div style={{ textAlign: "right" }}>
            <h1 style={{ margin: 0, fontSize: 22 }}>Shipping charge statement</h1>
            <p className="small" style={{ margin: "6px 0 0" }}>AWB <b className="mono">{s.awb ?? "pending"}</b><br />Order {o.orderNumber}<br />Booked {d(s.createdAt)}</p>
          </div>
        </header>
        {err && <p className="small err mt16" role="alert">{err.slice(0, 300)}</p>}
        <div className="small mt16 no-print" role="note" style={{ background: "var(--orange-soft, #fff3ec)", padding: "12px 14px", borderRadius: 10 }}>
          {state.kind === "eligible" ? (
            <form method="post" action={`/api/portal/shipments/${s.id}/gst-invoice`} className="row between" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <span>Get the <b>GST tax invoice</b> for this shipment, issued by {co.legalName}{co.gstin ? <> (GSTIN <span className="mono">{co.gstin}</span>)</> : null} to {ctx.org.gstLegalName || ctx.org.businessName}{ctx.org.gstin ? <> (GSTIN <span className="mono">{ctx.org.gstin}</span>)</> : null}.</span>
              <button className="btn btn-orange btn-sm">Get GST tax invoice</button>
            </form>
          ) : state.kind === "wait" ? (
            <>{state.reason}{!cancelled && <> Until then this charge statement shows what was charged. The <b>{month}</b> tax invoice in <Link className="link-navy" href="/portal/billing/invoices/">Billing → Invoices</Link> will include it if no shipment invoice is issued.</>}</>
          ) : <>{state.reason}</>}
          {!ctx.org.gstin && state.kind !== "none" && <div className="tiny mt8">No GSTIN on your account: the invoice is issued as unregistered (no input tax credit). <Link className="link-navy" href="/portal/profile/#gst">Add your GSTIN first</Link>.</div>}
        </div>
        <section className="mt16 small">
          <b>Billed to</b><br />{ctx.org.gstLegalName || ctx.org.businessName}{formatAddress(ctx.org.address as Addr | null) ? <><br />{formatAddress(ctx.org.address as Addr | null)}</> : null}<br />GSTIN: {ctx.org.gstin ?? "Unregistered"}
        </section>
        <div className="sx mt16"><table className="tbl">
          <thead><tr><th>Description</th><th>SAC</th><th style={{ textAlign: "right" }}>Taxable value</th><th style={{ textAlign: "right" }}>GST</th><th style={{ textAlign: "right" }}>Amount</th></tr></thead>
          <tbody>
            <tr>
              <td className="small">Shipping — {s.carrierName} {s.serviceName}<div className="tiny muted">{[to.name, to.city, to.state, to.pincode].filter(Boolean).join(", ")} · {(s.chargeableWeightGrams / 1000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} kg chargeable</div></td>
              <td className="small">{co.sac}</td>
              <td style={{ textAlign: "right" }} className="small">{formatINR(taxable)}</td>
              <td style={{ textAlign: "right" }} className="small">{formatINR(total - taxable)}</td>
              <td style={{ textAlign: "right" }} className="small">{formatINR(total)}</td>
            </tr>
          </tbody>
        </table></div>
        <p className="tiny muted mt16">This statement is not a tax invoice. GST {(gstBps / 100).toFixed(0)}% shown as charged on the shipment; the tax invoice shows IGST / CGST + SGST per place of supply.</p>
      </article>
    </div>
  );
}
