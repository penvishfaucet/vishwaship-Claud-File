import "server-only";
import { eq } from "drizzle-orm";
import type { SimpleCard } from "@/components/sales360/SimpleCrm";
import { getDb, schema } from "@/server/db/client";
import { istShort, telLink, waLink } from "@/lib/crm";
import { CLIENT_SOURCE, type ClientMessage, clientRef } from "@/lib/client-crm";
import { QUALITIES, s360Outcome } from "@/lib/sales360";
import { UNANSWERED } from "@/lib/sales360-calls";
import type { CrmActor } from "./actor";
import { type ClientLead, namesOf, settings, talks } from "./core";

export async function businessName(orgId: string) {
  const O = schema.orgs;
  const [o] = await (await getDb()).select({ b: O.businessName, n: O.name }).from(O).where(eq(O.id, orgId));
  return o?.b || o?.n || "";
}
/** Ready messages with the business name filled in ({name} is filled per lead). */
export async function readyMessages(orgId: string): Promise<ClientMessage[]> {
  const [s, b] = await Promise.all([settings(orgId), businessName(orgId)]);
  return s.messages.map((m) => ({ ...m, text: m.text.replace(/\{business\}/g, b) }));
}
const CALLED: Record<string, string> = { info_sent: "Talked", callback: "Talked, call again", no_answer: "Not picked up", wrong_number: "Wrong number" };
/** Leads (already read in the person's scope) as the cards of the Simple CRM screen. */
export async function cards(a: CrmActor, rows: Array<ClientLead & { msgs?: number; lastMsgAt?: string | Date | null }>): Promise<SimpleCard[]> {
  const [names, said] = await Promise.all([namesOf(a.orgId), talks(a, rows.map((r) => r.id))]);
  const now = new Date();
  return rows.map((r) => {
    const q = QUALITIES.find((x) => x.key === r.quality), open = r.stage !== "won" && r.stage !== "closed", next = open ? r.nextFollowUpAt : null;
    return {
      id: r.id, ref: clientRef(r.leadNo), name: r.name, company: r.company ?? "", mobile: r.mobile ?? "", tel: r.mobile ? telLink(r.mobile) : "", wa: r.mobile ? waLink(r.mobile) : "",
      stage: r.stage === "won" ? "converted" : r.stage, stageLabel: "", business: "", channel: "", ship: "", volume: "", wants: r.interest ?? "",
      priority: r.quality, priorityLabel: q && q.key !== "unrated" ? q.label : "", priorityTone: q?.tone ?? "grey",
      last: r.lastNote ?? "", lastAt: istShort(r.lastActivityAt), next: next ? istShort(next) : "", nextAt: next?.toISOString() ?? null, overdue: !!next && next < now,
      owner: r.assignedTo ? names.get(r.assignedTo) ?? "" : "", ownerId: r.assignedTo ?? "", canWork: true, closeReason: r.closeReason, account: null,
      inPlan: false, msgs: 0, calls: r.callAttempts, planNext: "", planNextKey: "", planDue: "", planOverdue: false, callList: "", callLine: "",
      city: r.city ?? "", source: [CLIENT_SOURCE[r.source] ?? r.source, r.campaign].filter(Boolean).join(" · "), came: istShort(r.createdAt),
      callN: r.callAttempts, missed: UNANSWERED.includes(r.lastCallOutcome ?? ""),
      lastCall: r.lastCallAt ? `${CALLED[r.lastCallOutcome ?? ""] ?? s360Outcome(r.lastCallOutcome)?.label ?? ""} · ${istShort(r.lastCallAt)}` : "",
      msgN: Number(r.msgs ?? 0), lastMsg: r.lastMsgAt ? istShort(new Date(r.lastMsgAt)) : "",
      talks: (said.get(r.id) ?? []).map((t) => ({ ...t, at: istShort(t.at) })),
    };
  });
}
