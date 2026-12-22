import Link from "next/link";
import { redirect } from "next/navigation";
import { AutomationForm, CadenceForm } from "@/components/sales360/S360Client";
import { SalesAiSettingsForm } from "@/components/sales360/SalesAiCard";
import { SALES_AI_MODES } from "@/lib/sales-ai";
import { pageActor } from "@/server/sales360/actor";
import { cadenceSettings, isMgr } from "@/server/sales360/core";
import { approvedNames, autoSettings, autoStats, recentRuns } from "@/server/sales360/automation";
import { istShort } from "@/lib/crm";
import { OPEN_STAGES, leadRef, stageLabel } from "@/lib/sales360";

export const dynamic = "force-dynamic";

const RUN: Record<string, { label: string; tone: string }> = { sent: { label: "Sent", tone: "green" }, failed: { label: "Failed", tone: "red" }, sending: { label: "Sending", tone: "blue" } };

/** Sales360 → Automation (design p.15): the follow-up workflow without code changes. */
export default async function Automation() {
  const a = await pageActor();
  if (!isMgr(a)) redirect("/admin/sales360/");
  const { autoIntroSettings } = await import("@/server/crm/whatsapp");
  const { draftUsage, salesAiSettings } = await import("@/server/sales-ai/agent");
  const [s, intro, ap, runs, stats, ai, aiUse] = await Promise.all([autoSettings(), autoIntroSettings(), approvedNames(), recentRuns(a), autoStats(), salesAiSettings(), draftUsage(new Date(Date.now() - 30 * 86400_000))]);
  const plan = await cadenceSettings();
  const ruleName = (id: string) => s.rules.find((r) => r.id === id)?.name ?? id;
  const sent = stats.byRule.filter((r) => r.status === "sent").reduce((t, r) => t + r.n, 0);
  const failed = stats.byRule.filter((r) => r.status === "failed").reduce((t, r) => t + r.n, 0);
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>Workflow automation</h2><p className="s3-sub">New lead → owner (Sales team &amp; assignment) → first message → call task (first response time) → follow-ups</p></div>
        <span className={`s3-pill ${s.enabled ? "green" : "grey"}`}>{s.enabled ? "ON" : "OFF — nothing is sent"}</span>
      </div>
      {!ap.names && <p className="s3-note">{ap.error ?? "WhatsApp templates could not be read"}. Automated messages need the business number connected in <Link className="link" href="/admin/services/">API Keys &amp; Services</Link> and templates approved by Meta. You can prepare the workflow now; it cannot be switched on until then.</p>}
      <div className="s3-kpis">
        <div className="s3-kpi"><b>{sent}</b><span>Automated messages sent (30 days)</span></div>
        <div className={`s3-kpi ${failed ? "warn" : ""}`}><b>{failed}</b><span>Failed</span></div>
        <div className="s3-kpi"><b>{stats.optOuts}</b><span>Leads who sent STOP (30 days)</span></div>
      </div>
      <section className="s3-card" id="plan" aria-label="Contact plan">
        <h2>📋 Contact plan for every lead — 5 messages + 5 calls</h2>
        <p className="s3-muted" style={{ marginTop: -6 }}>After a lead is assigned, the salesman sends Message 1 first, then makes Call 1, then Message 2, Call 2 … up to Message 5 and Call 5. Each step shows in his My tasks when it is due, and the lead card shows Msg 2/5 · Call 1/5. Messages open in the salesman&apos;s WhatsApp with this text typed in. The plan stops when the lead reaches Interested, Converted or Closed.</p>
        <CadenceForm initial={plan} />
      </section>
      <section className="s3-card" aria-label="AI salesman">
        <h2>🤖 AI salesman</h2>
        <p className="s3-muted" style={{ marginTop: -6 }}>When a lead writes on WhatsApp, Claude writes the next reply in the lead's own language and suggests the step, tag and follow-up. Training mode: nothing is sent until staff click Send in the inbox or on the lead page. Automatic: leads that come in after you switch it on are answered by the AI itself, day and night; it stays quiet for 24 hours in a chat your team writes in, and it leaves customers, buyers asking about a parcel and anything unclear to your team (bell).{ai.mode === "auto" && ai.autoSince ? ` On since ${new Date(ai.autoSince).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}.` : ""}</p>
        <SalesAiSettingsForm v={ai} modes={SALES_AI_MODES.map((m) => ({ key: m.key, label: m.label }))}
          usage={`Last 30 days: ${aiUse.drafts} suggestions for ${aiUse.leads} leads, ${aiUse.sent} sent · Claude cost about ₹${aiUse.rupees.toLocaleString("en-IN")}.`} />
      </section>
      <section className="s3-card" aria-label="Workflow">
        <h2>Workflow builder</h2>
        <AutomationForm initial={s} intro={intro} templates={ap.names ?? []} connected={!!ap.names}
          stages={OPEN_STAGES.filter((x) => x !== "new").map((x) => ({ key: x, label: stageLabel(x) }))} />
        <ul className="s3-muted" style={{ marginTop: 12, paddingLeft: 18 }}>
          <li>Only WhatsApp-approved templates are sent; every rule goes to a lead at most once.</li>
          <li>The follow-up sequence stops for good when the lead replies, is won or lost, is marked junk, or sends STOP.</li>
          <li>Nothing is sent between 8 PM and 10 AM; a message due at night goes the next morning.</li>
          <li>Call tasks come from the first response time on Sales team &amp; assignment; missed ones are escalated.</li>
        </ul>
      </section>
      <section className="s3-card" aria-label="Recent automated messages">
        <h2>Recent automated messages</h2>
        <div className="s3-wrap">
          <table className="s3-tbl">
            <thead><tr><th>When</th><th>Lead</th><th>Rule</th><th>Template</th><th>Result</th></tr></thead>
            <tbody>{runs.map((r) => (
              <tr key={r.id}><td>{istShort(r.at)}</td><td><Link className="link" href={`/admin/sales360/lead/${r.leadId}/`}>{leadRef(r.leadNo)} {r.name}</Link></td><td>{ruleName(r.ruleId)}</td><td><code>{r.template}</code></td>
                <td><span className={`s3-pill ${RUN[r.status]?.tone ?? "grey"}`}>{RUN[r.status]?.label ?? r.status}</span>{r.status === "failed" && r.message ? <div className="s3-muted" style={{ color: "#b91c1c" }}>{r.message} (try {r.attempts} of 3)</div> : null}</td></tr>
            ))}{!runs.length && <tr><td colSpan={5} className="s3-muted">Nothing sent by automation yet.</td></tr>}</tbody>
          </table>
        </div>
      </section>
    </>
  );
}
