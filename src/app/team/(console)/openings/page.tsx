import Link from "next/link";
import { Empty, Flash, Head, Status, dDate } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { STATUS_LABEL } from "@/lib/team/transitions";
import { can } from "@/server/team/authz";
import { EMPLOYMENT_LABEL, listOpenings } from "@/server/team/hiring/requisitions";
import { listDepartments } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

const STATUSES = ["draft", "submitted", "changes_requested", "approved", "rejected", "closed"];
const NEXT: Record<string, string> = { draft: "Requester sends it for approval", submitted: "Super Admin approves headcount", changes_requested: "Requester edits and sends again", approved: "HR publishes the vacancy and shares the link", rejected: "Nothing more", closed: "Nothing more" };

export default async function Openings({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; q?: string; status?: string; departmentId?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("requisition", "view");
  const [rows, deps] = [await listOpenings(ctx, sp), await listDepartments()];
  return (
    <>
      <Head title="Openings" sub="Hiring requests and the vacancies published from them.">
        {can(ctx, "requisition", "create") ? <Link className="tm-btn auto" href="/team/openings/new/">New hiring request</Link> : null}
      </Head>
      <Flash sp={sp} />
      <form className="tm-card tm-row" method="get" role="search">
        <input type="search" name="q" defaultValue={sp.q} placeholder="Search role, number or location" aria-label="Search openings" style={{ flex: "2 1 220px" }} />
        <select name="status" defaultValue={sp.status ?? ""} aria-label="Status" style={{ flex: "1 1 150px" }}><option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s] ?? s}</option>)}</select>
        <select name="departmentId" defaultValue={sp.departmentId ?? ""} aria-label="Department" style={{ flex: "1 1 150px" }}><option value="">All departments</option>{deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
        <button className="tm-btn alt auto" type="submit">Filter</button>
      </form>
      {rows.length ? (
        <table className="tm-table"><thead><tr><th>Role</th><th>Department</th><th>Positions</th><th>Status</th><th>What happens next</th><th>Target date</th></tr></thead><tbody>
          {rows.map(({ r, v, d }) => (
            <tr key={r.id}>
              <td data-l="Role"><Link href={`/team/openings/${r.id}/`}><b>{r.title}</b></Link><div className="tm-small tm-muted">{r.number} · {EMPLOYMENT_LABEL[r.employmentType]}{r.location ? ` · ${r.location}` : ""}</div></td>
              <td data-l="Department">{d.name}</td>
              <td data-l="Positions">{v ? `${v.filled} of ${v.openings} filled` : r.headcount}</td>
              <td data-l="Status"><Status value={r.status} />{v ? <> <Status value={v.status} label={`Vacancy: ${v.status}`} /></> : null}</td>
              <td data-l="Next" className="tm-small">{v ? (v.status === "open" ? "Candidates apply through the link" : v.status === "paused" ? "HR resumes or closes" : "Nothing more") : NEXT[r.status]}</td>
              <td data-l="Target date">{dDate(r.targetDate)}</td>
            </tr>))}
        </tbody></table>
      ) : <Empty action={can(ctx, "requisition", "create") ? { href: "/team/openings/new/", label: "New hiring request" } : undefined}>{T.empty.openings}</Empty>}
    </>
  );
}
