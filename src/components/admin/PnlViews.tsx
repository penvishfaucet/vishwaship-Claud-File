import Link from "next/link";
import { formatINR } from "@/lib/money";
import type { PnlRow } from "@/server/finance/pnl";

const tone = (v: number) => (v > 0 ? "pl-up" : v < 0 ? "pl-down" : "");
const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
const signed = (v: number) => `${v < 0 ? "−" : ""}${formatINR(Math.abs(v))}`;
const mins = (sec: number) => `${Math.round(sec / 6) / 10} min`;

/** Big figures: money received, expenses, profit (or loss) — plus the breakdown and the money flow. */
export function PnlSummary({ r, scope }: { r: PnlRow; scope: string }) {
  const loss = r.profit < 0;
  const received: Array<[string, number]> = [["Online recharges", r.gatewayRecharges], ["Manual UPI recharges", r.manualRecharges], ["Manual payments added by staff", r.staffCredits], ["Taken back by staff", -r.staffDebits]];
  const spent: Array<[string, number, string?]> = [
    ["Courier (actual cost, excl. GST)", r.courierCost, `${r.shipments.toLocaleString("en-IN")} shipments · ${r.billedShipments.toLocaleString("en-IN")} from courier bills${r.carrierExtra > 0 ? ` · ${formatINR(r.carrierExtra)} above quote` : ""}`],
    ["Manual payment discount", r.manualDiscounts],
    ["Credit notes", r.creditNotes],
    ["WhatsApp messages", r.whatsappCost, `${r.whatsappMessages.toLocaleString("en-IN")} sent`],
    ["AI calling", r.aiCallCost, mins(r.aiCallSeconds)],
    ["GST payable on usage", r.gstPayable, "goes to the government"],
  ];
  return (
    <>
      <div className="pl-tiles" aria-label={`Profit and loss — ${scope}`}>
        <div className="pl-tile"><span>Money received (wallet credit)</span><b>{formatINR(r.received)}</b><small>{received.filter(([, v]) => v).map(([k, v]) => `${k} ${signed(v)}`).join(" · ") || "nothing received"}</small></div>
        <div className="pl-tile"><span>Total expenses</span><b>{formatINR(r.expenses)}</b><small>courier {formatINR(r.courierCost)} · GST {formatINR(r.gstPayable)}{r.manualDiscounts ? ` · discount ${formatINR(r.manualDiscounts)}` : ""}{r.whatsappCost + r.aiCallCost ? ` · WhatsApp/AI ${formatINR(r.whatsappCost + r.aiCallCost)}` : ""}</small></div>
        <div className={`pl-tile big ${loss ? "loss" : "gain"}`}><span>{loss ? "Loss" : "Profit"}</span><b>{formatINR(Math.abs(r.profit))}</b><small>margin {pct(r.marginPct)}{r.walletBalance ? ` · includes ${formatINR(r.walletBalance)} still unused in wallet` : ""}</small></div>
        <div className="pl-tile"><span>Shipping margin (excl. GST)</span><b className={tone(r.shippingMargin)}>{signed(r.shippingMargin)}</b><small>charged {formatINR(r.shippingRevenue)} − courier {formatINR(r.courierCost)}{r.lossShipments ? ` · ${r.lossShipments} below cost` : ""}</small></div>
      </div>
      <div className="card mt12" style={{ padding: 12 }}>
        <table className="tbl pl-tbl" aria-label="Expense breakdown"><tbody>
          {spent.map(([k, v, note]) => <tr key={k}><td className="small">{k}{note ? <div className="tiny muted">{note}</div> : null}</td><td className="num">{formatINR(v)}</td></tr>)}
          <tr><th>Total expenses</th><th className="num">{formatINR(r.expenses)}</th></tr>
        </tbody></table>
      </div>
      <div className="pl-flow" aria-label="Money flow">
        <div><span>Consumed from wallet</span><b>{formatINR(r.consumed)}</b></div>
        <div><span>Wallet balance now</span><b>{formatINR(r.walletBalance)}</b></div>
        <div><span>Weight discrepancy (net)</span><b className={tone(r.weightNet)}>{formatINR(r.weightNet)}</b></div>
        <div><span>Open weight disputes</span><b>{r.openDisputes}</b></div>
        {r.fodFreight > 0 && <div><span>FOD freight (collected by courier)</span><b>{formatINR(r.fodFreight)}</b></div>}
      </div>
    </>
  );
}

/** Customer-wise table, most profitable first; losses in red. */
export function PnlTable({ rows, total, rangeQs }: { rows: PnlRow[]; total: PnlRow; rangeQs: string }) {
  const cells = (r: PnlRow) => <>
    <td className="num">{r.shipments.toLocaleString("en-IN")}</td>
    <td className="num">{formatINR(r.received)}</td>
    <td className="num">{formatINR(r.courierCost)}</td>
    <td className="num">{formatINR(r.manualDiscounts + r.creditNotes)}</td>
    <td className="num">{formatINR(r.whatsappCost + r.aiCallCost)}</td>
    <td className="num">{formatINR(r.gstPayable)}</td>
    <td className={`num b ${tone(r.profit)}`}>{signed(r.profit)}</td>
    <td className={`num ${tone(r.profit)}`}>{pct(r.marginPct)}</td>
    <td className="num">{formatINR(r.walletBalance)}</td>
    <td className={`num ${r.lossShipments ? "pl-down" : "muted"}`}>{r.lossShipments}</td>
  </>;
  return (
    <div className="card p0 tbl-wrap"><table className="tbl pl-tbl">
      <thead><tr><th>Customer</th><th className="num">Shipments</th><th className="num">Money received</th><th className="num">Courier (actual)</th><th className="num">Discounts / credit notes</th><th className="num">WhatsApp / AI</th><th className="num">GST payable</th><th className="num">Profit / loss</th><th className="num">Margin</th><th className="num">Unused wallet</th><th className="num">Loss shipments</th></tr></thead>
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
