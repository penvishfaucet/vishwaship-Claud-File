import Link from "next/link";
import { CopyButton } from "@/components/franchise/FranchiseShell";
import { rupeesText } from "@/lib/franchise";
import { pnlPresets, pnlRange } from "@/server/finance/pnl-range";
import {
  addCampaignAction, addCampaignSpendAction, addLeadAction, archiveCampaignAction, connectMetaAction, connectMetaAdsAction, disconnectMetaAction, updateLeadAction,
} from "@/server/franchise/franchise-actions";
import { CHANNELS, LEAD_STATUS, campaignLink, campaignsOf, costPer, funnel, leadsOf, type FunnelRow } from "@/server/franchise/marketing";
import { referralLink, siteBase } from "@/server/franchise/referral";
import { requireFranchise } from "@/server/franchise/session";
import { day } from "../parts";

export const dynamic = "force-dynamic";
type SP = Promise<{ tab?: string; from?: string; to?: string; all?: string; status?: string; due?: string; q?: string; ok?: string; err?: string }>;
const money = (p: number | null) => (p == null ? "—" : rupeesText(p));
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

function FunnelBar({ r }: { r: FunnelRow }) {
  const steps: Array<[string, number]> = [["Leads", r.leads], ["Signed up", r.signups], ["KYC approved", r.kyc], ["First shipment", r.firstShipment], ["Repeat (2+)", r.repeat]];
  const top = Math.max(1, ...steps.map((s) => s[1]));
  return (
    <div className="col" style={{ gap: 6 }}>
      {steps.map(([k, v], i) => (
        <div key={k} className="row" style={{ gap: 8, alignItems: "center" }}>
          <span className="small" style={{ width: 120 }}>{k}</span>
          <div style={{ flex: 1, height: 22, background: "var(--line)", borderRadius: 4, overflow: "hidden" }} role="img" aria-label={`${k}: ${v}`}>
            <div style={{ width: `${(v / top) * 100}%`, height: "100%", background: i === 0 ? "var(--navy, #0b1f3a)" : "var(--orange)" }} />
          </div>
          <b className="small" style={{ width: 90, textAlign: "right" }}>{v.toLocaleString("en-IN")}{i > 0 && <span className="tiny muted"> · {pct(v, steps[i - 1][1])}</span>}</b>
        </div>
      ))}
    </div>
  );
}

