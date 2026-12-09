import { Back, Field, Flash, Head, Next, Status, dDate, dINR } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { expenseFileOpenAction, expenseSubmitAction } from "@/server/team/dept-actions";
import { EXPENSE_CATEGORIES, EXPENSE_STATUS, myExpenses } from "@/server/team/dept/finance";
import { requireTeam } from "@/server/team/session";
import { istAt, istDay } from "@/server/team/work/core";

const tone = (s: string) => (s === "paid" ? "completed" : s === "approved" ? "approved" : s === "rejected" ? "rejected" : s === "changes_requested" ? "changes_requested" : "pending");

export default async function MyExpenses({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("expense", "view");
  const rows = await myExpenses(ctx.userId);
  const today = istDay(new Date());
  return (
    <>
      <Head title="My expenses" sub="Claim money you spent for work. You are paid back after it is approved." />
      <Flash sp={sp} />
      {can(ctx, "expense", "create", { selfUserId: ctx.userId }) ? <section className="tm-card" aria-labelledby="h-new"><h2 id="h-new">Claim an expense</h2>
        <form action={expenseSubmitAction}><Back value="/team/expenses/" />
          <div className="tm-row"><Field label="Date"><input type="date" name="day" required max={today} defaultValue={today} /></Field>
            <Field label="Kind"><select name="category" required>{EXPENSE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
            <Field label="Amount (₹)"><input type="number" name="amount" required min={1} step="0.01" /></Field></div>
          <Field label="What was it for?"><input type="text" name="note" required maxLength={500} /></Field>
          <Field label="Bill (PDF, JPG or PNG)" hint="Needed above ₹500."><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" /></Field>
          <button className="tm-btn auto" type="submit">Send for approval</button></form></section> : null}
      <section className="tm-card" aria-labelledby="h-mine"><h2 id="h-mine">My claims</h2>
        {rows.length ? <ul className="tm-time">{rows.map((c) => { const st = EXPENSE_STATUS[c.status] ?? { label: c.status, next: "" }; return (
          <li key={c.id}><b>{dINR(c.amountPaise)}</b> — {EXPENSE_CATEGORIES.find((x) => x.key === c.category)?.label ?? c.category}, {dDate(istAt(c.day))} <Status value={tone(c.status)} label={st.label} />
            <div className="tm-small tm-muted">{c.note}{c.decisionNote ? ` · Note: ${c.decisionNote}` : ""}{c.paymentRef ? ` · Reference ${c.paymentRef}` : ""}{c.fileId ? <> · <form action={expenseFileOpenAction} style={{ display: "inline" }}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="back" value="/team/expenses/" /><button className="tm-link" type="submit">Open the bill</button></form></> : null}</div>
            {["pending", "approved", "changes_requested"].includes(c.status) ? <Next next={st.next} owner={c.status === "approved" ? "Finance" : c.status === "pending" ? "Your manager or Finance" : "You"} /> : null}</li>); })}</ul> : <p className="tm-muted">You have not claimed any expense yet.</p>}
      </section>
    </>
  );
}
