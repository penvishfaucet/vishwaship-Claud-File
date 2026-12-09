import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { can, listScope } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { callCancelAction, callDoneAction, callRescheduleAction, callScheduleAction } from "@/server/team/work-actions";
import { CALL_OUTCOMES, listCalls, outcomeLabel } from "@/server/team/work/calls";
import { istDay, members } from "@/server/team/work/core";

const KIND: Record<string, string> = { prospect: "Prospect", candidate: "Candidate", general: "General" };
const WHEN = [{ key: "", label: "To do" }, { key: "today", label: "Today" }, { key: "overdue", label: "Missed" }, { key: "done", label: "Done" }];

export default async function Calls({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; when?: string; view?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("call", "view");
  const scope = listScope(ctx, "call", "assign");
  const canAssign = !scope.none;
  const view = sp.view ?? "mine";
  const rows = await listCalls(ctx, { view, when: sp.when });
  const people = canAssign ? (await members(scope.all ? null : scope.departmentIds)).filter((m) => m.userId !== ctx.userId) : [];
  const back = `/team/calls/${sp.when || sp.view ? `?${new URLSearchParams({ ...(sp.when ? { when: sp.when } : {}), ...(sp.view ? { view: sp.view } : {}) })}` : ""}`;
  const today = istDay(new Date());
  return (
    <>
      <Head title="Calls and follow-ups" sub={view === "mine" ? "Calls assigned to you." : "Calls of your team."}>
        {WHEN.map((w) => <Link key={w.key} className="tm-btn alt auto" href={`/team/calls/?${new URLSearchParams({ ...(w.key ? { when: w.key } : {}), ...(sp.view ? { view: sp.view } : {}) })}`} aria-current={(sp.when ?? "") === w.key ? "page" : undefined}>{w.label}</Link>)}
        {canAssign ? <Link className="tm-btn alt auto" href={`/team/calls/?view=${view === "mine" ? "team" : "mine"}`}>{view === "mine" ? "Show my team" : "Show only mine"}</Link> : null}
      </Head>
      <Flash sp={sp} />
      {can(ctx, "call", "create") && !ctx.preview ? (
        <details className="tm-more"><summary>Schedule a call</summary>
          <form action={callScheduleAction}><Back value="/team/calls/" />
            <div className="tm-row">
              <Field label="Kind of call"><select name="kind" defaultValue="general"><option value="general">General</option><option value="prospect">Prospect (Sales)</option><option value="candidate">Candidate (HR)</option></select></Field>
              <Field label="Who are we calling"><input type="text" name="contactName" maxLength={120} placeholder="Name" /></Field>
              {canAssign ? <Field label="Who makes the call"><select name="assigneeUserId"><option value="">Me</option>{people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select></Field> : null}
            </div>
            <Field label="What is the call about"><input type="text" name="subject" required maxLength={200} /></Field>
            <div className="tm-row"><Field label="Date"><input type="date" name="day" required defaultValue={today} min={today} /></Field><Field label="Time"><input type="time" name="time" defaultValue="11:00" /></Field></div>
            <button className="tm-btn auto" type="submit">Schedule call</button>
          </form>
        </details>) : null}
      {rows.length ? rows.map((c) => (
        <section className="tm-card" key={c.id} id={c.id}>
          <div className="tm-head" style={{ marginBottom: 6 }}><h2>{c.contactName || c.subject}</h2><div className="tm-row"><Status value="ok" label={KIND[c.kind] ?? c.kind} />{c.status === "scheduled" ? (c.overdue ? <Status value="rejected" label="Missed" /> : <Status value="sent" label="Scheduled" />) : <Status value={c.status === "done" ? "approved" : "cancelled"} label={c.status === "done" ? outcomeLabel(c.outcome) : "Cancelled"} />}</div></div>
          <p className="tm-small tm-muted" style={{ margin: 0 }}>{c.subject} · {dDateTime(c.scheduledAt)}{view !== "mine" ? ` · ${c.assigneeName}` : ""}{c.parentCallId ? " · follow-up" : ""}
            {c.relatedType === "application" && c.relatedId ? <> · <Link href={`/team/candidates/${c.relatedId}/`}>Open candidate</Link></> : null}</p>
          {c.notes ? <p className="tm-small" style={{ whiteSpace: "pre-wrap" }}>{c.notes}</p> : null}
          {c.status === "scheduled" && c.canEdit && !ctx.preview ? (
            <>
              <form action={callDoneAction} style={{ marginTop: 8 }}><input type="hidden" name="id" value={c.id} /><Back value={back} />
                <div className="tm-row">
                  <Field label="What happened"><select name="outcome" required defaultValue=""><option value="" disabled>Choose</option>{CALL_OUTCOMES.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select></Field>
                  <Field label="Next follow-up date" hint="Leave empty: “no answer” and “call back” get the next working day by themselves."><input type="date" name="nextDay" min={today} /></Field>
                  <Field label="Time"><input type="time" name="nextTime" /></Field>
                </div>
                <Field label="Notes"><input type="text" name="notes" maxLength={1000} defaultValue={c.notes ?? ""} /></Field>
                <button className="tm-btn auto" type="submit">Save outcome</button>
              </form>
              <details className="tm-more"><summary>Move or cancel</summary>
                <form action={callRescheduleAction} className="tm-row"><input type="hidden" name="id" value={c.id} /><Back value={back} /><input type="date" name="day" required min={today} aria-label="New date" style={{ flex: "1 1 140px" }} /><input type="time" name="time" defaultValue="11:00" aria-label="New time" style={{ flex: "1 1 110px" }} /><button className="tm-btn alt auto" type="submit">Move</button></form>
                <form action={callCancelAction} className="tm-row" style={{ marginTop: 8 }}><input type="hidden" name="id" value={c.id} /><Back value={back} /><input type="text" name="reason" required maxLength={200} placeholder="Reason" aria-label="Reason for cancelling" style={{ flex: "2 1 180px" }} /><button className="tm-btn danger auto" type="submit">Cancel call</button></form>
              </details>
            </>) : null}
        </section>)) : <Empty>No calls here. {sp.when === "done" ? "Finished calls appear in this list." : "Schedule a call, or wait for your manager to assign one."}</Empty>}
    </>
  );
}
