import { eq, inArray } from "drizzle-orm";
import { AgentSettingsForm, ComplaintForm, ContactsEditor, DraftCard, type DraftView, EscalationActions, MailboxCard, MsgFiles, PanelReply } from "@/components/admin/SupportAgent";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { ESC_STATUS_LABEL, issueLabel, partnerLabel } from "@/lib/support-agent";
import { activity, escalations, escalationThread, getAgentSettings, heldCounts, listContacts, pendingDrafts, recipientsFor } from "@/server/support-agent/agent";
import { aiReady } from "@/server/support-agent/ai";
import { dailyPreview } from "@/server/support-agent/digest";
import { ticketPartners } from "@/server/support/courier-tickets";
import type { TicketAttachment } from "@/lib/support";
import { listMailboxes, publicMailbox } from "@/server/support-agent/mailbox";

export const dynamic = "force-dynamic";
export const metadata = { title: "Support Agent (AI) — Vishwaship Admin" };

const TABS = [["drafts", "To approve"], ["complaint", "AWB complaint"], ["complaints", "Complaints"], ["daily", "Daily mail"], ["log", "Activity log"], ["settings", "Settings"]] as const;
type Tab = (typeof TABS)[number][0];
const when = (d: Date | null) => (d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const fileNames = (v: unknown) => ((v as TicketAttachment[] | null) ?? []).map((x) => x.name);
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]).join(", ") : "");

/**
 * Admin → Support Agent (AI): drafts waiting for the owner (customer replies and courier-partner mails), the AWB complaint
 * screen, every complaint with its mail thread, the activity log of every message, and the settings
 * (agent on/off, approve vs automatic, the owner's mailboxes, escalation addresses per partner and courier).
 */
