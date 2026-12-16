import "server-only";
import { and, desc, eq, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { lostReasonLabel } from "@/lib/sales360";
import { SOURCE_LABEL } from "@/lib/crm";
import { intoWorkingHours } from "@/lib/crm2";

/**
 * A person who is already in the CRM enquires again (form, website, WhatsApp, import …). Open leads are handled in
 * createLead; this is for customers and closed leads: the enquiry goes into the existing history.
 *  - customer: recorded, the salesperson is told
 *  - closed: opened again with a call task for the same salesperson (no owner when that person has left)
 *  - "Do not contact": only recorded and the managers are told; it is never opened by itself
 * Returns the lead's ID, or null when the person is new.
 */
export async function enquiredAgain(x: { mobile: string | null; emailNorm: string | null; source?: string; campaign?: string | null; note?: string | null; interest?: string | null; newAccount?: boolean }, by: string | null, now = new Date()): Promise<string | null> {
  if (!x.mobile && !x.emailNorm) return null;
  const db = await getDb();
  const L = schema.crmLeads;
  const rows = (await db.select().from(L).where(or(x.mobile ? eq(L.mobile, x.mobile) : undefined, x.emailNorm ? eq(L.emailNorm, x.emailNorm) : undefined)).orderBy(desc(L.createdAt)).limit(10)).filter((r) => !x.newAccount || !r.orgId);
  if (!rows.length) return null;
  const l = rows.find((r) => r.lostReason === "dnc" && r.stage === "closed") ?? rows.find((r) => r.stage === "converted") ?? rows[0];
  const { addActivity } = await import("@/server/crm/leads");
  const { notify } = await import("@/server/crm-app/notify");
  const { salesPeople } = await import("@/server/sales360/core");
  const { crmAppSettings } = await import("@/server/crm-app/base");
  const { crm2Settings } = await import("./settings");
  const people = await salesPeople();
  const mgrs = people.filter((p) => p.isManager).map((p) => p.id);
  const from = `${SOURCE_LABEL[x.source ?? "manual"] ?? x.source}${x.campaign ? ` — ${x.campaign}` : ""}`;
  const extra = [x.interest, x.note].filter(Boolean).join(" · ").slice(0, 400);
  const key = `again:${l.id}:${Math.floor(now.getTime() / 3600_000)}`;
  const tag = `#VS-${l.leadNo} ${l.company || l.name}`;
  const dnc = l.stage === "closed" && l.lostReason === "dnc";
  await addActivity(l.id, "form", `Enquired again (${from})${extra ? `: ${extra}` : ""}${dnc ? " — marked Do not contact, so it was not opened again" : ""}`, by, { repeat: true, source: x.source ?? "manual", campaign: x.campaign ?? null });
  if (dnc) { await notify(mgrs, "new_lead", "Do-not-contact person enquired again", `${tag} · A manager decides`, `/crm/lead/${l.id}/`, key); return l.id; }
  const owner = people.some((p) => p.id === l.assignedTo) ? l.assignedTo : null;
  if (l.stage === "closed") {
    const [s, h, { s360Settings, recompute }] = [await crm2Settings(), await crmAppSettings(), await import("@/server/sales360/core")];
    const st = await s360Settings();
    const at = intoWorkingHours(now, h, s);
    const ok = await db.update(L).set({ stage: "new", stageChangedAt: now, lostReason: null, assignedTo: owner, assignedAt: owner ? now : null, naStreak: 0, reviewAt: null, nextAction: "call", nextNote: `Enquired again (${from})`.slice(0, 300),
      nextFollowUpAt: at, fuFirstDueAt: at, fuReschedules: 0, slaEscalatedAt: null, slaDueAt: new Date(now.getTime() + st.slaMinutes * 60_000), updatedAt: now }).where(and(eq(L.id, l.id), eq(L.stage, "closed"))).returning({ id: L.id });
    if (ok.length) {
      await addActivity(l.id, "status", `Opened again: new enquiry (was closed: ${lostReasonLabel(l.lostReason) || "no reason"})`, null, { from: "closed", to: "new", auto: true });
      await recompute(l.id, now);
    }
    await notify(owner ? [owner] : mgrs, "new_lead", "Old lead enquired again", `${tag} · Next action: ${owner ? "call the customer" : "assign a salesperson"}`, `/crm/lead/${l.id}/`, key);
    return l.id;
  }
  await notify(owner ? [owner] : mgrs, "new_lead", "Your customer enquired again", `${tag} · Next action: call the customer`, `/crm/lead/${l.id}/`, key);
  return l.id;
}
