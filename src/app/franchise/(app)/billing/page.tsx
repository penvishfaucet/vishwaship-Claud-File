import { rupeesText } from "@/lib/franchise";
import { franchiseDocuments } from "@/server/franchise/billing";
import { lastClosedPeriod, periodLabel } from "@/server/franchise/commission";
import { makeCustomerInvoicesAction } from "@/server/franchise/franchise-actions";
import { requireFranchise } from "@/server/franchise/session";
import { day } from "../parts";

export const dynamic = "force-dynamic";
const KIND: Record<string, string> = { invoice: "Invoice", credit_note: "Credit note", debit_note: "Debit note" };

function DocTable({ rows, who, empty }: { rows: Awaited<ReturnType<typeof franchiseDocuments>>; who: "customer" | "vishwaship"; empty: string }) {
  if (!rows.length) return <p className="small muted" style={{ padding: 16, margin: 0 }}>{empty}</p>;
  return (
    <div className="tbl-wrap"><table className="tbl">
      <thead><tr><th>Date</th><th>Document</th>{who === "customer" && <th>Customer</th>}<th>Taxable</th><th>GST</th><th>Total</th><th></th></tr></thead>
      <tbody>{rows.map(({ d, customer }) => (
        <tr key={d.id}>
          <td className="small">{day(d.docDate)}</td>
          <td className="small"><b className="mono">{d.number}</b><div className="tiny muted">{KIND[d.kind] ?? d.kind}{d.periodFrom ? ` · ${day(d.periodFrom)} – ${day(d.periodTo)}` : ""}</div></td>
          {who === "customer" && <td className="small">{customer ?? d.recipientName}</td>}
          <td className="small">{rupeesText(d.taxablePaise)}</td><td className="small">{rupeesText(d.gstPaise)}</td><td className="small b">{rupeesText(d.totalPaise)}</td>
          <td><a className="btn btn-sm btn-outline" href={`/api/franchise-docs/${d.id}/`} target="_blank" rel="noreferrer">PDF</a></td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

/** Franchise → Invoices: its own tax invoices to customers (franchise billing model) and Vishwaship's invoices to it. */
export default async function FranchiseBilling({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const { franchise: f } = await requireFranchise("billing.manage");
  const sp = await searchParams;
  const own = f.billingModel === "franchise" && !!f.billingFrom;
  const [issued, received] = await Promise.all([franchiseDocuments(f.id, "issued"), franchiseDocuments(f.id, "received")]);
  const last = lastClosedPeriod();
  const months: string[] = [];
  for (let i = 0, [y, m] = last.split("-").map(Number); i < 6; i++) { months.push(`${y}-${String(m).padStart(2, "0")}`); m--; if (m === 0) { m = 12; y--; } }
  return (
    <>
      <div className="page-h"><div><h1>Invoices</h1>
        <p className="small muted" style={{ margin: "4px 0 0" }}>{own
          ? <>You invoice your customers under your GSTIN ({f.gstin}) with your own numbers ({f.invoicePrefix}/…), for shipments booked from {day(f.billingFrom)}. Vishwaship invoices you for your buy price of the same shipments.</>
          : <>Vishwaship invoices your customers directly. Ask Vishwaship to switch to your own GST invoicing.</>}</p></div></div>
      {sp.ok && <p className="ok-box small mb12" role="status">{sp.ok}</p>}
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}
      {own && f.status === "active" && (
        <div className="card mb12" style={{ padding: 16 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Make your customers&apos; invoices</h2>
          <form action={makeCustomerInvoicesAction} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
            <div className="field"><label htmlFor="bp">Month</label><select id="bp" name="period" className="select">{months.map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}</select></div>
            <button className="btn btn-orange">Make invoices</button>
          </form>
          <p className="tiny muted mt8">One invoice per customer with every shipment, RTO and charge of that month not invoiced yet. Safe to press again: nothing is billed twice. Customers see the invoice in their portal with your name and GSTIN.</p>
        </div>
      )}
      <div className="card p0 mb12"><div className="card-h"><b>Your invoices to customers</b></div><DocTable rows={issued} who="customer" empty={own ? "No invoice yet." : "Vishwaship invoices your customers."} /></div>
      <div className="card p0"><div className="card-h"><b>Vishwaship&apos;s invoices to you</b> <span className="tiny muted">(claim the GST on these as input credit)</span></div><DocTable rows={received} who="vishwaship" empty="No invoice from Vishwaship yet." /></div>
      {own && <p className="tiny muted mt8">Money: your customers still pay into their Vishwaship wallet. Each month your statement pays you your margin plus the GST on it, so you can pay your own GST (your invoices&apos; GST minus the GST on Vishwaship&apos;s invoices). Confirm TDS / GST filing with your CA.</p>}
    </>
  );
}
