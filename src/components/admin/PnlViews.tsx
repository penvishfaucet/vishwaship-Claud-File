import Link from "next/link";
import { formatINR } from "@/lib/money";
import type { PnlRow, ShipPnl } from "@/server/finance/pnl";

const tone = (v: number) => (v > 0 ? "pl-up" : v < 0 ? "pl-down" : "");
const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
const signed = (v: number) => `${v < 0 ? "−" : ""}${formatINR(Math.abs(v))}`;
const mins = (sec: number) => `${Math.round(sec / 6) / 10} min`;

/**
 * Charged and costs as actually charged / paid (incl. GST); a separate GST box (collected − paid = payable);
 * profit = charged − costs − GST payable, then income / expenses outside shipments.
 */
export function PnlSummary({ r, scope }: { r: PnlRow; scope: string }) {
  const loss = r.netProfit < 0;
  const charged: Array<[string, number, string?]> = [
    ["Freight", r.chFreight, `${r.shipments.toLocaleString("en-IN")} shipments`],
    ["Weight discrepancy charged", r.chWeight],
    ["RTO charged", r.chRto],
    ["Other courier charges", r.chOther],
    ["WhatsApp messages", r.chMessages, `${r.messages.toLocaleString("en-IN")} messages`],
    ["AI calls", r.chAiCalls],
  ];
  const cost: Array<[string, number, string?]> = [
    ["Courier", r.coCourier, `${r.billedShipments.toLocaleString("en-IN")} of ${r.shipments.toLocaleString("en-IN")} from courier bills`],
    ["Weight discrepancy (courier)", r.coWeight],
    ["RTO (courier)", r.coRto],
    ["Other courier charges", r.coOther],
    ["WhatsApp provider", r.coMessages],
    ["AI-calling provider", r.coAiCalls, mins(r.aiSeconds)],
  ];
  return (
    <>
      <div className="pl-tiles" aria-label={`Profit and loss — ${scope}`}>
        <div className="pl-tile"><span>Charged to customers (incl. GST)</span><b>{formatINR(r.charged)}</b><small>freight {formatINR(r.chFreight)}{r.chWeight ? ` · weight ${formatINR(r.chWeight)}` : ""}{r.chRto ? ` · RTO ${formatINR(r.chRto)}` : ""}{r.chMessages + r.chAiCalls ? ` · messages/AI ${formatINR(r.chMessages + r.chAiCalls)}` : ""}</small></div>
        <div className="pl-tile"><span>Costs paid (incl. GST)</span><b>{formatINR(r.cost)}</b><small>courier {formatINR(r.coCourier)}{r.coWeight ? ` · weight ${formatINR(r.coWeight)}` : ""}{r.coRto ? ` · RTO ${formatINR(r.coRto)}` : ""}{r.coMessages + r.coAiCalls ? ` · messages/AI ${formatINR(r.coMessages + r.coAiCalls)}` : ""}</small></div>
        <div className="pl-tile"><span>GST payable</span><b>{formatINR(r.gstPayable)}</b><small>collected {formatINR(r.gstTotal)} − paid to couriers/providers {formatINR(r.gstInTotal)}</small></div>
        <div className={`pl-tile big ${loss ? "loss" : "gain"}`}><span>{loss ? "Net loss" : "Net profit"}</span><b>{formatINR(Math.abs(r.netProfit))}</b><small>after GST payable · margin {pct(r.marginPct)}{r.lossShipments ? ` · ${r.lossShipments} below cost` : ""}</small></div>
      </div>
      <div className="cu-grid mt12">
        <section className="card" style={{ padding: 12 }}>
          <table className="tbl pl-tbl" aria-label="Charged to customers"><thead><tr><th>Charged to customers</th><th className="num">incl. GST</th></tr></thead><tbody>
            {charged.map(([k, v, note]) => <tr key={k}><td className="small">{k}{note ? <div className="tiny muted">{note}</div> : null}</td><td className="num">{formatINR(v)}</td></tr>)}
            <tr><th>Total charged</th><th className="num">{formatINR(r.charged)}</th></tr>
          </tbody></table>
        </section>
        <section className="card" style={{ padding: 12 }}>
          <table className="tbl pl-tbl" aria-label="Costs"><thead><tr><th>Costs paid</th><th className="num">incl. GST</th></tr></thead><tbody>
            {cost.map(([k, v, note]) => <tr key={k}><td className="small">{k}{note ? <div className="tiny muted">{note}</div> : null}</td><td className="num">{formatINR(v)}</td></tr>)}
            <tr><th>Total costs</th><th className="num">{formatINR(r.cost)}</th></tr>
          </tbody></table>
        </section>
        <section className="card" style={{ padding: 12 }}>
          <table className="tbl pl-tbl" aria-label="GST"><thead><tr><th>GST</th><th className="num">Amount</th></tr></thead><tbody>
            <tr><td className="small">GST collected from customers<div className="tiny muted">inside the amounts charged{r.storeGst ? ` (incl. ${formatINR(r.storeGst)} on Online Store fees)` : ""}</div></td><td className="num">{formatINR(r.gstTotal)}</td></tr>
            <tr><td className="small">− GST paid to couriers &amp; providers<div className="tiny muted">input tax credit — from courier bills where billed, else 18% of the cost{r.gstInFod ? ` · incl. ${formatINR(r.gstInFod)} on FoD weight charges (the receiver pays the charge; the GST is claimed)` : ""}</div></td><td className="num">−{formatINR(r.gstInTotal)}</td></tr>
            <tr><th>GST payable</th><th className="num">{signed(r.gstPayable)}</th></tr>
          </tbody></table>
        </section>
        <section className="card" style={{ padding: 12 }}>
          <table className="tbl pl-tbl" aria-label="Profit"><thead><tr><th>Profit</th><th className="num">Amount</th></tr></thead><tbody>
            <tr><td className="small">Charged (incl. GST)</td><td className="num">{formatINR(r.charged)}</td></tr>
            <tr><td className="small">− Costs paid (incl. GST)</td><td className="num">−{formatINR(r.cost)}</td></tr>
            <tr><td className="small">− GST payable on shipments</td><td className="num">−{formatINR(r.gstNet)}</td></tr>
            <tr><td className="small b">Shipment profit</td><td className={`num b ${tone(r.profit)}`}>{signed(r.profit)}</td></tr>
            {r.storeIncome ? <tr><td className="small">+ Online Store plan &amp; order fees (excl. their GST)</td><td className="num">{formatINR(r.storeIncome - r.storeGst)}</td></tr> : null}
            {r.manualDiscounts ? <tr><td className="small">− Manual payment discounts</td><td className="num">−{formatINR(r.manualDiscounts)}</td></tr> : null}
            {r.creditNotes ? <tr><td className="small">− Credit notes</td><td className="num">−{formatINR(r.creditNotes)}</td></tr> : null}
            {r.gatewayFees ? <tr><td className="small">− Payment gateway charges<div className="tiny muted">Razorpay / Cashfree charge on online wallet recharges, incl. GST</div></td><td className="num">−{formatINR(r.gatewayFees)}</td></tr> : null}
            {r.salesCommission ? <tr><td className="small">− Sales team commission</td><td className="num">−{formatINR(r.salesCommission)}</td></tr> : null}
            <tr><th>Net profit</th><th className={`num ${tone(r.netProfit)}`}>{signed(r.netProfit)}</th></tr>
            {r.uncollected ? <>
              <tr><td className="small">− Not received yet (wallet below zero now)<div className="tiny muted">charged to the customer but not paid — counts as a loss until they recharge</div></td><td className="num pl-down">−{formatINR(r.uncollected)}</td></tr>
              <tr><th>Profit actually received</th><th className={`num ${tone(r.netProfit - r.uncollected)}`}>{signed(r.netProfit - r.uncollected)}</th></tr>
            </> : null}
          </tbody></table>
        </section>
      </div>
      <div className="pl-flow" aria-label="Information">
        <div><span>Wallet balance (customer’s money, not profit)</span><b className={r.walletBalance < 0 ? "pl-down" : ""}>{signed(r.walletBalance)}</b></div>
        <div><span>Open weight disputes</span><b>{r.openDisputes}</b></div>
      </div>
    </>
  );
}

