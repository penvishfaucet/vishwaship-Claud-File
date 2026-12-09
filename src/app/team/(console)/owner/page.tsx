import Link from "next/link";
import { Flash, Head, Status, dDate, dDateTime, dINR } from "@/components/team/ui";
import { ownerDashboard } from "@/server/team/owner/dashboard";
import { exportsLeft, mayExport } from "@/server/team/owner/exports";
import { requireTeam } from "@/server/team/session";

const Tile = ({ href, n, label, note, tone }: { href?: string; n: React.ReactNode; label: string; note?: React.ReactNode; tone?: "bad" | "ok" }) => {
  const body = <><b style={tone === "bad" ? { color: "var(--tm-bad, #b42318)" } : undefined}>{n}</b><span>{label}</span>{note ? <small>{note}</small> : null}</>;
  return href ? <Link className="tm-tile" href={href}>{body}</Link> : <div className="tm-tile">{body}</div>;
};
const STAGE: Record<string, string> = { new: "New", contacted: "Contacted", follow_up: "Follow up", interested: "Interested" };

export default async function OwnerPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("owner_dashboard", "view");
  const d = await ownerDashboard(ctx);
  const dl = (kind: string) => mayExport(ctx, kind);
  const left = await exportsLeft(ctx);
  const nothing = !d.pipeline && !d.hiring && !d.attendance && !d.marketing && !d.money && !d.approvals && !d.handoffs;
  return (
    <>
      <Head title="Owner dashboard" sub={`The business in one page, as of ${dDateTime(d.at)}. Each box opens the screen where the work is done.`} />
      <Flash sp={sp} />
      {nothing ? <div className="tm-card tm-empty"><p>Your access does not include any of the parts of this page yet. Ask the Super Admin.</p></div> : null}

      {d.approvals ? <section className="tm-card" aria-labelledby="o-ap"><h2 id="o-ap">Waiting for a decision</h2>
        <div className="tm-grid">
          <Tile href="/team/approvals/" n={d.approvals.forMe} label="For you to decide" note={d.approvals.forMe ? "Open Approvals" : "Nothing is waiting for you"} tone={d.approvals.forMe ? "bad" : undefined} />
          <Tile href="/team/approvals/" n={d.approvals.total} label="Waiting in all queues" note={d.approvals.oldest ? `Oldest asked on ${dDate(d.approvals.oldest)}` : "All clear"} />
          <Tile href="/team/approvals/" n={d.approvals.late} label="Past their due time" tone={d.approvals.late ? "bad" : undefined} />
        </div>
        {d.approvals.kinds.length ? <table className="tm-table" style={{ marginTop: 12 }}><thead><tr><th>Queue</th><th>Waiting</th><th>For you</th><th>Late</th></tr></thead><tbody>
          {d.approvals.kinds.map((k) => <tr key={k.kind}><td data-l="Queue">{k.label}</td><td data-l="Waiting">{k.n}</td><td data-l="For you">{k.mine}</td><td data-l="Late">{k.late ? <Status value="rejected" label={String(k.late)} /> : "0"}</td></tr>)}
        </tbody></table> : null}
        {dl("approvals") ? <p className="tm-small"><a href="/api/team/export/?kind=approvals">Download the waiting list (CSV)</a></p> : null}
      </section> : null}

      {d.pipeline ? <section className="tm-card" aria-labelledby="o-sales"><h2 id="o-sales">Revenue pipeline (Sales, last 30 days)</h2>
        <div className="tm-grid">
          <Tile href="/team/sales/" n={d.pipeline.pipeline.reduce((t, p) => t + p.n, 0)} label="Open leads" note={`about ${d.pipeline.pipelineShipments.toLocaleString("en-IN")} shipments a month`} />
          <Tile href="/team/sales/?tab=results" n={d.pipeline.signedUp} label="Clients signed up" note={`${d.pipeline.activated} have started shipping`} />
          <Tile href="/team/sales/?tab=results" n={d.pipeline.quoteConversion == null ? "—" : `${d.pipeline.quoteConversion}%`} label="Quotes accepted" note={`${d.pipeline.quotesSent} sent`} />
          <Tile href="/team/sales/?tab=results" n={d.pipeline.lost} label="Leads lost" note={d.pipeline.lostReasons[0] ? `Most common reason: ${d.pipeline.lostReasons.slice().sort((a, b) => b.n - a.n)[0].label}` : undefined} />
        </div>
        <p className="tm-small tm-muted">By stage: {d.pipeline.pipeline.map((p) => `${STAGE[p.status] ?? p.status.replace(/_/g, " ")} ${p.n}`).join(" · ")}</p>
        {dl("leads") ? <p className="tm-small"><a href="/api/team/export/?kind=leads&view=open">Download open leads (CSV)</a></p> : null}
      </section> : null}

      {d.money ? <section className="tm-card" aria-labelledby="o-money"><h2 id="o-money">Payments and COD</h2>
        <div className="tm-grid">
          <Tile n={dINR(d.money.payments.credited.paise)} label="Wallet payments received" note={`${d.money.payments.credited.n} payments in 30 days`} />
          <Tile n={d.money.payments.toVerify.n} label="Payments to verify" note={d.money.payments.toVerify.n ? `${dINR(d.money.payments.toVerify.paise)} · done in Admin → Recharges` : "None waiting"} tone={d.money.payments.toVerify.n ? "bad" : undefined} />
          <Tile n={dINR(d.money.cod.due.paise)} label="COD to pay to clients" note={`${d.money.cod.due.n} payouts scheduled${d.money.cod.due.late ? `, ${d.money.cod.due.late} past their date` : ""}`} tone={d.money.cod.due.late ? "bad" : undefined} />
          <Tile n={dINR(d.money.cod.paid30.paise)} label="COD paid to clients" note={`${d.money.cod.paid30.n} payouts in 30 days`} />
          <Tile href="/team/finance/?tab=money" n={dINR(d.money.receivables.paise)} label="Clients owe us" note={`${d.money.receivables.clients} wallets below zero`} tone={d.money.receivables.clients ? "bad" : undefined} />
          <Tile href="/team/finance/?tab=bills" n={dINR(Number(d.money.payables.approved?.sum ?? 0) + Number(d.money.payables.pending?.sum ?? 0))} label="Bills to pay" note={`${d.money.payables.pending?.n ?? 0} waiting for approval, ${d.money.payables.approved?.n ?? 0} approved`} />
          <Tile href="/team/finance/?tab=expenses" n={dINR(d.money.expensesToPay.paise)} label="Expenses to pay back" note={`${d.money.expensesToPay.n} approved claims`} />
          <Tile n={d.money.openWeightDisputes} label="Weight disputes open" note="Handled in Admin → Weight" />
        </div>
        {d.money.months.length ? <table className="tm-table" style={{ marginTop: 12 }}><thead><tr><th>Month</th><th>Shipments</th><th>Charged to clients</th><th>All costs</th><th>GST to pay</th><th>Profit</th><th>Net profit</th></tr></thead><tbody>
          {d.money.months.map((m) => <tr key={m.month}><td data-l="Month">{m.month}</td><td data-l="Shipments">{m.shipments.toLocaleString("en-IN")}</td><td data-l="Charged to clients">{dINR(m.sellPaise)}</td><td data-l="All costs">{dINR(m.costPaise)}</td><td data-l="GST to pay">{dINR(m.gstPaise)}</td><td data-l="Profit"><b>{dINR(m.marginPaise)}</b>{m.marginPct == null ? "" : ` (${m.marginPct}%)`}</td><td data-l="Net profit">{dINR(m.netProfitPaise)}</td></tr>)}
        </tbody></table> : <p className="tm-muted">No confirmed shipments in the last three months.</p>}
        {d.money.payroll ? <p className="tm-small">Payroll: {d.money.payroll.length ? d.money.payroll.map((p) => `${p.period} ${p.status.replace(/_/g, " ")}${p.totalPaise == null ? "" : ` (${dINR(p.totalPaise)})`}`).join(" · ") : "none prepared yet"}. <Link href="/team/finance/">Open Finance</Link></p> : null}
        <p className="tm-small tm-muted">Read-only. Profit is the same figure as Admin → Profit &amp; Loss: charged to clients, less every cost and the GST to pay; your own accounts are left out. <Link href="/admin/pnl/">Open the full P&amp;L</Link>. COD and payments are handled in the Admin console.</p>
        {dl("payables") ? <p className="tm-small"><a href="/api/team/export/?kind=payables">Download bills (CSV)</a>{dl("expenses") ? <> · <a href="/api/team/export/?kind=expenses">Download expenses (CSV)</a></> : null}</p> : null}
      </section> : null}

      {d.marketing ? <section className="tm-card" aria-labelledby="o-mkt"><h2 id="o-mkt">Campaign spend (last 30 days)</h2>
        <div className="tm-grid">
          <Tile href="/team/marketing/?tab=results" n={dINR(d.marketing.spentPaise)} label="Spent" note="As recorded by Marketing" />
          <Tile href="/team/marketing/?tab=results" n={d.marketing.leads} label="Leads" note={`${d.marketing.qualified} qualified`} />
          <Tile href="/team/marketing/?tab=results" n={d.marketing.cplPaise == null ? "—" : dINR(d.marketing.cplPaise)} label="Cost per lead" note={d.marketing.cpqlPaise == null ? undefined : `${dINR(d.marketing.cpqlPaise)} per qualified lead`} />
          <Tile href="/team/marketing/?tab=results" n={`${d.marketing.unknownShare}%`} label="Leads with unknown source" note={`${d.marketing.unknown} leads`} tone={d.marketing.unknownShare > 30 ? "bad" : undefined} />
        </div>
        {dl("campaigns") ? <p className="tm-small"><a href="/api/team/export/?kind=campaigns">Download campaigns (CSV)</a></p> : null}
      </section> : null}

      {d.hiring ? <section className="tm-card" aria-labelledby="o-hire"><h2 id="o-hire">Hiring and people</h2>
        <div className="tm-grid">
          <Tile href="/team/openings/" n={d.hiring.openRoles} label="Open roles" />
          <Tile href="/team/candidates/" n={d.hiring.inProgress} label="Candidates in progress" />
          <Tile href="/team/hr/" n={d.hiring.headcount} label="People working now" />
          <Tile href="/team/hr/?tab=people" n={d.hiring.timeToFillDays == null ? "—" : `${d.hiring.timeToFillDays} days`} label="Time to fill a role" note={d.hiring.acceptanceRate == null ? "No offers answered yet" : `${d.hiring.acceptanceRate}% of offers accepted`} />
        </div>
        {dl("candidates") ? <p className="tm-small"><a href="/api/team/export/?kind=candidates">Download candidates (CSV)</a></p> : null}
      </section> : null}

      {d.attendance ? <section className="tm-card" aria-labelledby="o-att"><h2 id="o-att">Attendance today</h2>
        <div className="tm-grid">
          <Tile href="/team/manager/" n={`${d.attendance.checkedIn} of ${d.attendance.people}`} label="Checked in" note={`${d.attendance.onLeave} on leave`} />
          <Tile href="/team/manager/" n={d.attendance.exceptionCount} label="Attendance exceptions" tone={d.attendance.exceptionCount ? "bad" : undefined} />
          <Tile href="/team/manager/" n={d.attendance.lateTasks} label="Tasks past their time" tone={d.attendance.lateTasks ? "bad" : undefined} />
          <Tile href="/team/leave/" n={d.attendance.pendingLeave} label="Leave requests waiting" />
        </div>
        {d.attendance.exceptions.length ? <ul className="tm-time" style={{ marginTop: 12 }}>{d.attendance.exceptions.map((e) => <li key={`${e.userId}${e.day}${e.issue}`}><b>{e.name}</b> — {e.label}<div className="tm-small tm-muted">{e.day}</div></li>)}</ul> : <p className="tm-muted">No attendance exceptions.</p>}
      </section> : null}

      {(d.handoffs || d.automation || d.backup) ? <section className="tm-card" aria-labelledby="o-sys"><h2 id="o-sys">Is everything running?</h2>
        <div className="tm-grid">
          {d.handoffs ? <Tile href="/team/flows/" n={d.handoffs.late} label="Handoffs that are late" note={`${d.handoffs.open} open between departments`} tone={d.handoffs.late ? "bad" : undefined} /> : null}
          {d.automation ? <Tile href="/team/admin/automation/" n={d.automation.failed} label="Automation failures" note={`${d.automation.rulesOn} of ${d.automation.rules} rules switched on`} tone={d.automation.failed ? "bad" : undefined} /> : null}
          {d.backup ? <Tile href="/team/admin/data/" n={d.backup.error ? "?" : d.backup.missingToday ? "Missing" : "Done"} label="Today's backup" note={d.backup.error ? "The backup storage could not be read" : d.backup.lastDay ? `Last backup: ${d.backup.lastDay}` : "No backup in the last 7 days"} tone={d.backup.error || d.backup.missingToday ? "bad" : undefined} /> : null}
        </div>
      </section> : null}

      <p className="tm-small tm-muted">You see only the parts and rows your access allows. Downloads are recorded; you have {left.left} of {left.perDay} left today.{dl("owner-summary") ? <> <a href="/api/team/export/?kind=owner-summary">Download this page as a spreadsheet (CSV)</a></> : null}</p>
    </>
  );
}
