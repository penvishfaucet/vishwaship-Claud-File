import Link from "next/link";
import { Back, Field, Flash, Head, Next, Status, dDate } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { leaveCancelAction, leaveRequestAction } from "@/server/team/work-actions";
import { istAt, istDay, memberOf, namesOf } from "@/server/team/work/core";
import { leaveBalances, MANAGER_LIMIT_HALF_DAYS, myLeave, teamLeave } from "@/server/team/work/leave";

const TONE: Record<string, string> = { pending: "pending", approved: "approved", rejected: "rejected", cancelled: "cancelled" };
const LABEL: Record<string, string> = { pending: "Waiting for approval", approved: "Approved", rejected: "Not approved", cancelled: "Withdrawn" };
const span = (r: { fromDay: string; toDay: string; halfDay: boolean; halfDays: number }) => `${dDate(istAt(r.fromDay))}${r.toDay !== r.fromDay ? ` to ${dDate(istAt(r.toDay))}` : ""} (${r.halfDay ? "half day" : `${r.halfDays / 2} day${r.halfDays === 2 ? "" : "s"}`})`;

export default async function Leave({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; view?: string; status?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("leave", "view");
  const today = istDay(new Date());
  const balances = await leaveBalances(ctx.userId, Number(today.slice(0, 4)));
  const mine = await myLeave(ctx.userId);
  const me = await memberOf(ctx.userId);
  const managerName = me?.managerUserId ? (await namesOf([me.managerUserId])).get(me.managerUserId) ?? "your manager" : null;
  const team = await teamLeave(ctx, { status: sp.status ?? "all" });
  const seesTeam = ctx.grants.some((g) => g.resource === "leave" && g.action === "view" && g.scope !== "self");
  const typeName = (k: string) => balances.find((b) => b.key === k)?.name ?? k;
  return (
    <>
      <Head title="Leave" sub="Ask for leave here. Approved leave goes into attendance by itself." />
      <Flash sp={sp} />
      <div className="tm-grid" style={{ marginBottom: 14 }}>
        {balances.map((b) => <div className="tm-tile" key={b.key}><b>{b.left === null ? b.used : b.left}</b><span>{b.name}</span><small>{b.left === null ? "days taken this year (not paid)" : `days left of ${b.entitled} · ${b.used} taken`}</small></div>)}
      </div>
      {can(ctx, "leave", "create") && !ctx.preview ? (
        <section className="tm-card" aria-labelledby="h-ask"><h2 id="h-ask">Ask for leave</h2>
          <form action={leaveRequestAction}><Back value="/team/leave/" />
            <div className="tm-row">
              <Field label="Kind of leave"><select name="leaveType" required>{balances.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}</select></Field>
              <Field label="First day"><input type="date" name="fromDay" required defaultValue={today} /></Field>
              <Field label="Last day" hint="Leave empty for one day."><input type="date" name="toDay" /></Field>
            </div>
            <label className="tm-check"><input type="checkbox" name="halfDay" />Half day only (single date)</label>
            <Field label="Reason"><input type="text" name="reason" required maxLength={300} /></Field>
            <p className="tm-small tm-muted">{managerName ? `${managerName} approves leave of up to ${MANAGER_LIMIT_HALF_DAYS / 2} working days within your balance.` : "No manager is set for you, so HR approves your leave."} Longer leave, leave beyond your balance, or past dates go to HR. Sundays are not counted.</p>
            <button className="tm-btn auto" type="submit">Send for approval</button>
          </form>
        </section>) : null}
      <section className="tm-card" aria-labelledby="h-mine"><h2 id="h-mine">My requests</h2>
        {mine.length ? <ul className="tm-time">{mine.map((r) => (
          <li key={r.id}><div className="tm-row" style={{ justifyContent: "space-between" }}><div style={{ flex: "1 1 220px" }}><b>{typeName(r.leaveType)}</b> — {span(r)} <Status value={TONE[r.status]} label={LABEL[r.status]} />
            <div className="tm-small tm-muted">{r.reason}{r.decisionNote ? ` · Note: ${r.decisionNote}` : ""}</div>
            {r.status === "pending" ? <Next next={r.isException ? "HR decides (this request is outside what a manager can approve)" : "Your manager decides"} owner={r.isException ? "HR Manager" : managerName ?? "HR Manager"} /> : null}</div>
            {r.status === "pending" && !ctx.preview ? <form action={leaveCancelAction}><input type="hidden" name="id" value={r.id} /><Back value="/team/leave/" /><button className="tm-btn sm alt" type="submit">Withdraw</button></form> : null}</div></li>))}</ul> : <p className="tm-muted">You have not asked for leave yet.</p>}
      </section>
      {seesTeam ? (
        <section className="tm-card" aria-labelledby="h-team"><h2 id="h-team">Team leave</h2>
          <p className="tm-small tm-muted">Leave waiting for your decision is in <Link href="/team/approvals/">Approvals</Link>.{can(ctx, "leave", "export") ? " Approved leave is included in the payroll download on the Attendance page." : ""}</p>
          {team.length ? <table className="tm-table"><thead><tr><th>Person</th><th>Leave</th><th>Dates</th><th>Status</th></tr></thead><tbody>
            {team.map((r) => <tr key={r.id}><td data-l="Person">{r.name}</td><td data-l="Leave">{r.typeName}</td><td data-l="Dates">{span(r)}</td><td data-l="Status"><Status value={TONE[r.status]} label={LABEL[r.status]} />{r.isException && r.status === "pending" ? <> <Status value="on_hold" label="With HR" /></> : null}</td></tr>)}
          </tbody></table> : <p className="tm-muted">No leave requests from your team.</p>}
        </section>) : null}
    </>
  );
}
