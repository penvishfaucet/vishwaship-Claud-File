import Link from "next/link";
import type { ReactNode } from "react";
import { AdminOpForm, type OpField } from "@/components/admin/AdminOpForm";
import { FinBars, FinChart } from "@/components/admin/FinCharts";
import { FinUpload } from "@/components/admin/FinUpload";
import { formatINR } from "@/lib/money";
import { istYmd, periodLabel } from "@/lib/fin";
import { istFrom, istTo } from "@/lib/gst";
import { EXPENSE_GROUPS, FREQUENCIES, GROUPS, changePct, groupOfCategory, marginPct, nextDue, type Group } from "@/lib/finance-center";
import { statusChip } from "@/lib/status";
import { cashbackRates } from "@/server/finance/cashback";
import { accountsWithoutWallet } from "@/server/finance/partner-wallets";
import { liveStamp } from "@/server/finance/wallet-live";
import { LiveWallets } from "@/components/admin/LiveWallets";
import { balances, codPosition, codRows, courierWallets, customerWalletEntries, customerWallets, unpaidBills } from "@/server/finance/center/balances";
import { COLS } from "@/server/finance/center/columns";
import { byCourier, byCustomer, byPartner, chargedIncl, costIncl, result, type Item, type Line, type Party, type Snapshot } from "@/server/finance/center/engine";
import { ALERTS, alertConfig } from "@/server/finance/center/alerts";
import { gstPosition } from "@/server/finance/center/gst";
import { CHECKS, findings, isOpen, type CheckKey } from "@/server/finance/center/reconcile";
import { schedules } from "@/server/finance/center/recurring";

export const API = "/api/admin/finance-center";
export type TabProps = { s: Snapshot; sp: Record<string, string | undefined>; link: (o?: Record<string, string | undefined>) => string; file: (what: string, kind?: string) => string; write: boolean; exports: boolean };
const BLUE = "#2a5fc1", ORANGE = "#d9622b", GREEN = "#1c8a4b", RED = "#c0392b";
export const when = (d: Date | string) => new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const day = (d: Date | null) => (d ? new Date(d).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "");
const pct = (v: number | null) => (v == null ? "–" : `${v}%`);
const inr = (p: number | null | undefined) => (p == null ? <span className="muted">Not available</span> : formatINR(p));
const Tone = ({ p }: { p: number }) => <b className={p < 0 ? "fc-loss" : p > 0 ? "fc-gain" : undefined}>{formatINR(p)}</b>;
const PAGE = 50;

function Card({ label, value, note, href, tone, now, before, up = "good" }: { label: string; value: number | null; note?: ReactNode; href?: string; tone?: "gain" | "loss" | "wait" | "info"; now?: number; before?: number | null; up?: "good" | "bad" }) {
  const c = now != null ? changePct(now, before) : null, good = c != null && (up === "good" ? c >= 0 : c <= 0);
  const body = <><span className="tiny">{label}</span><b>{value == null ? "Not available" : formatINR(value)}</b>{now != null && <span className="tiny">{c == null ? "No earlier period to compare" : <><span className={good ? "fc-gain" : "fc-loss"}>{c > 0 ? "▲" : c < 0 ? "▼" : ""} {Math.abs(c)}%</span> against {formatINR(before!)} before</>}</span>}{note && <span className="tiny muted">{note}</span>}</>;
  const cls = `card gst-card fc-card${tone ? ` ${tone}` : ""}${value == null ? " na" : ""}`;
  return href ? <Link className={cls} href={href}>{body}</Link> : <div className={cls}>{body}</div>;
}
const Table = ({ head, rows, foot, empty = "Nothing in this period" }: { head: Array<string | [string, "r"]>; rows: ReactNode[][]; foot?: ReactNode[]; empty?: string }) => (
  <div className="tbl-wrap"><table className="tbl fc-tbl"><thead><tr>{head.map((h, i) => <th key={i} className={Array.isArray(h) ? "r" : undefined}>{Array.isArray(h) ? h[0] : h}</th>)}</tr></thead>
    <tbody>{rows.length ? rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={Array.isArray(head[j]) ? "r" : undefined}>{c}</td>)}</tr>) : <tr><td colSpan={head.length} className="muted">{empty}</td></tr>}</tbody>
    {foot && rows.length > 0 && <tfoot><tr>{foot.map((c, j) => <td key={j} className={Array.isArray(head[j]) ? "r" : undefined}><b>{c}</b></td>)}</tr></tfoot>}</table></div>
);
const Pager = ({ n, page, href }: { n: number; page: number; href: (p: number) => string }) => { const last = Math.max(1, Math.ceil(n / PAGE)); return n <= PAGE ? null : <div className="row" style={{ gap: 12, padding: 12, alignItems: "center" }}>{page > 1 && <Link className="link small" href={href(page - 1)}>Previous</Link>}<span className="small muted">Page {page} of {last} ({n} rows)</span>{page < last && <Link className="link small" href={href(page + 1)}>Next</Link>}</div>; };
const pageOf = (v: string | undefined, n: number) => Math.min(Math.max(1, Math.trunc(Number(v)) || 1), Math.max(1, Math.ceil(n / PAGE)));
const Awb = ({ id, awb }: { id: string | null; awb: string }) => (id && awb ? <Link className="link" href={`/admin/shipments/${id}/`}>{awb}</Link> : <>{awb}</>);

