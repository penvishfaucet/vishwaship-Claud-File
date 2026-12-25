import Link from "next/link";
import { rupees } from "@/components/admin/MonthDays";
import { hm, isMonth, istDate, monthLabel, shiftMonth } from "@/lib/staff-pay";
import { requireStaff } from "@/server/auth/session";
import { payMonths, people } from "@/server/staff-attendance";

export const dynamic = "force-dynamic";
export const metadata = { title: "Salary — Vishwaship Admin" };

/** Salary of everybody for one month, worked out from the attendance. Owner only. */
export default async function Salary({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  await requireStaff("staff.manage");
  const sp = await searchParams, now = istDate(new Date()).slice(0, 7), month = sp.month && isMonth(sp.month) && sp.month <= now ? sp.month : now;
  const [rows, all] = await Promise.all([payMonths(month), people()]);
  const waiting = all.filter((p) => p.active && p.role !== "owner" && !p.attendanceFrom), total = rows.reduce((t, r) => t + r.totalPaise, 0), open = rows.filter((r) => r.status !== "paid").reduce((t, r) => t + r.totalPaise, 0);
  return (
    <>
      <div className="page-h"><h1>Salary</h1></div>
      <div className="row wrap mb12" style={{ gap: 8, alignItems: "center" }}><Link className="btn btn-sm btn-outline" href={`/admin/salary/?month=${shiftMonth(month, -1)}`}>Previous month</Link><b>{monthLabel(month)}</b>{month < now && <Link className="btn btn-sm btn-outline" href={`/admin/salary/?month=${shiftMonth(month, 1)}`}>Next month</Link>}</div>
      <ul className="hr-counts"><li><b>{rupees(total)}</b>salary this month</li><li><b>{rupees(open)}</b>not paid yet</li></ul>
      {month === now && rows.length > 0 && <p className="small muted">This month is still running: the amounts assume that everybody comes on time on the days that are left.</p>}
      {!rows.length ? <p className="card hr-sec small">No salary for this month. It starts when a staff member signs the agreement with their pay terms.</p> : (
        <div className="card p0 tbl-wrap"><table className="tbl"><thead><tr><th>Name</th><th>Present</th><th>Absent</th><th>Late / early</th><th>Salary</th><th>Cuts</th><th>To pay</th><th>Status</th><th></th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.person.userId}><td><b>{r.person.name}</b><br /><span className="small muted">{r.person.code}</span></td><td>{r.pay.present}{r.pay.half ? ` + ${r.pay.half} half` : ""}</td><td>{r.pay.leaveUsed}{r.pay.leaveCut ? ` (${r.pay.leaveCut} cut)` : ""}</td><td>{hm(r.pay.lateMin + r.pay.earlyMin)}{r.pay.noExit ? <><br /><span className="hr-bad small">{r.pay.noExit} exit missing</span></> : ""}</td>
              <td>{rupees(r.pay.salaryPaise)}</td><td>{rupees(-(r.pay.leaveCutPaise + r.pay.lateCutPaise))}</td><td><b>{rupees(r.totalPaise)}</b></td><td><span className={`chip ${r.status === "paid" ? "c-active" : r.status === "closed" ? "c-in_transit" : "c-normal"}`}>{r.status === "paid" ? "Paid" : r.status === "closed" ? "To pay" : r.ended ? "To check" : "Running"}</span></td><td><Link className="btn btn-sm btn-outline" href={`/admin/salary/${r.person.userId}/?month=${month}`}>Open</Link></td></tr>
          ))}</tbody></table></div>
      )}
      {waiting.length > 0 && <p className="small muted mt16">Not started yet (agreement not signed): {waiting.map((p) => p.name).join(", ")}</p>}
      <p className="small muted mt16">Sales commission is not in these amounts: it is paid in <Link className="link" href="/admin/crm/sales/">Sales Team</Link>. PF, ESI and income tax (TDS) are not worked out here.</p>
    </>
  );
}
