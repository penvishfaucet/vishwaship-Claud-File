import Link from "next/link";
import { redirect } from "next/navigation";
import { ChoiceButton } from "@/components/team/ChoiceButton";
import { Back, Field, Flash, Head, Next, Status, Tabs, dDate, dDateTime } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { discoverySaveAction, leadAcceptAction, leadCallAction, leadLostAction, leadSendBackAction, quoteCloseAction, quoteCreateAction, quoteSendAction, rateExceptionAction, wonHandoffAction } from "@/server/team/dept-actions";
import { DEP, deptSettings, inDepartment } from "@/server/team/dept/core";
import { callQueue, COD_NEEDS, getLead, listLeads, listRateExceptions, LOST_REASONS, salesKpis, SEGMENTS } from "@/server/team/dept/sales";
import { requireTeam } from "@/server/team/session";
import { addDays, istDay } from "@/server/team/work/core";

const LS: Record<string, string> = { new: "New", contacted: "Contacted", follow_up: "Follow-up", interested: "Interested", signed_up: "Signed up", not_interested: "Not interested", lost: "Lost" };
const QS: Record<string, string> = { draft: "Draft", sent: "Sent to client", accepted: "Accepted", lost: "Lost", expired: "Expired" };
const RX: Record<string, string> = { pending: "Waiting for a decision", approved: "Approved", rejected: "Not approved", changes_requested: "Changes asked", cancelled: "Replaced" };
const pc = (bps: number | null) => (bps == null ? "—" : `${(bps / 100).toFixed(bps % 100 ? 1 : 0)}%`);
const mins = (m: number | null) => (m == null ? "—" : m < 90 ? `${m} min` : `${Math.round(m / 60)} hours`);

