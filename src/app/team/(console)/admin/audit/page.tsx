import { Empty, Flash, Head, dDateTime } from "@/components/team/ui";
import { PROTECTED_FIELDS } from "@/lib/team/permissions";
import { T } from "@/lib/team/strings";
import { auditList, sensitiveViewList } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

const AREAS = ["requisition", "application", "interview", "offer", "signature", "kyc", "employee", "permission", "department", "approval", "template", "automation", "security", "report"];
const show = (v: unknown) => (v == null ? "" : JSON.stringify(v).slice(0, 220));
export default async function Audit({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; q?: string; action?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("audit", "view");
  const [rows, views] = [await auditList(ctx, sp), await sensitiveViewList(ctx)];
  return (
    <>
      <Head title="Audit log" sub="Who did what, when, and the state before and after. Entries cannot be edited or deleted." />
      <Flash sp={sp} />
      <form className="tm-card tm-row" method="get" role="search"><input type="search" name="q" defaultValue={sp.q} placeholder="Search person, record or reason" aria-label="Search the audit log" style={{ flex: "2 1 220px" }} />
        <select name="action" defaultValue={sp.action ?? ""} aria-label="Area" style={{ flex: "1 1 160px" }}><option value="">All areas</option>{AREAS.map((a) => <option key={a} value={a}>{a}</option>)}</select><button className="tm-btn alt auto">Filter</button></form>
      {rows.length ? <table className="tm-table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Record</th><th>Before → after</th><th>Reason</th></tr></thead><tbody>
        {rows.map(({ a, actor }) => <tr key={a.id}><td data-l="When">{dDateTime(a.createdAt)}</td><td data-l="Who">{actor ?? a.actorKind}</td><td data-l="What">{a.action.replace(/[._]/g, " ")}</td><td data-l="Record" className="tm-small">{a.targetType} {a.targetId}</td>
          <td data-l="Change" className="tm-small" style={{ overflowWrap: "anywhere" }}>{show(a.before)}{a.before || a.after ? " → " : ""}{show(a.after)}</td><td data-l="Reason" className="tm-small">{a.reason ?? ""}</td></tr>)}
      </tbody></table> : <Empty>{T.empty.audit}</Empty>}
      <section className="tm-card" style={{ marginTop: 14 }}><h2>Views of protected information</h2>
        {views.length ? <ul className="tm-time">{views.map(({ v, who }) => <li key={v.id}><b>{who ?? "—"}</b> saw {PROTECTED_FIELDS.find((f) => f.key === v.field)?.label ?? v.field}<div className="tm-small tm-muted">{dDateTime(v.createdAt)} · {v.recordType} {v.recordId}</div></li>)}</ul> : <p className="tm-muted">Nobody has opened salary, KYC or bank details yet.</p>}
      </section>
    </>
  );
}
