import Link from "next/link";
import { redirect } from "next/navigation";
import { RetentionButton } from "@/components/sales360/S360Phase6";
import { openableOrgs } from "@/server/sales360/access";
import { pageActor } from "@/server/sales360/actor";
import { isMgr, salesPeople } from "@/server/sales360/core";
import { BUCKETS, LOW_WALLET_PAISE, customers } from "@/server/sales360/retention";

export const dynamic = "force-dynamic";

const rs = (p: number) => `₹${Math.round(p / 100).toLocaleString("en-IN")}`;
const day = (d: Date | null) => (d ? d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" }) : "—");

/** Sales360 → Retention (design p.20): keep converted customers shipping. */
export default async function Retention({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  const sp = await searchParams;
  const mgr = isMgr(a);
  const [all, people] = await Promise.all([customers(a, sp.owner), mgr ? salesPeople() : Promise.resolve([])]);
  const bucket = BUCKETS.some((b) => b.key === sp.b) ? sp.b : undefined;
  const rows = bucket ? all.filter((c) => c.bucket === bucket) : all;
  const open = await openableOrgs(a, rows.map((c) => c.id));
  const n = (k: string) => all.filter((c) => c.bucket === k).length;
  const q = (p: Record<string, string | undefined>) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ owner: sp.owner, b: sp.b, ...p })) if (v) u.set(k, v); return `/admin/sales360/retention/?${u}`; };
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>Customer retention</h2><p className="s3-sub">{mgr ? "All customers with a sales owner" : "Your customers"} · from real shipments, wallet and recharges</p></div>
        <a className="s3-btn" href={`/api/admin/sales360/report-csv/?kind=retention${sp.owner ? `&owner=${sp.owner}` : ""}`}>Export CSV</a>
      </div>
      <div className="s3-kpis">
        {BUCKETS.map((b) => (
          <Link key={b.key} className={`s3-kpi ${bucket === b.key ? "on" : ""}`} href={q({ b: bucket === b.key ? undefined : b.key })} style={{ textDecoration: "none", color: "inherit" }}>
            <b>{n(b.key)}</b><span>{b.label}</span>
          </Link>
        ))}
      </div>
      {mgr && (
        <nav className="s3-chips" aria-label="Owner" style={{ marginBottom: 10 }}>
          <Link className={`s3-chip ${!sp.owner ? "on" : ""}`} href={q({ owner: undefined })}>Everyone</Link>
          {people.map((p) => <Link key={p.id} className={`s3-chip ${sp.owner === p.id ? "on" : ""}`} href={q({ owner: p.id })}>{p.name}</Link>)}
        </nav>
      )}
      <section className="s3-card" aria-label="Retention work queue">
        <div className="row wrap" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <h2 style={{ margin: 0 }}>Retention work queue{bucket ? ` — ${BUCKETS.find((b) => b.key === bucket)!.label}` : ""}</h2>
          {mgr && bucket && bucket !== "active" && rows.length > 0 && <RetentionButton bucket={bucket} label={`Create follow-up tasks (${rows.length})`} />}
        </div>
        <div className="s3-wrap" style={{ marginTop: 8 }}>
          <table className="s3-tbl">
            <thead><tr><th>Customer</th>{mgr && <th>Owner</th>}<th>Last shipment</th><th>30 days</th><th>Wallet</th><th>Status</th><th>Next action</th></tr></thead>
            <tbody>{rows.map((c) => {
              const b = BUCKETS.find((x) => x.key === c.bucket)!;
              return (
                <tr key={c.id}>
                  <td>{open.has(c.id) ? <Link className="link" href={`/admin/sales360/customer/${c.id}/`}>{c.name}</Link> : <b>{c.name}</b>}<div className="s3-muted">{c.contact}{c.leadId ? <> · <Link className="link" href={`/admin/sales360/lead/${c.leadId}/`}>lead</Link></> : null}</div></td>
                  {mgr && <td>{c.ownerName}</td>}
                  <td>{c.lastShipAt ? day(c.lastShipAt) : "Not yet shipped"}</td><td>{c.shipped30}</td>
                  <td style={c.walletPaise < LOW_WALLET_PAISE ? { color: "#b91c1c" } : undefined}>{rs(c.walletPaise)}<div className="s3-muted">last recharge {day(c.lastRechargeAt)}</div></td>
                  <td><span className={`s3-pill ${b.tone}`}>{b.label}</span></td>
                  <td>{c.bucket === "active" ? <span className="s3-muted">{c.action}</span> : <RetentionButton orgId={c.id} label={c.action} />}</td>
                </tr>
              );
            })}{!rows.length && <tr><td colSpan={7} className="s3-muted">No customers here. A customer appears once a lead they came from signs up (its owner becomes the account&apos;s sales owner), or when Admin sets the sales owner on the customer.</td></tr>}</tbody>
          </table>
        </div>
        <p className="s3-muted" style={{ marginTop: 8 }}>Active = shipped in the last 15 days; Recharge due = shipped in 30 days and wallet below {rs(LOW_WALLET_PAISE)}; Inactive 15+ / Dormant 45+ days since the last shipment. A next action puts a call on the owner&apos;s calendar for tomorrow 11 AM.</p>
      </section>
    </>
  );
}