export async function Overview({ s, link }: TabProps) {
  const b = await balances(s.period.to, s.period.from), n = s.now, o = s.before, cust = byCustomer(s.lines), cour = byCourier(s.lines);
  const months = s.months.map((m) => ({ label: periodLabel(m.period).slice(0, 3), full: periodLabel(m.period), href: link({ tab: "pnl", preset: "custom", from: `${m.period}-01`, to: new Date(Date.UTC(+m.period.slice(0, 4), +m.period.slice(5), 0)).toISOString().slice(0, 10) }), s: m.s }));
  const won = s.lines.filter((l) => result(l) === "Profitable").length, lost = n.losses;
  return (
    <>
      <div className="gst-cards mb12">
        <Card label="Net revenue (excl. GST)" value={n.netRevenue} now={n.netRevenue} before={o?.netRevenue} href={link({ tab: "pnl" })} />
        <Card label="Courier cost" value={n.directTotal} now={n.directTotal} before={o?.directTotal} up="bad" href={link({ tab: "couriers" })} />
        <Card label="Gross profit" value={n.gross} now={n.gross} before={o?.gross} tone={n.gross < 0 ? "loss" : "gain"} note={`Margin ${pct(n.grossPct)}`} href={link({ tab: "shipments" })} />
        <Card label="Operating expenses" value={n.opexTotal} now={n.opexTotal} before={o?.opexTotal} up="bad" href={link({ tab: "expenses" })} />
        <Card label={n.net < 0 ? "Net loss" : "Net profit"} value={n.net} now={n.net} before={o?.net} tone={n.net < 0 ? "loss" : "gain"} note={`Before income tax · margin ${pct(n.netPct)}`} href={link({ tab: "pnl" })} />
        <Card label="GST payable (estimate)" value={n.gst.payable} tone="info" note="Kept apart, never profit" href={link({ tab: "gst" })} />
      </div>
      <div className="card fc-split mb12"><div><span className="tiny muted">Final gross profit</span><Tone p={n.finalGross} /></div><div><span className="tiny muted">Provisional gross profit</span><b className="fc-wait">{formatINR(n.provisionalGross)}</b></div>
        <p className="small muted">{n.provisionalShipments} shipment(s) are still moving, or their courier cost is not confirmed. <Link className="link" href={link({ tab: "shipments", final: "no" })}>See them</Link> · {s.completeness.reconciled} of {s.completeness.shipments} reconciled{s.completeness.missing + s.completeness.mismatch > 0 && <>, <Link className="link" href={link({ tab: "reconciliation" })}>{s.completeness.missing + s.completeness.mismatch} to check</Link></>}</p></div>
      <h2 className="fc-h">Balances: this money is not profit</h2>
      <p className="mb12"><LiveWallets endpoint={API} stamp={await liveStamp()} /></p>
      <div className="gst-cards mb12">
        <Card label="Courier wallet balances" value={b.couriers.total} tone="info" note={fundNote(b.couriers.wallets)} href={link({ tab: "courier-wallets" })} />
        <Card label="Amount on hold" value={b.couriers.hold} tone="wait" note={b.couriers.hold == null ? "Type it in Courier Wallets" : "Held by couriers"} href={link({ tab: "courier-wallets" })} />
        <Card label="COD to receive" value={b.cod.receivable} tone="wait" note="From couriers, as of now" href={link({ tab: "cod" })} />
        <Card label="COD to pay" value={b.cod.payable} tone="wait" note="To customers, as of now" href={link({ tab: "cod" })} />
        <Card label="Pending refunds" value={b.couriers.refunds + n.refundDue} tone="wait" note={`Couriers owe us ${formatINR(b.couriers.refunds)}, we owe customers ${formatINR(n.refundDue)}`} href={link({ tab: "reconciliation", check: "refund_courier" })} />
        <Card label="Customer wallet liability" value={b.customers.liability} tone="info" note="Customers' money kept with us" href={link({ tab: "customer-wallets" })} />
        <Card label="Security deposits" value={b.couriers.deposits} tone="info" note="Kept with couriers" href={link({ tab: "courier-wallets" })} />
        <Card label="Customers owe us" value={b.customers.owed} tone="wait" note="Wallets below zero" href={link({ tab: "customer-wallets" })} />
        <Card label="We owe couriers" value={b.courierOwed} tone="wait" note="Unpaid bills and postpaid accounts" href={link({ tab: "courier-wallets" })} />
      </div>
      <div className="fin-charts">
        <FinChart title="Revenue and expenses" note="Month by month, before GST" series={[{ key: "r", label: "Net revenue", color: BLUE }, { key: "e", label: "Courier cost + expenses", color: ORANGE }]} data={months.map((m) => ({ ...m, values: [m.s.netRevenue, m.s.directTotal + m.s.opexTotal] }))} />
        <FinChart title="Gross profit and net profit" note="Month by month" series={[{ key: "g", label: "Gross profit", color: BLUE }, { key: "n", label: "Net profit", color: GREEN }]} data={months.map((m) => ({ ...m, values: [m.s.gross, m.s.net] }))} />
        <FinChart title="Revenue and courier cost" note="Month by month" series={[{ key: "r", label: "Net revenue", color: BLUE }, { key: "c", label: "Courier cost", color: ORANGE }]} data={months.map((m) => ({ ...m, values: [m.s.netRevenue, m.s.directTotal] }))} />
        <FinChart title="RTO cost" note="Month by month, what couriers charged for returns" series={[{ key: "r", label: "RTO cost", color: RED }]} data={months.map((m) => ({ ...m, values: [m.s.direct.find((d) => d.key === "co_rto")!.paise] }))} />
        <FinBars title="Expenses by category" color={ORANGE} data={n.opex.slice(0, 10).map((i) => ({ label: i.label, value: i.paise, href: link({ tab: "expenses" }) }))} />
        <FinBars title="Gross profit by customer" note="Highest 10" color={GREEN} data={cust.filter((c) => c.gross > 0).slice(0, 10).map((c) => ({ label: c.name, value: c.gross, href: link({ tab: "customers", org: c.id }) }))} />
        <FinBars title="Gross profit by courier" note="Highest 10" color={GREEN} data={cour.filter((c) => c.gross > 0).slice(0, 10).map((c) => ({ label: c.name, value: c.gross, href: link({ tab: "shipments", courier: c.name }) }))} />
        <FinBars title="Courier wallet balances" note="The partner's own figure" color={BLUE} data={b.couriers.wallets.filter((w) => !w.postpaid && w.fund.paise != null).map((w) => ({ label: w.wallet.label, value: w.fund.paise!, href: `/admin/partner-wallets/${w.wallet.id}/` }))} />
      </div>
      <div className="card fc-split mt12"><div><span className="tiny muted">Profitable shipments</span><Link href={link({ tab: "shipments", result: "Profitable" })}><b className="fc-gain">{won}</b></Link></div><div><span className="tiny muted">Loss-making shipments</span><Link href={link({ tab: "shipments", result: "Loss Making" })}><b className="fc-loss">{lost}</b></Link></div>
        <div className="fc-ratio" aria-hidden><i style={{ flex: won || 0.001, background: GREEN }} /><i style={{ flex: lost || 0.001, background: RED }} /></div></div>
    </>
  );
}

export async function Pnl({ s, link, file, exports }: TabProps) {
  const n = s.now, o = s.before;
  const block = (title: string, l: Item[], old: Item[] | undefined, total: string, sum: number, was: number | undefined) => <><tr className="fc-sec"><td colSpan={4}>{title}</td></tr>{l.filter((i) => i.paise || old?.find((x) => x.key === i.key)?.paise).map((i) => { const b = old?.find((x) => x.key === i.key)?.paise; return <tr key={i.key}><td>{i.label}{i.note && <span className="tiny muted" style={{ display: "block" }}>{i.note}</span>}</td><td className="r">{formatINR(i.paise)}</td><td className="r muted">{b == null ? "–" : formatINR(b)}</td><td className="r">{pct(changePct(i.paise, b))}</td></tr>; })}<tr className="fc-sum"><td>{total}</td><td className="r">{formatINR(sum)}</td><td className="r">{was == null ? "–" : formatINR(was)}</td><td className="r">{pct(changePct(sum, was))}</td></tr></>;
  const big = (t: string, v: number, was: number | undefined, m: number | null) => <tr className="fc-big"><td>{t}<span className="tiny muted"> margin {pct(m)}</span></td><td className="r"><Tone p={v} /></td><td className="r">{was == null ? "–" : <Tone p={was} />}</td><td className="r">{pct(changePct(v, was))}</td></tr>;
  return (
    <div className="card">
      <div className="card-h"><h2>Profit &amp; Loss Statement</h2>{exports && <a className="link small" href={file("csv", "pnl")}>CSV</a>}</div>
      <div className="tbl-wrap"><table className="tbl fc-tbl"><thead><tr><th>Before GST</th><th className="r">{s.period.label}</th><th className="r">{s.beforePeriod ? `${s.beforePeriod.from} to ${s.beforePeriod.to}` : "Before"}</th><th className="r">Change</th></tr></thead><tbody>
        {block("A. Business revenue", n.revenue, o?.revenue, "Total net revenue", n.netRevenue, o?.netRevenue)}
        {block("B. Direct costs", n.direct, o?.direct, "Total direct costs", n.directTotal, o?.directTotal)}
        {big("C. Gross profit", n.gross, o?.gross, n.grossPct)}
        {block("D. Operating expenses", n.opex, o?.opex, "Total operating expenses", n.opexTotal, o?.opexTotal)}
        {big("E. Net profit / loss before income tax", n.net, o?.net, n.netPct)}
        <tr><td>Income tax provision</td><td className="r muted">Not set up</td><td /><td /></tr>
      </tbody></table></div>
      <div className="fc-pad small"><p>Final gross profit <b>{formatINR(n.finalGross)}</b>, provisional <b className="fc-wait">{formatINR(n.provisionalGross)}</b> ({n.provisionalShipments} shipments).</p>
        <p className="muted">COD, wallet recharges, wallet balances and GST collected are not income. Charged to customers with GST: {formatINR(n.chargedIncl)}. Courier cost with GST: {formatINR(n.courierIncl)}.</p>
        <p><Link className="link" href={link({ tab: "shipments" })}>Shipments behind these figures</Link> · <Link className="link" href="/admin/pnl/#rates">Provider rates and gateway %</Link></p></div>
    </div>
  );
}

