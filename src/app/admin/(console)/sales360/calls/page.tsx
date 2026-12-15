import Link from "next/link";
import { waited, telLink } from "@/lib/crm";
import { stageLabel } from "@/lib/sales360";
import { CALL_LISTS } from "@/lib/sales360-calls";
import { pageActor } from "@/server/sales360/actor";
import { callTracker } from "@/server/sales360/calls";
import { canSeeLead, isMgr } from "@/server/sales360/core";

export const dynamic = "force-dynamic";

/**
 * Sales360 → Call tracker (owner 2026-12-15): which open leads were called, which were not, and how long the uncalled
 * ones have waited. Counted from logged calls; every number opens the same list in the Lead Workspace.
 */
export default async function Calls() {
  const a = await pageActor();
  if (a.s360 === "finance") return <div className="s3-card"><p>The call tracker is for the sales team.</p></div>;
  const mgr = isMgr(a);
  const now = new Date();
  const { counts, people, waiting, names } = await callTracker(a, now);
  const href = (p: Record<string, string>) => `/admin/sales360/leads/?${new URLSearchParams({ stage: "open", ...p }).toString()}`;
  const tile = (n: number, label: string, to: Record<string, string>, warn = false) => <Link key={label} className={`s3-kpi ${warn && n ? "warn" : ""}`} href={href(to)}><b>{n.toLocaleString("en-IN")}</b><span>{label}</span></Link>;
  const cell = (n: number, to: Record<string, string>) => (n ? <Link className="link" href={href(to)}>{n}</Link> : <span className="s3-muted">0</span>);
  return (
    <>
      <div className="s3-top"><div><h2 style={{ margin: 0 }}>Call tracker</h2><p className="s3-sub">{counts.total.toLocaleString("en-IN")} open leads · tap a number to see those leads</p></div></div>
      <div className="s3-kpis four">
        {CALL_LISTS.map((x) => tile(counts.lists[x.key], x.label, { call: x.key }, x.key === "none" || x.key === "na"))}
      </div>
      <section className="s3-card" aria-label="Not called yet, by waiting time">
        <h2>Not called yet — waiting since the lead came</h2>
        <div className="s3w-calls" style={{ margin: 0 }}>
          {([["1d", "1+ day"], ["3d", "3+ days"], ["7d", "7+ days"], ["nc", "No call and no message"]] as const).map(([k, label]) =>
            <Link key={k} className="s3-chip" href={href({ call: "none", wait: k })}>{label} <b>{counts.wait[k]}</b></Link>)}
        </div>
      </section>
      {mgr && (
        <section className="s3-card" aria-label="Calls by salesman">
          <h2>Salesman-wise</h2>
          <div className="s3-wrap">
            <table className="s3-tbl">
              <thead><tr><th>Salesman</th>{CALL_LISTS.map((x) => <th key={x.key}>{x.label}</th>)}<th>Longest wait</th><th>Open leads</th></tr></thead>
              <tbody>{people.map((p) => (
                <tr key={p.id}><td><b>{p.name}</b></td>
                  {CALL_LISTS.map((x) => <td key={x.key} style={x.key === "none" && p.lists.none ? { fontWeight: 700 } : undefined}>{cell(p.lists[x.key], { owner: p.id, call: x.key })}</td>)}
                  <td style={p.oldest ? { color: "#b91c1c", whiteSpace: "nowrap" } : undefined}>{p.oldest ? waited(p.oldest, now) : "—"}</td><td>{cell(p.total, { owner: p.id })}</td></tr>
              ))}</tbody>
            </table>
          </div>
          {!people.length && <p className="s3-muted">No open leads.</p>}
        </section>
      )}
      <section className="s3-card" aria-label="Waiting longest">
        <h2>Waiting longest without a call</h2>
        {!waiting.length && <p className="s3-muted">Every open lead has been called. 🎉</p>}
        <ul className="s3-q" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {waiting.map((l) => (
            <li key={l.id}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Link href={`/admin/sales360/lead/${l.id}/`}><b>{l.name}</b>{l.company ? ` · ${l.company}` : ""}</Link>
                <div className="s3-muted"><b style={{ color: "#b91c1c" }}>Came {waited(l.createdAt, now)} ago</b> · {stageLabel(l.stage)} · {l.assignedTo ? `${names.get(l.assignedTo) ?? "Staff"}${l.assignedAt ? ` (assigned ${waited(l.assignedAt, now)} ago)` : ""}` : "Unassigned"} · {l.firstContactAt || l.firstMessagedAt ? "message sent" : "no message either"}</div>
              </div>
              {l.mobile && l.assignedTo && canSeeLead(a, l) && <a className="s3-btn sm" href={telLink(l.mobile)}>Call</a>}
            </li>
          ))}
        </ul>
        {counts.lists.none > waiting.length && <p style={{ margin: "10px 0 0" }}><Link className="link" href={href({ call: "none" })}>See all {counts.lists.none.toLocaleString("en-IN")}</Link></p>}
      </section>
      <p className="s3-muted">A call is counted when it is saved with its result (Connected, Not answered, Call back later …). The Call button alone does not count.</p>
    </>
  );
}