/** Franchise → Marketing: campaigns with tracked links and QR, leads with follow-up, the funnel, and the Facebook lead form. */
export default async function FranchiseMarketing({ searchParams }: { searchParams: SP }) {
  const { franchise: f, owner, perms } = await requireFranchise("marketing.manage");
  const sp = await searchParams;
  const tab = ["campaigns", "leads", "meta"].includes(sp.tab ?? "") ? sp.tab! : "overview";
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const r = pnlRange(sp.from || sp.to || sp.all ? sp : { from: `${today.slice(0, 7)}-01`, to: today });
  const base = await siteBase();
  const camps = await campaignsOf(f.id);
  const active = f.status === "active";
  const tabs = (
    <nav className="tabs mb12" aria-label="Marketing">
      {[["overview", "Overview"], ["campaigns", "Campaigns & links"], ["leads", "Leads"], ["meta", "Facebook lead form"]].map(([k, v]) => <a key={k} className={tab === k ? "on" : ""} href={`/franchise/marketing/?tab=${k}`}>{v}</a>)}
    </nav>
  );
  const head = (
    <>
      <div className="page-h"><div><h1>Marketing</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Bring customers with tracked links, follow up your leads and see which campaign brings shipping customers.</p></div></div>
      {sp.ok && <p className="ok-box small mb12" role="status">{sp.ok}</p>}
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}
      {tabs}
    </>
  );

  if (tab === "campaigns") {
    return (
      <>{head}
        <div className="card p0 mb12"><div className="card-h"><b>Your campaigns</b></div>
          {camps.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No campaign yet. Add one below — each gets its own signup link and QR, so you can see which one brings customers.</p> : (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>Campaign</th><th>Tracked signup link</th><th></th></tr></thead>
              <tbody>{camps.map((c) => {
                const link = campaignLink(base, f.code, c);
                return (
                  <tr key={c.id}>
                    <td className="small"><b>{c.name}</b><div className="tiny muted">{CHANNELS[c.channel as keyof typeof CHANNELS] ?? c.channel} · since {day(c.createdAt)}</div></td>
                    <td className="small" style={{ minWidth: 260 }}>
                      <div className="row wrap" style={{ gap: 6 }}><input className="input mono" readOnly value={link} aria-label={`Link for ${c.name}`} style={{ flex: "1 1 220px", width: "auto", fontSize: 11.5 }} /><CopyButton text={link} /><a className="btn btn-outline" href={`/franchise/marketing/qr/${c.id}/`}>QR</a></div>
                      {perms.has("expenses.edit") && active && (
                        <details className="mt8"><summary className="tiny link">Add ad spend</summary>
                          <form action={addCampaignSpendAction} className="row wrap" style={{ gap: 6, alignItems: "end", marginTop: 6 }}>
                            <input type="hidden" name="campaignId" value={c.id} />
                            <div className="field"><label htmlFor={`sd-${c.id}`}>Date</label><input id={`sd-${c.id}`} type="date" name="spentOn" className="input" defaultValue={today} max={today} required /></div>
                            <div className="field"><label htmlFor={`sa-${c.id}`}>Amount (₹)</label><input id={`sa-${c.id}`} name="amount" className="input" inputMode="decimal" required style={{ width: 110 }} /></div>
                            <button className="btn btn-sm btn-outline">Add</button>
                          </form>
                        </details>
                      )}
                    </td>
                    <td>{active && <form action={archiveCampaignAction}><input type="hidden" name="id" value={c.id} /><button className="btn btn-sm btn-ghost">Archive</button></form>}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
        </div>
        {active && (
          <div className="card" style={{ padding: 16, maxWidth: 560 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Add a campaign</h2>
            <form action={addCampaignAction} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
              <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor="cn">Name</label><input id="cn" name="name" className="input" maxLength={60} placeholder="e.g. Diwali poster Sitabuldi" required /></div>
              <div className="field" style={{ flex: "1 1 180px" }}><label htmlFor="cc">Where it runs</label><select id="cc" name="channel" className="select">{Object.entries(CHANNELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <button className="btn btn-orange">Add</button>
            </form>
            <p className="tiny muted mt8">Your plain referral link {referralLink(base, f.code)} still works; signups from it show as “Direct / referral link”. The last link a person clicks (within 30 days) gets the signup.</p>
          </div>
        )}
      </>
    );
  }

  if (tab === "leads") {
    const leads = await leadsOf(f.id, { status: sp.status, due: sp.due === "1", q: sp.q });
    return (
      <>{head}
        <div className="row between wrap mb12" style={{ gap: 8 }}>
          <nav className="pills">
            <Link className={!sp.status && !sp.due ? "pill on" : "pill"} href="/franchise/marketing/?tab=leads">All</Link>
            <Link className={sp.due === "1" ? "pill on" : "pill"} href="/franchise/marketing/?tab=leads&due=1">Follow-up due</Link>
            {Object.entries(LEAD_STATUS).map(([k, v]) => <Link key={k} className={sp.status === k ? "pill on" : "pill"} href={`/franchise/marketing/?tab=leads&status=${k}`}>{v}</Link>)}
          </nav>
          <form method="get" className="row" style={{ gap: 6 }}><input type="hidden" name="tab" value="leads" /><input name="q" className="input" placeholder="Name, mobile or email" defaultValue={sp.q ?? ""} aria-label="Search leads" /><button className="btn btn-sm btn-outline">Search</button></form>
        </div>
        <div className="card p0 mb12">
          {leads.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No leads here.</p> : (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>Lead</th><th>From</th><th>Status &amp; follow-up</th></tr></thead>
              <tbody>{leads.map(({ l, campaign }) => (
                <tr key={l.id}>
                  <td className="small"><b>{l.name}</b><div className="tiny muted">{[l.mobile && `+91 ${l.mobile}`, l.email, l.city].filter(Boolean).join(" · ")}</div>
                    {l.orgId && <a className="tiny" href={`/franchise/customers/${l.orgId}/`}>Open customer</a>}</td>
                  <td className="small">{campaign ?? "—"}<div className="tiny muted">{l.source === "meta_form" ? "Facebook form" : l.source === "signup" ? "Signed up" : "Added by hand"} · {day(l.createdAt)}</div></td>
                  <td className="small" style={{ minWidth: 280 }}>
                    <form action={updateLeadAction} className="col" style={{ gap: 6 }}>
                      <input type="hidden" name="id" value={l.id} />
                      <div className="row wrap" style={{ gap: 6 }}>
                        <select name="status" className="select" defaultValue={l.status} aria-label="Status" disabled={!!l.orgId}>{Object.entries(LEAD_STATUS).filter(([k]) => k !== "signed_up" || l.orgId).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                        <input type="date" name="followUpOn" className="input" defaultValue={l.followUpOn ? new Date(l.followUpOn.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : ""} aria-label="Follow-up date" />
                      </div>
                      {l.orgId && <input type="hidden" name="status" value="signed_up" />}
                      <textarea name="notes" className="input" rows={2} maxLength={2000} defaultValue={l.notes} aria-label="Notes" />
                      <button className="btn btn-sm btn-outline" style={{ alignSelf: "flex-start" }}>Save</button>
                    </form>
                  </td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
        {active && (
          <div className="card" style={{ padding: 16, maxWidth: 640 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Add a lead</h2>
            <form action={addLeadAction} className="col" style={{ gap: 10 }}>
              <div className="row wrap" style={{ gap: 10 }}>
                <div className="field" style={{ flex: "1 1 180px" }}><label htmlFor="ln">Name</label><input id="ln" name="name" className="input" maxLength={80} required /></div>
                <div className="field" style={{ flex: "1 1 150px" }}><label htmlFor="lm">Mobile</label><input id="lm" name="mobile" className="input" inputMode="tel" maxLength={14} /></div>
                <div className="field" style={{ flex: "1 1 180px" }}><label htmlFor="le">Email</label><input id="le" name="email" type="email" className="input" maxLength={160} /></div>
              </div>
              <div className="row wrap" style={{ gap: 10 }}>
                <div className="field" style={{ flex: "1 1 150px" }}><label htmlFor="lc">City</label><input id="lc" name="city" className="input" maxLength={60} /></div>
                <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor="lk">Campaign</label><select id="lk" name="campaignId" className="select" defaultValue=""><option value="">—</option>{camps.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
              </div>
              <div className="field"><label htmlFor="lt">Notes</label><input id="lt" name="notes" className="input" maxLength={500} /></div>
              <button className="btn btn-orange" style={{ alignSelf: "flex-start" }}>Save lead</button>
            </form>
            <p className="tiny muted mt8">When this person signs up through your link, the lead turns “Signed up” by itself. A person who is already with Vishwaship or another franchise stays with them.</p>
          </div>
        )}
      </>
    );
  }

  if (tab === "meta") {
    return (
      <>{head}
        <div className="card" style={{ padding: 16, maxWidth: 680 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Your Facebook / Instagram lead form</h2>
          {f.metaPageId ? (
            <>
              <dl className="kv-list">
                <dt>Page</dt><dd>{f.metaPageName ?? f.metaPageId} <span className="tiny muted">({f.metaPageId})</span></dd>
                <dt>Last check</dt><dd>{f.metaPolledAt ? f.metaPolledAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "Waiting for the first check (every 10 minutes)"}</dd>
                {f.metaError && <><dt>Problem</dt><dd className="red">{f.metaError}</dd></>}
              </dl>
              <p className="small muted">Leads from every lead form on this Page come into <a href="/franchise/marketing/?tab=leads">Leads</a> by themselves. Name a campaign here exactly like the Meta campaign to count its leads there.</p>
              <h3 style={{ fontSize: 14, margin: "14px 0 6px" }}>Ad spend from Meta Ads</h3>
              {f.metaAdAccountId ? <p className="small">Ad account <b className="mono">act_{f.metaAdAccountId}</b> · spend per campaign per day is read every 6 hours{f.metaAdsSyncedAt ? ` (last: ${f.metaAdsSyncedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })})` : ""}. Name your campaigns here exactly like in Meta to match them; unmatched spend still counts as ad spend.</p>
                : owner ? (
                  <form action={connectMetaAdsAction} className="row wrap" style={{ gap: 8, alignItems: "end" }}>
                    <div className="field"><label htmlFor="aa">Ad account ID</label><input id="aa" name="adAccount" className="input mono" maxLength={30} placeholder="act_1234567890" required /></div>
                    <button className="btn btn-sm btn-outline">Connect ad account</button>
                  </form>
                ) : <p className="small muted">Ask your franchise owner to connect the ad account.</p>}
              <p className="tiny muted">The token needs the <b>ads_read</b> permission too. Spend from Meta is never added by hand as well (that would count it twice).</p>
              {owner && <form action={disconnectMetaAction}><button className="btn btn-sm btn-ghost">Disconnect</button></form>}
            </>
          ) : owner ? (
            <form action={connectMetaAction} className="col" style={{ gap: 10 }}>
              <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
                <li>Open your Facebook Page → About → copy the <b>Page ID</b>.</li>
                <li>In Meta Business settings → System users, make a token for your Page with <b>leads_retrieval</b> and <b>pages_show_list</b>.</li>
                <li>Paste both below. The token is stored encrypted and never shown again.</li>
              </ol>
              <div className="field" style={{ maxWidth: 260 }}><label htmlFor="mp">Facebook Page ID</label><input id="mp" name="pageId" className="input mono" inputMode="numeric" maxLength={25} required /></div>
              <div className="field"><label htmlFor="mt">Access token</label><input id="mt" name="token" type="password" className="input mono" autoComplete="off" maxLength={1000} required /></div>
              <button className="btn btn-orange" style={{ alignSelf: "flex-start" }}>Connect and check</button>
            </form>
          ) : <p className="small muted">Ask your franchise owner to connect the Facebook Page.</p>}
          <p className="tiny muted mt8">Ads, budgets and billing stay in your own Meta Ads Manager (<a href="https://adsmanager.facebook.com/" target="_blank" rel="noreferrer">open Ads Manager</a>). Add each campaign&apos;s spend under Campaigns &amp; links to see cost per lead and per shipping customer here.</p>
        </div>
      </>
    );
  }

  const fn = await funnel(f.id, r.range);
  const rows = [...fn.rows.filter((x) => x.leads || x.signups || x.spendPaise), fn.none];
  return (
    <>{head}
      <div className="row between wrap mb12" style={{ gap: 10 }}>
        <nav className="pills">{pnlPresets().map((p) => <Link key={p.label} className={p.qs === r.qs ? "pill on" : "pill"} href={`/franchise/marketing/${p.qs ? `?${p.qs}` : "?all=1"}`}>{p.label}</Link>)}</nav>
        <span className="tiny muted">Leads by date added, signups by join date (IST) · {r.label}</span>
      </div>
      <div className="grid2 mb12" style={{ alignItems: "start" }}>
        <div className="card" style={{ padding: 16 }}><h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Funnel</h2><FunnelBar r={fn.all} /></div>
        <div className="card" style={{ padding: 16 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Cost and return</h2>
          <dl className="kv-list">
            <dt>Ad spend</dt><dd>{money(fn.all.spendPaise)}</dd>
            <dt>Cost per lead</dt><dd>{money(costPer(fn.all.spendPaise, fn.all.leads))}</dd>
            <dt>Cost per signup</dt><dd>{money(costPer(fn.all.spendPaise, fn.all.signups))}</dd>
            <dt>Cost per shipping customer</dt><dd>{money(costPer(fn.all.spendPaise, fn.all.firstShipment))}</dd>
            <dt>Their freight (period)</dt><dd>{money(fn.all.revenuePaise)}</dd>
            <dt>Your margin on it</dt><dd className={fn.all.marginPaise - fn.all.spendPaise < 0 ? "red" : "green"}>{money(fn.all.marginPaise)} <span className="tiny muted">({fn.all.marginPaise - fn.all.spendPaise < 0 ? "below" : "above"} ad spend)</span></dd>
          </dl>
        </div>
      </div>
      <div className="card p0"><div className="card-h"><b>By campaign</b></div>
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Campaign</th><th>Leads</th><th>Signups</th><th>KYC</th><th>First shipment</th><th>Repeat</th><th>Spend</th><th>Per signup</th><th>Per shipper</th><th>Freight</th><th>Your margin</th></tr></thead>
          <tbody>{rows.map((x) => (
            <tr key={x.key}><td className="small"><b>{x.name}</b>{x.channel && <div className="tiny muted">{CHANNELS[x.channel as keyof typeof CHANNELS] ?? x.channel}</div>}</td>
              <td className="small">{x.leads}</td><td className="small">{x.signups}</td><td className="small">{x.kyc}</td><td className="small">{x.firstShipment}</td><td className="small">{x.repeat}</td>
              <td className="small">{money(x.spendPaise || null)}</td><td className="small">{money(costPer(x.spendPaise, x.signups))}</td><td className="small">{money(costPer(x.spendPaise, x.firstShipment))}</td>
              <td className="small">{money(x.revenuePaise)}</td><td className="small">{money(x.marginPaise)}</td></tr>
          ))}</tbody>
        </table></div>
        <p className="tiny muted" style={{ padding: "0 16px 12px" }}>Attribution: last campaign link clicked within 30 days before signup. Shipments count all shipments of those customers so far; freight and margin are for the chosen period.</p>
      </div>
    </>
  );
}