export default async function SalesWorkspace({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; tab?: string; lead?: string; view?: string; q?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("lead", "view");
  if (!inDepartment(ctx, "sales") || !can(ctx, "lead", "view", { departmentId: DEP.sales, assignedUserIds: [ctx.userId] })) redirect("/team/denied/?need=lead:view");
  const s = await deptSettings();
  const today = istDay(new Date());

  if (sp.lead) {
    const { lead: l, quotes, exceptions, calls, handoff, flow, canEdit } = await getLead(ctx, sp.lead);
    const back = `/team/sales/?lead=${l.id}`;
    const closed = ["signed_up", "lost", "not_interested"].includes(l.status);
    const waiting = flow?.status === "open";
    return (<>
      <Head title={l.company ? `${l.name} (${l.company})` : l.name} sub={`${l.mobile ?? "no mobile"}${l.city ? ` · ${l.city}` : ""}`}><Link className="tm-btn sm alt" href="/team/sales/">All leads</Link></Head>
      <Flash sp={sp} />
      <section className="tm-card" aria-labelledby="h-st"><h2 id="h-st">Status <Status value={l.status === "signed_up" ? "completed" : l.status === "lost" ? "rejected" : "pending"} label={LS[l.status] ?? l.status} /></h2>
        <Next next={waiting ? `Call the lead by ${dDateTime(flow!.slaDueAt)}, then accept it (or send it back to Marketing)` : l.status === "signed_up" ? (handoff ? "Client onboarding has your note" : "Hand the account to client onboarding below") : closed ? "Nothing more to do" : !l.segment ? "Fill in the discovery details" : quotes.length ? "Follow up on the quote" : "Make a quote"} owner={waiting || !closed ? "The salesperson" : "—"} />
        {flow?.payload && (flow.payload as { note?: string }).note ? <p className="tm-small"><b>From Marketing:</b> {(flow.payload as { note?: string }).note}{(flow.payload as { campaign?: string }).campaign ? ` (campaign: ${(flow.payload as { campaign?: string }).campaign})` : ""}</p> : null}
        {waiting && canEdit ? <div className="tm-row">
          <form action={leadAcceptAction}><input type="hidden" name="id" value={l.id} /><Back value={back} /><button className="tm-btn auto" type="submit">I have called. Accept the lead</button></form>
          <details><summary className="tm-btn sm alt">Send back to Marketing</summary><form action={leadSendBackAction}><input type="hidden" name="id" value={l.id} /><Back value="/team/sales/" /><Field label="What is wrong with it?"><input type="text" name="reason" required maxLength={300} /></Field><button className="tm-btn auto alt" type="submit">Send back</button></form></details></div> : null}
      </section>

      <section className="tm-card" aria-labelledby="h-dis"><h2 id="h-dis">Discovery</h2>
        {canEdit && !closed ? <form action={discoverySaveAction}><input type="hidden" name="id" value={l.id} /><Back value={back} />
          <div className="tm-row">
            <Field label="They ship"><select name="segment" required defaultValue={l.segment ?? ""}><option value="">Choose…</option>{SEGMENTS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>
            <Field label="Shipments a month"><input type="number" name="monthlyShipments" required min={0} defaultValue={l.monthlyShipments ?? ""} /></Field>
            <Field label="Usual weight (kg)"><input type="number" name="avgWeightKg" required min={0.01} step="0.01" defaultValue={l.avgWeightGrams ? l.avgWeightGrams / 1000 : ""} /></Field>
            <Field label="COD"><select name="codNeed" required defaultValue={l.codNeed ?? ""}><option value="">Choose…</option>{COD_NEEDS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>
          </div>
          <Field label="Main routes" hint="For example: Surat to Delhi, Mumbai, Bengaluru"><input type="text" name="lanes" required maxLength={500} defaultValue={l.lanes ?? ""} /></Field>
          <Field label="Courier they use now"><input type="text" name="currentCourier" maxLength={120} defaultValue={l.currentCourier ?? ""} /></Field>
          <button className="tm-btn auto alt" type="submit">Save discovery</button></form>
          : <p>{l.segment ? `${l.segment.toUpperCase()}, ${l.monthlyShipments ?? "?"} shipments a month, about ${l.avgWeightGrams ? l.avgWeightGrams / 1000 : "?"} kg, COD: ${l.codNeed ?? "?"}. Routes: ${l.lanes ?? "—"}` : "Not filled in."}</p>}
      </section>

      <section className="tm-card" aria-labelledby="h-q"><h2 id="h-q">Quotes</h2>
        {quotes.length ? <ul className="tm-time">{quotes.map((q) => { const ex = exceptions.find((e) => e.id === q.rateExceptionId); const below = (q.markupBps ?? s.standardMarkupBps) < s.standardMarkupBps; return (
          <li key={q.id}><b>{q.number}</b> — {q.title} · margin {pc(q.markupBps)} <Status value={q.status === "accepted" ? "accepted" : q.status === "lost" ? "rejected" : q.status === "sent" ? "sent" : "draft"} label={QS[q.status] ?? q.status} />
            <div className="tm-small tm-muted" style={{ whiteSpace: "pre-wrap" }}>{q.offerText}</div>
            {q.status === "draft" ? <Next next={below && ex?.status !== "approved" ? (ex ? "Wait for the rate exception decision" : "Ask for a rate exception (below), then send") : "Send it to the client yourself and mark it as sent"} owner={below && ex?.status === "pending" ? "Finance" : "The salesperson"} /> : null}
            {canEdit && q.status === "draft" && !(below && ex?.status !== "approved") ? <form action={quoteSendAction}><input type="hidden" name="id" value={q.id} /><Back value={back} /><button className="tm-btn sm" type="submit">Mark as sent</button></form> : null}
            {canEdit && q.status === "sent" ? <form action={quoteCloseAction} className="tm-row"><input type="hidden" name="id" value={q.id} /><Back value={back} />
              <Field label="If lost, why"><select name="lostReason"><option value="">—</option>{LOST_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select></Field>
              <ChoiceButton name="outcome" value="accepted" className="tm-btn sm">Client accepted</ChoiceButton><ChoiceButton name="outcome" value="lost" className="tm-btn sm alt">Client said no</ChoiceButton></form> : null}
          </li>); })}</ul> : <p className="tm-muted">No quotes yet.</p>}
        {canEdit && !closed ? <details><summary className="tm-btn sm alt">New quote</summary><form action={quoteCreateAction}><input type="hidden" name="leadId" value={l.id} /><Back value={back} />
          <div className="tm-row"><Field label="Title"><input type="text" name="title" required maxLength={160} /></Field><Field label="Margin %" hint={`Standard is ${pc(s.standardMarkupBps)}. Lower needs approval before sending.`}><input type="number" name="markupPercent" min={0} max={100} step="0.1" placeholder={String(s.standardMarkupBps / 100)} /></Field><Field label="Valid until"><input type="date" name="validUntil" min={today} defaultValue={addDays(today, 15)} /></Field></div>
          <Field label="What you are offering"><textarea name="offerText" required rows={4} maxLength={4000} /></Field>
          <button className="tm-btn auto" type="submit">Save draft</button></form></details> : null}
      </section>

      <section className="tm-card" aria-labelledby="h-rx"><h2 id="h-rx">Rate exception</h2>
        <p className="tm-small tm-muted">Ask here when this client needs a margin below the standard {pc(s.standardMarkupBps)}. Finance decides; below {pc(s.ownerRateFloorBps)} the owner decides. Approval does not change any price by itself.</p>
        {exceptions.length ? <ul className="tm-time">{exceptions.map((e) => <li key={e.id}><b>{pc(e.requestedMarkupBps)}</b> instead of {pc(e.standardMarkupBps)}, {e.expectedMonthlyShipments} shipments a month <Status value={e.status === "cancelled" ? "closed" : e.status} label={RX[e.status] ?? e.status} /><div className="tm-small tm-muted">{e.reason}{e.decisionNote ? ` · Decision note: ${e.decisionNote}` : ""}</div>{e.status === "pending" ? <Next next={`A decision within ${s.rateExceptionSlaHours} hours`} owner={e.requestedMarkupBps < s.ownerRateFloorBps ? "Owner" : "Finance Manager"} /> : null}{e.status === "changes_requested" ? <Next next="Change the request and send it again" owner="The salesperson" /> : null}</li>)}</ul> : null}
        {canEdit && !closed && can(ctx, "rate_exception", "create", { departmentId: DEP.sales, assignedUserIds: [l.assignedTo] }) ? <details><summary className="tm-btn sm alt">Ask for a lower margin</summary><form action={rateExceptionAction}><input type="hidden" name="leadId" value={l.id} /><Back value={back} />
          <div className="tm-row"><Field label="Margin you need (%)"><input type="number" name="requestedPercent" required min={0} max={100} step="0.1" /></Field><Field label="Shipments you expect a month"><input type="number" name="expectedMonthlyShipments" required min={1} defaultValue={l.monthlyShipments ?? ""} /></Field>
            <Field label="For which quote"><select name="quoteId"><option value="">None</option>{quotes.filter((q) => q.status === "draft").map((q) => <option key={q.id} value={q.id}>{q.number}</option>)}</select></Field></div>
          <Field label="Why should this client get it?"><textarea name="reason" required rows={2} maxLength={1000} /></Field>
          <button className="tm-btn auto" type="submit">Send for approval</button></form></details> : null}
      </section>

      <section className="tm-card" aria-labelledby="h-call"><h2 id="h-call">Calls</h2>
        {calls.length ? <ul className="tm-time">{calls.map((c) => <li key={c.id}><Link href={`/team/calls/?id=${c.id}`}>{c.subject}</Link> — {dDateTime(c.scheduledAt)} <Status value={c.status === "completed" ? "completed" : c.status === "scheduled" ? "pending" : "closed"} label={c.status} /></li>)}</ul> : <p className="tm-muted">No calls yet.</p>}
        {canEdit && !closed ? <form action={leadCallAction} className="tm-row"><input type="hidden" name="id" value={l.id} /><Back value={back} />
          <Field label="Next call on"><input type="date" name="day" required min={today} defaultValue={addDays(today, 1)} /></Field><Field label="Time"><input type="time" name="time" defaultValue="11:00" /></Field><button className="tm-btn auto alt" type="submit">Add to my call queue</button></form> : null}
      </section>

      {canEdit && !["lost", "not_interested"].includes(l.status) ? <section className="tm-card" aria-labelledby="h-won"><h2 id="h-won">Won? Hand over to client onboarding</h2>
        {handoff ? <p><Status value={handoff.status === "open" ? "pending" : "completed"} label={handoff.status === "open" ? "Waiting for the client to sign up" : "On the client's account"} /> {handoff.summary}</p> : null}
        <form action={wonHandoffAction}><input type="hidden" name="leadId" value={l.id} /><Back value={back} />
          <Field label="What was agreed, and what the client needs first" hint="The client sees this on their Get-started page, with your name."><textarea name="summary" required rows={2} maxLength={1000} defaultValue={handoff?.summary ?? ""} /></Field>
          <button className="tm-btn auto" type="submit">{handoff ? "Update the handover" : "Hand over"}</button></form>
        <p className="tm-small tm-muted">The client creates their own account at sign-up. Nothing is created for them here.</p></section> : null}

      {canEdit && !closed ? <section className="tm-card" aria-labelledby="h-lost"><h2 id="h-lost">Lost?</h2>
        <form action={leadLostAction} className="tm-row"><input type="hidden" name="id" value={l.id} /><Back value={back} />
          <Field label="Reason"><select name="reason" required><option value="">Choose…</option>{LOST_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select></Field><Field label="Note"><input type="text" name="note" maxLength={300} /></Field>
          <button className="tm-btn auto alt" type="submit">Mark as lost</button></form></section> : null}
    </>);
  }

  const tab = sp.tab ?? "leads";
  return (
    <>
      <Head title="Sales" sub="Your leads, calls, quotes and rate exceptions." />
      <Flash sp={sp} />
      <Tabs base="/team/sales/" tabs={[{ key: "leads", label: "Leads" }, { key: "queue", label: "Call queue" }, { key: "exceptions", label: "Rate exceptions" }, { key: "results", label: "Results" }]} current={tab} />

      {tab === "leads" ? await (async () => {
        const rows = await listLeads(ctx, { view: sp.view, q: sp.q });
        return (<section className="tm-card" aria-labelledby="h-l"><h2 id="h-l">Leads</h2>
          <form method="get" className="tm-row"><Field label="Search"><input type="search" name="q" defaultValue={sp.q ?? ""} placeholder="Name, business, mobile or city" /></Field>
            <Field label="Show"><select name="view" defaultValue={sp.view ?? "open"}><option value="open">Open</option><option value="won">Signed up</option><option value="lost">Lost</option><option value="all">All</option></select></Field><button className="tm-btn auto alt" type="submit">Show</button></form>
          {rows.length ? <table className="tm-table"><thead><tr><th>Lead</th><th>Owner</th><th>Volume</th><th>Status</th><th>Next</th></tr></thead><tbody>
            {rows.map((l) => <tr key={l.id}><td data-l="Lead"><Link href={`/team/sales/?lead=${l.id}`}><b>{l.name}</b></Link><div className="tm-small tm-muted">{l.company ?? ""}{l.city ? ` · ${l.city}` : ""}</div></td><td data-l="Owner">{l.owner}</td><td data-l="Volume">{l.monthlyShipments != null ? `${l.monthlyShipments} a month` : l.volume ?? "—"}</td>
              <td data-l="Status"><Status value={l.status === "signed_up" ? "completed" : l.status === "lost" ? "rejected" : "pending"} label={LS[l.status] ?? l.status} /></td>
              <td data-l="Next">{l.waiting ? <Status value={l.late ? "failed" : "pending"} label={l.late ? "First call is late" : `Call by ${dDateTime(l.callBy)}`} /> : !l.discoveryDone && !["lost", "signed_up", "not_interested"].includes(l.status) ? "Fill in discovery" : l.nextFollowUpAt ? `Follow up ${dDate(l.nextFollowUpAt)}` : "—"}</td></tr>)}
          </tbody></table> : <p className="tm-muted">No leads here. Leads appear when Marketing hands them to you.</p>}
        </section>);
      })() : null}

      {tab === "queue" ? await (async () => {
        const q = await callQueue(ctx);
        return (<section className="tm-card" aria-labelledby="h-cq"><h2 id="h-cq">Call queue</h2>
          {q.length ? <ul className="tm-time">{q.map((c) => <li key={c.id}><Link href={`/team/sales/?lead=${c.leadId}`}><b>{c.subject}</b></Link> — {dDateTime(c.scheduledAt)} {c.late ? <Status value="failed" label="Late" /> : null}<div className="tm-small tm-muted">{c.assignee}. Record the result under <Link href="/team/calls/">Calls</Link>.</div></li>)}</ul> : <p className="tm-muted">No calls waiting.</p>}
        </section>);
      })() : null}

      {tab === "exceptions" ? await (async () => {
        const rows = can(ctx, "rate_exception", "view") ? await listRateExceptions(ctx) : [];
        return (<section className="tm-card" aria-labelledby="h-rxs"><h2 id="h-rxs">Rate exceptions</h2>
          {rows.length ? <table className="tm-table"><thead><tr><th>Client</th><th>Asked</th><th>Expected volume</th><th>Status</th></tr></thead><tbody>
            {rows.map((e) => <tr key={e.id}><td data-l="Client">{e.leadId ? <Link href={`/team/sales/?lead=${e.leadId}`}>{e.who}</Link> : e.who}</td><td data-l="Asked">{pc(e.requestedMarkupBps)} instead of {pc(e.standardMarkupBps)}</td><td data-l="Expected volume">{e.expectedMonthlyShipments} a month</td><td data-l="Status"><Status value={e.status === "cancelled" ? "closed" : e.status} label={RX[e.status] ?? e.status} /></td></tr>)}
          </tbody></table> : <p className="tm-muted">No rate exceptions asked for.</p>}
          <p className="tm-small tm-muted">An approved exception is applied by the owner in Admin pricing. It never changes a client's price by itself.</p>
        </section>);
      })() : null}

      {tab === "results" ? await (async () => {
        const k = await salesKpis(ctx, 30);
        return (<>
          <div className="tm-grid" style={{ marginBottom: 14 }}>
            <div className="tm-tile"><b>{mins(k.speedToLeadMinutes)}</b><span>Speed to lead</span><small>{k.contacted} of {k.handedOver} handed-over leads contacted (30 days)</small></div>
            <div className="tm-tile"><b>{k.quoteConversion == null ? "—" : `${k.quoteConversion}%`}</b><span>Quotes accepted</span><small>{k.quotesSent} sent</small></div>
            <div className="tm-tile"><b>{k.pipeline.reduce((t, p) => t + p.n, 0)}</b><span>Open leads</span><small>about {k.pipelineShipments.toLocaleString("en-IN")} shipments a month</small></div>
            <div className="tm-tile"><b>{k.activated}</b><span>Customers activated</span><small>{k.signedUp} signed up, {k.activated} have shipped</small></div>
          </div>
          <section className="tm-card" aria-labelledby="h-pipe"><h2 id="h-pipe">Pipeline</h2>
            <ul className="tm-time">{k.pipeline.map((p) => <li key={p.status}><b>{LS[p.status]}</b>: {p.n}</li>)}</ul>
            <h3>Why leads were lost ({k.lost})</h3>
            {k.lostReasons.length ? <ul className="tm-time">{k.lostReasons.map((r) => <li key={r.key}>{r.label}: {r.n}</li>)}</ul> : <p className="tm-muted">No lost leads in the last 30 days.</p>}
          </section></>);
      })() : null}
    </>
  );
}