const ORDER: Record<string, [string, (a: Line, b: Line) => number]> = { new: ["Newest first", () => 0], profit: ["Highest profit", (a, b) => b.profit - a.profit], loss: ["Biggest loss", (a, b) => a.profit - b.profit], charge: ["Highest charge", (a, b) => chargedIncl(b) - chargedIncl(a)] };
/** The full shipment table: AWB and customer stay in place while the rest scrolls. */
function LinesTable({ s, sp, link, org }: Pick<TabProps, "s" | "sp" | "link"> & { org?: string }) {
  const q = sp.q?.trim().toLowerCase().slice(0, 60) ?? "", tab = org ? "customers" : "shipments", pick = (k: string) => sp[k] || "";
  const hit = s.lines.filter((l) => (!org || l.orgId === org) && (!pick("group") || l.group === pick("group")) && (!pick("result") || result(l) === pick("result")) && (!pick("recon") || l.recon === pick("recon")) && (!pick("final") || l.final === (pick("final") === "yes")) && (!pick("courier") || l.courier === pick("courier")) && (!pick("mode") || l.mode === pick("mode")) && (!pick("pay") || l.payMode === pick("pay"))
    && (!q || [l.awb, l.orderNumber, l.customer, l.merchantId, l.consignee, l.courier, l.partner, ...l.pieces].some((v) => v?.toLowerCase().includes(q)))).sort((ORDER[pick("sort")] ?? ORDER.new)[1]);
  const page = pageOf(sp.page, hit.length), rows = hit.slice((page - 1) * PAGE, page * PAGE), keep = { tab, org, q: sp.q, group: sp.group, result: sp.result, recon: sp.recon, final: sp.final, courier: sp.courier, mode: sp.mode, pay: sp.pay, sort: sp.sort };
  const sel = (name: string, label: string, opts: Array<[string, string]>) => <label className="field" style={{ margin: 0 }}><span className="tiny muted">{label}</span><select className="select" name={name} defaultValue={pick(name)}><option value="">All</option>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>;
  const same = (l: string[]) => l.map((x): [string, string] => [x, x]);
  return (
    <div className="card">
      <form method="get" className="row wrap fc-pad" style={{ gap: 8, alignItems: "flex-end" }}>
        {Object.entries({ tab, org, preset: (s.period as { preset?: string }).preset, from: s.period.from, to: s.period.to, basis: s.basis }).map(([k, v]) => v ? <input key={k} type="hidden" name={k} value={v} /> : null)}
        <label className="field grow" style={{ margin: 0, minWidth: 200 }}><span className="tiny muted">Search</span><input className="input" name="q" defaultValue={sp.q} placeholder="AWB, order ID, customer or courier" /></label>
        {sel("group", "Status", Object.entries(GROUPS).map(([k, g]) => [k, g.label]))}{sel("result", "Result", same(["Profitable", "Break Even", "Loss Making"]))}{sel("recon", "Reconciliation", same(["Reconciled", "Pending", "Mismatch Detected", "Missing Data", "Disputed", "Resolved"]))}{sel("final", "Figures", [["yes", "Final"], ["no", "Provisional"]])}
        {sel("courier", "Courier", same([...new Set(s.lines.map((l) => l.courier))].sort()))}{sel("mode", "Service", same(["B2B", "B2C"]))}{sel("pay", "Payment", same(["COD", "Prepaid", "FOD"]))}
        <label className="field" style={{ margin: 0 }}><span className="tiny muted">Order</span><select className="select" name="sort" defaultValue={pick("sort") || "new"}>{Object.entries(ORDER).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}</select></label>
        <button className="btn btn-sm btn-navy">Apply</button>
      </form>
      <p className="small fc-pad" style={{ paddingTop: 0 }}><b>{hit.length}</b> shipment(s) · charged {formatINR(hit.reduce((t, l) => t + chargedIncl(l), 0))} · courier cost {formatINR(hit.reduce((t, l) => t + costIncl(l), 0))} (both with GST) · gross profit <Tone p={hit.reduce((t, l) => t + l.profit, 0)} /></p>
      <div className="tbl-wrap fc-wide"><table className="tbl fc-tbl"><thead><tr>{COLS.map((c, i) => <th key={i} className={["text", "date"].includes(c.kind) ? undefined : "r"}>{c.head}</th>)}</tr></thead><tbody>
        {rows.length ? rows.map((l) => <tr key={l.id}>{COLS.map((c, i) => {
          const v = c.get(l);
          if (i === 0) return <td key={i}><Awb id={l.id} awb={String(v)} />{l.boxes > 1 && l.pieces.length > 0 && <details className="tiny"><summary>{l.boxes} boxes</summary>{l.pieces.map((p, k) => <div key={k}>{p}</div>)}<span className="muted">One price for all boxes</span></details>}</td>;
          if (i === 1) return <td key={i}><Link className="link" href={link({ tab: "customers", org: l.orgId })}>{l.customer}</Link></td>;
          if (c.head === "Shipment Status") return <td key={i}><span className={`chip ${statusChip(l.status)}`}>{l.statusText}</span></td>;
          if (c.head === "Reconciliation Status") return <td key={i}><span className={`fc-tag ${l.recon === "Reconciled" || l.recon === "Resolved" ? "ok" : l.recon === "Pending" ? "wait" : "bad"}`}>{l.recon}</span></td>;
          if (c.head === "Finalization Status") return <td key={i}><span className={`fc-tag ${l.final ? "ok" : "wait"}`}>{String(v)}</span></td>;
          if (c.head === "Gross Profit / Loss") return <td key={i} className="r"><Tone p={l.profit} /></td>;
          if (c.head === "Remarks") return <td key={i} className="fc-remark">{String(v)}</td>;
          return <td key={i} className={["text", "date"].includes(c.kind) ? undefined : "r"}>{v == null ? "" : v instanceof Date ? day(v) : c.kind === "money" ? formatINR(v as number) : c.kind === "kg" ? ((v as number) / 1000).toFixed(2) : c.kind === "pct" ? `${v}%` : v}</td>;
        })}</tr>) : <tr><td colSpan={COLS.length} className="muted">No shipment matches</td></tr>}
      </tbody></table></div>
      <Pager n={hit.length} page={page} href={(p) => link({ ...keep, page: String(p) })} />
    </div>
  );
}
export async function Shipments(p: TabProps) { return <>{p.exports && <p className="small mb12"><a className="link" href={p.file("csv", "orders")}>Download all shipments of this period (CSV)</a></p>}<LinesTable {...p} /></>; }