/** Customer-wise table, most profitable first; losses in red. */
export function PnlTable({ rows, total, rangeQs }: { rows: PnlRow[]; total: PnlRow; rangeQs: string }) {
  const cells = (r: PnlRow) => <>
    <td className="num">{r.shipments.toLocaleString("en-IN")}</td>
    <td className="num">{formatINR(r.charged)}</td>
    <td className="num">{formatINR(r.cost)}</td>
    <td className="num">{formatINR(r.gstTotal)}</td>
    <td className="num">{formatINR(r.gstInTotal)}</td>
    <td className="num">{signed(r.gstPayable)}</td>
    <td className={`num b ${tone(r.netProfit)}`}>{signed(r.netProfit)}</td>
    <td className={`num ${tone(r.netProfit)}`}>{pct(r.marginPct)}</td>
    <td className={`num ${r.uncollected ? "pl-down" : "muted"}`}>{r.uncollected ? `−${formatINR(r.uncollected)}` : "—"}</td>
    <td className={`num ${r.lossShipments ? "pl-down" : "muted"}`}>{r.lossShipments}</td>
  </>;
  return (
    <div className="card p0 tbl-wrap"><table className="tbl pl-tbl">
      <thead><tr><th>Customer</th><th className="num">Shipments</th><th className="num">Charged (incl. GST)</th><th className="num">Costs (incl. GST)</th><th className="num">GST collected</th><th className="num">GST paid</th><th className="num">GST payable</th><th className="num">Net profit</th><th className="num">Margin</th><th className="num">Not received (wallet &lt; 0)</th><th className="num">Loss shipments</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.orgId}>
          <td><Link className="b link-navy" href={`/admin/customers/${r.orgId}/?tab=pnl&${rangeQs}`}>{r.name}</Link></td>
          {cells(r)}
        </tr>
      ))}</tbody>
      <tfoot><tr><th>Total ({rows.length})</th>{cells(total)}</tr></tfoot>
    </table></div>
  );
}

