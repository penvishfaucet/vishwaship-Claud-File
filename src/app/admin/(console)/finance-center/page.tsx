import Link from "next/link";
import { Download } from "lucide-react";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { BASES, FC_PRESETS, fcPeriod, type Basis } from "@/lib/finance-center";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { snapshot } from "@/server/finance/center/engine";
import { lastSync } from "@/server/finance/center/sync";
import * as T from "./tabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Finance & Accounts — Vishwaship Admin" };

/** Finance & Accounts (owner 2026-12-25). Every tab, the Excel file and the PDF come from the one snapshot in server/finance/center/engine.ts. */
const TABS = [
  ["overview", "Finance Overview", T.Overview], ["pnl", "Profit & Loss", T.Pnl], ["shipments", "Shipments", T.Shipments], ["customers", "Customers", T.Customers], ["couriers", "Couriers", T.Couriers], ["expenses", "Expenses", T.Expenses],
  ["courier-wallets", "Courier Wallets", T.CourierWallets], ["customer-wallets", "Customer Wallets", T.CustomerWallets], ["gst", "GST", T.Gst], ["cod", "COD", T.Cod], ["reconciliation", "Reconciliation", T.Reconciliation], ["reports", "Reports & Downloads", T.Reports],
] as const;

export default async function FinanceCenter({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams, s = await requireStaff("shipments.cost.read"), [key, , Tab] = TABS.find(([k]) => k === sp.tab) ?? TABS[0];
  const p = fcPeriod(sp.preset, new Date(), { from: sp.from, to: sp.to }), basis: Basis = sp.basis === "delivery" ? "delivery" : "booking";
  const base = { preset: p.preset, from: p.preset === "custom" ? p.from : undefined, to: p.preset === "custom" ? p.to : undefined, basis: basis === "booking" ? undefined : basis };
  const link = (over: Record<string, string | undefined> = {}) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ tab: key, ...base, ...over })) if (v) u.set(k, v); return `?${u}`; };
  const file = (what: string, kind?: string) => `/api/admin/finance-center/${link({ tab: undefined, what, kind })}`;
  const [snap, sync] = await Promise.all([snapshot(p, basis, { trend: key === "overview", compare: key === "overview" || key === "pnl" }), lastSync()]);
  const props: T.TabProps = { s: snap, sp, link, file, write: can(s.role, "finance.adjust"), exports: can(s.role, "reports.export") }, view = await Tab(props);
  return (
    <div className="fc">
      <div className="page-h"><div><h1>Finance &amp; Accounts</h1><p className="small muted" style={{ margin: "4px 0 0" }}>{p.label}: {p.from === p.to ? p.from : `${p.from} to ${p.to}`}, by {BASES[basis].toLowerCase()}. Amounts are before GST unless the heading says otherwise.</p></div>
        {props.exports && <div className="row wrap" style={{ gap: 8 }}><a className="btn btn-sm btn-ghost" href={file("pdf")}><Download size={14} /> PDF</a><a className="btn btn-sm btn-navy" href={file("xlsx")}><Download size={14} /> Excel</a></div>}</div>
      <nav className="gst-presets mb12 fc-tabs" aria-label="Finance & Accounts sections">{TABS.map(([k, label]) => <Link key={k} href={link({ tab: k })} className={`chip${k === key ? " on" : ""}`} aria-current={k === key ? "page" : undefined}>{label}</Link>)}</nav>
      <form className="card mb12 gst-filter" method="get">
        <div className="gst-presets fc-tabs" role="group" aria-label="Period">{FC_PRESETS.filter(([k]) => k !== "custom").map(([k, label]) => <Link key={k} href={link({ preset: k, from: undefined, to: undefined, org: sp.org })} className={`chip${k === p.preset ? " on" : ""}`}>{label}</Link>)}</div>
        <div className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
          <input type="hidden" name="tab" value={key} /><input type="hidden" name="preset" value="custom" />{sp.org && <input type="hidden" name="org" value={sp.org} />}
          <label className="field" style={{ margin: 0 }}><span className="tiny muted">From</span><input className="input" type="date" name="from" defaultValue={p.from} /></label>
          <label className="field" style={{ margin: 0 }}><span className="tiny muted">To</span><input className="input" type="date" name="to" defaultValue={p.to} /></label>
          <label className="field" style={{ margin: 0 }}><span className="tiny muted">Shipments counted by</span><select className="select" name="basis" defaultValue={basis}>{Object.entries(BASES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <button className="btn btn-sm btn-navy">Show</button>
          <span className="tiny muted grow">Expenses count on their own date, wallet entries on the transaction date and GST on the invoice date.</span>
        </div>
      </form>
      {props.write && <div className="fc-sync mb12"><AdminOpForm op="sync" fields={[]} submit="Sync now" endpoint={T.API} /><span className="tiny muted">{sync ? <>Last sync {T.when(sync.at)}{sync.parts.some((x) => !x.ok) && <b className="t-debit"> · failed: {sync.parts.filter((x) => !x.ok).map((x) => x.name).join(", ")}</b>}</> : "Not synced by hand yet. Automatic checks run on their own."}</span></div>}
      {view}
    </div>
  );
}
