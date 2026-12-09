import Link from "next/link";
import { Banknote, CalendarClock, CheckCircle2, Download, Hourglass, Truck, Users, Wallet } from "lucide-react";
import { formatINR } from "@/lib/money";
import type { codDashboard } from "@/server/cod/dashboard";

type D = Awaited<ReturnType<typeof codDashboard>>;
const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const dayLabel = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const STATUS: Record<string, [string, string]> = { paid: ["Paid", "c-active"], scheduled: ["Scheduled", "c-pending"] };

/**
 * COD Remittance (portal and Admin): tiles for generated / paid / next / due, then one row per payout. Admin adds the
 * overview (COD orders, clients, courier receipts, awaiting courier) and a client column. `base` is the page path the
 * filter form submits to; `csv` builds the Orders download link of a payout.
 */
export function CodRemittanceView({ d, base, csv, pdf, admin, filters, hideTiles, early = !!admin }: { /** Early COD wording is shown (Admin, or a customer account it is offered to). */ early?: boolean; d: D; base: string; csv: (id: string) => string; pdf?: (id: string) => string; admin?: boolean; filters: { from?: string; to?: string; q?: string }; hideTiles?: boolean }) {
  const tile = (icon: React.ReactNode, cls: string, label: string, value: string, sub?: React.ReactNode) => (
    <div className="cr-tile"><span className={`cr-ic ${cls}`}>{icon}</span><div><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</div></div>
  );
  return (
    <div className="cr">
      {admin && d.admin && (
        <div className="cr-tiles cr-admin" aria-label="COD overview">
          {tile(<Truck size={18} />, "i-navy", "COD orders", d.admin.codOrders.toLocaleString("en-IN"), `${d.admin.delivered} delivered · ${d.admin.inTransit} on the way`)}
          {tile(<Users size={18} />, "i-navy", "Clients with COD", d.admin.clients.toLocaleString("en-IN"))}
          {tile(<Banknote size={18} />, "i-green", "Received from couriers", formatINR(d.admin.receivedFromCourier), "COD the couriers have paid Vishwaship")}
          {tile(<Hourglass size={18} />, "i-orange", "Awaiting couriers", formatINR(d.admin.awaitingCourier), "delivered, courier has not paid yet")}
        </div>
      )}
      {!hideTiles && <div className="cr-tiles" aria-label="Remittance summary">
        {tile(<Wallet size={18} />, "i-blue", "Total Remittance Generated", formatINR(d.totals.generated), "COD put into payouts")}
        {tile(<CheckCircle2 size={18} />, "i-green", "Total Remittance Paid", formatINR(d.totals.paid), "transferred to the bank")}
        {tile(<CalendarClock size={18} />, "i-orange", `Next Remittance${d.next.day ? ` (${dayLabel(d.next.day)})` : ""}`, formatINR(d.next.amount), d.next.day ? "paid every Wednesday & Saturday" : "nothing scheduled yet")}
        {tile(<Hourglass size={18} />, "i-purple", "Total Remittance Due", formatINR(d.totals.due), `${d.totals.deliveredUnpaidOrders} delivered order${d.totals.deliveredUnpaidOrders === 1 ? "" : "s"} + payouts not yet transferred`)}
      </div>}

      {d.schedule.length > 0 && (
        <section className="card p0">
          <h2 className="b small card-h" style={{ margin: 0 }}>Upcoming payouts — who gets how much, on which day</h2>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Pay on</th>{admin && <th>Client</th>}<th className="num">Orders</th><th className="num">COD</th><th className="num">Fees</th><th className="num">Wallet dues</th><th className="num">Pay</th></tr></thead>
            <tbody>{d.schedule.map((x, i) => (
              <tr key={i}><td className="small b">{x.due ? "Today" : dayLabel(x.payOn)}</td>{admin && <td className="small">{x.name}{x.early && <span className="chip c-pending" style={{ marginLeft: 6 }}>Early</span>}</td>}<td className="num">{x.shipments.length}</td><td className="num">{formatINR(x.grossPaise)}</td><td className="num">{x.storeFeePaise + x.earlyFeePaise + x.earlyGstPaise ? `− ${formatINR(x.storeFeePaise + x.earlyFeePaise + x.earlyGstPaise)}` : "—"}</td><td className="num">{x.duesPaise ? `− ${formatINR(x.duesPaise)}` : "—"}</td><td className="num b">{formatINR(x.netPaise)}</td></tr>
            ))}</tbody>
          </table></div>
        </section>
      )}

      <section className="card p0">
        <form method="get" action={base} className="cr-filters">
          <div className="field"><label htmlFor="crf">From</label><input id="crf" type="date" name="from" className="input" defaultValue={filters.from} /></div>
          <div className="field"><label htmlFor="crt">To</label><input id="crt" type="date" name="to" className="input" defaultValue={filters.to} /></div>
          <div className="field cr-grow"><label htmlFor="crq">Search</label><input id="crq" name="q" className="input" placeholder={admin ? "Client, payout ref or bank transaction ID" : "Payout ref or bank transaction ID"} defaultValue={filters.q} /></div>
          <button className="btn btn-sm btn-navy">Show</button>
          {(filters.from || filters.to || filters.q) && <Link className="btn btn-sm btn-outline" href={base}>Clear</Link>}
        </form>
        {d.rows.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No payouts yet. Delivered COD is paid on the next Wednesday or Saturday once the courier has paid it.</p> : (
          <div className="tbl-wrap"><table className="tbl cr-tbl">
            <thead><tr><th>Generated Date</th><th>Ref ID</th>{admin && <th>Client</th>}<th className="num">Generated COD</th><th className="num" title={early ? "Early COD fee + GST and Online Store fee" : "Online Store fee + GST"}>{early ? "ECOD / Fees" : "Fees"}</th><th className="num" title="Negative wallet balance recovered from this COD">Wallet Used</th><th className="num">Net COD Amount</th><th className="num">Amount Paid</th><th>Bank Transaction ID</th><th className="num">Orders</th><th>Status</th></tr></thead>
            <tbody>{d.rows.map((r) => {
              const [label, chip] = STATUS[r.status] ?? [r.status, "c-draft"];
              return (
                <tr key={r.id}>
                  <td className="small">{day(r.generatedAt)}</td>
                  <td className="mono small">{r.ref}{early && r.early && <div><span className="chip c-pending">Early COD</span></div>}</td>
                  {admin && <td className="small"><Link className="link-navy" href={`/admin/customers/${r.orgId}/`}>{r.client}</Link></td>}
                  <td className="num">{formatINR(r.grossPaise)}</td>
                  <td className="num" title={r.note ?? ""}>{formatINR(r.feesPaise)}</td>
                  <td className="num">{formatINR(r.walletUsedPaise)}</td>
                  <td className="num b">{formatINR(r.netPaise)}</td>
                  <td className="num">{r.status === "paid" ? <>{formatINR(r.paidPaise)}{r.paidAt && <div className="tiny muted">{day(r.paidAt)}</div>}</> : <span className="tiny muted">due {day(r.dueAt)}</span>}</td>
                  <td className="mono small">{r.utr || "—"}</td>
                  <td className="num" style={{ whiteSpace: "nowrap" }}><a className="btn btn-sm btn-soft" href={csv(r.id)} title="Download the orders in this payout (Excel)"><Download size={13} /> {r.orders}</a>{pdf && r.status === "paid" && <a className="link-navy tiny" style={{ marginLeft: 6 }} href={pdf(r.id)}>PDF</a>}</td>
                  <td><span className={`chip ${chip}`}>{label}</span></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
        <p className="tiny muted" style={{ padding: "8px 16px" }}>Showing {d.rows.length} payout{d.rows.length === 1 ? "" : "s"}. COD is paid every Wednesday and Saturday — the first one after the courier pays Vishwaship, not before 7 days after delivery{early ? "; Early COD on its D+N day (fee + GST)" : ""}. A negative wallet balance is recovered from the payout (Wallet Used).</p>
      </section>
    </div>
  );
}
