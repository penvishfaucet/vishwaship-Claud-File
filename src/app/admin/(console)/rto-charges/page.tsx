import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formatINR } from "@/lib/money";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { partnerName } from "@/server/admin/awb-lookup";
import { runRtoAuto } from "@/server/rto/auto";
import { RTO_VIEWS, rtoLedger, type RtoView } from "@/server/rto/ledger";
import { ConfirmRto } from "../online-stores/RtoAdmin";

export const dynamic = "force-dynamic";
export const metadata = { title: "RTO Charges — Vishwaship Admin" };

const when = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const day = (d: Date | null) => (d ? d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" }) : "—");

async function checkNow() {
  "use server";
  await requireStaff("finance.adjust");
  let q = "";
  try {
    const r = await runRtoAuto({ shipmozo: true });
    q = r.errors.length ? `err=${encodeURIComponent(r.errors.join(" · ").slice(0, 400))}` : `ok=${encodeURIComponent(`${r.checked} return(s) checked · ${r.debited} wallet(s) changed (${formatINR(r.debitedPaise)})${r.held ? ` · ${r.held} to check` : ""}`)}`;
  } catch (e) { console.error("[rto auto] check now", e); q = "err=Something+went+wrong%2C+please+try+again"; }
  revalidatePath("/admin/rto-charges/");
  redirect(`/admin/rto-charges/?${q}`);
}

type SP = { q?: string; from?: string; to?: string; view?: string; ok?: string; err?: string };
export default async function RtoChargesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const s = await requireStaff("finance.read");
  const view = (sp.view && sp.view in RTO_VIEWS ? sp.view : "all") as RtoView;
  const { rows, totals, counts } = await rtoLedger({ q: sp.q, from: sp.from, to: sp.to, view });
  const canWrite = can(s.role, "finance.adjust"), showCost = can(s.role, "shipments.cost.read");
  const link = (v: string) => `?${new URLSearchParams(Object.entries({ q: sp.q, from: sp.from, to: sp.to, view: v }).filter((x): x is [string, string] => !!x[1]))}`;
  const card = (label: string, value: string, bad = false) => <div className="card" style={{ padding: 14 }}><div className="tiny muted">{label}</div><div className={bad ? "b t-bad" : "b"} style={{ fontSize: 20 }}>{value}</div></div>;
  return (
    <>
      <div className="page-h">
        <div><h1>RTO Charges</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Automatic: when the courier partner takes money for a return, the customer&apos;s wallet is charged. Velocity is checked every 30 minutes, Shipmozo every 3 hours. All amounts include GST.</p></div>
        <div className="row wrap" style={{ gap: 8 }}>
          {can(s.role, "reports.export") && showCost && <a className="btn btn-outline btn-sm" href={`/api/admin/export/rto-charges/${link(view)}`}>Download Excel</a>}
          {canWrite && <form action={checkNow}><button className="btn btn-orange btn-sm">Check couriers now</button></form>}
        </div>
      </div>
      <nav className="tabs mb12" aria-label="Courier charges"><Link className="on" href="/admin/rto-charges/">RTO charges</Link><Link href="/admin/rto-charges/other/">Other charges</Link></nav>
      {sp.ok && <p className="note small mb12" role="status">{sp.ok}</p>}
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10, marginBottom: 12 }}>
        {showCost && card("Couriers took for returns", formatINR(totals.courier))}
        {card("Customers paid for returns", formatINR(totals.customer))}
        {showCost && card("Profit / loss on returned orders", `${totals.profit < 0 ? "−" : ""}${formatINR(Math.abs(totals.profit))}`, totals.profit < 0)}
        {card("Needs your check", String(counts.check), counts.check > 0)}
      </div>
      <nav className="tabs mb12" aria-label="RTO charge status">{(Object.keys(RTO_VIEWS) as RtoView[]).map((v) => <Link key={v} className={view === v ? "on" : ""} href={link(v)}>{RTO_VIEWS[v]}<span className="n">{counts[v]}</span></Link>)}</nav>
      <form className="row wrap mb12" style={{ gap: 8, alignItems: "flex-end" }}>
        <input type="hidden" name="view" value={view} />
        <div className="field"><label htmlFor="rq">AWB, order or customer</label><input id="rq" name="q" className="input" defaultValue={sp.q ?? ""} /></div>
        <div className="field"><label htmlFor="rf">Booked from</label><input id="rf" name="from" type="date" className="input" defaultValue={sp.from ?? ""} /></div>
        <div className="field"><label htmlFor="rt">to</label><input id="rt" name="to" type="date" className="input" defaultValue={sp.to ?? ""} /></div>
        <button className="btn btn-outline">Filter</button>
      </form>
      <div className="card p0" style={{ overflowX: "auto" }}>
        <table className="tbl">
          <thead><tr><th>Customer / order</th><th>AWB</th><th>Return</th>{showCost && <th>Courier took (RTO)</th>}<th>Deducted from customer (RTO)</th>{showCost && <th>Whole order</th>}<th>Status</th></tr></thead>
          <tbody>{rows.length ? rows.map((r) => (
            <tr key={r.shipmentId} style={{ verticalAlign: "top" }}>
              <td className="small">{r.customer}<div><Link className="tiny link" href={`/admin/shipments/${r.shipmentId}/`}>{r.orderNumber}</Link></div></td>
              <td className="small"><span className="mono">{r.awb}</span><div className="tiny muted">{r.courier}{r.provider && r.mode ? ` · ${partnerName(r.provider, r.mode) ?? r.provider}` : ""}</div></td>
              <td className="small">{day(r.rtoInitiatedAt)} → {r.rtoDeliveredAt ? day(r.rtoDeliveredAt) : "on the way"}</td>
              {showCost && <td className="small">{r.courierLines?.length ? <><b>{formatINR(r.courierRtoPaise ?? 0)}</b>{r.courierLines.map((l) => <div key={l.id} className="tiny muted">{when(l.at)} · {l.prePaise < 0 ? "refund " : ""}{formatINR(Math.abs(l.prePaise + l.gstPaise))}</div>)}</> : <span className="muted">Not charged yet</span>}</td>}
              <td className="small">{r.moves.length ? <><b>{formatINR(r.takenPaise)}</b>{r.moves.map((m) => <div key={m.id} className="tiny muted">{when(m.at)} · {m.amount < 0 ? "deducted" : "returned"} {formatINR(Math.abs(m.amount))} · balance {m.balance < 0 ? "−" : ""}{formatINR(Math.abs(m.balance))}</div>)}</>
                : r.covered ? <span className="muted">₹0 — RTO included in plan</span> : r.estimated ? <span className="muted">Nothing yet · expected {formatINR(r.rtoChargePaise)}</span> : formatINR(0)}
                {r.mismatch && <div className="tiny t-bad">Wallet and record differ ({formatINR(r.chargedPaise)} on record). Tell support.</div>}</td>
              {showCost && <td className="small">{r.profitPaise == null ? "—" : <><b className={r.profitPaise < 0 ? "t-bad" : undefined}>{r.profitPaise < 0 ? "Loss " : "Profit "}{formatINR(Math.abs(r.profitPaise))}</b><div className="tiny muted">customer paid {formatINR(r.totalChargedPaise ?? 0)}</div><div className="tiny muted">courier cost {formatINR(r.totalCostPaise ?? 0)}</div></>}</td>}
              <td className="small">{RTO_VIEWS[r.view]}{r.holdReason && <div className="tiny t-bad">{r.holdReason}</div>}
                {r.view === "charged" && <div className="tiny muted">{r.source === "integration" ? "Automatic" : "Set by staff"}</div>}
                <div style={{ marginTop: 4 }}><ConfirmRto shipmentId={r.shipmentId} estimatePaise={r.finalChargePaise ?? r.rtoChargePaise} canWrite={canWrite} /></div></td>
            </tr>
          )) : <tr><td colSpan={7} className="muted small" style={{ padding: 16 }}>No returns here.</td></tr>}</tbody>
        </table>
      </div>
      <p className="tiny muted mt16">Partners without a live feed (all except Velocity and Shipmozo): the RTO charge is read from the passbook you upload in Courier Wallets or the courier bill you import.</p>
    </>
  );
}
