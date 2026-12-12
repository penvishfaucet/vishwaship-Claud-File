import Link from "next/link";
import { redirect } from "next/navigation";
import { CrmWaChat } from "@/components/admin/CrmWaChat";
import { SalesAiCard } from "@/components/sales360/SalesAiCard";
import { draftView, latestDraft, pendingDraftLeads, salesAiSettings } from "@/server/sales-ai/agent";
import { pageActor } from "@/server/sales360/actor";
import { S360Error, namesOf } from "@/server/sales360/core";
import { INBOX_TABS, chatFor, inboxCounts, listInbox } from "@/server/sales360/inbox";
import { initials } from "@/server/sales360/view";
import { istShort, telLink } from "@/lib/crm";
import { leadRef, stageLabel } from "@/lib/sales360";

export const dynamic = "force-dynamic";

/** Sales360 → WhatsApp inbox (design p.8): conversations, the chat, and the lead beside it. */
export default async function Inbox({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const a = await pageActor();
  const sp = await searchParams;
  // owner 2026-12-13: the team replies in the WhatsApp-style screen; ?classic=1 keeps this older view
  if (sp.classic !== "1") {
    const u = new URLSearchParams();
    for (const k of ["tab", "q", "lead"]) if (sp[k]) u.set(k, sp[k]!);
    redirect(`/admin/chats/${u.size ? `?${u}` : ""}`);
  }
  const tab = INBOX_TABS.some((t) => t.key === sp.tab) ? sp.tab! : "reply";
  const q = (sp.q ?? "").slice(0, 80);
  const [rows, counts] = await Promise.all([listInbox(a, tab, q), inboxCounts(a)]);
  const pick = sp.lead ?? rows[0]?.id;
  const open = pick ? await chatFor(a, pick).catch((e) => { if (e instanceof S360Error) return null; throw e; }) : null;
  const owner = open?.lead.assignedTo ? (await namesOf([open.lead.assignedTo])).get(open.lead.assignedTo) : null;
  const [aiSet, aiPending, aiDraft] = await Promise.all([salesAiSettings(), pendingDraftLeads(rows.map((r) => r.id)), open ? latestDraft(open.lead.id).then(draftView) : Promise.resolve(null)]);
  const href = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const all = { tab, q: q || undefined, ...p };
    for (const [k, v] of Object.entries(all)) if (v) u.set(k, v);
    return `/admin/sales360/inbox/?${u}`;
  };
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>WhatsApp inbox</h2><p className="s3-sub">{counts.reply} waiting for a reply · {counts.unread} unread{a.s360 === "executive" ? " · your leads" : ""}</p></div>
        <form className="s3-search" action="/admin/sales360/inbox/" style={{ maxWidth: 320 }}>
          <input type="hidden" name="tab" value={tab} />
          <input className="input" name="q" defaultValue={q} placeholder="Search name, business, mobile" aria-label="Search conversations" />
          <button className="s3-btn">Search</button>
        </form>
      </div>
      <nav className="s3-chips" aria-label="Inbox views" style={{ marginBottom: 10 }}>
        {INBOX_TABS.map((t) => <Link key={t.key} className={`s3-chip ${tab === t.key ? "on" : ""}`} href={href({ tab: t.key, lead: undefined })}>{t.label}{t.key === "reply" && counts.reply ? ` (${counts.reply})` : t.key === "unread" && counts.unread ? ` (${counts.unread})` : ""}</Link>)}
      </nav>
      <div className="s3-inbox">
        <section className="s3-card" aria-label="Conversations" style={{ padding: 0 }}>
          <ul className="s3-convs">
            {rows.map((r) => (
              <li key={r.id}><Link className={r.id === pick ? "on" : ""} href={href({ lead: r.id })}>
                <span className="s3-av">{initials(r.name)}</span>
                <span className="t"><b><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>{r.waUnread > 0 ? <span className="s3-unread">{r.waUnread}</span> : r.at ? <small className="s3-muted">{istShort(r.at)}</small> : null}</b>
                  <span>{aiPending.has(r.id) ? "🤖 " : ""}{r.waOptOutAt ? "⛔ STOP · " : r.needsReply ? "↩ " : ""}{r.preview || (r.company ?? "")}</span></span>
              </Link></li>
            ))}
            {!rows.length && <li className="s3-muted" style={{ padding: 14 }}>{tab === "reply" ? "Nobody is waiting for a reply." : "No chats here."}</li>}
          </ul>
        </section>
        <section className="s3-card" aria-label="Chat">
          {!open ? <p className="s3-muted">Pick a conversation.</p>
            : !open.connected ? (
              <p className="s3-note">WhatsApp for CRM is not connected, so messages cannot be sent or received here. Connect the business number in <Link className="link" href="/admin/services/">API Keys &amp; Services</Link> (WhatsApp for CRM Leads, or Meta WhatsApp Cloud API). Until then use <Link className="link" href={`/admin/sales360/lead/${open.lead.id}/`}>the lead page</Link> to open the chat in your own WhatsApp.</p>
            ) : !open.lead.mobile ? <p className="s3-muted">This lead has no mobile number.</p>
            : (
              <>
                <h2 style={{ marginBottom: 4 }}>{open.lead.name}</h2>
                {a.s360 !== "finance" && <SalesAiCard key={aiDraft?.id ?? "none"} leadId={open.lead.id} draft={aiDraft} windowOpen={open.windowOpen} canWork mode={aiSet.mode} />}
                {open.lead.waOptOutAt && <p className="s3-note" style={{ color: "#b91c1c" }}>Replied STOP on {istShort(open.lead.waOptOutAt)} — templates and automatic messages are blocked. You may still answer if they write to you.</p>}
                <CrmWaChat id={open.lead.id} mobile={open.lead.mobile} name={open.lead.name} chat={open.chat} templates={open.templates} templatesError={open.templatesError}
                  windowOpen={open.windowOpen} windowEndsAt={open.windowEndsAt} apiPath="/api/admin/sales360" />
                <p className="s3-muted" style={{ marginTop: 8 }}>Free text only within 24 hours of their last message; outside it, an approved template. Ticks come from WhatsApp itself.</p>
              </>
            )}
        </section>
        {open && (
          <aside className="s3-card" aria-label="Lead">
            <h2>Lead</h2>
            <dl className="s3-facts" style={{ gridTemplateColumns: "1fr" }}>
              <div><dt>Lead</dt><dd>{leadRef(open.lead.leadNo)} · {open.lead.company ?? open.lead.name}</dd></div>
              <div><dt>Stage</dt><dd>{stageLabel(open.lead.stage)}</dd></div>
              <div><dt>Owner</dt><dd>{owner ?? "Unassigned"}</dd></div>
              <div><dt>Score</dt><dd>{open.lead.score}/100</dd></div>
              {open.lead.monthlyShipments ? <div><dt>Monthly orders</dt><dd>{open.lead.monthlyShipments}</dd></div> : null}
              {open.lead.campaign ? <div><dt>Came from</dt><dd>{open.lead.campaign}</dd></div> : null}
            </dl>
            <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
              <Link className="s3-btn pri" href={`/admin/sales360/lead/${open.lead.id}/`}>Open workspace</Link>
              {open.lead.mobile && <a className="s3-btn" href={telLink(open.lead.mobile)}>Call</a>}
            </div>
          </aside>
        )}
      </div>
    </>
  );
}
