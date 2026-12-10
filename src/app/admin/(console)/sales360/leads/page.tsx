import Link from "next/link";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { LeadTable } from "@/components/sales360/S360Client";
import { quickMessages } from "@/server/crm/leads";
import { pageActor } from "@/server/sales360/actor";
import { PAGE_SIZE, VIEWS, isMgr, listLeads, namesOf, salesPeople } from "@/server/sales360/core";
import { toRow } from "@/server/sales360/view";
import { LEAD_SOURCES, SOURCE_LABEL } from "@/lib/crm";
import { LOST_REASONS, QUALITIES, STAGES, SYSTEM_STAGES } from "@/lib/sales360";

export const dynamic = "force-dynamic";

type SP = { view?: string; q?: string; source?: string; stage?: string; quality?: string; owner?: string; from?: string; to?: string; page?: string; sort?: string };

/** Sales360 → All / New / Unassigned / My leads: filters, bulk assign, export (design p.3–4). */
export default async function Leads({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const a = await pageActor();
  const mgr = isMgr(a);
  const f = { ...sp, view: sp.view ?? (mgr ? "all" : "mine"), page: Number(sp.page) || 1 };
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
    return `/admin/sales360/leads/${s ? `?${s}` : ""}`;
  };
  const views = VIEWS.filter((v) => mgr || !["unassigned", "all"].includes(v.key));
  const exportHref = `/api/admin/sales360/export?${new URLSearchParams(Object.entries(f).filter(([k, v]) => k !== "page" && v) as Array<[string, string]>).toString()}`;
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>{VIEWS.find((v) => v.key === f.view)?.label ?? "Leads"}</h2><p className="s3-sub">{total.toLocaleString("en-IN")} lead(s)</p></div>
        <div className="row" style={{ gap: 8 }}>
          {mgr && <a className="s3-btn" href={exportHref}>Export CSV</a>}
          <a className="s3-btn pri" href="#add">+ Add lead</a>
        </div>
      </div>
      <nav className="s3-chips" aria-label="Lead views" style={{ marginBottom: 10 }}>
        {views.map((v) => <Link key={v.key} className={`s3-chip ${f.view === v.key ? "on" : ""}`} href={qs({ view: v.key, page: undefined })}>{v.label}</Link>)}
      </nav>
      <form className="s3-filters" action="/admin/sales360/leads/">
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
        <Link className="s3-btn" href={`/admin/sales360/leads/?view=${f.view}`}>Reset</Link>
      </form>
      <section className="s3-card" style={{ padding: 8 }}>
        <LeadTable rows={rows.map((l) => toRow(l, names, intro, now))} people={people.map((p) => ({ key: p.id, label: `${p.name} (${p.openLeads} open)` }))} manager={mgr}
          stages={STAGES.filter((s) => !SYSTEM_STAGES.includes(s.key)).map((s) => ({ key: s.key, label: s.label }))} lostReasons={LOST_REASONS.map((r) => ({ key: r.key, label: r.label }))} />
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
