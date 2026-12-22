import Link from "next/link";
import { Download } from "lucide-react";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { PRESETS, istFrom, istTo, presetRange, type PresetKey } from "@/lib/gst";
import { addMonths, isPeriod, periodLabel, periodOf } from "@/lib/fin";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { liveState } from "@/server/fin/approvals";
import { exportList } from "@/server/fin/exports";
import { lastPeriods } from "@/server/fin/returns";
import * as T from "./tabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "GST Accounts — Vishwaship Admin" };

const TABS = [
  { key: "overview", label: "Dashboard", dated: true }, { key: "invoices", label: "Invoices", dated: true }, { key: "tax", label: "Tax Setup" }, { key: "ledger", label: "Ledger & Reports", dated: true }, { key: "bank", label: "Bank", dated: true },
  { key: "cod", label: "COD", dated: true }, { key: "gstr2b", label: "GSTR-2B", month: true }, { key: "returns", label: "GST Returns", month: true }, { key: "closing", label: "Month Closing", month: true }, { key: "approvals", label: "CA Approvals" },
  { key: "history", label: "Earlier Months", month: true }, { key: "customers", label: "Customer GSTINs" }, { key: "fees", label: "Store Fee" }, { key: "downloads", label: "Downloads", dated: true },
] as const;
type SP = Promise<Record<string, string | undefined>>;

export default async function GstAccounts({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams, s = await requireStaff("finance.read");
  const costs = can(s.role, "shipments.cost.read");
  // supplier bills, books and margins need the courier-cost permission as everywhere else in Admin
  const tabs = TABS.filter((t) => costs || !["overview", "ledger", "bank", "gstr2b", "returns", "closing"].includes(t.key));
  const tab = tabs.find((t) => t.key === sp.tab) ?? tabs[0];
  const preset = (PRESETS.some((p) => p.key === sp.preset) ? sp.preset : tab.key === "overview" ? "this_fy" : "this_month") as PresetKey;
  const r = presetRange(preset, new Date(), { from: sp.from, to: sp.to }), from = istFrom(r.from), to = istTo(r.to);
  const period = isPeriod(sp.period ?? "") ? sp.period! : addMonths(periodOf(new Date()), -1);
  const q = sp.q?.trim().slice(0, 60) || undefined;
  const link = (over: Record<string, string | undefined>) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ tab: tab.key, ...("dated" in tab ? { preset, from: preset === "custom" ? r.from : undefined, to: preset === "custom" ? r.to : undefined } : {}), q, ...over })) if (v) u.set(k, v); return `?${u}`; };
  const p: T.TabProps = { from, to, range: r, period, q, sp, link, role: { write: can(s.role, "finance.adjust"), review: can(s.role, "gst.review"), approve: can(s.role, "gst.approve"), close: can(s.role, "gst.close"), exports: can(s.role, "reports.export") } };
  const live = await liveState();
  return (
    <>
      <div className="page-h"><div><h1>GST Accounts</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Tax invoices, books, bank and COD reconciliation, GSTR-2B, return preparation and month closing. COD is customers&apos; money and is never counted as sales.</p></div></div>
      {!live.on && <p className="note mb12 small"><b>Automatic GST invoices are waiting.</b> {live.missing.length ? `${live.missing.length} CA decision(s) are not recorded.` : "All CA decisions are recorded; the owner has to switch it on."} <Link className="link" href="?tab=approvals">Open CA Approvals</Link></p>}
      <nav className="gst-presets mb12" aria-label="GST Accounts sections">{tabs.map((t) => <Link key={t.key} href={`?tab=${t.key}`} className={`chip${t.key === tab.key ? " on" : ""}`} aria-current={t.key === tab.key ? "page" : undefined}>{t.label}</Link>)}</nav>
      {"dated" in tab && (
        <form className="card mb12 gst-filter" method="get">
          <div className="gst-presets" role="group" aria-label="Period">{PRESETS.filter((x) => x.key !== "custom").map((x) => <Link key={x.key} href={link({ preset: x.key, from: undefined, to: undefined })} className={`chip${x.key === preset ? " on" : ""}`}>{x.label}</Link>)}</div>
          <div className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
            <input type="hidden" name="tab" value={tab.key} /><input type="hidden" name="preset" value="custom" />{["account", "party"].map((k) => sp[k] ? <input key={k} type="hidden" name={k} value={sp[k]} /> : null)}
            <label className="field" style={{ margin: 0 }}><span className="tiny muted">From</span><input className="input" type="date" name="from" defaultValue={r.from} /></label>
            <label className="field" style={{ margin: 0 }}><span className="tiny muted">To</span><input className="input" type="date" name="to" defaultValue={r.to} /></label>
            {tab.key === "invoices" && <label className="field grow" style={{ margin: 0, minWidth: 200 }}><span className="tiny muted">Number, customer or GSTIN</span><input className="input" name="q" defaultValue={q ?? ""} /></label>}
            <button className="btn btn-navy">Apply</button>
          </div>
        </form>
      )}
      {"month" in tab && <nav className="gst-presets mb12" aria-label="Month">{lastPeriods(13).map((m) => <Link key={m} href={link({ period: m })} className={`chip${m === period ? " on" : ""}`}>{periodLabel(m)}</Link>)}</nav>}
      {tab.key === "overview" && <T.Overview {...p} />}
      {tab.key === "invoices" && <T.Invoices {...p} />}
      {tab.key === "tax" && <T.Tax {...p} />}
      {tab.key === "ledger" && <T.Ledger {...p} />}
      {tab.key === "bank" && <T.Bank {...p} />}
      {tab.key === "cod" && <T.Cod {...p} />}
      {tab.key === "gstr2b" && <T.TwoB {...p} />}
      {tab.key === "returns" && <T.Returns {...p} />}
      {tab.key === "closing" && <T.Closing {...p} />}
      {tab.key === "approvals" && <T.Approvals {...p} />}
      {tab.key === "history" && <T.History {...p} />}
      {tab.key === "customers" && <T.Customers {...p} />}
      {tab.key === "fees" && <T.Fees {...p} />}
      {tab.key === "downloads" && <Downloads {...p} costs={costs} />}
    </>
  );
}

