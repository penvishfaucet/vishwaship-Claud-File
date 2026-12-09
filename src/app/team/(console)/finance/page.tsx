import Link from "next/link";
import { redirect } from "next/navigation";
import { ChoiceButton } from "@/components/team/ChoiceButton";
import { Back, Field, Flash, Head, Next, Status, Tabs, dDate, dINR } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { expenseFileOpenAction, expensePaidAction, payableAddAction, payablePaidAction, payrollAdjustAction, payrollCheckAction, payrollInputsReturnAction, payrollPaidAction, payrollPrepareAction, payrollSubmitAction } from "@/server/team/dept-actions";
import { deptSettings } from "@/server/team/dept/core";
import { allExpenses, EXPENSE_CATEGORIES, EXPENSE_STATUS, financeOverview, getPayroll, listPayables, listPayroll, PAYABLE_CATEGORIES, RUN_STATUS } from "@/server/team/dept/finance";
import { requireTeam } from "@/server/team/session";
import { istAt } from "@/server/team/work/core";

const tone = (s: string) => (s === "paid" ? "completed" : s === "released" || s === "approved" ? "approved" : s === "rejected" ? "changes_requested" : s === "draft" ? "draft" : "pending");
const mName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const BILL: Record<string, string> = { pending: "Waiting for approval", approved: "Approved, to be paid", rejected: "Not approved", changes_requested: "Changes asked", paid: "Paid" };