export default async function SupportAgentPage({ searchParams }: { searchParams: Promise<{ tab?: string; awb?: string; esc?: string; all?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("tickets.read");
  const write = can(s.role, "tickets.write"), settingsWrite = can(s.role, "integrations.write");
  const tab: Tab = sp.esc ? "complaints" : (TABS.find(([k]) => k === sp.tab)?.[0] ?? (sp.awb ? "complaint" : "drafts"));
  const [settings, aiOn, drafts, held] = await Promise.all([getAgentSettings(), aiReady(), pendingDrafts(), heldCounts()]);
  const db = await getDb();

  let body: React.ReactNode = null;
  if (tab === "drafts") {
    const escIds = [...new Set(drafts.map((d) => d.escalationId).filter((x): x is string => !!x))];
    const tIds = [...new Set(drafts.map((d) => d.ticketId).filter((x): x is string => !!x))];
    const escs = escIds.length ? await db.select().from(schema.partnerEscalations).where(inArray(schema.partnerEscalations.id, escIds)) : [];
    const tks = tIds.length ? await db.select({ t: schema.tickets, o: schema.orgs }).from(schema.tickets).innerJoin(schema.orgs, eq(schema.orgs.id, schema.tickets.orgId)).where(inArray(schema.tickets.id, tIds)) : [];
    const E = new Map(escs.map((e) => [e.id, e])), T = new Map(tks.map((x) => [x.t.id, x]));
    const views: DraftView[] = drafts.map((d) => {
      const e = d.escalationId ? E.get(d.escalationId) : undefined, t = d.ticketId ? T.get(d.ticketId) : undefined;
      const context = d.kind === "customer_reply"
        ? `Ticket #${t?.t.number ?? "?"} · ${t?.o.businessName ?? ""}${t?.t.awb ? ` · AWB ${t.t.awb}` : ""}`
        : `AWB ${e?.awb ?? "?"} · ${e ? partnerLabel(e.provider) : ""}${e?.carrierCode ? ` (${e.carrierCode})` : ""} · ${e ? issueLabel(e.issueType) : ""}`;
      return { id: d.id, kind: d.kind, status: d.status, to: list(d.toEmails), cc: list(d.ccEmails), subject: d.subject ?? "", body: d.body, from: d.fromEmail, aiNote: d.aiNote, error: d.error, language: d.language, ai: d.aiGenerated, createdAt: when(d.createdAt),
        files: fileNames(d.attachments), context, href: d.kind === "customer_reply" ? (d.ticketId ? `/admin/tickets/?open=${d.ticketId}` : null) : e?.shipmentId ? `/admin/shipments/${e.shipmentId}/` : null };
    });
    body = views.length ? <div className="col" style={{ gap: 12 }}>{views.map((v) => <DraftCard key={v.id} d={v} write={v.kind === "customer_reply" ? write : settingsWrite} panel={write} />)}</div>
      : <div className="card empty"><p className="muted small">Nothing waiting for approval.{settings.enabled ? "" : " The agent is OFF — switch it on in Settings to draft ticket replies automatically."}</p></div>;
  } else if (tab === "complaint") {
    body = write ? <ComplaintForm defaultAwb={(sp.awb ?? "").slice(0, 60)} aiOn={aiOn} /> : <p className="small muted">You can read but not raise complaints.</p>;
  } else if (tab === "complaints") {
    const thread = sp.esc ? await escalationThread(sp.esc) : null;
    const rows = await escalations(sp.all ? "all" : "open");
    body = (
      <div className="col" style={{ gap: 14 }}>
        {thread && (
          <section className="card col" style={{ padding: 14, gap: 10 }} aria-label={`Complaint ${thread.esc.ref}`}>
            <div className="row between wrap" style={{ gap: 8 }}>
              <div><h2 style={{ margin: 0, fontSize: 17 }}>{thread.esc.ref} · AWB {thread.esc.awb}</h2>
                <p className="tiny muted" style={{ margin: 0 }}>{partnerLabel(thread.esc.provider)}{thread.esc.carrierCode ? ` · ${thread.esc.carrierCode}` : ""} · {issueLabel(thread.esc.issueType)} · follow-ups {thread.esc.followUps}{thread.esc.partnerRef ? ` · their ticket ${thread.esc.partnerRef}` : ""}{thread.esc.ticketId ? " · linked to a customer ticket" : ""}</p></div>
              <span className="row wrap" style={{ gap: 6 }}><span className="chip c-pending">{ESC_STATUS_LABEL[thread.esc.status] ?? thread.esc.status}</span>{write && <EscalationActions id={thread.esc.id} status={thread.esc.status} />}</span>
            </div>
            {thread.esc.replySummary && <p className="note small" style={{ margin: 0 }}><b>Latest:</b> {thread.esc.replySummary}</p>}
            <ol className="chat-thread" style={{ padding: 0 }}>
              {thread.msgs.map((m) => (
                <li key={m.id} className={`chat-msg ${m.direction === "out" ? "me" : "them"}`}>
                  <small className="who">{m.direction === "in" ? `Partner (${m.fromEmail ?? "panel"})` : m.kind === "customer_reply" ? "To customer" : `You (${m.fromEmail ?? "mailbox"}) → ${list(m.toEmails) || (m.status === "sent" ? "partner's panel" : "no address yet")}`}, {when(m.sentAt ?? m.createdAt)} · {m.status}</small>
                  <span style={{ whiteSpace: "pre-wrap" }}>{m.subject ? <b>{m.subject}{"\n"}</b> : null}{m.body}{m.aiNote && m.direction === "in" ? `\n\nAI: ${m.aiNote}` : ""}</span>
                  <MsgFiles id={m.id} files={fileNames(m.attachments)} />
                </li>
              ))}
            </ol>
            {write && thread.esc.status !== "draft" && <PanelReply id={thread.esc.id} />}
            {thread.esc.ticketId && <a className="small link" href={`/admin/tickets/?open=${thread.esc.ticketId}`}>Open the customer ticket →</a>}
          </section>
        )}
        <div className="row between wrap"><nav className="pills"><a className={!sp.all ? "pill on" : "pill"} href="/admin/support-agent/?tab=complaints">Open</a><a className={sp.all ? "pill on" : "pill"} href="/admin/support-agent/?tab=complaints&all=1">All</a></nav></div>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Ref</th><th>AWB</th><th>Partner</th><th>Issue</th><th>Status</th><th>Last mail</th><th>Reply</th></tr></thead><tbody>
          {rows.length === 0 && <tr><td colSpan={7} className="small muted">No complaints{sp.all ? "" : " open"}.</td></tr>}
          {rows.map((e) => (
            <tr key={e.id}>
              <td><a className="id-link mono" href={`/admin/support-agent/?esc=${e.id}${sp.all ? "&all=1" : ""}`}>{e.ref}</a></td>
              <td className="mono">{e.shipmentId ? <a className="id-link" href={`/admin/shipments/${e.shipmentId}/`}>{e.awb}</a> : e.awb}</td>
              <td>{partnerLabel(e.provider)}{e.carrierCode ? <span className="tiny muted"> · {e.carrierCode}</span> : null}</td>
              <td className="small">{issueLabel(e.issueType)}</td>
              <td><span className="chip c-pending">{ESC_STATUS_LABEL[e.status] ?? e.status}</span>{e.followUps > 0 && <span className="tiny muted"> · {e.followUps} follow-up(s)</span>}</td>
              <td className="small">{when(e.lastSentAt)}</td>
              <td className="small">{e.replySummary ?? "—"}</td>
            </tr>
          ))}
        </tbody></table></div>
      </div>
    );
  } else if (tab === "daily") {
    const mails = await dailyPreview();
    body = (
      <div className="col" style={{ gap: 14 }}>
        <p className="small muted" style={{ margin: 0 }}>This is how the daily mail would look right now. Opening this page sends nothing.{settings.partnerMails === "digest" ? ` The real one goes at ${settings.digestAt}, after the tracking is checked again.` : " The daily mail is OFF: switch it on in Settings."}</p>
        {!mails.length && <div className="card empty"><p className="muted small">Nothing is open with any courier partner.</p></div>}
        {mails.map((m) => (
          <details key={m.key} className="card col" style={{ padding: 14, gap: 10 }} open={mails.length === 1}>
            <summary><b>{m.name}</b> · {m.rows} shipment(s){m.later.length ? ` · ${m.later.length} moving today, not asked` : ""}{m.solved ? ` · ${m.solved} solved, left out` : ""}</summary>
            <p className="tiny muted" style={{ margin: "8px 0" }}>To: {m.to.join(", ")}</p>
            {!m.mails.length && <p className="small muted">No mail: nothing to ask.</p>}
            {m.mails.map((c) => (
              <details key={c.category} style={{ marginTop: 8 }}>
                <summary><b>{c.title}</b> · {c.rows} AWB</summary>
                <p className="small" style={{ margin: "8px 0 4px" }}><b>{c.subject}</b></p>
                <p className="tiny muted" style={{ margin: "0 0 8px" }}>{c.cc.length ? `CC: ${c.cc.join(", ")}` : "No CC"}{c.more ? ` · ${c.more} more wait for the next day` : ""}</p>
                <iframe title={`${c.title} to ${m.name}`} sandbox="" srcDoc={c.html} style={{ width: "100%", height: 520, border: "1px solid var(--line, #d5dbe8)", background: "#fff" }} />
              </details>
            ))}
          </details>
        ))}
      </div>
    );
  } else if (tab === "log") {
    const rows = await activity(300);
    body = (
      <div className="tbl-wrap"><table className="tbl"><thead><tr><th>When</th><th>What</th><th>From → To</th><th>Subject / text</th><th>Status</th></tr></thead><tbody>
        {rows.length === 0 && <tr><td colSpan={5} className="small muted">No messages yet.</td></tr>}
        {rows.map((m) => (
          <tr key={m.id}>
            <td className="small">{when(m.sentAt ?? m.createdAt)}</td>
            <td className="small">{m.kind.replace(/_/g, " ")}{m.aiGenerated ? " · AI" : ""}{m.approvedBy ? ` · ${m.approvedBy.startsWith("system:") ? "auto" : "approved"}` : ""}</td>
            <td className="small">{m.direction === "in" ? `${m.fromEmail ?? "?"} → you` : m.kind === "customer_reply" ? "→ customer ticket" : `${m.fromEmail ?? "—"} → ${list(m.toEmails)}${list(m.ccEmails) ? ` (cc ${list(m.ccEmails)})` : ""}`}</td>
            <td className="small" style={{ maxWidth: 420 }}>{m.escalationId ? <a className="link" href={`/admin/support-agent/?esc=${m.escalationId}`}>{m.subject ?? m.body.slice(0, 80)}</a> : m.ticketId ? <a className="link" href={`/admin/tickets/?open=${m.ticketId}`}>{m.body.slice(0, 100)}</a> : m.body.slice(0, 100)}</td>
            <td><span className={`chip ${m.status === "sent" || m.status === "received" ? "c-active" : m.status === "failed" ? "c-failed" : m.status === "discarded" ? "c-draft" : "c-pending"}`}>{m.status}</span>{m.error && <span className="tiny t-debit" style={{ display: "block" }}>{m.error}</span>}</td>
          </tr>
        ))}
      </tbody></table></div>
    );
  } else {
    const [mbs, contacts, carriers] = await Promise.all([listMailboxes(), listContacts(),
      db.selectDistinct({ code: schema.shipments.carrierCode, name: schema.shipments.carrierName }).from(schema.shipments).limit(200)]);
    const seen = new Set<string>();
    const routes = await Promise.all((await ticketPartners()).map(async (p) => ({ ...p, ...(await recipientsFor(p.provider, null)) })));
    const auto = settings.enabled && settings.mode === "auto";
    body = (
      <div className="col" style={{ gap: 14 }}>
        <AgentSettingsForm s={settings} mailboxes={mbs.map((m) => ({ id: m.id, email: m.email, ready: m.active && !!m.secretsEnc && m.lastTestOk !== false }))} write={settingsWrite} aiOn={aiOn} />
        <section className="card col" style={{ padding: 14, gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>Where a customer&apos;s ticket goes</h2>
          <p className="small muted" style={{ margin: 0 }}>The AWB decides the booking partner. With an email address the ticket goes to them by itself{auto ? "" : " (once the agent is ON and set to Fully automatic above)"}. Without one it waits in “To approve”, ready to copy into the partner&apos;s own panel.</p>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Partner</th><th>Goes to</th><th>How</th></tr></thead><tbody>
            {routes.map((r) => <tr key={r.provider}><td>{r.name}</td><td className="small">{r.to.join(", ") || "No email saved"}</td>
              <td><span className={`chip ${r.to.length && auto ? "c-active" : "c-pending"}`}>{!r.to.length ? "By hand in their panel" : auto ? "Automatic" : "After your approval"}</span></td></tr>)}
          </tbody></table></div>
        </section>
        <section className="col" style={{ gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>Your mailboxes</h2>
          <p className="small muted" style={{ margin: 0 }}>Complaints go out from your own email ID, so the partner sees your address and replies to you. The password is stored encrypted and never shown again.</p>
          {mbs.map((m) => { const p = publicMailbox(m); return <MailboxCard key={m.id} write={settingsWrite} m={{ ...p, imapCheckedAt: p.imapCheckedAt?.toISOString() ?? null }} />; })}
          {settingsWrite && <MailboxCard m={null} write />}
        </section>
        <ContactsEditor write={settingsWrite} carriers={carriers.filter((c) => !seen.has(c.code) && seen.add(c.code))}
          rows={contacts.map((c) => ({ id: c.id, provider: c.provider, carrierCode: c.carrierCode, to: list(c.toEmails), cc: list(c.ccEmails), note: c.note }))} />
        <p className="tiny muted">No courier partner (Shipmozo, Shiprocket, Velocity, Shipora X, Delhivery) publishes an API for support tickets, so complaints go by email. Each mail carries a reference like [VSE-7K2Q9P] in the subject; keep it when replying so the agent can match the partner&apos;s answer.</p>
      </div>
    );
  }

  return (
    <>
      <div className="page-h"><div>
        <h1>Support Agent (AI)</h1>
        <p className="small muted" style={{ margin: "4px 0 0" }}>
          Agent <b>{settings.enabled ? "ON" : "OFF"}</b> · {settings.mode === "auto" ? "fully automatic" : "you approve every message"} · Claude AI {aiOn ? "connected" : "not connected"}
        </p>
      </div></div>
      <nav className="seg-tabs" aria-label="Support agent" style={{ marginBottom: 12 }}>
        {TABS.map(([k, l]) => <a key={k} href={`/admin/support-agent/?tab=${k}`} className={tab === k ? "on" : ""} aria-current={tab === k ? "page" : undefined}>{l}{k === "drafts" && drafts.length ? ` (${drafts.length})` : ""}</a>)}
      </nav>
      {settings.partnerMails !== "each" && <p className="note small" style={{ margin: "0 0 12px" }}>
        {settings.partnerMails === "hold" ? <><b>Mails to courier partners are PAUSED.</b> New issues are saved and nothing is lost.</> : <><b>Once a day, one mail per category</b> to each courier partner at {settings.digestAt}.</>}{" "}
        {held.length ? <>Waiting now: {held.map((h) => `${partnerLabel(h.provider)} ${h.n}`).join(", ")}.</> : "Nothing is waiting."}
      </p>}
      {body}
    </>
  );
}