const SORTS: Record<string, [string, (a: Party, b: Party) => number]> = { gross: ["Highest gross profit", (a, b) => b.gross - a.gross], low: ["Lowest gross profit", (a, b) => a.gross - b.gross], revenue: ["Highest revenue", (a, b) => b.revenue - a.revenue], loss: ["Most loss-making shipments", (a, b) => b.losses - a.losses], rto: ["Highest RTO %", (a, b) => (b.rtoPct ?? -1) - (a.rtoPct ?? -1)], ships: ["Most shipments", (a, b) => b.shipments - a.shipments], margin: ["Lowest margin", (a, b) => (a.marginPct ?? 1e9) - (b.marginPct ?? 1e9)] };
const Sorts = ({ sp, link }: Pick<TabProps, "sp" | "link">) => <div className="gst-presets mb12 fc-tabs" role="group" aria-label="Order">{Object.entries(SORTS).map(([k, [t]]) => <Link key={k} href={link({ sort: k, org: undefined })} className={`chip${k === (sp.sort ?? "gross") ? " on" : ""}`}>{t}</Link>)}</div>;
const PHEAD: Array<string | [string, "r"]> = ["Name", ["Shipments", "r"], ["Delivered", "r"], ["RTO", "r"], ["Cancelled", "r"], ["RTO %", "r"], ["Charged with GST", "r"], ["Net revenue", "r"], ["Courier cost", "r"], ["RTO cost", "r"], ["Weight cost", "r"], ["Refunds", "r"], ["Gross profit", "r"], ["Margin", "r"], ["Per shipment", "r"], ["Loss-making", "r"]];
const prow = (p: Party, name: ReactNode): ReactNode[] => [name, p.shipments, p.delivered, p.rto, p.cancelled, pct(p.rtoPct), formatINR(p.chargedIncl), formatINR(p.revenue), formatINR(p.cost), formatINR(p.rtoCost), formatINR(p.weightCost), formatINR(p.refunds), <Tone key="g" p={p.gross} />, <span key="m" className={p.marginPct != null && p.marginPct < 0 ? "fc-loss" : undefined}>{pct(p.marginPct)}</span>, inr(p.perShipment), p.losses];
const sumOf = (l: Party[], k: "shipments" | "delivered" | "rto" | "cancelled" | "chargedIncl" | "revenue" | "cost" | "rtoCost" | "weightCost" | "refunds" | "gross" | "losses") => l.reduce((t, p) => t + p[k], 0);
const pfoot = (l: Party[]): ReactNode[] => ["Total", sumOf(l, "shipments"), sumOf(l, "delivered"), sumOf(l, "rto"), sumOf(l, "cancelled"), "", ...(["chargedIncl", "revenue", "cost", "rtoCost", "weightCost", "refunds"] as const).map((k) => formatINR(sumOf(l, k))), <Tone key="g" p={sumOf(l, "gross")} />, "", "", sumOf(l, "losses")];

export async function Customers(p: TabProps) {
  const { s, sp, link, file, exports } = p;
  if (sp.org) {
    const c = byCustomer(s.lines.filter((l) => l.orgId === sp.org))[0], [w, entries] = await Promise.all([customerWallets(s.period.to), customerWalletEntries(istFrom(s.period.from), istTo(s.period.to), sp.org, 300)]), mine = w.rows.find((r) => r.orgId === sp.org);
    return (
      <>
        <p className="small mb12"><Link className="link" href={link({ org: undefined })}>All customers</Link> · <Link className="link" href={`/admin/customers/${sp.org}/`}>Customer page</Link></p>
        <h2 className="fc-h">{c?.name ?? mine?.name ?? "Customer"} <span className="muted small">{c?.sub ?? mine?.merchantId}</span></h2>
        <div className="gst-cards mb12"><Card label="Net revenue" value={c?.revenue ?? 0} /><Card label="Courier cost" value={c?.cost ?? 0} /><Card label="Gross profit" value={c?.gross ?? 0} tone={(c?.gross ?? 0) < 0 ? "loss" : "gain"} note={`Margin ${pct(c?.marginPct ?? null)}. Company expenses are not shared out.`} />
          <Card label={`Wallet on ${s.period.to}`} value={mine?.posted ?? null} tone="info" /><Card label="Refunds and credits" value={c?.refunds ?? 0} /><Card label="RTO cost" value={c?.rtoCost ?? 0} note={`RTO ${pct(c?.rtoPct ?? null)}, delivered ${pct(c?.deliveryPct ?? null)}`} /></div>
        <LinesTable s={s} sp={sp} link={link} org={sp.org} />
        <div className="card mt12"><div className="card-h"><h2>Wallet transactions</h2></div><Table head={["Date", "Type", "AWB", "Details", ["Amount", "r"], ["Balance after", "r"]]} rows={entries.map((e) => [when(e.at), e.kind.replace(/_/g, " "), e.awb ?? "", e.memo, <Tone key="a" p={e.paise} />, formatINR(e.balance)])} /></div>
      </>
    );
  }
  const all = byCustomer(s.lines).sort((SORTS[sp.sort ?? ""] ?? SORTS.gross)[1]), page = pageOf(sp.page, all.length);
  return <><Sorts sp={sp} link={link} /><div className="card"><div className="card-h"><h2>Customers</h2>{exports && <a className="link small" href={file("csv", "customers")}>CSV</a>}</div>
    <Table head={PHEAD} rows={all.slice((page - 1) * PAGE, page * PAGE).map((c) => prow(c, <Link className="link" href={link({ org: c.id })}>{c.name}</Link>))} foot={pfoot(all)} /><Pager n={all.length} page={page} href={(x) => link({ sort: sp.sort, page: String(x) })} />
    <p className="tiny muted fc-pad">Gross profit from shipments. Company expenses are not shared out to customers. Delivered and RTO % are of finished shipments.</p></div></>;
}
export async function Couriers({ s, sp, link, file, exports }: TabProps) {
  const cmp = (SORTS[sp.sort ?? ""] ?? SORTS.gross)[1], part = byPartner(s.lines).sort(cmp), cour = byCourier(s.lines).sort(cmp);
  // the cashback share of what each account's parcels cost: only to compare partners, the profit above is not changed by it
  const rates = await cashbackRates(), back = part.filter((p) => rates.has(p.id)).map((p) => { const r = rates.get(p.id)!, used = Math.round(s.lines.filter((l) => l.partnerId === p.id).reduce((t, l) => t + costIncl(l), 0) * r.rate); return { p, r, used }; });
  return <><Sorts sp={sp} link={link} />
    <div className="card mb12"><div className="card-h"><h2>By courier company</h2>{exports && <a className="link small" href={file("csv", "couriers")}>CSV</a>}</div><Table head={PHEAD} rows={cour.map((c) => prow(c, <Link className="link" href={link({ tab: "shipments", courier: c.name })}>{c.name}</Link>))} foot={pfoot(cour)} /></div>
    <div className="card"><div className="card-h"><h2>By booking account</h2>{exports && <a className="link small" href={file("csv", "partners")}>CSV</a>}</div><Table head={PHEAD} rows={part.map((c) => prow(c, c.name))} foot={pfoot(part)} /><p className="tiny muted fc-pad">The same shipments seen by the account they were booked through. Do not add the two tables together.</p></div>
    {back.length > 0 && <div className="card mt12"><div className="card-h"><h2>With recharge cashback</h2></div><Table head={["Name", ["Cashback on recharges", "r"], ["Gross profit", "r"], ["Cashback used on these parcels", "r"], ["Profit with cashback", "r"], ["Margin", "r"], ["Margin with cashback", "r"]]}
      rows={back.map(({ p, r, used }) => [p.name, pct(marginPct(r.cashback, r.recharged)), formatINR(p.gross), formatINR(used), <Tone key="t" p={p.gross + used} />, pct(p.marginPct), pct(marginPct(p.gross + used, p.revenue))])} />
      <p className="tiny muted fc-pad">To compare partners: the cashback that belongs to the money these parcels used. Profit &amp; Loss counts the whole cashback on the day it came into the wallet, so the two differ until that money is spent.</p></div>}</>;
}

