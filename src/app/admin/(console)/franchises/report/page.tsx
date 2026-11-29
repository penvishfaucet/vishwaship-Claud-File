import Link from "next/link";
import { rupeesText } from "@/lib/franchise";
import { requireStaff } from "@/server/auth/session";
import { pnlPresets, pnlRange } from "@/server/finance/pnl-range";
import { networkPnl, type PnlTotals } from "@/server/franchise/pnl";
import { costPer, networkMarketing } from "@/server/franchise/marketing";

export const dynamic = "force-dynamic";

const money = (p: number) => `${p < 0 ? "−" : ""}${rupeesText(Math.abs(p))}`;
const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");
const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

function Block({ title, t, franchise }: { title: string; t: PnlTotals; franchise?: boolean }) {
  return (
    <div className="card" style={{ padding: 14 }}>
      <div className="small b mb8">{title}</div>
      <dl className="kv small" style={{ margin: 0, display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px" }}>
        <dt className="muted">Shipments</dt><dd style={{ margin: 0 }}>{t.shipments.toLocaleString("en-IN")}{t.provisional ? <span className="tiny muted"> · {t.provisional} provisional</span> : null}</dd>
        <dt className="muted">Customer freight</dt><dd style={{ margin: 0 }}>{money(t.revenuePaise)}</dd>
        <dt className="muted">Carrier cost</dt><dd style={{ margin: 0 }}>{money(t.carrierCostPaise)}</dd>
        {franchise && <><dt className="muted">Franchise buy</dt><dd style={{ margin: 0 }}>{money(t.buyPaise)}</dd></>}
        {franchise && <><dt className="muted">Franchise margin</dt><dd style={{ margin: 0 }}>{money(t.franchiseMarginPaise)}</dd></>}
        <dt className="muted b">Vishwaship margin</dt><dd style={{ margin: 0 }} className={`b ${t.vishwashipMarginPaise < 0 ? "red" : "green"}`}>{money(t.vishwashipMarginPaise)} <span className="tiny muted">({pct(t.vishwashipMarginPaise, t.revenuePaise)})</span></dd>
        <dt className="muted">Loss-making</dt><dd style={{ margin: 0 }} className={t.lossShipments ? "red" : undefined}>{t.lossShipments}</dd>
      </dl>
    </div>
  );
}

/** Admin → Franchises → Business report: direct vs franchise vs combined profit, per franchise, and loss-making shipments. */
export default async function FranchiseReport({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; all?: string }> }) {
  await requireStaff("shipments.cost.read");
  const sp = await searchParams;
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const r = pnlRange(sp.from || sp.to || sp.all ? sp : { from: `${today.slice(0, 7)}-01`, to: today });
  const [n, mkt] = await Promise.all([networkPnl(r.range), networkMarketing(r.range)]);
  return (
    <>
      <div className="page-h"><div><p className="small muted" style={{ margin: 0 }}><a href="/admin/franchises/">Franchises</a></p><h1>Franchise business report</h1>
        <p className="small muted" style={{ margin: "4px 0 0" }}>By booking date, {r.label} (IST) · before GST · from each shipment&apos;s booking price snapshot. Provisional = courier&apos;s final charge not in yet.</p></div></div>
      <div className="row between wrap mb12" style={{ gap: 10 }}>
        <nav className="pills">{pnlPresets().map((p) => <Link key={p.label} className={p.qs === r.qs ? "pill on" : "pill"} href={`/admin/franchises/report/${p.qs ? `?${p.qs}` : "?all=1"}`}>{p.label}</Link>)}</nav>
        <form method="get" className="row wrap" style={{ gap: 6, alignItems: "end" }}>
          <div className="field"><label htmlFor="rf">From</label><input id="rf" type="date" name="from" className="input" defaultValue={r.from} /></div>
          <div className="field"><label htmlFor="rt">To</label><input id="rt" type="date" name="to" className="input" defaultValue={r.to} /></div>
          <button className="btn btn-sm btn-outline">Show</button>
        </form>
      </div>
      {n.capped && <p className="note small mb12">Showing the newest 20,000 shipments of this period. Pick a shorter period for exact totals.</p>}
      <div className="grid3 mb12" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))" }}>
        <Block title="Direct business" t={n.direct} />
        <Block title="Franchise business" t={n.franchise} franchise />
        <Block title="Combined" t={n.combined} franchise />
      </div>

      {n.incentivePaise > 0 && <p className="note small mb12">Incentives earned by franchises in this period (by delivery date): <b>{money(n.incentivePaise)}</b> — paid from Vishwaship&apos;s margin, shown per franchise below.</p>}
      <div className="card p0 mb12"><div className="card-h"><b>By franchise</b></div>
        {n.per.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No franchises yet.</p> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Franchise</th><th>Customers</th><th>KYC approved</th><th>Shipped</th><th>Shipments</th><th>Customer freight</th><th>Carrier cost</th><th>Franchise margin</th><th>Incentive paid</th><th>Vishwaship margin</th><th>Vishwaship net</th><th>Loss</th></tr></thead>
            <tbody>{n.per.map((f) => (
              <tr key={f.id}>
                <td className="small"><a href={`/admin/franchises/${f.id}/`}>{f.name}</a><div className="tiny muted">{f.code} · {f.status}{f.baseBps == null ? " · commission not set" : ""}</div></td>
                <td className="small">{f.customers}</td><td className="small">{f.kycApproved}</td><td className="small">{f.activeShippers}</td><td className="small">{f.shipments}</td>
                <td className="small">{money(f.revenuePaise)}</td><td className="small">{money(f.carrierCostPaise)}</td>
                <td className={`small ${f.franchiseMarginPaise < 0 ? "red" : ""}`}>{money(f.franchiseMarginPaise)}</td>
                <td className="small">{f.incentivePaise ? money(f.incentivePaise) : "—"}</td>
                <td className={`small ${f.vishwashipMarginPaise < 0 ? "red" : ""}`}>{money(f.vishwashipMarginPaise)}</td>
                <td className={`small b ${f.vishwashipNetPaise < 0 ? "red" : "green"}`}>{money(f.vishwashipNetPaise)}</td>
                <td className={`small ${f.lossShipments ? "red" : ""}`}>{f.lossShipments}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="card p0 mb12"><div className="card-h"><b>Marketing contribution</b> <span className="tiny muted">(leads by date added, signups by join date; spend = ad spend the franchise recorded)</span></div>
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Franchise</th><th>Leads</th><th>Signups</th><th>KYC approved</th><th>First shipment</th><th>Repeat</th><th>Ad spend</th><th>Per shipping customer</th></tr></thead>
          <tbody>{n.per.map((f) => { const m = mkt.get(f.id); return m ? (
            <tr key={f.id}><td className="small"><a href={`/admin/franchises/${f.id}/`}>{f.name}</a></td><td className="small">{m.leads}</td><td className="small">{m.signups}</td><td className="small">{m.kyc}</td><td className="small">{m.firstShipment}</td><td className="small">{m.repeat}</td><td className="small">{m.spendPaise ? money(m.spendPaise) : "—"}</td><td className="small">{costPer(m.spendPaise, m.firstShipment) != null ? money(costPer(m.spendPaise, m.firstShipment)!) : "—"}</td></tr>
          ) : null; })}</tbody>
        </table></div>
      </div>

      <div className="card p0"><div className="card-h"><b>Loss-making shipments</b> <span className="tiny muted">(either side below zero, newest 100)</span></div>
        {n.loss.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>None in this period.</p> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Date</th><th>Customer</th><th>Order / AWB</th><th>Courier</th><th>Freight</th><th>Carrier cost</th><th>Franchise</th><th>Vishwaship</th><th>Why</th></tr></thead>
            <tbody>{n.loss.map((s) => (
              <tr key={s.shipmentId}>
                <td className="small">{day(s.createdAt)}</td>
                <td className="small"><a href={`/admin/customers/${s.orgId}/`}>{s.business}</a>{s.franchiseId ? <div className="tiny muted">franchise</div> : <div className="tiny muted">direct</div>}</td>
                <td className="small mono">{s.orderNumber}{s.awb && <div className="tiny muted">{s.awb}</div>}</td>
                <td className="small">{s.carrierName}</td>
                <td className="small">{money(s.revenuePaise)}</td>
                <td className="small">{money(s.carrierCostPaise)}{!s.provisional && s.carrierCostPaise > s.quotedCostPaise && <div className="tiny red">+{rupeesText(s.carrierCostPaise - s.quotedCostPaise)} over quote</div>}</td>
                <td className={`small ${s.franchiseMarginPaise < 0 ? "red" : ""}`}>{s.franchiseId ? money(s.franchiseMarginPaise) : "—"}</td>
                <td className={`small b ${s.vishwashipMarginPaise < 0 ? "red" : ""}`}>{money(s.vishwashipMarginPaise)}</td>
                <td className="tiny">{s.vishwashipMarginPaise < 0 ? (s.carrierCostPaise > s.quotedCostPaise ? "Courier charged more than quoted (weight / extra charge)" : "Price below cost") : "Customer price below franchise buy rate"}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
