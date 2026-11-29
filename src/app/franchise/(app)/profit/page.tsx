import Link from "next/link";
import { rupeesText } from "@/lib/franchise";
import { pnlPresets, pnlRange } from "@/server/finance/pnl-range";
import { accrueCommissions } from "@/server/franchise/commission";
import { removeFranchiseExpense, saveFranchiseExpense } from "@/server/franchise/franchise-actions";
import { EXPENSE_CATEGORIES, franchisePnl } from "@/server/franchise/pnl";
import { requireFranchise } from "@/server/franchise/session";
import { day, shipStatus } from "../parts";

export const dynamic = "force-dynamic";

const money = (p: number) => `${p < 0 ? "−" : ""}${rupeesText(Math.abs(p))}`;

/** Franchise → Profit & loss: what each shipment earns the franchise, its expenses and its net profit. Never shows Vishwaship's courier cost. */
export default async function FranchiseProfit({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; all?: string; only?: string; ok?: string; err?: string }> }) {
  const { franchise: f, perms } = await requireFranchise("earnings.view");
  const sp = await searchParams;
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  // default: this month (IST)
  const r = pnlRange(sp.from || sp.to || sp.all ? sp : { from: `${today.slice(0, 7)}-01`, to: today });
  await accrueCommissions(f.id).catch(() => 0);
  const { ships, expenses, totals: t } = await franchisePnl(f.id, r.range);
  const shown = sp.only === "loss" ? ships.filter((s) => s.franchiseMarginPaise < 0) : ships.slice(0, 200);
  const tiles: Array<[string, string, string, boolean?]> = [
    ["Customer freight", money(t.revenuePaise), `${t.shipments} shipments booked · before GST`],
    ["Your cost (Vishwaship price)", money(t.buyPaise), "Your buy rate for the same shipments"],
    ["Your margin on bookings", money(t.marginPaise), t.provisional ? `${t.provisional} still provisional (final weight / courier charge pending)` : "All final", t.marginPaise < 0],
    ["Commission earned (delivered)", money(t.earnedPaise), `${t.earnedShipments} delivered shipments${t.incentivePaise ? ` · incl. ${money(t.incentivePaise)} incentive` : ""}`],
    ["Your expenses", money(t.expensePaise), `${expenses.length} entries`],
    ["Net profit / loss", money(t.netPaise), "Commission earned − expenses", t.netPaise < 0],
  ];
  return (
    <>
      <div className="page-h"><div><h1>Profit &amp; loss</h1><p className="small muted" style={{ margin: "4px 0 0" }}>{r.label} · all amounts before GST. Margin = what your customer paid − your Vishwaship price. Commission is earned when the shipment is delivered.</p></div></div>
      {sp.ok && <p className="ok-box small mb12" role="status">{sp.ok}</p>}
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}
      <div className="row between wrap mb12" style={{ gap: 10 }}>
        <nav className="pills">{pnlPresets().map((p) => <Link key={p.label} className={p.qs === r.qs ? "pill on" : "pill"} href={`/franchise/profit/${p.qs ? `?${p.qs}` : "?all=1"}`}>{p.label}</Link>)}</nav>
        <form method="get" className="row wrap" style={{ gap: 6, alignItems: "end" }}>
          <div className="field"><label htmlFor="ff">From</label><input id="ff" type="date" name="from" className="input" defaultValue={r.from} /></div>
          <div className="field"><label htmlFor="ft">To</label><input id="ft" type="date" name="to" className="input" defaultValue={r.to} /></div>
          <button className="btn btn-sm btn-outline">Show</button>
        </form>
      </div>
      <div className="grid3 mb12" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))" }}>
        {tiles.map(([k, v, sub, bad]) => (
          <div key={k} className="card" style={{ padding: 14 }}><div className="tiny muted">{k}</div><div style={{ fontSize: 22, fontWeight: 700, margin: "4px 0" }} className={bad ? "red" : undefined}>{v}</div><div className="tiny muted">{sub}</div></div>
        ))}
      </div>

      <div className="card p0 mb12">
        <div className="card-h row between wrap" style={{ gap: 8 }}>
          <b>Shipments ({sp.only === "loss" ? `${t.lossShipments} at a loss` : `latest ${shown.length} of ${t.shipments}`})</b>
          <nav className="pills"><Link className={sp.only !== "loss" ? "pill on" : "pill"} href={`/franchise/profit/?${r.qs || "all=1"}`}>All</Link><Link className={sp.only === "loss" ? "pill on" : "pill"} href={`/franchise/profit/?${r.qs || "all=1"}&only=loss`}>Loss-making ({t.lossShipments})</Link></nav>
        </div>
        {shown.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>{sp.only === "loss" ? "No shipment at a loss in this period." : "No shipments in this period."}</p> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Date</th><th>Customer</th><th>Order / AWB</th><th>Status</th><th>Customer freight</th><th>Your price</th><th>Your margin</th></tr></thead>
            <tbody>{shown.map((s) => (
              <tr key={s.shipmentId}>
                <td className="small">{day(s.createdAt)}</td>
                <td className="small"><a href={`/franchise/customers/${s.orgId}/`}>{s.business}</a></td>
                <td className="small"><span className="mono">{s.orderNumber}</span>{s.awb && <div className="tiny muted mono">{s.awb}</div>}</td>
                <td className="small">{shipStatus(s.status, "confirmed")}{s.provisional && <div className="tiny muted">provisional</div>}</td>
                <td className="small">{money(s.revenuePaise)}</td>
                <td className="small">{money(s.buyPaise)}</td>
                <td className={`small b ${s.franchiseMarginPaise < 0 ? "red" : "green"}`}>{money(s.franchiseMarginPaise)}{s.franchiseMarginPaise < 0 && <div className="tiny muted">Customer price below your price — raise it in Customer pricing</div>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="grid2" style={{ alignItems: "start" }}>
        {perms.has("expenses.edit") ? <div className="card" style={{ padding: 16 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Add an expense</h2>
          <form action={saveFranchiseExpense} className="col" style={{ gap: 10 }}>
            <input type="hidden" name="back" value={r.qs} />
            <div className="row wrap" style={{ gap: 10 }}>
              <div className="field" style={{ flex: "1 1 160px" }}><label htmlFor="ec">Category</label><select id="ec" name="category" className="select">{Object.entries(EXPENSE_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div className="field" style={{ flex: "1 1 140px" }}><label htmlFor="ed">Date</label><input id="ed" type="date" name="spentOn" className="input" defaultValue={today} max={today} required /></div>
              <div className="field" style={{ flex: "1 1 120px" }}><label htmlFor="ea">Amount (₹)</label><input id="ea" name="amount" className="input" inputMode="decimal" required /></div>
            </div>
            <div className="field"><label htmlFor="en">Note (optional)</label><input id="en" name="note" className="input" maxLength={200} /></div>
            <button className="btn btn-orange">Add expense</button>
          </form>
        </div> : <div />}
        <div className="card p0"><div className="card-h"><b>Expenses in this period</b></div>
          {expenses.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No expenses recorded.</p> : (
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Category</th><th>Amount</th><th></th></tr></thead>
              <tbody>{expenses.map((e) => (
                <tr key={e.id}><td className="small">{day(e.spentOn)}</td><td className="small">{EXPENSE_CATEGORIES[e.category as keyof typeof EXPENSE_CATEGORIES] ?? e.category}{e.note && <div className="tiny muted">{e.note}</div>}</td><td className="small">{rupeesText(e.amountPaise)}</td>
                  <td>{perms.has("expenses.edit") && <form action={removeFranchiseExpense}><input type="hidden" name="id" value={e.id} /><button className="btn btn-sm btn-ghost" aria-label={`Delete expense of ${rupeesText(e.amountPaise)}`}>Delete</button></form>}</td></tr>
              ))}</tbody></table></div>
          )}
        </div>
      </div>
    </>
  );
}