export default async function FinanceWorkspace({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; tab?: string; run?: string; status?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam();
  const sees = { payroll: can(ctx, "payroll", "view"), expense: can(ctx, "expense", "edit") || can(ctx, "expense", "export"), payable: can(ctx, "payable", "view"), report: can(ctx, "finance_report", "view") };
  if (!sees.payroll && !sees.payable && !sees.report) redirect("/team/denied/?need=payroll:view");
  const tabs = [sees.payroll && { key: "payroll", label: "Payroll" }, sees.expense && { key: "expenses", label: "Expenses" }, sees.payable && { key: "bills", label: "Bills to pay" }, sees.report && { key: "reports", label: "Money and margin" }].filter(Boolean) as Array<{ key: string; label: string }>;
  const tab = sp.run ? "payroll" : sp.tab && tabs.some((t) => t.key === sp.tab) ? sp.tab : tabs[0].key;
  const s = await deptSettings();

  if (sp.run && sees.payroll) {
    const p = await getPayroll(ctx, sp.run);
    const st = RUN_STATUS[p.run.status] ?? { label: p.run.status, next: "", owner: "" };
    const back = `/team/finance/?run=${p.run.id}`;
    const editable = ["draft", "rejected"].includes(p.run.status) && p.canPrepare;
    return (<>
      <Head title={`Payroll, ${mName(p.run.period)}`} sub={`${p.run.headcount} people · version ${p.run.version}`}><Link className="tm-btn sm alt" href="/team/finance/?tab=payroll">All payroll</Link></Head>
      <Flash sp={sp} />
      <section className="tm-card" aria-labelledby="h-st"><h2 id="h-st">Status <Status value={tone(p.run.status)} label={st.label} /></h2>
        <Next next={st.next} owner={st.owner} />
        {p.run.checkNote && p.run.status === "rejected" ? <div className="tm-flash err" role="note">Sent back: {p.run.checkNote}</div> : null}
        <p><b>Total to pay:</b> {p.sees ? dINR(p.totalPaise) : "Hidden. You do not have access to salary amounts."}</p>
        {p.missing.length ? <p className="tm-small">Left out, because no approved salary is on record: {p.missing.join(", ")}. Ask HR to complete their record, then prepare again.</p> : null}
        <p className="tm-small tm-muted">Pay for the month = yearly salary ÷ 12 × payable days ÷ working days. PF, ESI, professional tax and TDS are not calculated here. Releasing or marking as paid does not move money.</p>
        {editable && p.isMaker ? <form action={payrollSubmitAction}><input type="hidden" name="id" value={p.run.id} /><Back value={back} /><button className="tm-btn auto" type="submit">Send for checking</button></form> : null}
        {p.run.status === "submitted" && p.canCheck ? <form action={payrollCheckAction}><input type="hidden" name="id" value={p.run.id} /><Back value={back} />
          <Field label="Note (needed if you send it back)"><input type="text" name="note" maxLength={300} /></Field>
          <div className="tm-row"><ChoiceButton name="decision" value="ok" className="tm-btn auto">Checked and correct. Send to the owner</ChoiceButton><ChoiceButton name="decision" value="back" className="tm-btn auto alt">Send back to the maker</ChoiceButton></div></form> : null}
        {p.run.status === "submitted" && !p.canCheck && p.isMaker ? <p className="tm-small tm-muted">You prepared this payroll, so a different Finance person must check it.</p> : null}
        {p.run.status === "checked" ? <p className="tm-small">The owner releases it under <Link href="/team/approvals/">Approvals</Link>, with a second confirmation.</p> : null}
        {p.run.status === "released" && can(ctx, "payroll", "edit") ? <form action={payrollPaidAction} className="tm-row"><input type="hidden" name="id" value={p.run.id} /><Back value={back} />
          <Field label="Bank reference of the salary payment"><input type="text" name="ref" required maxLength={120} /></Field><button className="tm-btn auto" type="submit">Record as paid</button></form> : null}
        {p.run.status === "paid" ? <p className="tm-small">Paid, reference {p.run.paymentRef}, recorded {dDate(p.run.paidAt)}.</p> : null}
      </section>
      <section className="tm-card" aria-labelledby="h-ln"><h2 id="h-ln">Lines</h2>
        <table className="tm-table"><thead><tr><th>Person</th><th>Days</th><th>Monthly</th><th>For payable days</th><th>Adjustment</th><th>Net pay</th><th>Payslip</th></tr></thead><tbody>
          {p.lines.map((l) => <tr key={l.id}><td data-l="Person"><b>{l.name}</b><div className="tm-small tm-muted">{l.code}</div></td><td data-l="Days">{l.payableDays} of {l.workingDays}</td>
            <td data-l="Monthly">{l.amounts ? dINR(l.amounts.monthlyPaise) : "Hidden"}</td><td data-l="For payable days">{l.amounts ? dINR(l.amounts.grossPaise) : "Hidden"}</td>
            <td data-l="Adjustment">{l.amounts ? (l.amounts.adjustmentPaise ? `${l.amounts.adjustmentPaise < 0 ? "−" : "+"}${dINR(Math.abs(l.amounts.adjustmentPaise))} (${l.amounts.adjustmentNote})` : "—") : "Hidden"}
              {editable && !l.own ? <details><summary className="tm-small">Change</summary><form action={payrollAdjustAction}><input type="hidden" name="lineId" value={l.id} /><Back value={back} />
                <Field label="Amount (₹), minus to deduct"><input type="number" name="amount" required step="1" defaultValue={l.amounts ? l.amounts.adjustmentPaise / 100 : 0} /></Field><Field label="What for"><input type="text" name="note" maxLength={200} defaultValue={l.amounts?.adjustmentNote ?? ""} /></Field><button className="tm-btn sm alt" type="submit">Save</button></form></details> : null}</td>
            <td data-l="Net pay">{l.amounts ? <b>{dINR(l.amounts.netPaise)}</b> : "Hidden"}</td><td data-l="Payslip">{l.hasPayslip ? "Ready" : "After release"}</td></tr>)}
        </tbody></table>
      </section>
    </>);
  }

  return (
    <>
      <Head title="Finance" sub="Payroll, expenses, bills and money reports. Nothing is paid from this portal: payments are made from the bank and recorded here." />
      <Flash sp={sp} />
      <Tabs base="/team/finance/" tabs={tabs} current={tab} />

      {tab === "payroll" && sees.payroll ? await (async () => {
        const p = await listPayroll(ctx);
        return (<>
          <section className="tm-card" aria-labelledby="h-in"><h2 id="h-in">Attendance confirmed by HR</h2>
            {p.inputs.length ? <ul className="tm-time">{p.inputs.map((i) => <li key={i.period}><b>{mName(i.period)}</b> — {i.people} people <Status value={i.status === "failed" ? "changes_requested" : i.status === "done" ? "completed" : "approved"} label={i.status === "failed" ? "Sent back to HR" : i.status === "done" ? "Payroll released" : i.status === "accepted" ? "Payroll being prepared" : "Ready to prepare"} />
              {["open", "accepted"].includes(i.status) && can(ctx, "payroll", "create") ? <div className="tm-row">
                <form action={payrollPrepareAction}><input type="hidden" name="period" value={i.period} /><Back value="/team/finance/?tab=payroll" /><button className="tm-btn sm" type="submit">{i.hasRun ? "Prepare again from the start" : "Prepare payroll"}</button></form>
                <details><summary className="tm-btn sm alt">Attendance is wrong</summary><form action={payrollInputsReturnAction}><input type="hidden" name="period" value={i.period} /><Back value="/team/finance/?tab=payroll" /><Field label="What is wrong?"><input type="text" name="reason" required maxLength={300} /></Field><button className="tm-btn sm alt" type="submit">Send back to HR</button></form></details></div> : null}
              {!p.sees && ["open", "accepted"].includes(i.status) ? <p className="tm-small tm-muted">Preparing payroll needs access to salary amounts.</p> : null}</li>)}</ul> : <p className="tm-muted">HR has not confirmed any month yet. Payroll starts when HR confirms a finished month's attendance.</p>}
          </section>
          <section className="tm-card" aria-labelledby="h-runs"><h2 id="h-runs">Payroll</h2>
            {p.runs.length ? <table className="tm-table"><thead><tr><th>Month</th><th>People</th><th>Total</th><th>Status</th><th>Who is next</th></tr></thead><tbody>
              {p.runs.map((r) => <tr key={r.id}><td data-l="Month"><Link href={`/team/finance/?run=${r.id}`}><b>{mName(r.period)}</b></Link></td><td data-l="People">{r.headcount}</td><td data-l="Total">{r.totalPaise == null ? "Hidden" : dINR(r.totalPaise)}</td><td data-l="Status"><Status value={tone(r.status)} label={RUN_STATUS[r.status]?.label ?? r.status} /></td><td data-l="Who is next">{RUN_STATUS[r.status]?.owner ?? "—"}</td></tr>)}
            </tbody></table> : <p className="tm-muted">No payroll prepared yet.</p>}
            <p className="tm-small tm-muted">Three different people: one prepares, a second checks, and the owner releases. Every release needs the owner.</p>
          </section></>);
      })() : null}

      {tab === "expenses" && sees.expense ? await (async () => {
        const rows = await allExpenses(ctx, { status: sp.status ?? "all" });
        return (<section className="tm-card" aria-labelledby="h-ex"><h2 id="h-ex">Expense claims</h2>
          <p className="tm-small tm-muted">People claim under <Link href="/team/expenses/">My expenses</Link>. Their manager approves; above {dINR(s.expenseOwnerAbovePaise)} the owner does. Only an approved claim can be paid.</p>
          {rows.length ? <ul className="tm-time">{rows.map((c) => <li key={c.id}><b>{c.name}</b> — {dINR(c.amountPaise)} · {EXPENSE_CATEGORIES.find((x) => x.key === c.category)?.label ?? c.category} · {dDate(istAt(c.day))} <Status value={tone(c.status)} label={EXPENSE_STATUS[c.status]?.label ?? c.status} />
            <div className="tm-small tm-muted">{c.note}{c.paymentRef ? ` · Paid, reference ${c.paymentRef}` : ""}{c.fileId ? <> · <form action={expenseFileOpenAction} style={{ display: "inline" }}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="back" value="/team/finance/?tab=expenses" /><button className="tm-link" type="submit">Open the bill</button></form></> : " · No bill attached"}</div>
            {c.canPay ? <form action={expensePaidAction} className="tm-row"><input type="hidden" name="id" value={c.id} /><Back value="/team/finance/?tab=expenses" /><Field label="Payment reference"><input type="text" name="ref" required maxLength={120} /></Field><button className="tm-btn sm" type="submit">Record as paid</button></form> : null}</li>)}</ul> : <p className="tm-muted">No expense claims.</p>}
        </section>);
      })() : null}

      {tab === "bills" && sees.payable ? await (async () => {
        const rows = await listPayables(ctx, { status: sp.status ?? "all" });
        return (<>
          {can(ctx, "payable", "create") ? <section className="tm-card" aria-labelledby="h-nb"><h2 id="h-nb">Record a bill</h2>
            <form action={payableAddAction}><Back value="/team/finance/?tab=bills" />
              <div className="tm-row"><Field label="From (vendor)"><input type="text" name="vendor" required maxLength={160} /></Field><Field label="Bill number"><input type="text" name="reference" maxLength={80} /></Field><Field label="Kind"><select name="category" required>{PAYABLE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field></div>
              <div className="tm-row"><Field label="Amount (₹)" hint={`Above ${dINR(s.payableOwnerAbovePaise)} the owner approves.`}><input type="number" name="amount" required min={1} step="0.01" /></Field><Field label="Due date"><input type="date" name="dueDay" /></Field><Field label="Note"><input type="text" name="note" maxLength={500} /></Field></div>
              <button className="tm-btn auto" type="submit">Record and send for approval</button></form></section> : null}
          <section className="tm-card" aria-labelledby="h-bl"><h2 id="h-bl">Bills</h2>
            {rows.length ? <ul className="tm-time">{rows.map((b) => <li key={b.id}><b>{b.vendor}</b>{b.reference ? ` (${b.reference})` : ""} — {dINR(b.amountPaise)}{b.dueDay ? ` · due ${dDate(istAt(b.dueDay))}` : ""} <Status value={tone(b.status)} label={BILL[b.status] ?? b.status} />{b.overdue ? <> <Status value="failed" label="Overdue" /></> : null}
              {b.status === "pending" ? <Next next="A second person approves it in Approvals" owner="Finance Manager or owner" /> : null}
              {b.paymentRef ? <div className="tm-small tm-muted">Paid, reference {b.paymentRef}</div> : null}
              {b.canPay ? <form action={payablePaidAction} className="tm-row"><input type="hidden" name="id" value={b.id} /><Back value="/team/finance/?tab=bills" /><Field label="Payment reference"><input type="text" name="ref" required maxLength={120} /></Field><button className="tm-btn sm" type="submit">Record as paid</button></form> : null}</li>)}</ul> : <p className="tm-muted">No bills recorded.</p>}
          </section></>);
      })() : null}

      {tab === "reports" && sees.report ? await (async () => {
        const o = await financeOverview(ctx);
        return (<>
          <div className="tm-grid" style={{ marginBottom: 14 }}>
            <div className="tm-tile"><b>{dINR(o.receivables.paise)}</b><span>Clients owe us</span><small>{o.receivables.clients} client wallets below zero</small></div>
            <div className="tm-tile"><b>{dINR(Number(o.payables.approved?.sum ?? 0))}</b><span>Bills approved, to pay</span><small>{o.payables.pending?.n ?? 0} more waiting for approval</small></div>
            <div className="tm-tile"><b>{dINR(o.expensesToPay.paise)}</b><span>Expenses to pay back</span><small>{o.expensesToPay.n} approved claims</small></div>
            <div className="tm-tile"><b>{o.openWeightDisputes}</b><span>Open weight disputes</span><small>handled in the admin console</small></div>
          </div>
          <section className="tm-card" aria-labelledby="h-mg"><h2 id="h-mg">Profit by month</h2>
            {o.months.length ? <table className="tm-table"><thead><tr><th>Month</th><th>Shipments</th><th>Charged to clients</th><th>All costs</th><th>GST to pay</th><th>Profit</th><th>Net profit</th></tr></thead><tbody>
              {o.months.map((m) => <tr key={m.month}><td data-l="Month">{mName(m.month)}</td><td data-l="Shipments">{m.shipments}</td><td data-l="Charged to clients">{dINR(m.sellPaise)}</td><td data-l="All costs">{dINR(m.costPaise)}</td><td data-l="GST to pay">{dINR(m.gstPaise)}</td><td data-l="Profit"><b>{dINR(m.marginPaise)}</b>{m.marginPct != null ? ` (${m.marginPct}%)` : ""}</td><td data-l="Net profit">{dINR(m.netProfitPaise)}</td></tr>)}
            </tbody></table> : <p className="tm-muted">No confirmed shipments in the last three months.</p>}
            <h3>By courier</h3>
            {o.byCarrier.length ? <table className="tm-table"><thead><tr><th>Month</th><th>Courier</th><th>Shipments</th><th>Profit</th></tr></thead><tbody>
              {o.byCarrier.map((m) => <tr key={`${m.month}:${m.carrier}`}><td data-l="Month">{mName(m.month)}</td><td data-l="Courier">{m.carrier}</td><td data-l="Shipments">{m.shipments}</td><td data-l="Profit">{dINR(m.marginPaise)}{m.marginPct != null ? ` (${m.marginPct}%)` : ""}</td></tr>)}
            </tbody></table> : null}
            <p className="tm-small tm-muted">Read-only, and the same figures as Admin → Profit &amp; Loss: everything charged to clients (freight, weight corrections, RTO, messages), less every cost and the GST to pay. Net profit also counts Online Store income, discounts, credit notes, payment gateway charges and sales commission. Your own accounts are left out. Courier invoice checks, COD payouts and client invoices stay in the admin console, where the owner handles them.</p>
          </section></>);
      })() : null}
    </>
  );
}
