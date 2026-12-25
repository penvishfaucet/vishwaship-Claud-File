import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { LeadTable } from "@/components/sales360/S360Client";
import { quickMessages } from "@/server/crm/leads";
import { pageActor } from "@/server/sales360/actor";
import { PAGE_SIZE, VIEWS, cadenceSettings, isMgr, listLeads, namesOf, salesPeople } from "@/server/sales360/core";
import { toRow } from "@/server/sales360/view";
import { LEAD_SOURCES, SOURCE_LABEL } from "@/lib/crm";
import { CALL_LISTS, WAIT_FILTERS, callListLabel, isCallList, isWait } from "@/lib/sales360-calls";
import { BOARD_STAGES, CLOSE_REASONS, FOLLOW_UP_PRESETS, OPEN_STAGES, QUALITIES, S360_OUTCOMES, STAGES, isStage, stageLabel } from "@/lib/sales360";
import { BUSINESS_TYPES, SELL_CHANNELS, SHIP_TYPES } from "@/lib/sales360-class";
import { TransferLeads } from "@/components/sales360/S360Transfer";
import { LeadWorkspace } from "@/components/sales360/S360Work";
import { FU_FILTERS, stageCounts } from "@/server/sales360/core";
import { callCounts } from "@/server/sales360/calls";
import { LISTS, isList, listCounts, listLabel } from "@/server/crm2/lists";
import { ListPicker } from "@/components/crm2/ListPicker";
import { workCards } from "@/server/sales360/work";

export const dynamic = "force-dynamic";

type SP = { list?: string; view?: string; q?: string; source?: string; stage?: string; quality?: string; owner?: string; from?: string; to?: string; page?: string; sort?: string;
  biz?: string; ship?: string; fu?: string; reason?: string; call?: string; wait?: string; table?: string };

/**
 * Sales360 → Lead Workspace (owner 2026-12-11): one row of step tabs with counts, two filters (business category,
 * shipping type) that work in every step, compact cards, Start Working. Managers can switch to the table for bulk work.
 */