const CATS: Array<[string, string]> = Object.values(EXPENSE_GROUPS).flat().map((c) => [c, c]);
const METHODS: Array<[string, string]> = ["UPI", "Bank transfer", "Card", "Cash", "Cheque", "Auto debit"].map((m) => [m, m]);
export async function Expenses({ s, sp, link, file, write, exports }: TabProps) {
  const sch = await schedules(), today = istYmd(new Date()), rows = s.expenses, page = pageOf(sp.page, rows.length), unpaid = rows.filter((e) => e.paymentStatus === "unpaid").reduce((t, e) => t + e.amountPaise + e.gstPaise, 0);
  const used = [...new Set([...rows.map((e) => e.category), ...sch.map((x) => x.category)])].filter((c) => !CATS.some(([k]) => k === c) && !/^(Meta ads|WhatsApp messages)/.test(c)).map((c): [string, string] => [c, c]);
  const groups = new Map<string, number>(); for (const i of s.now.opex) { const g = i.key === "gateway" ? "Payment gateway" : i.key === "commission" ? "Sales commission" : groupOfCategory(i.label); groups.set(g, (groups.get(g) ?? 0) + i.paise); }
  const base: OpField[] = [{ name: "category", label: "Category", type: "select", options: [["", "Choose"], ...CATS, ...used] }, { name: "other", label: "Or a new category", placeholder: "Your own name" }, { name: "title", label: "Expense name" }, { name: "vendor", label: "Vendor" }];
  const money: OpField[] = [{ name: "amount", label: "Amount paid, with GST (₹)", type: "number", step: "0.01", required: true }, { name: "gst", label: "GST inside it (₹)", type: "number", step: "0.01", value: 0 }];
  const claim: OpField = { name: "gstCredit", label: "Bill is in our GSTIN: this GST can be claimed", type: "checkbox" };
  return (
    <>
      <div className="fin-charts mb12"><FinBars title={`Operating expenses: ${formatINR(s.now.opexTotal)}`} note={unpaid ? `${formatINR(unpaid)} is not paid yet` : "Everything entered is paid"} color={ORANGE} data={[...groups].filter(([, v]) => v).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }))} />
        <div className="card fc-pad small"><b>Counted by themselves</b><p>Meta ads and the WhatsApp bill come from Meta. Payment gateway charges, sales commission and courier costs are worked out from the records. Do not type these again.</p>{write && <p><b>Bring a file.</b> <a className="link" href={file("template")}>Download the empty sheet</a>, fill it and upload it. The same file twice adds nothing.</p>}
          {write && <FinUpload op="expense_import" fields={[]} accept=".csv,.xlsx" submit="Import" fileLabel="Excel or CSV" endpoint={API} />}</div></div>
      {write && <details className="card mb12 fc-form"><summary>Add an expense</summary><div className="fc-pad"><FinUpload op="expense_add" endpoint={API} accept=".pdf,.png,.jpg,.jpeg" fileRequired={false} fileLabel="Bill (optional)" submit="Add expense"
        fields={[...base, { name: "date", label: "Date", type: "date", value: today, required: true }, ...money, claim, { name: "billingPeriod", label: "Billing period", placeholder: "e.g. December 2026" }, { name: "paymentMethod", label: "Paid by", type: "select", options: METHODS }, { name: "paymentStatus", label: "Payment", type: "select", options: [["paid", "Paid"], ["unpaid", "Not paid yet"]] }, { name: "invoiceNumber", label: "Invoice number" }, { name: "note", label: "Remarks" }]} /></div></details>}
      {write && <details className="card mb12 fc-form"><summary>Add a recurring expense (rent, salary, hosting …)</summary><div className="fc-pad"><AdminOpForm op="schedule_add" endpoint={API} submit="Save recurring expense" resetOnSuccess
        fields={[...base, ...money, claim, { name: "frequency", label: "Comes", type: "select", value: "monthly", options: Object.entries(FREQUENCIES) }, { name: "spread", label: "Share a 3-month or yearly bill over its months", type: "checkbox" }, { name: "startsOn", label: "First date", type: "date", value: today, required: true }, { name: "endsOn", label: "Last date (optional)", type: "date" }, { name: "paymentMethod", label: "Paid by", type: "select", options: METHODS }, { name: "note", label: "Remarks" }]} /></div></details>}
      {sch.length > 0 && <div className="card mb12"><div className="card-h"><h2>Recurring expenses</h2></div><Table head={["Name", "Category", "Comes", ["Before GST", "r"], ["GST", "r"], "Next", ""]} rows={sch.map((x) => [x.title, x.category, `${FREQUENCIES[x.frequency as keyof typeof FREQUENCIES] ?? x.frequency}${x.spread ? ", shared by month" : ""}`, formatINR(x.amountPaise), formatINR(x.gstPaise), x.active ? nextDue(x, today) ?? "Ended" : "Stopped", write && x.active ? <AdminOpForm key={x.id} op="schedule_stop" endpoint={API} fields={[{ name: "id", label: "", type: "hidden", value: x.id }]} submit="Stop" confirmText={`Stop "${x.title}" from today? Entries already made stay.`} /> : ""])} /></div>}
      <div className="card"><div className="card-h"><h2>Entries</h2>{exports && <a className="link small" href={file("csv", "expenses")}>CSV</a>}</div>
        <Table head={["Date", "Category", "Details", ["Before GST", "r"], ["GST", "r"], ["In profit", "r"], "Payment", ""]} rows={rows.slice((page - 1) * PAGE, page * PAGE).map((e) => [day(e.spentOn), e.category, <>{[e.title, e.vendor, e.billingPeriod, e.invoiceNumber && `Bill ${e.invoiceNumber}`, e.note].filter(Boolean).join(" · ")}{e.fileKey && <> <a className="link" href={`${API}/?what=file&id=${e.id}`} target="_blank" rel="noreferrer">Bill</a></>}</>, formatINR(e.amountPaise), <>{formatINR(e.gstPaise)}{e.gstPaise > 0 && <span className="tiny muted" style={{ display: "block" }}>{s.expenseGstCredit(e) ? "claimable" : "in cost"}</span>}</>, formatINR(e.amountPaise + (s.expenseGstCredit(e) ? 0 : e.gstPaise)),
          e.paymentStatus === "unpaid" ? <><span className="fc-tag wait">Not paid</span>{write && <AdminOpForm op="expense_paid" endpoint={API} fields={[{ name: "id", label: "", type: "hidden", value: e.id }]} submit="Mark paid" />}</> : e.paymentMethod ?? "Paid",
          write && ["manual", "import"].includes(e.source) && !e.scheduleId ? <AdminOpForm key={e.id} op="expense_delete" endpoint={API} fields={[{ name: "id", label: "", type: "hidden", value: e.id }]} submit="Remove" confirmText="Remove this expense?" /> : <span className="tiny muted">{e.source === "recurring" ? "Recurring" : "Automatic"}</span>])} />
        <Pager n={rows.length} page={page} href={(x) => link({ page: String(x) })} /></div>
    </>
  );
}