/** One row per shipment: charged and cost incl. GST, the GST collected / paid / payable, and the profit. */
export function PnlShipmentTable({ rows, names }: { rows: ShipPnl[]; names?: Map<string, string> }) {
  const parts = (items: Array<[string, number]>) => items.filter(([, v]) => v).map(([k, v]) => `${k} ${formatINR(v)}`).join(" · ");
  return (
    <div className="tbl-wrap"><table className="tbl pl-tbl"><thead><tr><th>Date</th>{names ? <th>Customer</th> : null}<th>AWB</th><th>Courier</th><th className="num">Charged (incl. GST)</th><th className="num">Costs (incl. GST)</th><th className="num">GST payable</th><th className="num">Profit</th></tr></thead>
      <tbody>{rows.map((s) => (
        <tr key={s.id}>
          <td className="small">{s.createdAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" })}</td>
          {names ? <td className="small"><Link className="link-navy" href={`/admin/customers/${s.orgId}/?tab=pnl`}>{names.get(s.orgId) ?? s.orgId}</Link></td> : null}
          <td className="small"><Link className="link-navy" href={`/admin/shipments/${s.id}/`}>{s.awb ?? s.id}</Link>{s.billed ? <div className="tiny muted">courier bill</div> : null}</td>
          <td className="small">{s.carrierName}<div className="tiny muted">{s.serviceName}{s.fod ? " · FOD" : ""}</div></td>
          <td className="num">{formatINR(s.charged)}<div className="tiny muted">{parts([["freight", s.chFreight], ["weight", s.chWeight], ["RTO", s.chRto], ["other", s.chOther], ["msgs", s.chMessages], ["AI", s.chAiCalls]])}</div></td>
          <td className="num">{formatINR(s.cost)}<div className="tiny muted">{parts([["courier", s.coCourier], ["weight", s.coWeight], ["RTO", s.coRto], ["other", s.coOther], ["msgs", s.coMessages], ["AI", s.coAiCalls]])}</div></td>
          <td className="num">{signed(s.gstNet)}<div className="tiny muted">{formatINR(s.gst)} − {formatINR(s.gstIn)}</div></td>
          <td className={`num b ${tone(s.profit)}`}>{signed(s.profit)}{s.pendingRecovery > 0 ? <div className="tiny t-debit" style={{ fontWeight: 400 }}><Link className="link" href="/admin/disputes/">{formatINR(s.pendingRecovery)} courier revision not yet debited — approve</Link></div> : null}</td>
        </tr>
      ))}</tbody></table></div>
  );
}
