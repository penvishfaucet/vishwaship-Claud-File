import { redirect } from "next/navigation";
import { WaApp, type WaChatHead, type WaRow } from "@/components/sales360/WaApp";
import { pageActor } from "@/server/sales360/actor";
import { S360Error, namesOf } from "@/server/sales360/core";
import { INBOX_TABS, chatFor, inboxCounts, listInbox } from "@/server/sales360/inbox";
import { draftView, latestDraft, pendingDraftLeads, salesAiSettings } from "@/server/sales-ai/agent";
import { leadRef, stageLabel } from "@/lib/sales360";
import { WorkPill } from "@/components/sales360/WorkPill";
import { StaffHeartbeat } from "@/components/admin/StaffHeartbeat";
import "@/styles/wa-inbox.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "WhatsApp — Vishwaship Sales" };

/**
 * Sales360 WhatsApp, full screen (owner 2026-12-13: "bilkul WhatsApp jaisa"): the chat list on the left, the chat on
 * the right — on a phone the list first and the chat full screen. Same data, rules and sending as the Sales360 inbox
 * (business number 85320 32394 on the Cloud API), plus the AI salesman's suggestion above the message box.
 */
export default async function WhatsAppPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  const sp = await searchParams;
  const tab = sp.tab === "ai" ? "ai" : INBOX_TABS.some((t) => t.key === sp.tab) ? sp.tab! : "all";
  const q = (sp.q ?? "").slice(0, 80);
  const [all, counts, ai] = await Promise.all([listInbox(a, tab === "ai" ? "all" : tab, q), inboxCounts(a), salesAiSettings()]);
  const pending = await pendingDraftLeads(all.map((r) => r.id));
  const rows: WaRow[] = all.filter((r) => tab !== "ai" || pending.has(r.id)).map((r) => ({
    id: r.id, name: r.name, company: r.company ?? "", at: r.at ? r.at.toISOString() : null, unread: r.waUnread, needsReply: r.needsReply, optOut: !!r.waOptOutAt,
    lastText: r.lastText, lastOut: r.lastOut, lastStatus: r.lastStatus, ai: pending.has(r.id),
  }));
  const open = sp.lead ? await chatFor(a, sp.lead).catch((e) => { if (e instanceof S360Error) return null; throw e; }) : null;
  let head: WaChatHead | null = null;
  if (open) {
    const l = open.lead;
    const owner = l.assignedTo ? (await namesOf([l.assignedTo])).get(l.assignedTo) ?? null : null;
    head = {
      id: l.id, name: l.name, mobile: l.mobile ?? "", ref: leadRef(l.leadNo), stage: stageLabel(l.stage), owner, score: l.score, company: l.company ?? "",
      city: l.city ?? "", monthly: l.monthlyShipments ?? null, campaign: l.campaign ?? "", optOut: !!l.waOptOutAt, connected: open.connected,
      windowOpen: open.windowOpen, windowEndsAt: open.windowEndsAt, templates: open.templates, templatesError: open.templatesError ?? null,
      chat: open.chat, draft: draftView(await latestDraft(l.id)),
    };
  }
  return (
    <><StaffHeartbeat /><WorkPill uid={a.userId} /><WaApp me={a.name} rows={rows} tab={tab} q={q} counts={{ ...counts, ai: pending.size }} aiMode={ai.mode} aiName={ai.persona} chat={head} /></>
  );
}
