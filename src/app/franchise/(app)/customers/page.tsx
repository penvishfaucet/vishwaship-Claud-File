import { rupeesText } from "@/lib/franchise";
import { franchiseCustomers } from "@/server/franchise/portal";
import { requireFranchise } from "@/server/franchise/session";
import { requestTransferAction } from "@/server/franchise/franchise-actions";
import { transfersList } from "@/server/franchise/transfers";
import { day } from "../parts";

const KYC: Record<string, string> = { not_started: "Not started", pending: "In review", approved: "Approved", changes_requested: "Changes needed", rejected: "Rejected" };

export default async function FranchiseCustomers({ searchParams }: { searchParams: Promise<{ q?: string; ok?: string; err?: string }> }) {
  const { franchise: f, perms } = await requireFranchise("customers.view");
  const { q, ok, err } = await searchParams;
  const moves = (await transfersList({ franchiseId: f.id })).filter((m) => m.t.toFranchiseId === f.id).slice(0, 10);
  const finance = perms.has("customers.finance");
  const all = await franchiseCustomers(f.id);
  const term = q?.trim().toLowerCase().slice(0, 60);
  const rows = term ? all.filter((r) => [r.merchantId, r.businessName, r.name, r.email ?? "", r.mobile ?? ""].some((s) => s.toLowerCase().includes(term))) : all;
  return (
    <>
      <div className="page-h"><div><h1>My customers</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Customers who signed up with your referral link or were linked to you by Vishwaship. Keep their details confidential.</p></div></div>
      {ok && <p className="ok-box small mb12" role="status">{ok}</p>}
      {err && <p className="err-box small mb12" role="alert">{err}</p>}
      <form className="row wrap mb12" style={{ gap: 8 }} method="get">
        <input name="q" className="input" placeholder="Search merchant ID, name, email, mobile" defaultValue={q ?? ""} style={{ flex: "1 1 240px", width: "auto" }} aria-label="Search customers" />
        <button className="btn btn-outline">Search</button>
      </form>
      {rows.length === 0 ? (
        <div className="card empty"><p className="muted">{all.length ? "No customer matches." : "No customers yet. Share your referral link to bring your first customer."}</p>{!all.length && <a className="btn btn-orange" href="/franchise/referral/">Get referral link</a>}</div>
      ) : (
        <div className="card p0 tbl-wrap"><table className="tbl">
          <thead><tr><th>Customer</th><th>Contact</th><th>Joined</th><th>KYC</th>{finance && <th>Wallet</th>}<th>This month</th><th>Last shipment</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.orgId}>
              <td className="small"><a href={`/franchise/customers/${r.orgId}/`}><b>{r.businessName}</b></a><div className="tiny muted mono">{r.merchantId}</div>{r.status !== "active" && <div className="tiny red">{r.status}</div>}</td>
              <td className="small">{r.name}<div className="tiny muted">{[r.mobile, r.email].filter(Boolean).join(" · ")}</div></td>
              <td className="small">{day(r.linkedAt ?? r.createdAt)}<div className="tiny muted">{r.source === "admin" ? "Linked by Vishwaship" : r.source === "transfer" ? "Moved to you by Vishwaship" : "Referral link"}</div></td>
              <td className="small">{KYC[r.kycStatus] ?? r.kycStatus}</td>
              {finance && <td className="small">{rupeesText(r.walletPaise)}</td>}
              <td className="small">{r.shipmentsMonth} shipments<div className="tiny muted">{rupeesText(r.valueMonthPaise)}</div></td>
              <td className="small">{day(r.lastShipmentAt)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {f.status === "active" && (
        <details className="card mt16" style={{ padding: 16 }}>
          <summary className="b">Ask Vishwaship to move an existing customer to you</summary>
          <p className="small muted">For a customer already on Vishwaship (directly or with another franchise) who wants you as their partner. Vishwaship decides. Only their future shipments move; past shipments stay where they were.</p>
          <form action={requestTransferAction} className="col" style={{ gap: 8, maxWidth: 560 }}>
            <div className="field"><label htmlFor="tw">Customer&apos;s email or mobile</label><input id="tw" name="who" className="input" maxLength={160} required /></div>
            <div className="field"><label htmlFor="tr">Why (e.g. the customer asked for local pickup support)</label><textarea id="tr" name="reason" className="input" rows={2} maxLength={500} required /></div>
            <button className="btn btn-outline" style={{ alignSelf: "flex-start" }}>Send request</button>
          </form>
          {moves.length > 0 && <ul className="small mt8" style={{ paddingLeft: 16 }}>{moves.map(({ t, business }) => <li key={t.id}>{business} — <b>{t.status === "pending" ? "waiting for Vishwaship" : t.status}</b>{t.decisionNote ? ` (${t.decisionNote})` : ""} <span className="tiny muted">{day(t.createdAt)}</span></li>)}</ul>}
        </details>
      )}
    </>
  );
}
