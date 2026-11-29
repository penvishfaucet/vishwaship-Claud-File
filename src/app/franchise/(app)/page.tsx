import { CopyButton } from "@/components/franchise/FranchiseShell";
import { rupeesText } from "@/lib/franchise";
import { franchiseShipments, franchiseSummary } from "@/server/franchise/portal";
import { referralLink, siteBase } from "@/server/franchise/referral";
import { requireFranchise } from "@/server/franchise/session";
import { ShipmentTable } from "./parts";
import { ALERT_LABEL, alertsOf, type AlertKind } from "@/server/franchise/alerts";
import { markAlertsReadAction } from "@/server/franchise/franchise-actions";

export default async function FranchiseHome({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const { franchise: f, perms } = await requireFranchise();
  const sp = await searchParams;
  const alerts = await alertsOf(f.id, 8);
  const unread = alerts.filter((a) => !a.readAt).length;
  const [sum, ships, base] = await Promise.all([franchiseSummary(f.id), franchiseShipments(f.id, { limit: 8 }), siteBase()]);
  const link = referralLink(base, f.code);
  const month = new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", month: "long", year: "numeric" });
  const target = f.monthlyTargetShipments;
  const tiles: Array<[string, string, string?]> = [
    ["Customers", sum.customers.toLocaleString("en-IN"), `${sum.newThisMonth} new this month`],
    [`Shipments (${month})`, sum.shipmentsMonth.toLocaleString("en-IN"), target ? `Target ${target.toLocaleString("en-IN")} · ${Math.min(100, Math.round((sum.shipmentsMonth / target) * 100))}%` : `${sum.deliveredMonth} delivered`],
    ["Shipping value this month", rupeesText(sum.valueMonthPaise), "What your customers paid, incl. GST"],
    ...(perms.has("customers.finance") ? [["Customer wallet balance", rupeesText(sum.walletPaise), `${sum.activeThisMonth} customers shipped this month`] as [string, string, string]] : []),
  ];
  return (
    <>
      <div className="page-h"><div><h1>Dashboard</h1><p className="small muted" style={{ margin: "4px 0 0" }}>{f.businessName} · {f.code}</p></div></div>
      {sp.err === "access" && <p className="err-box small mb12" role="alert">You do not have access to that page. Ask your franchise owner.</p>}
      {alerts.length > 0 && (
        <div className="card p0 mb12">
          <div className="card-h row between"><b>Updates{unread ? ` (${unread} new)` : ""}</b>{unread > 0 && <form action={markAlertsReadAction}><button className="btn btn-sm btn-ghost">Mark all read</button></form>}</div>
          <ul className="small" style={{ margin: 0, padding: "8px 16px 12px", listStyle: "none" }}>{alerts.map((a) => (
            <li key={a.id} style={{ padding: "4px 0", fontWeight: a.readAt ? 400 : 600 }}><span className="chip c-draft" style={{ marginRight: 6 }}>{ALERT_LABEL[a.kind as AlertKind] ?? a.kind}</span>{a.href ? <a href={a.href}>{a.title}</a> : a.title} <span className="tiny muted">{a.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></li>
          ))}</ul>
        </div>
      )}
      <div className="grid3 mb12" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))" }}>
        {tiles.map(([k, v, sub]) => (
          <div key={k} className="card" style={{ padding: 14 }}>
            <div className="tiny muted">{k}</div><div style={{ fontSize: 22, fontWeight: 700, margin: "4px 0" }}>{v}</div>{sub && <div className="tiny muted">{sub}</div>}
          </div>
        ))}
      </div>
      {target > 0 && (
        <div className="card mb12" style={{ padding: 14 }}>
          <div className="small" style={{ marginBottom: 6 }}>Monthly target: <b>{sum.shipmentsMonth.toLocaleString("en-IN")}</b> of {target.toLocaleString("en-IN")} shipments</div>
          <div style={{ height: 8, background: "var(--line)", borderRadius: 4, overflow: "hidden" }} role="progressbar" aria-valuemin={0} aria-valuemax={target} aria-valuenow={sum.shipmentsMonth} aria-label="Monthly target">
            <div style={{ width: `${Math.min(100, (sum.shipmentsMonth / target) * 100)}%`, height: "100%", background: "var(--orange)" }} />
          </div>
        </div>
      )}
      {perms.has("referral.share") && <div className="card mb12" style={{ padding: 14 }}>
        <div className="small b" style={{ marginBottom: 6 }}>Your referral link</div>
        <div className="row wrap" style={{ gap: 8 }}>
          <input className="input mono" readOnly value={link} aria-label="Referral link" style={{ flex: "1 1 260px", width: "auto" }} />
          <CopyButton text={link} />
          <a className="btn btn-ghost" href="/franchise/referral/">How it works</a>
        </div>
      </div>}
      {perms.has("customers.view") && <div className="card p0"><div className="card-h row" style={{ justifyContent: "space-between" }}><b>Latest shipments</b><a className="small" href="/franchise/shipments/">See all</a></div>
        <ShipmentTable rows={ships} showCustomer empty="No shipments by your customers yet." />
      </div>}
    </>
  );
}
