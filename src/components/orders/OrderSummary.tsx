import type { ReactNode } from "react";
import { formatINR } from "@/lib/money";
import { paymentLabel } from "@/lib/payment";
import { StatusChip } from "@/lib/status";
import type { Addr, OrderSummaryData } from "@/server/orders/summary";
import { SummaryTabs } from "./SummaryTabs";
import { LiteReveal } from "@/components/portal/lite/Lite";

/** date only — the order date is a day, not a moment (time is in "Order Created On") */
const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const dt = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).replace(",", " |");
const kg = (g: number | null | undefined) => (g ? `${(g / 1000).toFixed(2)} kg` : "—");

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="os-field"><dt>{label}</dt><dd>{children}</dd></div>;
}
function Party({ title, a, action }: { title: string; a: Addr; action?: ReactNode }) {
  return (
    <section className="card os-card">
      <div className="os-card-h"><h2>{title}</h2>{action}</div>
      <dl className="os-grid os-4">
        <Field label="Name">{a.name || "—"}</Field>
        <Field label="Phone">{a.mobile || "—"}{a.altMobile ? <><br /><span className="small muted">Alternate:</span> {a.altMobile}</> : null}</Field>
        <Field label="Email">{a.email || "—"}</Field>
        <Field label="Address">{a.address || "—"}</Field>
      </dl>
    </section>
  );
}

/**
 * Order summary (portal and Admin): two columns — order facts, warehouse, receiver, billing, products and other
 * details on the left; what was charged and the activity / tracking timeline on the right. Pages add their own
 * buttons (`actions`, `orderActions`) and extra cards (`left`, `right`). On phones and tablets (one column) the
 * charges card moves up, right under the order number (owner 2026-12-20; order-summary.css).
 */
