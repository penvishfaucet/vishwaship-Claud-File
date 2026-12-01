import Link from "next/link";
import { formatINR } from "@/lib/money";
import type { PnlRow, ShipPnl } from "@/server/finance/pnl";

const tone = (v: number) => (v > 0 ? "pl-up" : v < 0 ? "pl-down" : "");
const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
const signed = (v: number) => `${v < 0 ? "−" : ""}${formatINR(Math.abs(v))}`;
const mins = (sec: number) => `${Math.round(sec / 6) / 10} min`;

/** Shipment profit (charged − cost, excl. GST), GST separately, then income / expenses outside shipments. */
export function PnlSummary({ r, scope }: { r: PnlRow; scope: string }) {
  const loss = r.netProfit < 0;
  const charged: Array<[string, number, string?]> = [
    ["Freight", r.chFreight, `${r.shipments.toLocaleString("en-IN")} shipments`],
    ["Weight discrepancy charged", r.chWeight],
    ["RTO charged", r.chRto],
    ["WhatsApp messages", r.chMessages, `${r.messages.toLocaleString("en-IN")} messages`],
    ["AI calls", r.chAiCalls],
  ];
  const cost: Array<[string, number, string?]> = [
    ["Courier", r.coCourier, `${r.billedShipments.toLocaleString("en-IN")} of ${r.shipments.toLocaleString("en-IN")} from courier bills`],
    ["Weight discrepancy (courier)", r.coWeight],
    ["RTO (courier)", r.coRto],
    ["WhatsApp provider", r.coMessages],
    ["AI-calling provider", r.coAiCalls, mins(r.aiSeconds)],
  ];
  return (
    <>
      <div className="pl-tiles" aria-label={`Profit and loss — ${scope}`}>
        <div className="pl-tile"><span>Charged to customers (excl. GST)</span><b>{formatINR(r.charged)}</b><small>freight {formatINR(r.chFreight)}{r.chWeight ? ` · weight ${formatINR(r.chWeight)}` : ""}{r.chRto ? ` · RTO ${formatINR(r.chRto)}` : ""}{r.chMessages + r.chAiCalls ? ` · messages/AI ${formatINR(r.chMessages + r.chAiCalls)}` : ""}</small></div>
        <div className="pl-tile"><span>Costs (excl. GST)</span><b>{formatINR(r.cost)}</b><small>courier {formatINR(r.coCourier)}{r.coWeight ? ` · weight ${formatINR(r.coWeight)}` : ""}{r.coRto ? ` · RTO ${formatINR(r.coRto)}` : ""}{r.coMessages + r.coAiCalls ? ` · messages/AI ${formatINR(r.coMessages + r.coAiCalls)}` : ""}</small></div>
        <div className={`pl-tile big ${loss ? "loss" : "gain"}`}><span>{loss ? "Net loss" : "Net profit"} (excl. GST)</span><b>{formatINR(Math.abs(r.netProfit))}</b><small>shipments {signed(r.profit)} · margin {pct(r.marginPct)}{r.lossShipments ? ` · ${r.lossShipments} below cost` : ""}</small></div>
        <div className="pl-tile"><span>GST (separate — goes to the government)</span><b>{formatINR(r.gstTotal)}</b><small>collected on top of the amounts charged; not profit</small></div>
      </div>
      <div className="cu-grid mt12">
        <section className="card" style={{ padding: 12 }}>
          <table className="tbl pl-tbl" aria-label="Charged to customers"><thead><tr><th>Charged to customers</th><th className="num">excl. GST</th></tr></thead><tbody>
            {charged.map(([k, v, note]) => <tr key={k}><td className="small">{k}{note ? <div className="tiny muted">{note}</div> : null}</td><td className="num">{formatINR(v)}</td></tr>)}
            <tr><th>Total charged</th><th className="num">{formatINR(r.charged)}</th></tr>
          </tbody></table>
        </section>
        <section className="card" style={{ padding: 12 }}>
          <table className="tbl pl-tbl" aria-label="Costs"><thead><tr><th>Costs</th><th className="num">excl. GST</th></tr></thead><tbody>
            {cost.map(([k, v, note]) => <tr key={k}><td className="small">{k}{note ? <div className="tiny muted">{note}</div> : null}</td><td className="num">{formatINR(v)}</td></tr>)}
            <tr><th>Total cost</th><th className="num">{formatINR(r.cost)}</th></tr>
          </tbody></table>
        </section>
      </div>
      <section className="card mt12" style={{ padding: 12 }}>
        <table className="tbl pl-tbl" aria-label="Profit"><tbody>
          <tr><td className="small">Shipment profit (charged − cost)</td><td className={`num b ${tone(r.profit)}`}>{signed(r.profit)}</td></tr>
          {r.storeIncome ? <tr><td className="small">+ Online Store plan &amp; order fees</td><td className="num">{formatINR(r.storeIncome)}</td></tr> : null}
          {r.manualDiscounts ? <tr><td className="small">− Manual payment discounts</td><td className="num">−{formatINR(r.manualDiscounts)}</td></tr> : null}
          {r.creditNotes ? <tr><td className="small">− Credit notes</td><td className="num">−{formatINR(r.creditNotes)}</td></tr> : null}
          <tr><th>Net profit (excl. GST)</th><th className={`num ${tone(r.netProfit)}`}>{signed(r.netProfit)}</th></tr>
          <tr><td className="small muted">GST to pay (separate)</td><td className="num muted">{formatINR(r.gstTotal)}</td></tr>
        </tbody></table>
      </section>
      <div className="pl-flow" aria-label="Information">
        <div><span>Wallet balance (customer’s money, not profit)</span><b>{formatINR(r.walletBalance)}</b></div>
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
    <td className={`num ${tone(r.profit)}`}>{signed(r.profit)}</td>
    <td className={`num ${tone(r.profit)}`}>{pct(r.marginPct)}</td>
    <td className={`num b ${tone(r.netProfit)}`}>{signed(r.netProfit)}</td>
    <td className="num muted">{formatINR(r.gstTotal)}</td>
    <td className={`num ${r.lossShipments ? "pl-down" : "muted"}`}>{r.lossShipments}</td>
  </>;
  return (
    <div className="card p0 tbl-wrap"><table className="tbl pl-tbl">
      <thead><tr><th>Customer</th><th className="num">Shipments</th><th className="num">Charged</th><th className="num">Cost</th><th className="num">Shipment profit</th><th className="num">Margin</th><th className="num">Net profit</th><th className="num">GST (separate)</th><th className="num">Loss shipments</th></tr></thead>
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

/** One row per shipment: what it was charged, what it cost, the profit, and the GST collected on it. */
export function PnlShipmentTable({ rows }: { rows: ShipPnl[] }) {
  const parts = (items: Array<[string, number]>) => items.filter(([, v]) => v).map(([k, v]) => `${k} ${formatINR(v)}`).join(" · ");
  return (
    <div className="tbl-wrap"><table className="tbl pl-tbl"><thead><tr><th>Date</th><th>Order / AWB</th><th>Courier</th><th className="num">Charged</th><th className="num">Cost</th><th className="num">Profit</th><th className="num">GST</th></tr></thead>
      <tbody>{rows.map((s) => (
        <tr key={s.id}>
          <td className="small">{s.createdAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" })}</td>
          <td className="small"><Link className="link-navy" href={`/admin/shipments/${s.id}/`}>{s.awb ?? s.id}</Link>{s.billed ? <div className="tiny muted">courier bill</div> : null}</td>
          <td className="small">{s.carrierName}<div className="tiny muted">{s.serviceName}{s.fod ? " · FOD" : ""}</div></td>
          <td className="num">{formatINR(s.charged)}<div className="tiny muted">{parts([["freight", s.chFreight], ["weight", s.chWeight], ["RTO", s.chRto], ["msgs", s.chMessages], ["AI", s.chAiCalls]])}</div></td>
          <td className="num">{formatINR(s.cost)}<div className="tiny muted">{parts([["courier", s.coCourier], ["weight", s.coWeight], ["RTO", s.coRto], ["msgs", s.coMessages], ["AI", s.coAiCalls]])}</div></td>
          <td className={`num b ${tone(s.profit)}`}>{signed(s.profit)}</td>
          <td className="num muted">{formatINR(s.gst)}</td>
        </tr>
      ))}</tbody></table></div>
  );
}
