import Link from "next/link";
import { redirect } from "next/navigation";
import { Back, Field, Flash, Head, Next, Status, Tabs, dDate } from "@/components/team/ui";
import { can, canSeeField } from "@/server/team/authz";
import { exitCompleteAction, exitRequestAction, payrollInputsConfirmAction, probationDecideAction, probationRefreshAction, salaryProposeAction, trainingAssignAction } from "@/server/team/dept-actions";
import { getFlow } from "@/server/team/dept/core";
import { directory, EXIT_KINDS, EXIT_STATUS, hrKpis, listExits, listProbation, policyGaps, PROBATION_OUTCOMES, salaryStatus, trainingStatus } from "@/server/team/dept/hr";
import { requireTeam } from "@/server/team/session";
import { addDays, istAt, istDay } from "@/server/team/work/core";

const EMP: Record<string, string> = { active: "Active", on_notice: "On notice", pending_joining: "Joining soon", deferred: "Joining deferred", exited: "Left", suspended: "Suspended" };
const PRB: Record<string, string> = { due: "Review due", confirmed: "Confirmed", extended: "Extended", ended: "Not confirmed" };
const show = (v: number | null, unit = "") => (v == null ? "—" : `${v}${unit}`);

export default async function HrWorkspace({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; tab?: string; q?: string; status?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("employee", "view");
  if (!can(ctx, "probation", "view")) redirect("/team/denied/?need=probation:view");
  const tab = sp.tab ?? "people";
  const back = `/team/hr/?tab=${tab}`;
  const isHr = can(ctx, "exit", "edit");
  const maySalary = can(ctx, "employee", "edit") && canSeeField(ctx, "salary");
  const tabs = [{ key: "people", label: "People" }, { key: "probation", label: "Probation" }, { key: "training", label: "Training" }, { key: "exits", label: "Exits" }, ...(can(ctx, "attendance", "edit") ? [{ key: "payroll", label: "Payroll inputs" }] : []), ...(maySalary ? [{ key: "salary", label: "Salary on record" }] : [])];
  const people = await directory(ctx, { q: sp.q, status: sp.status });
  const today = istDay(new Date());
  return (
    <>
      <Head title="HR" sub="People, probation, training and exits. Salary, KYC and bank details are not shown here." />
      <Flash sp={sp} />
      <Tabs base="/team/hr/" tabs={tabs} current={tab} />

      {tab === "people" ? await (async () => {
        const k = isHr ? await hrKpis(ctx) : null;
        const pol = isHr ? await policyGaps(ctx) : null;
        return (<>
          {k ? <div className="tm-grid" style={{ marginBottom: 14 }}>
            <div className="tm-tile"><b>{k.openRoles}</b><span>Open roles</span><small><Link href="/team/openings/">See openings</Link></small></div>
            <div className="tm-tile"><b>{show(k.timeToFillDays, " days")}</b><span>Time to fill</span><small>application to joining, {k.basis.joined} joined</small></div>
            <div className="tm-tile"><b>{show(k.acceptanceRate, "%")}</b><span>Offers accepted</span><small>{k.basis.offersAccepted} of {k.basis.offersAnswered} answered (180 days)</small></div>
            <div className="tm-tile"><b>{show(k.joiningRate, "%")}</b><span>Joined after accepting</span><small>{k.basis.joined} of {k.basis.settled}</small></div>
            <div className="tm-tile"><b>{k.headcount}</b><span>People working now</span><small>active and on notice</small></div>
          </div> : null}
          <section className="tm-card" aria-labelledby="h-dir"><h2 id="h-dir">Employee directory</h2>
            <form method="get" className="tm-row"><input type="hidden" name="tab" value="people" />
              <Field label="Search"><input type="search" name="q" defaultValue={sp.q ?? ""} placeholder="Name, code or job title" /></Field>
              <Field label="Show"><select name="status" defaultValue={sp.status ?? ""}><option value="">Working now</option><option value="on_notice">On notice</option><option value="pending_joining">Joining soon</option><option value="all">Everyone, including people who left</option></select></Field>
              <button className="tm-btn auto alt" type="submit">Show</button></form>
            {people.length ? <table className="tm-table"><thead><tr><th>Person</th><th>Department</th><th>Job title</th><th>Manager</th><th>Joined</th><th>Status</th></tr></thead><tbody>
              {people.map((p) => <tr key={p.id}><td data-l="Person"><b>{p.name}</b><div className="tm-small tm-muted">{p.code}</div></td><td data-l="Department">{p.department}</td><td data-l="Job title">{p.jobTitle || "—"}</td><td data-l="Manager">{p.manager}</td><td data-l="Joined">{dDate(p.startDate)}</td><td data-l="Status"><Status value={p.status === "active" ? "active" : p.status === "exited" ? "closed" : "pending"} label={EMP[p.status] ?? p.status} /></td></tr>)}
            </tbody></table> : <p className="tm-muted">Nobody matches. Clear the search to see everyone you are allowed to see.</p>}
          </section>
          {pol ? <section className="tm-card" aria-labelledby="h-pol"><h2 id="h-pol">Policy notices</h2>
            <p className="tm-small tm-muted">New notices are published under <Link href="/team/announcements/">Announcements</Link>. This shows who has not yet accepted each policy.</p>
            <ul className="tm-time">{pol.policies.map((p) => <li key={p.key}><b>{p.name}</b> — {p.missing ? `${p.missing} of ${pol.people} people have not accepted it yet` : "everyone has accepted it"}</li>)}</ul>
          </section> : null}
        </>);
      })() : null}

      {tab === "probation" ? await (async () => {
        const rows = await listProbation(ctx, { status: sp.status ?? "all" });
        return (<section className="tm-card" aria-labelledby="h-prb"><h2 id="h-prb">Probation reviews</h2>
          <p className="tm-small tm-muted">A review is created by itself for each person who joined through hiring. The manager gets a task three weeks before it is due.</p>
          {can(ctx, "probation", "edit") && isHr ? <form action={probationRefreshAction}><Back value={back} /><button className="tm-btn sm alt" type="submit">Check for new reviews now</button></form> : null}
          {rows.length ? <ul className="tm-time">{rows.map((r) => (
            <li key={r.id}><b>{r.name}</b> <span className="tm-muted">({r.code})</span> — probation ends {dDate(istAt(r.dueDay))} <Status value={r.status === "due" ? "pending" : r.status === "ended" ? "rejected" : "approved"} label={PRB[r.status] ?? r.status} />
              {r.notes ? <div className="tm-small tm-muted">{r.rating ? `Rating ${r.rating} of 5. ` : ""}{r.notes}</div> : null}
              {r.status === "due" ? <Next next="The manager records the review: confirm, extend, or do not confirm" owner="The person's manager" /> : null}
              {r.canDecide ? <details><summary className="tm-btn sm alt">Record the review</summary>
                <form action={probationDecideAction}><input type="hidden" name="id" value={r.id} /><Back value={back} />
                  <div className="tm-row">
                    <Field label="Outcome"><select name="outcome" required>{PROBATION_OUTCOMES.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select></Field>
                    <Field label="Rating (1 to 5)"><input type="number" name="rating" min={1} max={5} /></Field>
                    <Field label="If extending: new end date"><input type="date" name="extendedTo" min={addDays(r.dueDay, 1)} /></Field>
                  </div>
                  <Field label="How is the person doing?"><textarea name="notes" required rows={3} maxLength={1000} /></Field>
                  <p className="tm-small tm-muted">“Do not confirm” does not end anyone's job by itself. It starts an exit request that HR must approve.</p>
                  <button className="tm-btn auto" type="submit">Save the review</button></form></details> : null}
            </li>))}</ul> : <p className="tm-muted">No probation reviews yet. They appear after a new person is activated.</p>}
        </section>);
      })() : null}

      {tab === "training" ? await (async () => {
        const rows = await trainingStatus(ctx);
        const pick = people.filter((p) => p.userId && ["active", "on_notice"].includes(p.status));
        return (<>
          {can(ctx, "task", "assign") || can(ctx, "probation", "edit") ? <section className="tm-card" aria-labelledby="h-tr"><h2 id="h-tr">Give a training</h2>
            <form action={trainingAssignAction}><Back value={back} />
              <div className="tm-row"><Field label="Training name"><input type="text" name="title" required maxLength={120} placeholder="For example: Courier weight rules" /></Field>
                <Field label="Finish by"><input type="date" name="dueDay" required min={today} defaultValue={addDays(today, 7)} /></Field></div>
              <Field label="What to do"><textarea name="description" rows={2} maxLength={1000} /></Field>
              <Field label="Steps (one per line, optional)"><textarea name="checklist" rows={3} /></Field>
              <Field label="For whom" hint="Hold Ctrl to choose more than one."><select name="userIds" multiple required size={Math.min(8, Math.max(3, pick.length))}>{pick.map((p) => <option key={p.id} value={p.userId!}>{p.name} ({p.department})</option>)}</select></Field>
              <button className="tm-btn auto" type="submit">Give this training</button></form>
          </section> : null}
          <section className="tm-card" aria-labelledby="h-trs"><h2 id="h-trs">Training given</h2>
            {rows.length ? <table className="tm-table"><thead><tr><th>Training</th><th>Person</th><th>Finish by</th><th>Status</th></tr></thead><tbody>
              {rows.map((t) => <tr key={t.id}><td data-l="Training"><Link href={`/team/tasks/${t.id}/`}>{t.title}</Link></td><td data-l="Person">{t.owner}</td><td data-l="Finish by">{dDate(t.dueAt)}</td><td data-l="Status"><Status value={t.status === "done" ? "completed" : t.late ? "failed" : "pending"} label={t.status === "done" ? "Done" : t.late ? "Late" : "In progress"} /></td></tr>)}
            </tbody></table> : <p className="tm-muted">No training has been given yet.</p>}
          </section></>);
      })() : null}

      {tab === "exits" ? await (async () => {
        const rows = await listExits(ctx);
        const pick = people.filter((p) => ["active", "on_notice"].includes(p.status));
        const takers = people.filter((p) => p.userId && p.status === "active");
        return (<>
          {can(ctx, "exit", "create") ? <section className="tm-card" aria-labelledby="h-ex"><h2 id="h-ex">Start an exit</h2>
            <form action={exitRequestAction}><Back value={back} />
              <div className="tm-row">
                <Field label="Person"><select name="employeeId" required><option value="">Choose…</option>{pick.filter((p) => p.userId !== ctx.userId).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}</select></Field>
                <Field label="Kind"><select name="kind" required>{EXIT_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></Field>
                <Field label="Last working day"><input type="date" name="lastWorkingDay" required min={today} /></Field>
                <Field label="Who takes over their work"><select name="handoverToUserId"><option value="">Their manager</option>{takers.map((p) => <option key={p.id} value={p.userId!}>{p.name}</option>)}</select></Field>
              </div>
              <Field label="Reason"><textarea name="reason" required rows={2} maxLength={1000} /></Field>
              <p className="tm-small tm-muted">Nothing changes until the HR Manager approves. If the HR Manager starts it, the owner approves.</p>
              <button className="tm-btn auto" type="submit">Send for approval</button></form>
          </section> : null}
          <section className="tm-card" aria-labelledby="h-exs"><h2 id="h-exs">Exits</h2>
            {rows.length ? <ul className="tm-time">{rows.map((x) => { const st = EXIT_STATUS[x.status] ?? { label: x.status, next: "", owner: "" }; return (
              <li key={x.id}><b>{x.name}</b> <span className="tm-muted">({x.code})</span> — {EXIT_KINDS.find((k) => k.key === x.kind)?.label ?? x.kind}, last day {dDate(istAt(x.lastWorkingDay))} <Status value={x.status === "completed" ? "completed" : x.status === "approved" ? "approved" : x.status === "requested" ? "pending" : "closed"} label={st.label} />
                <div className="tm-small tm-muted">{x.reason}{x.handoverNote ? ` · Handover: ${x.handoverNote} (${x.tasksMoved} tasks, ${x.callsMoved} calls, ${x.approvalsMoved} approvals moved)` : ""}</div>
                {["requested", "approved"].includes(x.status) ? <Next next={st.next} owner={st.owner} /> : null}
                {x.canComplete ? (x.lastWorkingDay > today ? <p className="tm-small tm-muted">Can be completed on or after {dDate(istAt(x.lastWorkingDay))}.</p> : <details><summary className="tm-btn sm alt">Complete the exit</summary>
                  <form action={exitCompleteAction}><input type="hidden" name="id" value={x.id} /><Back value={back} />
                    <Field label="Who takes over the remaining work"><select name="handoverToUserId" defaultValue={x.handoverToUserId ?? ""}><option value="">Their manager</option>{takers.map((p) => <option key={p.id} value={p.userId!}>{p.name}</option>)}</select></Field>
                    <Field label="Handover note"><textarea name="handoverNote" required rows={2} maxLength={1000} /></Field>
                    <p className="tm-small tm-muted">This moves their open tasks, calls, leads and pending approvals to that person and closes their portal access. It cannot be undone from this screen.</p>
                    <button className="tm-btn auto" type="submit">Complete the exit</button></form></details>) : null}
              </li>); })}</ul> : <p className="tm-muted">No exits recorded.</p>}
          </section></>);
      })() : null}

      {tab === "salary" && maySalary ? await (async () => {
        const rows = await salaryStatus(ctx);
        const missing = rows.filter((r) => r.state === "missing");
        return (<>
          <section className="tm-card" aria-labelledby="h-sal"><h2 id="h-sal">Salary on record</h2>
            <p>Payroll can be prepared only for people whose salary is on record. People hired through the portal get it from their signed offer. For everyone else, enter it here once; the owner approves it.</p>
            {missing.length ? <div className="tm-flash err" role="note">{missing.length} {missing.length === 1 ? "person has" : "people have"} no salary on record and will be left out of payroll: {missing.map((r) => r.name).join(", ")}.</div> : <div className="tm-flash ok" role="status">Everyone working now has a salary on record.</div>}
            <table className="tm-table"><thead><tr><th>Person</th><th>Salary</th></tr></thead><tbody>
              {rows.map((r) => <tr key={r.id}><td data-l="Person"><b>{r.name}</b><div className="tm-small tm-muted">{r.code}</div></td><td data-l="Salary"><Status value={r.state === "on_record" ? "approved" : r.state === "waiting" ? "pending" : "rejected"} label={r.state === "on_record" ? "On record" : r.state === "waiting" ? "Waiting for the owner" : "Not on record"} /></td></tr>)}
            </tbody></table>
            <p className="tm-small tm-muted">Amounts are not shown in this list. They are stored encrypted and seen only by people with salary access.</p>
          </section>
          <section className="tm-card" aria-labelledby="h-sal2"><h2 id="h-sal2">Enter or change a salary</h2>
            <form action={salaryProposeAction}><Back value={back} />
              <div className="tm-row">
                <Field label="Person"><select name="employeeId" required><option value="">Choose…</option>{rows.filter((r) => !r.own && r.state !== "waiting").map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code}){r.state === "missing" ? " — not on record" : ""}</option>)}</select></Field>
                <Field label="Yearly salary (₹)" hint="The full yearly amount (CTC). Monthly pay is this divided by 12."><input type="number" name="annualRupees" required min={12000} step="1" /></Field>
                <Field label="Applies from"><input type="date" name="effectiveDay" required max={today} /></Field>
              </div>
              <Field label="Reason"><input type="text" name="reason" required maxLength={500} placeholder="For example: salary as per appointment letter" /></Field>
              <Next next="The owner approves it under Approvals, with a second confirmation" owner="Owner" />
              <button className="tm-btn auto" type="submit">Send for approval</button></form>
          </section></>);
      })() : null}

      {tab === "payroll" && can(ctx, "attendance", "edit") ? await (async () => {
        const last = istDay(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 0))).slice(0, 7);
        const flow = await getFlow({ flow: "payroll_inputs", recordType: "payroll_period", recordId: last });
        return (<section className="tm-card" aria-labelledby="h-pi"><h2 id="h-pi">Payroll inputs for Finance</h2>
          <p>After a month ends, check <Link href="/team/attendance/">Attendance</Link> and approved leave, then confirm the month here. Finance prepares payroll only from a confirmed month. No salary figures are involved in this step.</p>
          {flow ? <p><b>{last}:</b> <Status value={flow.status === "failed" ? "changes_requested" : flow.status === "done" ? "completed" : "approved"} label={flow.status === "failed" ? "Sent back by Finance" : flow.status === "done" ? "Payroll released" : flow.status === "accepted" ? "Finance is preparing payroll" : "Confirmed, waiting for Finance"} />{flow.lastError && flow.status === "failed" ? <span className="tm-small"> Finance says: {flow.lastError}</span> : null}</p> : <p><b>{last}:</b> not confirmed yet.</p>}
          {!flow || flow.status === "failed" || flow.status === "open" ? <form action={payrollInputsConfirmAction}><Back value={back} />
            <Field label="Month"><input type="month" name="period" required defaultValue={last} max={last} /></Field>
            <button className="tm-btn auto" type="submit">{flow ? "Confirm again and send to Finance" : "Confirm and send to Finance"}</button></form> : null}
          <Next next="Finance prepares payroll, a second Finance person checks it, and the owner releases it" owner="Finance, then the owner" />
        </section>);
      })() : null}
    </>
  );
}
