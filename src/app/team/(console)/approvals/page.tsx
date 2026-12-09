import { ChoiceButton } from "@/components/team/ChoiceButton";
import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Status, dDateTime, dINR } from "@/components/team/ui";
import { roleLabel } from "@/lib/team/permissions";
import { T } from "@/lib/team/strings";
import { approvalDecideAction } from "@/server/team/actions";
import { approvalQueue } from "@/server/team/approvals";
import { creativeFileOpenAction, expenseFileOpenAction } from "@/server/team/dept-actions";
import { payrollTotalFor } from "@/server/team/dept/finance";
import { salaryProposalFor } from "@/server/team/dept/hr";
import { requireTeam } from "@/server/team/session";
import { staffDirectory } from "@/server/team/org";
import "@/server/team/hiring/offers";
import "@/server/team/hiring/requisitions";

const KIND: Record<string, string> = { headcount: "Headcount", compensation: "Offer and pay", exception: "Exception", joining: "Joining", leave: "Leave", staffing: "Add Staff", exit: "Exit", salary: "Salary", creative: "Creative", budget: "Campaign budget", payroll: "Payroll release", expense: "Expense", payable: "Bill to pay", rate_exception: "Rate exception" };
const RECORD_LINK: Record<string, string> = { employee_exit: "/team/hr/?tab=exits", salary_change: "/team/hr/?tab=salary", campaign_creative: "/team/marketing/", campaign_budget: "/team/marketing/", expense_claim: "/team/finance/?tab=expenses", payable: "/team/finance/?tab=bills", rate_exception: "/team/sales/?tab=exceptions" };
export default async function Approvals({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; view?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("approval", "view");
  const all = await approvalQueue(ctx, sp.view === "history" ? "all" : "pending");
  const rows = sp.view === "mine" ? all.filter((a) => a.mine) : all;
  const people = await staffDirectory();
  const name = (id: string | null) => people.find((p) => p.id === id)?.name ?? "—";
  const link = (a: (typeof rows)[number]) => (a.recordType === "requisition" ? `/team/openings/${a.recordId}/` : a.recordType === "staffing_request" ? `/team/staffing/${a.recordId}/` : a.recordType === "leave_request" && !a.mine ? "/team/leave/?view=team" : a.recordType === "payroll_run" ? `/team/finance/?run=${a.recordId}` : RECORD_LINK[a.recordType] ?? null);
  // a payroll total is a salary figure: it is read (and shown) only for people who may see salary
  const payTotals = new Map<string, number | null>();
  for (const a of rows) if (a.recordType === "payroll_run") payTotals.set(a.id, await payrollTotalFor(ctx, a.recordId));
  for (const a of rows) if (a.recordType === "salary_change" && a.status === "pending") payTotals.set(a.id, await salaryProposalFor(ctx, a.recordId));
  return (
    <>
      <Head title="Approvals" sub="One queue for headcount, offers, leave, transfers, payroll, expenses, bills, budgets and rate exceptions. Nobody can approve their own request.">
        <Link className="tm-btn alt auto" href="/team/approvals/">Waiting</Link><Link className="tm-btn alt auto" href="/team/approvals/?view=mine">I asked for</Link><Link className="tm-btn alt auto" href="/team/approvals/?view=history">History</Link>
      </Head>
      <Flash sp={sp} />
      {!rows.length ? <Empty>{T.empty.approvals}</Empty> : rows.map((a) => (
        <section className="tm-card" key={a.id}>
          <div className="tm-head" style={{ marginBottom: 6 }}><h2>{a.title}</h2><div className="tm-row"><Status value="ok" label={KIND[a.kind] ?? a.kind} /><Status value={a.status} /></div></div>
          <dl className="tm-dl"><dt>Asked by</dt><dd>{name(a.requestedBy)} on {dDateTime(a.createdAt)}</dd><dt>Decides</dt><dd>{a.ownerUserId ? name(a.ownerUserId) : roleLabel(a.ownerRole)}</dd><dt>Due</dt><dd>{dDateTime(a.dueAt)}{a.status === "pending" && a.dueAt && a.dueAt < new Date() ? <> <Status value="rejected" label="Overdue" /></> : null}</dd>
            {a.recordType === "salary_change" && a.status === "pending" ? <><dt>Yearly salary</dt><dd>{payTotals.get(a.id) == null ? "Hidden. You do not have access to salary amounts." : <><b>{dINR(payTotals.get(a.id))}</b> a year ({dINR(Math.round((payTotals.get(a.id) ?? 0) / 12))} a month)</>}</dd></> : null}
            {a.recordType === "expense_claim" ? <><dt>Bill</dt><dd><form action={expenseFileOpenAction} style={{ display: "inline" }}><input type="hidden" name="id" value={a.recordId} /><input type="hidden" name="back" value="/team/approvals/" /><button className="tm-link" type="submit">Open the bill</button></form></dd></> : null}
            {a.recordType === "campaign_creative" ? <><dt>File</dt><dd><form action={creativeFileOpenAction} style={{ display: "inline" }}><input type="hidden" name="id" value={a.recordId} /><input type="hidden" name="back" value="/team/approvals/" /><button className="tm-link" type="submit">Open the file, if one was uploaded</button></form></dd></> : null}
            {a.recordType === "payroll_run" ? <><dt>Total to pay</dt><dd>{payTotals.get(a.id) == null ? "Hidden. You do not have access to salary amounts." : <b>{dINR(payTotals.get(a.id))}</b>}</dd></> : a.amountPaise != null ? <><dt>Amount</dt><dd><b>{dINR(a.amountPaise)}</b></dd></> : null}
            {a.summary ? <><dt>Details</dt><dd style={{ whiteSpace: "pre-wrap" }}>{a.summary}</dd></> : null}
            {a.status !== "pending" ? <><dt>Decision</dt><dd>{name(a.decidedBy)} · {dDateTime(a.decidedAt)}{a.reason ? ` · ${a.reason}` : ""}</dd></> : null}</dl>
          {link(a) ? <p><Link href={link(a)!}>Open the record</Link></p> : null}
          {a.status === "pending" && a.canDecide ? (
            <form action={approvalDecideAction} style={{ marginTop: 8 }}><input type="hidden" name="id" value={a.id} /><Back value="/team/approvals/" />
              <Field label="Note" hint="Needed when you send it back or reject. Approving an offer or a payroll release asks you to confirm it is you."><input type="text" name="reason" maxLength={500} /></Field>
              <div className="tm-row"><ChoiceButton className="tm-btn" name="decision" value="approved">Approve</ChoiceButton><ChoiceButton className="tm-btn alt" name="decision" value="changes_requested">Send back for changes</ChoiceButton><ChoiceButton className="tm-btn danger" name="decision" value="rejected">Reject</ChoiceButton></div>
            </form>) : a.status === "pending" ? <p className="tm-small tm-muted">{a.mine ? "You asked for this, so someone else must decide." : a.blocked ?? "Waiting for the approver."}</p> : null}
        </section>))}
    </>
  );
}
