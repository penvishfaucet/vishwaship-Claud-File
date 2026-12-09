import { Back, Flash, Head, Sim, Status, dDateTime } from "@/components/team/ui";
import { notifyRetryAction, ruleSetAction, runRetryAction } from "@/server/team/actions";
import { deliveryModeAction } from "@/server/team/owner-actions";
import { can } from "@/server/team/authz";
import { automationHealth } from "@/server/team/automation";
import { notificationHealth } from "@/server/team/notifications";
import { requireTeam } from "@/server/team/session";
import { deliveryMode } from "@/server/team/settings";

const TIMING_LABEL: Record<string, string> = { hoursBefore: "Hours before", hoursAfter: "Hours after", repeatDays: "Repeat for (days)", afterDays: "Start after (days)", everyDays: "Every (days)", maxReminders: "At most (reminders)" };
export default async function Automation({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("automation", "view");
  const [h, n, mode] = [await automationHealth(), await notificationHealth(), await deliveryMode()];
  const edit = can(ctx, "automation", "edit");
  const back = "/team/admin/automation/";
  return (
    <>
      <Head title="Automation health" sub="Reminders and follow-ups the system does on its own. Automation never approves, rejects, verifies or pays." />
      <Flash sp={sp} />
      <div className="tm-grid" style={{ marginBottom: 14 }}>
        <div className="tm-tile"><b>{h.rules.filter((r) => r.enabled).length}</b><span>Rules switched on</span><small>of {h.rules.length}</small></div>
        <div className="tm-tile"><b>{h.failed.length}</b><span>Failed runs to look at</span></div>
        <div className="tm-tile"><b>{h.pendingEvents}</b><span>Events waiting</span><small>Normally 0; picked up within a minute</small></div>
        <div className="tm-tile"><b>{n.counts.failed ?? 0}</b><span>Messages that failed</span><small>{(n.counts.sent ?? 0) + (n.counts.delivered ?? 0)} sent · {n.counts.simulated ?? 0} simulated</small></div>
      </div>
      <p className="tm-card">Message delivery: <b>{mode === "mock" ? "Practice mode" : "Live"}</b> {mode === "mock" ? <Sim /> : null} <span className="tm-small tm-muted">{mode === "mock" ? "Nothing reaches real people. Before going live, go through docs/portal/launch-checklist.md." : "Emails are sent for real. WhatsApp from the portal stays simulated until its templates are approved."}</span></p>
      {ctx.isSuperAdmin ? <details className="tm-card"><summary><b>{mode === "mock" ? "Switch to live messages" : "Go back to practice mode"}</b></summary>
        <form action={deliveryModeAction}><Back value="/team/admin/automation/" /><input type="hidden" name="mode" value={mode === "mock" ? "live" : "mock"} />
          <p>{mode === "mock" ? "After this, emails from the portal (to candidates and to staff) are really sent. It can be switched on only on the live site." : "After this, portal messages are stored and labelled Simulated. Nothing leaves."}</p>
          <div className="tm-field"><label>Reason<input type="text" name="reason" required maxLength={300} placeholder="For example: launch checklist completed" /></label><small>Kept in the audit log. You will be asked to confirm it is you.</small></div>
          <button className="tm-btn auto" type="submit">{mode === "mock" ? "Switch to live" : "Switch to practice mode"}</button></form></details> : null}
      <h2>Rules</h2>
      {h.rules.map((r) => { const cfg = Object.entries(r.triggerConfig as Record<string, unknown>).filter(([k]) => k in TIMING_LABEL); const later = r.actionType === "later_phase"; return (
        <section className="tm-card" key={r.id}>
          <div className="tm-head" style={{ marginBottom: 4 }}><h3>{r.name}</h3><div className="tm-row">{later ? <Status value="draft" label="Arrives in a later phase" /> : <Status value={r.enabled ? "active" : "draft"} label={r.enabled ? "On" : "Off"} />}</div></div>
          <p className="tm-small tm-muted">{r.description}</p>
          {!later ? <p className="tm-small">Ran {r.ok} time(s){r.failed ? `, ${r.failed} failed` : ""}{r.lastRun ? ` · last ${dDateTime(new Date(r.lastRun))}` : ""}</p> : null}
          {edit && !later ? <form action={ruleSetAction} className="tm-row"><Back value={back} /><input type="hidden" name="key" value={r.key} /><input type="hidden" name="enabledField" value="1" />
            <label className="tm-check" style={{ margin: 0 }}><input type="checkbox" name="enabled" defaultChecked={r.enabled} />Switched on</label>
            {cfg.map(([k, v]) => <label key={k} className="tm-small" style={{ flex: "0 1 150px" }}>{TIMING_LABEL[k]}<input type="text" name={`cfg:${k}`} defaultValue={Array.isArray(v) ? v.join(", ") : String(v)} inputMode="numeric" /></label>)}
            <button className="tm-btn alt sm" type="submit">Save</button></form> : null}
        </section>); })}
      <h2>Failed runs</h2>
      {h.failed.length ? <table className="tm-table"><thead><tr><th>When</th><th>Rule</th><th>What went wrong</th><th></th></tr></thead><tbody>{h.failed.map((f) => <tr key={f.id}><td data-l="When">{dDateTime(f.startedAt)}</td><td data-l="Rule">{h.rules.find((r) => r.id === f.ruleId)?.name ?? "—"}</td><td data-l="Problem" className="tm-small">{f.error}</td>
        <td>{edit ? <form action={runRetryAction}><Back value={back} /><input type="hidden" name="id" value={f.id} /><button className="tm-btn alt sm">Try again</button></form> : null}</td></tr>)}</tbody></table> : <p className="tm-card tm-muted">No failed runs.</p>}
      <h2 style={{ marginTop: 14 }}>Messages that failed</h2>
      {n.failed.length ? <table className="tm-table"><thead><tr><th>When</th><th>Message</th><th>To</th><th>What went wrong</th><th></th></tr></thead><tbody>{n.failed.map((m) => <tr key={m.id}><td data-l="When">{dDateTime(m.createdAt)}</td><td data-l="Message">{m.templateKey.replace(/_/g, " ")} ({m.channel})</td><td data-l="To">{m.recipientMasked}</td><td data-l="Problem" className="tm-small">{m.lastError} · tried {m.attempts} time(s)</td>
        <td>{edit ? <form action={notifyRetryAction}><Back value={back} /><input type="hidden" name="id" value={m.id} /><button className="tm-btn alt sm">Send again</button></form> : null}</td></tr>)}</tbody></table> : <p className="tm-card tm-muted">No failed messages.</p>}
    </>
  );
}