export default async function Leads({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const a = await pageActor();
  if (sp.table === "1" && isMgr(a)) return <TableView sp={sp} a={a} />;
  // the plain list and the search are the Simple CRM now (owner 2026-12-26); filtered links from alerts still open here
  if (Object.keys(sp).every((k) => k === "q")) redirect(`/admin/sales360/simple/${sp.q ? `?q=${encodeURIComponent(sp.q)}` : ""}`);
  const mgr = isMgr(a);
  const list = isList(sp.list) ? sp.list : undefined; // ready list (counters, alerts): shows every step
  const stage = list ? "all" : isStage(sp.stage) || sp.stage === "open" || sp.stage === "all" ? sp.stage! : "new";
  const worked = stage !== "converted" && stage !== "closed" && stage !== "all"; // call lists are for leads still being worked
  const call = worked && isCallList(sp.call) ? sp.call : undefined;
  const wait = call === "none" && isWait(sp.wait) ? sp.wait : undefined;
  const f = { list, stage, biz: sp.biz, ship: sp.ship, fu: stage === "follow_up" ? sp.fu : undefined, reason: stage === "closed" ? sp.reason : undefined, q: sp.q,
    owner: mgr ? sp.owner : undefined, view: "all", page: Number(sp.page) || 1, call, wait,
    sort: call === "none" ? "waiting" : call === "later" ? "followup" : call ? "lastcall" : stage === "follow_up" ? "followup" : sp.sort };
  const [{ rows, total, page, pages }, counts, msgs, people, plan, noOwner, calls, ready] = await Promise.all([listLeads(a, f), stageCounts(a, { ...f, list: undefined }), quickMessages(), mgr ? salesPeople() : Promise.resolve([]), cadenceSettings(),
    mgr ? stageCounts(a, { ...f, owner: "none" }) : Promise.resolve({} as Record<string, number>), worked ? callCounts(a, f) : Promise.resolve(null), listCounts(a, { userId: mgr && sp.owner && sp.owner !== "none" ? sp.owner : undefined })]);
  const me = (a.name ?? "").trim().split(/\s+/)[0] || "Vishwaship team";
  const unassignedNew = noOwner.new ?? 0;
  const names = await namesOf(rows.map((r) => r.assignedTo));
  const intro = msgs.find((m) => m.key === "intro")?.text ?? "";
  const cards = await workCards(a, rows, names, intro);
  const keep = { biz: sp.biz, ship: sp.ship, q: sp.q, owner: mgr ? sp.owner : undefined };
  const href = (patch: Record<string, string | number | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...keep, list, stage: list ? undefined : stage, fu: f.fu, call, wait, ...patch })) if (v !== undefined && v !== "" && !(k === "page" && Number(v) <= 1)) u.set(k, String(v));
    return `/admin/sales360/leads/?${u.toString()}`;
  };
  const clean = { list: undefined, fu: undefined, reason: undefined, call: undefined, wait: undefined, page: undefined };
  const stepName = stage === "open" ? "All open" : stage === "all" ? "All leads" : stageLabel(stage);
  const exportQs = new URLSearchParams(Object.entries({ ...keep, list, stage, fu: f.fu, reason: f.reason, call, wait }).filter(([, v]) => v) as Array<[string, string]>).toString();
  const ord = ["1st", "2nd", "3rd", "4th", "5th", "6th"];
  const messages = msgs.filter((m) => m.text.trim()).slice(0, 6).map((m, i) => ({ key: m.key, label: `${ord[i]} message · ${m.label}`, text: m.text }));
  const closedCount = counts.closed ?? 0;
  const allCount = Object.values(counts).reduce((n, x) => n + x, 0), wonCount = counts.converted ?? 0;
  return (
    <>
      <p className="s3w-total"><b>{allCount.toLocaleString("en-IN")}</b> total leads{keep.biz || keep.ship || keep.q || keep.owner ? " (with these filters)" : " till today"} · <b>{wonCount.toLocaleString("en-IN")}</b> converted{allCount ? ` (${Math.round((wonCount / allCount) * 1000) / 10}%)` : ""} · <b>{OPEN_STAGES.reduce((n, s) => n + (counts[s] ?? 0), 0).toLocaleString("en-IN")}</b> open · <b>{closedCount.toLocaleString("en-IN")}</b> closed</p>
      <nav className="s3w-tabs" aria-label="Sales steps">
        <Link className={`s3w-tab ${stage === "all" && !list ? "on" : ""}`} href={href({ stage: "all", ...clean })} aria-current={stage === "all" ? "page" : undefined}>All leads <b>{allCount}</b></Link>
        <Link className={`s3w-tab ${stage === "open" ? "on" : ""}`} href={href({ stage: "open", ...clean })} aria-current={stage === "open" ? "page" : undefined}>All open <b>{OPEN_STAGES.reduce((n, s) => n + (counts[s] ?? 0), 0)}</b></Link>
        {BOARD_STAGES.map((s) => <Link key={s} className={`s3w-tab ${stage === s ? "on" : ""}`} href={href({ stage: s, ...clean })} aria-current={stage === s ? "page" : undefined}>{stageLabel(s)} <b>{counts[s] ?? 0}</b></Link>)}
        <details className="s3w-closed">
          <summary className={`s3w-tab ${stage === "closed" ? "on" : ""}`}>Closed <b>{closedCount}</b> ▾</summary>
          <div className="s3w-menu">
            <Link href={href({ stage: "closed", ...clean })}>All closed ({closedCount})</Link>
            {CLOSE_REASONS.map((r) => <Link key={r.key} href={href({ stage: "closed", ...clean, reason: r.key })}>{r.label}</Link>)}
          </div>
        </details>
      </nav>
      <ListPicker on={list ?? ""} keep={Object.fromEntries(Object.entries(keep).filter(([, v]) => v) as Array<[string, string]>)} lists={LISTS.filter((x) => x.key in ready).map((x) => ({ key: x.key, label: x.label, group: x.group, n: ready[x.key] }))} />
      <form className="s3w-filters" action="/admin/sales360/leads/">
        {list ? <input type="hidden" name="list" value={list} /> : <input type="hidden" name="stage" value={stage} />}
        {f.fu && <input type="hidden" name="fu" value={f.fu} />}
        {f.reason && <input type="hidden" name="reason" value={f.reason} />}
        {call && <input type="hidden" name="call" value={call} />}
        {wait && <input type="hidden" name="wait" value={wait} />}
        <select className="select" name="biz" defaultValue={sp.biz ?? ""} aria-label="Business category">
          <option value="">All businesses</option>
          <optgroup label="Business type">{BUSINESS_TYPES.map((b) => <option key={b.key} value={`b:${b.key}`}>{b.label}</option>)}</optgroup>
          <optgroup label="Sells on">{SELL_CHANNELS.map((c) => <option key={c.key} value={`c:${c.key}`}>{c.label}</option>)}</optgroup>
        </select>
        <select className="select" name="ship" defaultValue={sp.ship ?? ""} aria-label="Shipping type">
          <option value="">All shipping</option>{SHIP_TYPES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <input className="input" name="q" defaultValue={sp.q ?? ""} placeholder="Search name / mobile" aria-label="Search" />
        {mgr && <select className="select" name="owner" defaultValue={sp.owner ?? ""} aria-label="Executive"><option value="">All executives</option><option value="none">Unassigned</option>{people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
        <button className="s3-btn">Apply</button>
      </form>
      {stage === "follow_up" && (
        <nav className="s3-chips" aria-label="Follow-up time" style={{ margin: "0 0 10px" }}>
          <Link className={`s3-chip ${!f.fu ? "on" : ""}`} href={href({ fu: undefined })}>All</Link>
          {FU_FILTERS.map((x) => <Link key={x.key} className={`s3-chip ${f.fu === x.key ? "on" : ""}`} href={href({ fu: x.key })}>{x.label}</Link>)}
        </nav>
      )}
      {calls && (
        <nav className="s3w-calls" aria-label="Call lists">
          <span className="s3-muted">📞 Calls</span>
          <Link className={`s3-chip ${!call ? "on" : ""}`} href={href({ call: undefined, wait: undefined })}>All <b>{calls.total}</b></Link>
          {CALL_LISTS.filter((x) => !["c4", "c5"].includes(x.key) || calls.lists[x.key] > 0 || call === x.key).map((x) => (
            <Link key={x.key} className={`s3-chip cl-${x.key} ${call === x.key ? "on" : ""}`} href={href({ call: x.key, wait: undefined })} aria-current={call === x.key ? "true" : undefined}>{x.label} <b>{calls.lists[x.key]}</b></Link>
          ))}
        </nav>
      )}
      {calls && call === "none" && (
        <nav className="s3w-calls" aria-label="Waiting since">
          <span className="s3-muted">⏳ Waiting</span>
          <Link className={`s3-chip ${!wait ? "on" : ""}`} href={href({ wait: undefined })}>All <b>{calls.lists.none}</b></Link>
          {WAIT_FILTERS.map((x) => <Link key={x.key} className={`s3-chip ${wait === x.key ? "on" : ""}`} href={href({ wait: x.key })}>{x.label} <b>{calls.wait[x.key] ?? 0}</b></Link>)}
        </nav>
      )}
      <div className="s3w-bar">
        <span className="s3-muted">{total.toLocaleString("en-IN")} in {list ? listLabel(list) : stage === "closed" && f.reason ? `Closed · ${CLOSE_REASONS.find((r) => r.key === f.reason)?.label}` : stepName}{call ? ` · ${callListLabel(call)}` : ""}</span>
        <span className="row" style={{ gap: 6 }}>
          {mgr && <TransferLeads />}
          {mgr && <a className="s3-btn sm" href={`/api/admin/sales360/export?${exportQs}`}>Export XLSX</a>}
          {mgr && <Link className="s3-btn sm" href="/admin/sales360/leads/?table=1">Table view</Link>}
          <a className="s3-btn sm pri" href="/admin/sales360/leads/?table=1#add">+ Lead</a>
        </span>
      </div>
      {mgr && unassignedNew > 0 && stage !== "new" && (
        <p className="s3w-unassigned-bar" role="status">⚠ <b>{unassignedNew} new lead{unassignedNew === 1 ? "" : "s"} not assigned yet.</b> Assign each new lead to a salesman first — he sees it only after that.{" "}
          <Link className="s3-btn sm pri" href={href({ stage: "new", ...clean, owner: "none" })}>Show unassigned</Link></p>
      )}
      <LeadWorkspace key={exportQs} filter={mgr ? Object.fromEntries(new URLSearchParams(exportQs)) : undefined} cards={cards} total={total} showOwner={mgr} people={mgr ? people.map((x) => ({ key: x.id, label: `${x.name} (${x.openLeads} open)` })) : []}
        callView={!!call} planMessages={plan.messages.map((m) => m.text)} me={me}
        stages={STAGES.filter((s) => s.key !== "closed").map((s) => ({ key: s.key, label: s.label }))} closeReasons={CLOSE_REASONS.map((r) => ({ key: r.key, label: r.label }))}
        outcomes={S360_OUTCOMES.map((o) => ({ key: o.key, label: o.label, connected: o.connected }))} presets={FOLLOW_UP_PRESETS.map((x) => ({ key: x.key, label: x.label }))}
        messages={messages} priorities={QUALITIES.map((q) => ({ key: q.key, label: q.label }))} />
      {pages > 1 && (
        <div className="row" style={{ justifyContent: "center", padding: 8, gap: 6 }}>
          {page > 1 && <Link className="s3-btn sm" href={href({ fu: f.fu, reason: f.reason, page: page - 1 })}>‹ Previous</Link>}
          <span className="s3-muted">Page {page} of {pages}</span>
          {page < pages && <Link className="s3-btn sm" href={href({ fu: f.fu, reason: f.reason, page: page + 1 })}>Next ›</Link>}
        </div>
      )}
    </>
  );
}

/** The old table (bulk assign / bulk move) for managers. */
async function TableView({ sp, a }: { sp: SP; a: Awaited<ReturnType<typeof pageActor>> }) {
  const mgr = isMgr(a);
  const f = { ...sp, table: undefined, view: sp.view ?? (mgr ? "all" : "mine"), page: Number(sp.page) || 1 };
  const [{ rows, total, page, pages }, people, msgs] = await Promise.all([listLeads(a, f), mgr ? salesPeople() : Promise.resolve([]), quickMessages()]);
  const names = await namesOf(rows.map((r) => r.assignedTo));
  const intro = msgs.find((m) => m.key === "intro")?.text ?? "";
  const now = new Date();
  const qs = (patch: Record<string, string | number | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...patch })) {
      if (v === undefined || v === "" || (k === "page" && Number(v) <= 1)) continue;
      u.set(k, String(v));
    }
    const s = u.toString();
    return `/admin/sales360/leads/?table=1${s ? `&${s}` : ""}`;
  };
  const views = VIEWS.filter((v) => mgr || !["unassigned", "all"].includes(v.key));
  const exportHref = `/api/admin/sales360/export?${new URLSearchParams(Object.entries(f).filter(([k, v]) => k !== "page" && k !== "table" && v) as Array<[string, string]>).toString()}`;
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>{VIEWS.find((v) => v.key === f.view)?.label ?? "Leads"}</h2><p className="s3-sub">{total.toLocaleString("en-IN")} lead(s)</p></div>
        <div className="row" style={{ gap: 8 }}>
          {mgr && <a className="s3-btn" href={exportHref}>Export XLSX</a>}
          {mgr && <a className="s3-btn" href={`${exportHref}&format=csv`}>CSV</a>}
          <Link className="s3-btn" href="/admin/sales360/leads/">Workspace</Link>
          <a className="s3-btn pri" href="#add">+ Add lead</a>
        </div>
      </div>
      <nav className="s3-chips" aria-label="Lead views" style={{ marginBottom: 10 }}>
        {views.map((v) => <Link key={v.key} className={`s3-chip ${f.view === v.key ? "on" : ""}`} href={qs({ view: v.key, page: undefined })}>{v.label}</Link>)}
      </nav>
      <form className="s3-filters" action="/admin/sales360/leads/">
        <input type="hidden" name="table" value="1" />
        <input type="hidden" name="view" value={f.view} />
        <div className="field"><label htmlFor="f-q">Search</label><input id="f-q" className="input" name="q" defaultValue={sp.q ?? ""} placeholder="Name or mobile…" /></div>
        <div className="field"><label htmlFor="f-src">Source</label><select id="f-src" className="select" name="source" defaultValue={sp.source ?? ""}><option value="">All sources</option>{LEAD_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}</select></div>
        <div className="field"><label htmlFor="f-st">Stage</label><select id="f-st" className="select" name="stage" defaultValue={sp.stage ?? ""}><option value="">All stages</option>{STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></div>
        <div className="field"><label htmlFor="f-ql">Quality</label><select id="f-ql" className="select" name="quality" defaultValue={sp.quality ?? ""}><option value="">All</option>{QUALITIES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></div>
        {mgr && <div className="field"><label htmlFor="f-ow">Owner</label><select id="f-ow" className="select" name="owner" defaultValue={sp.owner ?? ""}><option value="">All owners</option><option value="none">Unassigned</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
        <div className="field"><label htmlFor="f-from">From</label><input id="f-from" className="input" type="date" name="from" defaultValue={sp.from ?? ""} /></div>
        <div className="field"><label htmlFor="f-to">To</label><input id="f-to" className="input" type="date" name="to" defaultValue={sp.to ?? ""} /></div>
        <div className="field"><label htmlFor="f-sort">Sort</label><select id="f-sort" className="select" name="sort" defaultValue={sp.sort ?? ""}><option value="">Newest</option><option value="score">Best score</option><option value="followup">Follow-up time</option></select></div>
        <button className="s3-btn">Apply</button>
        <Link className="s3-btn" href={`/admin/sales360/leads/?table=1&view=${f.view}`}>Reset</Link>
      </form>
      <section className="s3-card" style={{ padding: 8 }}>
        <LeadTable rows={rows.map((l) => toRow(l, names, intro, now))} people={people.map((p) => ({ key: p.id, label: `${p.name} (${p.openLeads} open)` }))} manager={mgr}
          stages={STAGES.filter((s) => s.key !== "converted").map((s) => ({ key: s.key, label: s.label }))} lostReasons={CLOSE_REASONS.map((r) => ({ key: r.key, label: r.label }))} />
        <div className="row" style={{ justifyContent: "space-between", padding: 8, gap: 8 }}>
          <span className="s3-muted">Showing {total ? (page - 1) * PAGE_SIZE + 1 : 0}–{Math.min(total, page * PAGE_SIZE)} of {total.toLocaleString("en-IN")}</span>
          <span className="row" style={{ gap: 6 }}>
            {page > 1 && <Link className="s3-btn sm" href={qs({ page: page - 1 })}>‹ Previous</Link>}
            {page < pages && <Link className="s3-btn sm" href={qs({ page: page + 1 })}>Next ›</Link>}
          </span>
        </div>
      </section>
      <section className="s3-card" id="add" aria-label="Add lead">
        <h2>Add a lead</h2>
        <p className="s3-muted" style={{ marginTop: -4 }}>The same mobile or email as an open lead is not added twice — you are told which lead it is.</p>
        <AdminOpForm endpoint="/api/admin/crm" op="create" submit="Add lead" resetOnSuccess fields={[
          { name: "name", label: "Name", required: true }, { name: "mobile", label: "Mobile", type: "tel" }, { name: "email", label: "Email", type: "email" },
          { name: "company", label: "Business" }, { name: "city", label: "City" }, { name: "volume", label: "Monthly orders" },
          { name: "source", label: "Source", type: "select", value: "manual", options: LEAD_SOURCES.map((s) => [s, SOURCE_LABEL[s]] as [string, string]) },
          ...(mgr ? [{ name: "assignedTo", label: "Owner", type: "select" as const, value: "", options: [["", "— Unassigned —"] as [string, string], ...people.map((p) => [p.id, p.name] as [string, string])] }] : []),
          { name: "note", label: "Note", type: "textarea" },
        ]} />
      </section>
    </>
  );
}
