import Link from "next/link";
import { Empty, Flash, Head, Status, dDate } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { listStaffingRequests, STAFFING_STATUS } from "@/server/team/work/staffing";

const TONE: Record<string, string> = { submitted: "pending", hr_accepted: "on_hold", completed: "approved", rejected: "rejected", cancelled: "cancelled" };

export default async function Staffing({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; status?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("staffing", "view");
  const rows = await listStaffingRequests(ctx, { status: sp.status });
  return (
    <>
      <Head title="Add Staff" sub="Ask HR for a new person or for a transfer. HR handles the checks; nothing changes until the right person approves.">
        <Link className="tm-btn alt auto" href="/team/staffing/">Open</Link><Link className="tm-btn alt auto" href="/team/staffing/?status=closed">Closed</Link>
        {can(ctx, "staffing", "create") ? <Link className="tm-btn auto" href="/team/staffing/new/">New request</Link> : null}
      </Head>
      <Flash sp={sp} />
      {rows.length ? (
        <table className="tm-table"><thead><tr><th>Person</th><th>Kind</th><th>Department</th><th>Status</th><th>What happens next</th><th>Raised</th></tr></thead><tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td data-l="Person"><Link href={`/team/staffing/${r.id}/`}><b>{r.personName}</b></Link><div className="tm-small tm-muted">{r.number} · {r.roleTitle}</div></td>
              <td data-l="Kind">{r.kind === "transfer" ? "Transfer" : "New hire"}</td>
              <td data-l="Department">{r.department}</td>
              <td data-l="Status"><Status value={TONE[r.status]} label={STAFFING_STATUS[r.status]?.label ?? r.status} /></td>
              <td data-l="Next" className="tm-small">{r.status === "completed" && r.kind === "new_hire" ? "HR takes the candidate through interview, offer and joining." : STAFFING_STATUS[r.status]?.next}</td>
              <td data-l="Raised">{dDate(r.createdAt)}<div className="tm-small tm-muted">{r.requestedByName}</div></td>
            </tr>))}
        </tbody></table>
      ) : <Empty action={can(ctx, "staffing", "create") ? { href: "/team/staffing/new/", label: "New request" } : undefined}>No Add Staff requests here.</Empty>}
    </>
  );
}
