import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { addActivity } from "@/server/crm/leads";
import { type Actor, leadFor, recompute, setFollowUp, setQuality, setStage } from "@/server/sales360/core";
import { stageIndex, stageLabel } from "@/lib/sales360";
import { latestDraft, setDraftStatus, SalesAiError } from "./agent";

/**
 * Staff clicked "Apply" on an AI suggestion: move the lead's step (forward only, or Closed with the reason), set the
 * Hot / Warm / Cold tag, fill business details that are still empty, set the next follow-up, and — when the AI says
 * the owner should talk now — ring the admin bell. Every change goes through Sales360's normal rules and timeline.
 */
export async function applyDraft(a: Actor, leadId: string, draftId: string, opts: { auto?: boolean; alertOwner?: boolean } = {}): Promise<string[]> {
  const l = await leadFor(a, leadId);
  const d = await latestDraft(l.id);
  if (!d || d.id !== draftId) throw new SalesAiError("A newer AI suggestion exists — refresh the page");
  const m = d.meta;
  const done: string[] = [];

  const goClosed = m.stage === "closed" && l.stage !== "converted";
  const goForward = m.stage !== "closed" && !["converted", "recharge_pending", "closed"].includes(l.stage) && stageIndex(m.stage) > stageIndex(l.stage);
  if (goClosed || goForward) {
    if (await setStage(a, l.id, m.stage, goClosed ? m.closeReason || "other" : null, "AI suggestion")) done.push(`step → ${stageLabel(m.stage)}`);
  }
  if (m.quality !== "unrated" && m.quality !== l.quality && !goClosed) {
    if (await setQuality(a, l.id, m.quality)) done.push(`tag → ${m.quality}`);
  }

  const fill: Partial<typeof schema.crmLeads.$inferInsert> = {};
  if (m.segment && !l.segment) fill.segment = m.segment;
  if (m.codNeed && !l.codNeed) fill.codNeed = m.codNeed;
  if (m.monthlyShipments > 0 && !l.monthlyShipments) fill.monthlyShipments = m.monthlyShipments;
  if (m.city.trim() && !l.city) fill.city = m.city.trim().slice(0, 80);
  if (m.company.trim() && !l.company) fill.company = m.company.trim().slice(0, 120);
  if (Object.keys(fill).length) {
    const db = await getDb();
    await db.update(schema.crmLeads).set({ ...fill, updatedAt: new Date() }).where(eq(schema.crmLeads.id, l.id));
    await recompute(l.id);
    done.push(`details: ${Object.keys(fill).join(", ")}`);
  }

  if (!goClosed && m.followUpHours > 0) {
    await setFollowUp(a, l.id, new Date(Date.now() + m.followUpHours * 3600_000), "AI suggestion");
    done.push(`follow-up in ${m.followUpHours} h`);
  }

  if (opts.auto ? opts.alertOwner : m.handToOwner) {
    const { staffAlert } = await import("@/server/payments/recharge");
    await staffAlert("sales_ai_hot", `🔥 ${l.name}: ${m.summaryHi}`.slice(0, 200), `/admin/sales360/lead/${l.id}/`, "crm.manage");
    await addActivity(l.id, "status", `🔥 AI: owner should talk now — ${m.summaryHi}`.slice(0, 1000), a.userId, { salesAiHot: true });
    done.push("owner alerted");
  }

  if (opts.auto) await setDraftStatus(l.id, d.id, "sent", { autoApplied: done });
  else await setDraftStatus(l.id, d.id, "applied", { appliedBy: a.userId, appliedAt: new Date().toISOString() });
  return done;
}
