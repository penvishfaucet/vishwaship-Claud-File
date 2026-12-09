import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Status } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { attendanceCorrectAction, checkInAction, checkOutAction } from "@/server/team/work-actions";
import { ATTENDANCE_STATUSES, attendanceExceptions, canCorrectAttendance, canSeeTeamAttendance, monthAttendance, teamAttendanceToday, todayAttendance } from "@/server/team/work/attendance";
import { istDay } from "@/server/team/work/core";

const LABEL: Record<string, string> = { present: "Present", half_day: "Half day", absent: "Absent", leave: "On leave" };
const TONE: Record<string, string> = { present: "approved", half_day: "on_hold", absent: "rejected", leave: "pending" };
const time = (d: Date | null | undefined) => (d ? d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }) : "—");
const nice = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "2-digit", month: "short" });

export default async function Attendance({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; month?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("attendance", "view");
  const today = istDay(new Date());
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const [mine, a] = [await monthAttendance(ctx, ctx.userId, month), await todayAttendance(ctx.userId)];
  const team = canSeeTeamAttendance(ctx) ? (await teamAttendanceToday(ctx)).filter((p) => p.userId !== ctx.userId) : [];
  const exceptions = team.length ? await attendanceExceptions(team.filter((p) => p.today?.status !== "leave")) : [];
  const correct = canCorrectAttendance(ctx) && !ctx.preview;
  return (
    <>
      <Head title="Attendance" sub="Check in when you start and check out when you finish. Working days are Monday to Saturday.">
        {can(ctx, "attendance", "export") ? <a className="tm-btn alt auto" href={`/api/team/export/?kind=payroll-inputs&month=${month}`}>Download month for payroll (CSV)</a> : null}
      </Head>
      <Flash sp={sp} />
      {can(ctx, "attendance", "create") && !ctx.preview ? (
        <section className="tm-card" aria-labelledby="h-today"><h2 id="h-today">Today</h2>
          {a?.status === "leave" ? <p>You are on approved leave today.</p>
            : !a?.checkInAt ? <form action={checkInAction} className="tm-row"><Back value="/team/attendance/" /><p style={{ flex: "1 1 200px", margin: 0 }}>You have not checked in yet.</p><button className="tm-btn auto" type="submit">Check in</button></form>
            : !a.checkOutAt ? <form action={checkOutAction} className="tm-row"><Back value="/team/attendance/" /><p style={{ flex: "1 1 200px", margin: 0 }}>Checked in at {time(a.checkInAt)}.</p><button className="tm-btn alt auto" type="submit">Check out</button></form>
            : <p>Checked in at {time(a.checkInAt)}, checked out at {time(a.checkOutAt)}.</p>}
          <p className="tm-small tm-muted">Forgot to check in or out? Raise a request to HR from <Link href="/team/me/?tab=requests">My profile</Link>. Need a day off? <Link href="/team/leave/">Ask for leave</Link>.</p>
        </section>) : null}
      <section className="tm-card" aria-labelledby="h-month"><h2 id="h-month">My month</h2>
        <form method="get" className="tm-row"><input type="month" name="month" defaultValue={month} aria-label="Month" style={{ maxWidth: 200 }} /><button className="tm-btn alt auto" type="submit">Show</button></form>
        {mine.length ? <table className="tm-table"><thead><tr><th>Day</th><th>Status</th><th>In</th><th>Out</th><th>Note</th></tr></thead><tbody>
          {mine.map((r) => <tr key={r.id}><td data-l="Day">{nice(r.day)}</td><td data-l="Status"><Status value={TONE[r.status]} label={LABEL[r.status] ?? r.status} /></td><td data-l="In">{time(r.checkInAt)}</td><td data-l="Out">{time(r.checkOutAt)}</td><td data-l="Note" className="tm-small">{r.source === "hr" ? `Corrected by HR: ${r.note ?? ""}` : r.source === "leave" ? "Approved leave" : ""}</td></tr>)}
        </tbody></table> : <p className="tm-muted">No attendance recorded in this month.</p>}
      </section>
      {canSeeTeamAttendance(ctx) ? (
        <section className="tm-card" aria-labelledby="h-team"><h2 id="h-team">Team today</h2>
          {exceptions.length ? <div className="tm-next"><b>Needs a look:</b> {exceptions.slice(0, 8).map((e) => `${e.name} (${e.label.toLowerCase()}${e.day !== today ? `, ${nice(e.day)}` : ""})`).join("; ")}{exceptions.length > 8 ? ` and ${exceptions.length - 8} more` : ""}.</div> : null}
          {team.length ? <table className="tm-table"><thead><tr><th>Person</th><th>Today</th><th>In</th><th>Out</th></tr></thead><tbody>
            {team.map((p) => <tr key={p.userId}><td data-l="Person">{p.name}</td><td data-l="Today">{p.today ? <Status value={TONE[p.today.status]} label={LABEL[p.today.status] ?? p.today.status} /> : <Status value="draft" label="Not checked in" />}</td><td data-l="In">{time(p.today?.checkInAt)}</td><td data-l="Out">{time(p.today?.checkOutAt)}</td></tr>)}
          </tbody></table> : <Empty>Nobody else is in your view yet.</Empty>}
          {correct && team.length ? (
            <details className="tm-more"><summary>Correct a day (HR)</summary>
              <form action={attendanceCorrectAction}><Back value="/team/attendance/" />
                <div className="tm-row">
                  <Field label="Person"><select name="userId" required>{team.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select></Field>
                  <Field label="Day"><input type="date" name="day" required max={today} defaultValue={today} /></Field>
                  <Field label="Set to"><select name="status" required>{ATTENDANCE_STATUSES.map((s) => <option key={s} value={s}>{LABEL[s]}</option>)}</select></Field>
                </div>
                <Field label="Why" hint="Kept in the record and in the audit log."><input type="text" name="note" required maxLength={300} /></Field>
                <button className="tm-btn auto" type="submit">Save correction</button>
              </form>
            </details>) : null}
        </section>) : null}
    </>
  );
}