async function Downloads({ range, role, costs }: T.TabProps & { costs: boolean }) {
  if (!role.exports) return <p className="note">Your role cannot download reports.</p>;
  const jobs = await exportList(null), gst = (k: string) => `/api/admin/gst?export=${k}&from=${range.from}&to=${range.to}`;
  const E = "/api/admin/gst-accounts", ex = { from: range.from, to: range.to };
  return (
    <>
      <section className="card mb12"><h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>For the CA · {range.from} to {range.to}</h2>
        <div className="row wrap" style={{ gap: 8 }}>
          <a className="btn btn-outline" href={gst("outward")}><Download size={15} aria-hidden /> Sales register</a>{costs && <a className="btn btn-outline" href={gst("purchases")}><Download size={15} aria-hidden /> Purchase register</a>}<a className="btn btn-outline" href={gst("gstr")}><Download size={15} aria-hidden /> GSTR-1 + 3B workbook</a>
        </div>
        <div className="row wrap mt8" style={{ gap: 8 }}>
          {costs && <AdminOpForm op="export" endpoint={E} fields={[]} extra={{ ...ex, format: "register" }} submit="Prepare books (trial balance, P&L, ledgers)" />}
          <AdminOpForm op="export" endpoint={E} fields={[]} extra={{ ...ex, format: "zip" }} submit="Prepare all PDFs (ZIP)" />
          <AdminOpForm op="export" endpoint={E} fields={[]} extra={{ ...ex, format: "pdf" }} submit="Prepare one combined PDF" />
        </div></section>
      <section className="card p0"><h2 className="b small card-h" style={{ margin: 0 }}>Prepared files</h2>{!jobs.length ? <p className="small muted" style={{ padding: 16 }}>Nothing prepared yet.</p> : <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Asked</th><th>File</th><th>Status</th><th style={{ textAlign: "right" }}>Size</th></tr></thead><tbody>{jobs.map((j) => <tr key={j.id}><td className="small nw">{T.dt(j.createdAt)}</td><td className="small">{j.status === "done" ? <a className="link" href={`${E}?export=${j.id}`}>{j.fileName}</a> : j.kind}</td><td className="small">{j.status === "failed" ? j.error : j.status}</td><td className="small" style={{ textAlign: "right" }}>{j.sizeBytes ? `${Math.ceil(j.sizeBytes / 1024)} KB` : ""}</td></tr>)}</tbody></table></div>}</section>
      <p className="tiny muted mt8">One file holds up to 500 PDFs. Choose a shorter period for more.</p>
    </>
  );
}
