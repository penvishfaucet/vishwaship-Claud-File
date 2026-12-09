import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Status, dDate } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { APPLICATION_NEXT, STATUS_LABEL } from "@/lib/team/transitions";
import { appBulkAction, candAddAction } from "@/server/team/actions";
import { can } from "@/server/team/authz";
import { listApplications } from "@/server/team/hiring/applications";
import { listOpenings } from "@/server/team/hiring/requisitions";
import { listDepartments } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

const STAGES = ["received", "screening", "shortlisted", "info_requested", "on_hold", "interviewing", "selected", "rejected", "withdrawn"];
const BOARD = ["received", "screening", "shortlisted", "interviewing", "selected"];
type SP = { ok?: string; err?: string; q?: string; status?: string; departmentId?: string; vacancyId?: string; view?: string; mine?: string; from?: string; to?: string };

export default async function Candidates({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("application", "view");
  const rows = await listApplications(ctx, { q: sp.q, status: sp.status, departmentId: sp.departmentId, vacancyId: sp.vacancyId, assignedToMe: sp.mine === "1",
    from: sp.from ? new Date(`${sp.from}T00:00:00+05:30`) : null, to: sp.to ? new Date(`${sp.to}T23:59:59+05:30`) : null });
  const deps = await listDepartments();
  const open = can(ctx, "application", "create") ? (await listOpenings(ctx)).filter((o) => o.v && ["open", "paused"].includes(o.v.status)) : [];
  const qs = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && !["ok", "err", "view"].includes(k)) as [string, string][]);
  const self = `/team/candidates/?${qs}${sp.view ? `&view=${sp.view}` : ""}`;
  const board = sp.view === "board";
  const canEdit = can(ctx, "application", "edit");
  return (
    <>
      <Head title="Candidates" sub={`${rows.length} shown. Every row says what happens next and who is responsible.`}>
        <Link className="tm-btn alt auto" href={`/team/candidates/?${qs}${board ? "" : "&view=board"}`}>{board ? "Table view" : "Board view"}</Link>
        {can(ctx, "application", "export") ? <a className="tm-btn alt auto" href={`/api/team/export/?kind=candidates&${qs}`}>Export CSV</a> : null}
      </Head>
      <Flash sp={sp} />
      <form className="tm-card tm-row" method="get" role="search">
        {sp.view ? <input type="hidden" name="view" value={sp.view} /> : null}
        <input type="search" name="q" defaultValue={sp.q} placeholder="Search name, email, mobile or reference" aria-label="Search candidates" style={{ flex: "2 1 220px" }} />
        <select name="status" defaultValue={sp.status ?? ""} aria-label="Stage" style={{ flex: "1 1 150px" }}><option value="">Any stage</option>{STAGES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select>
        <select name="departmentId" defaultValue={sp.departmentId ?? ""} aria-label="Department" style={{ flex: "1 1 150px" }}><option value="">All departments</option>{deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
        <label className="tm-small" style={{ flex: "1 1 130px" }}>Applied from<input type="date" name="from" defaultValue={sp.from} /></label>
        <label className="tm-small" style={{ flex: "1 1 130px" }}>Applied to<input type="date" name="to" defaultValue={sp.to} /></label>
        <label className="tm-check" style={{ margin: 0 }}><input type="checkbox" name="mine" value="1" defaultChecked={sp.mine === "1"} />Assigned to me</label>
        {sp.vacancyId ? <input type="hidden" name="vacancyId" value={sp.vacancyId} /> : null}
        <button className="tm-btn alt auto" type="submit">Filter</button>
        <Link className="tm-small" href="/team/candidates/">Clear</Link>
      </form>
      {open.length ? (
        <details className="tm-more"><summary>Add a candidate yourself (walk-in or referral)</summary>
          <form action={candAddAction}><Back value={self} />
            <div className="tm-grid">
              <Field label="Opening"><select name="vacancyId" required>{open.map((o) => <option key={o.v!.id} value={o.v!.id}>{o.r.title} — {o.d.name}</option>)}</select></Field>
              <Field label="Full name"><input type="text" name="name" required maxLength={100} /></Field>
              <Field label="Email"><input type="email" name="email" /></Field>
              <Field label="Mobile"><input type="tel" name="mobile" inputMode="numeric" /></Field>
            </div>
            <Field label="Note (internal)" hint="Give an email or a mobile number. The contact is marked “not verified” until the candidate confirms it."><input type="text" name="note" maxLength={300} /></Field>
            <button className="tm-btn" type="submit">Add candidate</button>
          </form>
        </details>
      ) : null}
      {!rows.length ? <Empty>{T.empty.candidates}</Empty> : board ? (
        <div className="tm-board" role="list" aria-label="Candidates by stage">
          {BOARD.map((s) => { const list = rows.filter((r) => r.app.status === s); return (
            <section className="tm-col" key={s} role="listitem" aria-label={STATUS_LABEL[s]}><h3><span>{STATUS_LABEL[s]}</span><span>{list.length}</span></h3>
              {list.slice(0, 50).map((r) => <Link className="tm-kcard" key={r.app.id} href={`/team/candidates/${r.app.id}/`}><b>{r.cand.name}</b><div className="tm-small tm-muted">{r.vac.title} · {r.dep.name}</div><div className="tm-small">{APPLICATION_NEXT[s]?.owner ? `Next: ${APPLICATION_NEXT[s].owner}` : ""}</div></Link>)}
              {!list.length ? <p className="tm-small tm-muted" style={{ margin: 6 }}>None</p> : null}
            </section>); })}
        </div>
      ) : (
        <form action={appBulkAction}><Back value={self} />
          <table className="tm-table"><thead><tr>{canEdit ? <th><span className="tm-skip">Select</span></th> : null}<th>Candidate</th><th>Opening</th><th>Stage</th><th>What happens next</th><th>Applied</th></tr></thead><tbody>
            {rows.map((r) => (
              <tr key={r.app.id}>
                {canEdit ? <td><input type="checkbox" name="ids" value={r.app.id} aria-label={`Select ${r.cand.name}`} style={{ width: 20, height: 20 }} /></td> : null}
                <td data-l="Candidate"><Link href={`/team/candidates/${r.app.id}/`}><b>{r.cand.name}</b></Link><div className="tm-small tm-muted">{r.app.referenceId}{r.app.duplicateOf ? " · " : ""}{r.app.duplicateOf ? <Status value="pending" label="Possible duplicate" /> : null}</div></td>
                <td data-l="Opening">{r.vac.title}<div className="tm-small tm-muted">{r.dep.name}</div></td>
                <td data-l="Stage"><Status value={r.app.status} /></td>
                <td data-l="Next" className="tm-small">{APPLICATION_NEXT[r.app.status]?.next}<div className="tm-muted">{APPLICATION_NEXT[r.app.status]?.owner}</div></td>
                <td data-l="Applied">{dDate(r.app.createdAt)}</td>
              </tr>))}
          </tbody></table>
          {canEdit ? <div className="tm-card tm-row" style={{ marginTop: 12 }}>
            <b>With the ticked candidates:</b>
            <select name="event" aria-label="Action for ticked candidates" style={{ maxWidth: 220 }}><option value="start_screening">Move to screening</option><option value="shortlist">Shortlist</option><option value="hold">Put on hold</option><option value="reject">Decline</option></select>
            <input type="text" name="reason" placeholder="Internal reason (needed to decline)" aria-label="Internal reason" style={{ flex: "1 1 220px" }} />
            <button className="tm-btn auto" type="submit">Apply</button>
          </div> : null}
        </form>
      )}
    </>
  );
}