type CW = Awaited<ReturnType<typeof courierWallets>>["wallets"];
const fundNote = (ws: CW) => { const p = ws.filter((w) => !w.postpaid), live = p.filter((w) => w.fund.basis === "live").length; return `${p.length} wallet(s), ${live} read live from the partner`; };
const TAG = { live: "ok", since: "wait", calculated: "bad" } as const;
export async function CourierWallets({ s, write }: TabProps) {
  const [c, bills, without, stamp] = await Promise.all([courierWallets(s.period.to, s.period.from), unpaidBills(), accountsWithoutWallet(), liveStamp()]);
  return (
    <>
      <div className="gst-cards mb12"><Card label={`Money with couriers on ${s.period.to}`} value={c.total} tone="info" note={fundNote(c.wallets)} /><Card label="On hold" value={c.hold} tone="wait" /><Card label="Free to use" value={c.available} tone="info" note={c.hold == null ? "Amount on hold is not known" : undefined} />
        <Card label="Security deposits" value={c.deposits} tone="info" /><Card label="Refund pending" value={c.refunds} tone="wait" /><Card label="We owe couriers" value={Math.max(bills, c.owed)} tone="wait" note="Unpaid bills and postpaid accounts" /></div>
      <p className="mb12"><LiveWallets endpoint={API} stamp={stamp} /></p>
      <p className="note mb12 small">A recharge moves our own money and is not an expense. The cost is counted when a shipment is booked.</p>
      {c.wallets.map((w) => <div key={w.wallet.id} className="card mb12"><div className="card-h"><h2>{w.wallet.label} <span className={`fc-tag ${/^(Failed|Old)/.test(w.sync) ? "bad" : TAG[w.fund.basis]}`}>{w.sync}</span></h2><Link className="link small" href={`/admin/partner-wallets/${w.wallet.id}/`}>Passbook and problems</Link></div>
        <dl className="fc-facts fc-pad"><div><dt>{w.postpaid ? "We owe" : "Money in the wallet"}</dt><dd>{w.fund.paise == null ? <span className="muted">Not available</span> : <Tone p={w.postpaid ? -Math.min(0, w.fund.paise) : w.fund.paise} />}</dd></div>
          <div><dt>Shown by partner</dt><dd>{w.shown ? <>{formatINR(w.shown.paise)}<span className="tiny muted"> {when(w.shown.at)}</span></> : <span className="muted">Not available</span>}</dd></div><div><dt>On hold</dt><dd>{inr(w.hold)}</dd></div><div><dt>Security deposit</dt><dd>{inr(w.deposit)}</dd></div><div><dt>Credit limit</dt><dd>{inr(w.creditLimit)}</dd></div><div><dt>Refund pending</dt><dd>{formatINR(w.refundPending)}</dd></div>
          <div><dt>Recharged</dt><dd>{formatINR(w.recharged)}</dd></div><div><dt>Deducted</dt><dd>{formatINR(w.deducted)}</dd></div><div><dt>Returned to wallet</dt><dd>{formatINR(w.returned)}</dd></div><div><dt>Last updated</dt><dd>{w.syncedAt ? when(w.syncedAt) : <span className="muted">Not synced</span>}</dd></div></dl>
        {w.fund.basis !== "live" && w.shown && <p className="small muted fc-pad">The partner showed {formatINR(w.shown.paise)} on {when(w.shown.at)}; our bookings and refunds since then are counted in. A recharge made after that is missing until you type the balance again.</p>}
        {w.fund.basis === "calculated" && <p className="small muted fc-pad">Worked out from our own records only. Type the balance the partner panel shows to make it right.</p>}
        {w.gap > 1_000 && <p className="small muted fc-pad">Our passbook is {formatINR(w.gap)} lower than the partner: a recharge is not entered in it. The money shown here is right.</p>}
        {w.gap < -1_000 && <p className="small fc-pad fc-wait">The partner has {formatINR(-w.gap)} less than our records. <Link className="link" href={`/admin/partner-wallets/${w.wallet.id}/`}>Check the passbook</Link></p>}
        {write && w.fund.basis !== "live" && <details className="fc-form"><summary>Type the balance the partner shows now</summary><div className="fc-pad"><AdminOpForm op="wallet_balance" endpoint={API} submit="Save balance" fields={[{ name: "id", label: "", type: "hidden", value: w.wallet.id }, { name: "balance", label: w.postpaid ? "Balance now (₹, minus = we owe)" : "Balance now (₹)", type: "number", step: "0.01" }]} /></div></details>}
        {write && <details className="fc-form"><summary>Type hold, deposit and credit limit</summary><div className="fc-pad"><AdminOpForm op="wallet_terms" endpoint={API} submit="Save" fields={[{ name: "id", label: "", type: "hidden", value: w.wallet.id }, ...([["hold", "On hold (₹)", w.hold], ["deposit", "Security deposit (₹)", w.deposit], ["credit", "Credit limit (₹)", w.creditLimit]] as const).map(([name, label, v]): OpField => ({ name, label, type: "number", step: "0.01", value: v == null ? "" : v / 100, placeholder: "Not known" }))]} /></div></details>}
        {w.ledger.length > 0 && <details className="fc-form"><summary>{w.ledger.length} entries in this period</summary><Table head={["Date", "Type", "AWB", "Details", ["Amount", "r"], ["Balance", "r"]]} rows={w.ledger.slice(-200).reverse().map((l) => [when(l.at), l.kind.replace(/_/g, " "), <Awb key="a" id={l.shipmentId} awb={l.awb ?? ""} />, l.text, <Tone key="t" p={l.amountPaise} />, formatINR(l.balancePaise)])} />{w.ledger.length > 200 && <p className="tiny muted fc-pad">Latest 200 are shown. The Excel report has all.</p>}</details>}
      </div>)}
      {without.length > 0 && <div className="card fc-pad mb12"><b>No balance yet: {without.map((a) => a.label).join(", ")}</b><p className="small muted">These accounts are not in the total. <Link className="link" href="/admin/partner-wallets/">Add the wallet with the balance its panel shows</Link></p></div>}
      {!c.wallets.length && <div className="card fc-pad"><p>No courier account is set up. <Link className="link" href="/admin/partner-wallets/">Add one in Courier Wallets</Link></p></div>}
    </>
  );
}
export async function CustomerWallets({ s, sp, link }: TabProps) {
  const [w, e] = await Promise.all([customerWallets(s.period.to), customerWalletEntries(istFrom(s.period.from), istTo(s.period.to))]), rows = w.rows.filter((r) => r.posted || r.held), page = pageOf(sp.page, rows.length), net = (k: string) => e.filter((x) => x.kind === k).reduce((t, x) => t + x.paise, 0);
  return (
    <>
      <div className="gst-cards mb12"><Card label={`We owe customers on ${s.period.to}`} value={w.liability} tone="info" note="Their money kept with us, not income" /><Card label="Customers owe us" value={w.owed} tone="wait" note="Wallets below zero" /><Card label="Reserved for bookings" value={w.held} />
        <Card label="Recharged in this period" value={net("recharge_credit")} note="Not revenue" /><Card label="Refunded to wallets" value={net("refund_credit")} /><Card label="Corrections to customers" value={net("adjustment_credit") + net("adjustment_debit")} /></div>
      <div className="card mb12"><div className="card-h"><h2>Balances</h2><Link className="link small" href="/admin/finance/">Wallets</Link></div><Table head={["Customer", "ID", ["Balance", "r"], ["Reserved", "r"], "Last entry"]} rows={rows.slice((page - 1) * PAGE, page * PAGE).map((r) => [<Link key="n" className="link" href={link({ tab: "customers", org: r.orgId })}>{r.name}</Link>, r.merchantId, <Tone key="b" p={r.posted} />, formatINR(r.held), r.last ? when(r.last) : ""])} foot={["Total", "", formatINR(rows.reduce((t, r) => t + r.posted, 0)), formatINR(w.held), ""]} empty="Every wallet is empty" /><Pager n={rows.length} page={page} href={(x) => link({ page: String(x) })} /></div>
      <div className="card"><div className="card-h"><h2>Latest transactions</h2></div><Table head={["Date", "Customer", "Type", "AWB", "Details", ["Amount", "r"], ["Balance after", "r"]]} rows={e.slice(0, 100).map((x) => [when(x.at), x.customer, x.kind.replace(/_/g, " "), x.awb ?? "", x.memo, <Tone key="a" p={x.paise} />, formatINR(x.balance)])} />{e.length > 100 && <p className="tiny muted fc-pad">Latest 100 of {e.length}. The Excel report has all.</p>}</div>
    </>
  );
}
export async function Gst({ s }: TabProps) {
  const g = await gstPosition(istFrom(s.period.from), istTo(s.period.to)), n = s.now.gst;
  return (
    <>
      <div className="gst-cards mb12"><Card label="Output GST on invoices" value={g.output} tone="info" /><Card label="Input GST approved and in GSTR-2B" value={g.approved} tone="gain" /><Card label="Payable, the safe figure" value={g.safe} tone="wait" note="Output less approved input" />
        <Card label="Input GST still to be checked" value={g.review + g.expenses} tone="wait" /><Card label="Input GST not claimable" value={g.notClaimable} /><Card label="Estimate from charges and costs" value={n.payable} tone="info" note={`Output ${formatINR(n.output)}, courier ${formatINR(n.inputCourier)}, expenses ${formatINR(n.inputExpenses)}`} /></div>
      {Math.abs(g.output - n.output) > 100 && <p className="note mb12 small">Invoices show {formatINR(g.output)} and the charges of this period {formatINR(n.output)}. The two differ until every charge is invoiced, or when an invoice falls in another month.</p>}
      <div className="card mb12"><div className="card-h"><h2>GST summary</h2><Link className="link small" href="/admin/gst-accounts/">GST Accounts and returns</Link></div><Table head={["Item", ["Amount", "r"], "Comes from"]} rows={g.items.map((i) => [i.label, inr(i.paise), i.note])} /><p className="tiny muted fc-pad">Working figures. The CA confirms them before a return is filed. GST is never counted as income.</p></div>
      <div className="card"><div className="card-h"><h2>Documents</h2></div><Table head={["", "Document", "Number", "Date", "Party", "GSTIN", ["Taxable", "r"], ["CGST", "r"], ["SGST", "r"], ["IGST", "r"], "Input credit"]} rows={g.docs.slice(0, 200).map((d) => [d.side, d.kind, d.number, day(d.at), d.party, d.gstin, formatINR(d.taxable), formatINR(d.cgst), formatINR(d.sgst), formatINR(d.igst), d.itc])} />{g.docs.length > 200 && <p className="tiny muted fc-pad">Latest 200 of {g.docs.length}. The Excel report has all.</p>}</div>
    </>
  );
}
export async function Cod({ s, sp, link }: TabProps) {
  const [p, rows] = await Promise.all([codPosition(), codRows(istFrom(s.period.from), istTo(s.period.to))]), page = pageOf(sp.page, rows.length), sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((t, r) => t + f(r), 0);
  return (
    <>
      <div className="gst-cards mb12"><Card label="To receive from couriers" value={p.receivable} tone="wait" note="As of now" /><Card label="To pay to customers" value={p.payable} tone="wait" note="As of now" /><Card label="Paid to customers" value={p.paid} note="All time" />
        <Card label="COD delivered in this period" value={sum((r) => r.cod)} tone="info" /><Card label="Of it, received" value={sum((r) => r.got ?? 0)} /><Card label="Of it, paid out" value={sum((r) => (r.paidOut ? r.cod : 0))} /></div>
      <p className="note mb12 small">COD belongs to the customer. Only the COD handling fee is our income.</p>
      <div className="card"><div className="card-h"><h2>COD parcels delivered in this period</h2><Link className="link small" href="/admin/cod-remittance/">COD &amp; Early COD</Link></div>
        <Table head={["AWB", "Customer", "Courier", "Delivered", ["COD", "r"], ["Received", "r"], ["Difference", "r"], "Customer payout"]} rows={rows.slice((page - 1) * PAGE, page * PAGE).map((r) => [<Awb key="a" id={r.id} awb={r.awb} />, r.customer, r.courier, day(r.deliveredAt), formatINR(r.cod), r.got == null ? <span className="fc-tag wait">Waiting</span> : formatINR(r.got), r.got == null ? "" : r.got === r.cod ? "0" : <Tone key="d" p={r.got - r.cod} />, r.paidOut ? <span className="fc-tag ok">Paid {day(r.paidAt)}</span> : <span className="fc-tag wait">Not paid</span>])} /><Pager n={rows.length} page={page} href={(x) => link({ page: String(x) })} /></div>
    </>
  );
}
export async function Reconciliation({ s, sp, link, file, write, exports }: TabProps) {
  const all = await findings(s), pick = sp.check && sp.check in CHECKS ? (sp.check as CheckKey) : null, show = all.filter((f) => (!pick || f.check === pick) && (sp.done === "1" ? !isOpen(f) : isOpen(f))), page = pageOf(sp.page, show.length), c = s.completeness;
  return (
    <>
      <div className="fc-counts mb12">{([["Reconciled", c.reconciled, "ok"], ["Final", c.final, "ok"], ["Missing data", c.missing, "bad"], ["Mismatch", c.mismatch, "bad"], ["All shipments", c.shipments, ""]] as const).map(([t, v, k]) => <div key={t} className={`card ${k}`}><b>{v}</b><span className="tiny">{t}</span></div>)}</div>
      <div className="gst-presets mb12 fc-tabs"><Link className={`chip${!pick && sp.done !== "1" ? " on" : ""}`} href={link()}>All open ({all.filter(isOpen).length})</Link>{(Object.keys(CHECKS) as CheckKey[]).map((k) => ({ k, n: all.filter((f) => f.check === k && isOpen(f)).length })).filter((x) => x.n || x.k === pick).map(({ k, n }) => <Link key={k} className={`chip${pick === k ? " on" : ""}`} href={link({ check: k })}>{CHECKS[k][0]} ({n})</Link>)}<Link className={`chip${sp.done === "1" ? " on" : ""}`} href={link({ done: "1" })}>Resolved ({all.filter((f) => !isOpen(f)).length})</Link></div>
      <div className="card"><div className="card-h"><h2>{pick ? CHECKS[pick][0] : sp.done === "1" ? "Resolved" : "To check"}</h2>{exports && <a className="link small" href={file("csv", "reconciliation")}>CSV</a>}</div>{pick && <p className="small muted fc-pad" style={{ paddingBottom: 0 }}>{CHECKS[pick][1]}.</p>}
        <Table head={["Check", "AWB", "Customer / partner", "Details", ["Amount", "r"], "Status", ""]} empty="Nothing to check here" rows={show.slice((page - 1) * PAGE, page * PAGE).map((f) => [CHECKS[f.check][0], <Awb key="a" id={f.shipmentId} awb={f.awb} />, f.who, <>{f.detail}{f.note && <span className="tiny muted" style={{ display: "block" }}>Note: {f.note}</span>}{f.href && !f.shipmentId && <> <Link className="link" href={f.href}>Open</Link></>}</>, <Tone key="t" p={f.paise} />, <span key="s" className={`fc-tag ${f.status === "Resolved" ? "ok" : f.status === "Pending" ? "wait" : "bad"}`}>{f.status}</span>,
          write ? <details key="w" className="fc-act"><summary>Decide</summary><AdminOpForm op="finding" endpoint={API} submit="Save" extra={{ paise: f.paise }} fields={[{ name: "key", label: "", type: "hidden", value: f.key }, { name: "status", label: "Mark", type: "select", options: f.note ? [["resolved", "Resolved"], ["disputed", "Disputed"], ["reopen", "Open again"]] : [["resolved", "Resolved"], ["disputed", "Disputed"]] }, { name: "note", label: "Note", value: f.note ?? "" }]} /></details> : ""])} />
        <Pager n={show.length} page={page} href={(x) => link({ check: sp.check, done: sp.done, page: String(x) })} />
        <p className="tiny muted fc-pad">A mark only records your decision. It moves no money, and it opens again if the amount changes.</p></div>
    </>
  );
}
export async function Reports({ s, file, exports, write }: TabProps) {
  const a = await alertConfig(), big: Array<[string, string, string]> = [["Excel report", "25 sheets: summary, profit & loss, every shipment, status sheets, customers, couriers, expenses, wallets, GST, COD and reconciliation. Change an expense in the file and the profit follows.", file("xlsx")], ["PDF: executive summary", "The main figures, trend, customers, couriers, GST and COD.", file("pdf")], ["PDF: detailed", "Everything above with expenses, courier accounts, reconciliation and shipments.", file("pdf_detailed")]];
  return (
    <>
      {exports ? <div className="gst-cards mb12">{big.map(([t, d, h]) => <div key={t} className="card gst-card"><b style={{ fontSize: 16 }}>{t}</b><span className="small">{d}</span><a className="btn btn-sm btn-navy" style={{ alignSelf: "flex-start", marginTop: 6 }} href={h}>Download</a></div>)}</div> : <p className="note mb12 small">Your role cannot download reports.</p>}
      {exports && <div className="card fc-pad mb12"><b>CSV files</b><p className="small row wrap" style={{ gap: 14 }}>{([["orders", "All shipments"], ["pnl", "Profit & Loss"], ["customers", "Customers"], ["couriers", "Couriers"], ["partners", "Booking accounts"], ["expenses", "Expenses"], ["reconciliation", "Reconciliation"]] as const).map(([k, t]) => <a key={k} className="link" href={file("csv", k)}>{t}</a>)}</p>
        <p className="tiny muted">For {s.period.from} to {s.period.to}. {s.completeness.shipments - s.completeness.final} of {s.completeness.shipments} shipments are provisional.</p></div>}
      <div className="card"><div className="card-h"><h2>Finance alerts</h2></div><div className="fc-pad"><p className="small muted">Checked once a day and shown in the staff bell. Low courier balance and wrong courier deductions are told at once and are set in <Link className="link" href="/admin/partner-wallets/">Courier Wallets</Link>.</p>
        {write ? <AdminOpForm op="alerts" endpoint={API} submit="Save alerts" fields={[...Object.entries(ALERTS).map(([k, label]): OpField => ({ name: `on_${k}`, label, type: "checkbox", value: !a.off.includes(k), wide: true })), { name: "loss", label: "Tell a loss from (₹)", type: "number", step: "1", value: a.lossPaise / 100 }, { name: "margin", label: "Customer margin below (%)", type: "number", step: "0.1", value: a.marginPct }, { name: "rto", label: "RTO cost from (% of courier cost)", type: "number", step: "1", value: a.rtoPct }, { name: "expense", label: "Expenses above (% of gross profit)", type: "number", step: "1", value: a.expensePct }, { name: "codDays", label: "COD late after (days)", type: "number", step: "1", value: a.codDays }, { name: "dueDays", label: "Tell a recurring bill before (days)", type: "number", step: "1", value: a.dueDays }]} />
          : <p className="small">{Object.entries(ALERTS).filter(([k]) => !a.off.includes(k)).map(([, t]) => t).join(" · ")}</p>}</div></div>
    </>
  );
}
