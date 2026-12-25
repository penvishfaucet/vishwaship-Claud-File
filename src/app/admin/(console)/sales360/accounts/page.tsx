import "@/styles/sales-accounts.css";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CopyLink } from "@/components/admin/CopyLink";
import { RateBadge } from "@/components/RateBadge";
import { PlanLinkForm, SendKyc } from "@/components/sales360/S360Accounts";
import { istShort, telLink } from "@/lib/crm";
import { customerLinkPath } from "@/server/customer-rate-links";
import { siteBase } from "@/server/franchise/referral";
import { myAccess } from "@/server/sales360/access";
import { pageActor } from "@/server/sales360/actor";
import { isMgr } from "@/server/sales360/core";
import { ADMIN, accounts, kycManagers, kycWaitingFor, planLinks, salesPlans, salesTeam } from "@/server/sales360/plans";

export const dynamic = "force-dynamic";
export const metadata = { title: "Customers & plan links — Sales360" };

const KYC: Record<string, [string, string]> = { not_started: ["Not uploaded", "grey"], pending: ["To review", "orange"], approved: ["Approved", "green"], changes_requested: ["Changes asked", "orange"], rejected: ["Rejected", "red"] };

/** Sales360 → Customers & plan links (owner 2026-12-26): a salesman's own customers and links; a manager's and the owner's whole team. */
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; owner?: string; page?: string }> }) {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  const sp = await searchParams;
  const mgr = isMgr(a), q = (sp.q ?? "").trim(), owner = mgr ? sp.owner ?? "" : "";
  const [m, plans, list, links, team, waiting, managers, base] = await Promise.all([
    myAccess(a), salesPlans(), accounts(a, { q, owner, page: Number(sp.page) || 1 }), planLinks(a, owner === "none" ? "" : owner), mgr ? salesTeam(a) : null, kycWaitingFor(a), kycManagers(a), siteBase(),
  ]);
  const url = (p: { owner?: string; page?: number }) => `/admin/sales360/accounts/?${new URLSearchParams({ ...(q ? { q } : {}), ...((p.owner ?? owner) ? { owner: p.owner ?? owner } : {}), ...(p.page ? { page: String(p.page) } : {}) })}`;
  const who = owner ? team?.find((t) => (t.id ?? "none") === owner)?.name : null;
  const to = [{ id: ADMIN, name: "Admin" }, ...managers];
  return (
    <div className="spl">
      {waiting.length > 0 && (
        <section className="s3-card spl-wait" aria-label="KYC to approve"><h2>KYC to approve ({waiting.length})</h2>
          <ul>{waiting.map((w) => <li key={w.id}><div><b>{w.name}</b><small>Sent by {w.by} to {w.to} · {istShort(new Date(w.at))}</small></div><Link className="s3-btn sm pri" href={`/admin/sales360/customer/${w.id}/?tab=kyc`}>Check KYC</Link></li>)}</ul>
        </section>
      )}

      {team && (
        <section className="s3-card" aria-label="Team"><h2>Team</h2>
          <div className="s3-wrap"><table className="s3-tbl"><thead><tr><th>Name</th><th>Customers</th><th>KYC approved</th><th>Shipping</th><th>Links made</th><th>Accounts from links</th></tr></thead>
            <tbody>{team.map((t) => (
              <tr key={t.id ?? "none"} className={owner === (t.id ?? "none") ? "sel" : undefined}>
                <td><Link className="link" href={url({ owner: t.id ?? "none" })}><b>{t.name}</b></Link>{t.role && <div className="s3-muted">{t.role}</div>}</td>
                <td>{t.accounts}</td><td>{t.kyc}</td><td>{t.shipping}</td><td>{t.id ? t.links : "—"}</td><td>{t.id ? t.fromLinks : "—"}</td>
              </tr>
            ))}</tbody></table></div>
          <p className="s3-muted" style={{ margin: "8px 0 0" }}>Tap a name to see only that person&apos;s customers and links.{who && <> Showing <b>{who}</b>. <Link className="link" href="/admin/sales360/accounts/">Show everyone</Link></>}</p>
        </section>
      )}

      <section className="s3-card" aria-label="Make a rate link"><h2>Make a rate link for a customer</h2>
        {m.plan ? <PlanLinkForm plans={plans.map((p) => ({ id: p.id, name: p.name }))} base={base} /> : <p className="s3-muted" style={{ margin: 0 }}>The owner has not given you this authority yet.</p>}
      </section>

      <section className="s3-card" aria-label="Customers"><h2>{who ? `Customers: ${who}` : mgr ? "All customers" : "My customers"} ({list.total})</h2>
        <form className="spl-search" action="/admin/sales360/accounts/">
          {owner && <input type="hidden" name="owner" value={owner} />}
          <input className="input" type="search" name="q" defaultValue={q} placeholder="Name or mobile" aria-label="Search customers" /><button className="s3-btn">Search</button>
        </form>
        {list.rows.length === 0 ? <p className="s3-muted">{q ? "No customer matches this search." : "No customer account yet. An account shows here when a lead signs up, or when someone signs up from a rate link."}</p> : (
          <ul className="spl-list">{list.rows.map((r) => {
            const [kl, kt] = KYC[r.kyc] ?? [r.kyc, "grey"];
            return (
              <li key={r.id}>
                <div className="spl-who"><b>{r.name}</b>
                  <small>{r.mobile && <><a className="link" href={telLink(r.mobile)}>{r.mobile}</a> · </>}Joined {istShort(r.createdAt)} · {r.shipments} shipment{r.shipments === 1 ? "" : "s"}{mgr && ` · ${r.ownerName || "No salesman"}`}</small>
                  <div className="spl-tags"><span className={`s3-pill ${kt}`}>KYC: {kl}</span>{r.rate && <RateBadge rate={r.rate} />}{r.linkPlan && <span className="s3-pill blue">Came from a {r.linkPlan} link</span>}</div>
                  {r.kycSent && <small>KYC sent to {r.kycSent.to} · {istShort(new Date(r.kycSent.at))}</small>}
                </div>
                <div className="spl-acts">
                  {r.canOpen && m.plan && <Link className="s3-btn sm" href={`/admin/sales360/customer/${r.id}/?tab=pricing`}>Activate a plan</Link>}
                  {r.canOpen && <Link className="s3-btn sm" href={`/admin/sales360/customer/${r.id}/`}>Open</Link>}
                  {r.kyc !== "approved" && a.s360 !== "owner" && (r.docs > 0 ? <SendKyc orgId={r.id} to={to} again={!!r.kycSent} /> : <small className="s3-muted">Customer has to upload KYC</small>)}
                </div>
              </li>
            );
          })}</ul>
        )}
        {list.pages > 1 && <p className="spl-pages">{list.page > 1 && <Link className="s3-btn sm" href={url({ page: list.page - 1 })}>‹ Newer</Link>}<span>Page {list.page} of {list.pages}</span>{list.page < list.pages && <Link className="s3-btn sm" href={url({ page: list.page + 1 })}>Older ›</Link>}</p>}
      </section>

      <section className="s3-card" aria-label="Rate links"><h2>{mgr && !who ? "All rate links" : who ? `Rate links: ${who}` : "My rate links"} ({links.length})</h2>
        {links.length === 0 ? <p className="s3-muted">No link yet.</p> : (
          <ul className="spl-list">{links.slice(0, 100).map((l) => (
            <li key={l.id}>
              <div className="spl-who"><b>{l.brand}</b><small>{l.plan} plan · pickup {l.origin} · {istShort(new Date(l.createdAt))}{mgr && l.by && ` · ${l.by}`}{l.signups > 0 && ` · ${l.signups} account${l.signups === 1 ? "" : "s"} made`}</small></div>
              <div className="spl-copy"><CopyLink path={customerLinkPath(l.id)} /></div>
            </li>
          ))}</ul>
        )}
        {links.length > 100 && <p className="s3-muted">Showing the latest 100.</p>}
      </section>
    </div>
  );
}