export function OrderSummary({ s, back, actions, orderActions, trackHref, awbHref, left, right, receiverAction, liteMargin }: {
  s: OrderSummaryData; back?: ReactNode; actions?: ReactNode; orderActions?: ReactNode; trackHref?: string | null; awbHref?: string | null;
  left?: ReactNode; right?: ReactNode; receiverAction?: ReactNode;
  /** Franchise Lite account: its margin on this shipment. The charges are then closed behind "Price breakup". */
  liteMargin?: number;
}) {
  const d = s.details;
  const steps = (xs: OrderSummaryData["activity"]) => xs.map((x) => ({ label: x.label, at: dt(x.at), note: x.note }));
  return (
    <div className="os">
      <div className="card os-top">
        <div className="os-top-l">{back}<h1>{s.header.orderNumber}</h1><StatusChip status={s.header.status} /></div>
        <div className="os-top-r">{actions}</div>
      </div>

      <div className="os-cols">
        <div className="os-main">
          <section className="card os-card">
            <div className="os-card-h"><h2>Order Details</h2><div className="os-card-actions">{trackHref && <a className="btn btn-sm btn-navy" href={trackHref}>Track Order</a>}{orderActions}</div></div>
            <dl className="os-grid os-4">
              <Field label="Order Date & Channel">{day(d.orderDate)}<div className="os-accent">{d.channel === "manual" ? "Custom" : d.channel.replace(/_/g, " ")}</div></Field>
              <Field label="Dimension & Weight">{d.dims} (cm)<div>Entered weight: {kg(d.enteredGrams)}</div><div>Volumetric weight: {kg(d.volumetricGrams)}</div>{d.chargeableGrams ? <div>Chargeable: {kg(d.chargeableGrams)}</div> : null}{d.courierGrams && d.chargeableGrams && d.courierGrams > d.chargeableGrams ? <div className="t-bad">Courier weight: {kg(d.courierGrams)}</div> : null}</Field>
              <Field label="Shipment Details">{d.courier ? <><div>Courier: {d.courier.name}{d.courier.service ? ` · ${d.courier.service}` : ""}</div><div>{d.mode === "B2B" ? "LR / AWB" : "AWB"}: {d.courier.awb ? (awbHref ? <a className="link" href={awbHref}>{d.courier.awb}</a> : <span className="mono">{d.courier.awb}</span>) : "pending"}</div><div>Status: <StatusChip status={d.courier.status} /></div></> : <span className="muted">Not booked yet</span>}</Field>
              <Field label="Order Value & Mode"><b>{formatINR(d.orderValue)}</b><div><span className={`chip ${d.paymentType === "cod" ? "c-cod" : d.paymentType === "fod" ? "c-pending" : "c-active"}`}>{paymentLabel(d.paymentType, d.codAmount)}</span></div>{d.codAmount > 0 && <div className="tiny muted">COD to collect: {formatINR(d.codAmount)}</div>}</Field>
              <Field label="Package Type">{d.packageType}{d.boxes ? <div className="tiny muted">{d.boxes} box{d.boxes === 1 ? "" : "es"}</div> : null}</Field>
              <Field label="GST e-way bill number">{d.ewayBill || "—"}{d.docs.eway ? <div><a className="link" href={d.docs.eway} target="_blank" rel="noopener">View E-Way Bill copy</a></div> : d.ewayBill ? <div className="tiny muted">Copy not uploaded</div> : null}</Field>
              <Field label="Invoice number">{d.invoiceNumber || "—"}{d.docs.invoice ? <div><a className="link" href={d.docs.invoice} target="_blank" rel="noopener">View invoice copy</a></div> : null}</Field>
              <Field label="Reference ID"><span className="mono">{d.referenceId || "—"}</span></Field>
            </dl>
          </section>

          <section className="card os-card">
            <div className="os-card-h"><h2>Warehouse Details</h2></div>
            <dl className="os-grid os-2">
              <Field label="Warehouse">{s.warehouse ? <><b>{s.warehouse.label}</b><div>{s.warehouse.address}</div></> : "—"}</Field>
              <Field label="Shipment Type"><span className={`chip ${s.direction === "reverse" ? "c-pending" : "c-active"}`}>{s.direction === "reverse" ? "Reverse" : "Forward"}</span></Field>
            </dl>
          </section>

          <Party title="Buyer / Receiver Details" a={s.receiver} action={receiverAction} />
          <Party title="Billing Details" a={s.billing ?? s.receiver} />

          <section className="card os-card p0">
            <div className="os-card-h" style={{ padding: "14px 16px" }}><h2>Product Details</h2></div>
            <div className="tbl-wrap"><table className="tbl os-products">
              <thead><tr><th>Name</th><th>HSN</th><th>SKU</th><th className="num">Qty.</th><th className="num">Unit Price</th><th className="num">Tax</th><th className="num">Discount</th><th className="num">Total</th></tr></thead>
              <tbody>{s.products.length ? s.products.map((p, i) => (
                <tr key={i}><td>{p.name}</td><td>{p.hsn || "—"}</td><td>{p.sku || "—"}</td><td className="num">{p.qty}</td><td className="num">{formatINR(p.unitPrice)}</td><td className="num">{p.taxBps ? `${p.taxBps / 100}%` : "—"}</td><td className="num">{p.discount ? formatINR(p.discount) : "0"}</td><td className="num">{formatINR(p.lineTotal)}</td></tr>
              )) : <tr><td colSpan={8} className="muted small">No products listed.</td></tr>}</tbody>
            </table></div>
            <dl className="os-totals">
              {s.bill && <>
                <div><dt>Products:</dt><dd>{formatINR(s.bill.gross)}</dd></div>
                {s.bill.discount > 0 && <div><dt>Discount:</dt><dd>− {formatINR(s.bill.discount)}</dd></div>}
                {s.bill.tax > 0 && <><div><dt>Taxable Value:</dt><dd>{formatINR(s.bill.taxable)}</dd></div><div><dt>Tax:</dt><dd>{formatINR(s.bill.tax)}</dd></div></>}
              </>}
              <div><dt>Sub Total:</dt><dd>{formatINR(s.subTotal)}</dd></div>
              <div><dt>Shipping Charges:</dt><dd>{formatINR(s.shippingCharges)}</dd></div>
              <div className="b"><dt>Grand Total:</dt><dd>{formatINR(s.grandTotal)}</dd></div>
            </dl>
          </section>

          <section className="card os-card">
            <div className="os-card-h"><h2>Other Details</h2></div>
            <dl className="os-grid os-5">
              <Field label="Order Created On">{dt(s.other.createdAt)}</Field>
              <Field label="Payment Type">{paymentLabel(d.paymentType, d.codAmount)}</Field>
              <Field label="COD Amount">{d.codAmount ? formatINR(d.codAmount) : "—"}</Field>
              <Field label="Protection">{s.other.rovType ? (s.other.rovType === "carrier" ? "Vishwaship Secure (Carrier's Risk)" : "Owner's Risk") : "—"}</Field>
              <Field label="Freight paid by">{s.other.freightPayer === "receiver" ? `Receiver (FoD) · ${formatINR(s.other.receiverFreight)}` : "Sender"}</Field>
              <Field label="Seller Name">{s.other.reseller || "—"}</Field>
              <Field label="GSTIN"><span className="mono">{s.other.gstin || "—"}</span></Field>
            </dl>
          </section>
          {left}
        </div>

        <aside className="os-side">
          <section className="card os-card os-txn">
            <div className="os-card-h"><h2>Total Transactions</h2></div>
            {(() => { const body = <>
            <div className="os-txn-total">{formatINR(s.transactions.total)}</div>
            <dl className="os-txn-lines">{s.transactions.lines.map((l, i) => <div key={i}><dt>{l.label}{l.note && <small>{l.note}</small>}</dt><dd>{l.display ?? formatINR(l.amount)}</dd></div>)}</dl>
            {s.transactions.split.length > 0 && <dl className="os-txn-lines" style={{ borderTop: "1px dashed #d5dbe6", paddingTop: 10 }}>{s.transactions.split.map((l, i) => <div key={i}><dt><b>{l.label}</b>{l.note && <small>{l.note}</small>}</dt><dd>{formatINR(l.amount)}</dd></div>)}</dl>}
            {s.transactions.partnerCode && <div className="os-txn-code"><span>Courier partner code</span><b className="mono">{s.transactions.partnerCode}</b></div>}
            {!s.transactions.lines.length && <p className="small muted">Charged once the order is booked.</p>}
            </>; return liteMargin != null && s.transactions.lines.length ? <LiteReveal totalPaise={s.transactions.total + liteMargin} marginPaise={liteMargin}>{body}</LiteReveal> : body; })()}
          </section>
          <SummaryTabs activity={steps(s.activity)} tracking={steps(s.tracking)} />
          {right}
        </aside>
      </div>
    </div>
  );
}
