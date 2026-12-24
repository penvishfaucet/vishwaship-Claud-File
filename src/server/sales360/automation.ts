import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { newId } from "@/server/util/ids";
import { AUTO_SETTING, type AutoSettings, DEFAULT_AUTO, cleanAuto, dueRule, ruleProblems, sendingHours } from "@/lib/sales360-auto";
import { OPEN_STAGES } from "@/lib/sales360";
import { type Actor, S360Error, isMgr } from "./core";
import { SHOWN } from "@/server/crm/shown";

/** Sales360 → Automation (design p.15). Rules in lib/sales360-auto.ts; this file stores, runs and reports them. */
export async function autoSettings(): Promise<AutoSettings> {
  const v = (await getSetting<unknown>(AUTO_SETTING, null)).value;
  return v ? cleanAuto(v) : DEFAULT_AUTO;
}

/** Approved template names on WhatsApp, or null when WhatsApp for CRM is not connected / not reachable. */
export async function approvedNames(): Promise<{ names: string[] | null; error?: string }> {
  const { approvedTemplates, crmWaConfig } = await import("@/server/crm/whatsapp");
  const cfg = await crmWaConfig();
  if (!cfg) return { names: null, error: "WhatsApp for CRM is not connected" };
  const r = await approvedTemplates(cfg).catch((e: Error) => ({ ok: false as const, message: e.message }));
  return r.ok ? { names: r.templates.map((t) => t.name) } : { names: null, error: r.message };
}

export async function saveAutomation(a: Actor, input: unknown, intro?: { enabled: boolean; template: string; b2bTemplate: string }) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can change automation", "forbidden");
  const v = cleanAuto(input);
  const needsWa = v.enabled && (v.rules.some((r) => r.active) || intro?.enabled);
  const ap = needsWa ? await approvedNames() : { names: null as string[] | null };
  if (needsWa && !ap.names) throw new S360Error(`Cannot switch automation on: ${ap.error ?? "WhatsApp templates could not be read"}`);
  for (const r of v.rules) { const p = ruleProblems(r, ap.names); if (p) throw new S360Error(p); }
  if (intro?.enabled) {
    if (!intro.template) throw new S360Error("First message: pick an approved template");
    for (const t of [intro.template, intro.b2bTemplate].filter(Boolean)) if (ap.names && !ap.names.includes(t)) throw new S360Error(`First message: “${t}” is not approved on WhatsApp`);
  }
  const db = await getDb();
  const put = (key: string, value: unknown) => db.insert(schema.pricingSettings).values({ key, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  await put(AUTO_SETTING, v);
  if (intro) {
    const { AUTO_INTRO_SETTING } = await import("@/server/crm/whatsapp");
    await put(AUTO_INTRO_SETTING, { enabled: intro.enabled, template: intro.template.slice(0, 512), b2bTemplate: intro.b2bTemplate.slice(0, 512) });
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.automation", targetType: "setting", targetId: AUTO_SETTING, details: { automation: v, intro: intro ?? null } });
  return v;
}

/**
 * Every 5 minutes (10 AM–8 PM IST): each open lead gets at most one automated WhatsApp per sweep, each rule at most
 * once per lead. Claimed in crm_automation_runs before sending, so two workers never send the same message.
 */
export async function sweepAutomation(now = new Date(), limit = 50) {
  if (!sendingHours(now)) return { sent: 0, failed: 0, reason: "outside 10 AM–8 PM" };
  const s = await autoSettings();
  if (!s.enabled || !s.rules.some((r) => r.active && r.template)) return { sent: 0, failed: 0, reason: "off" };
  const { crmWaConfig, sendTemplate } = await import("@/server/crm/whatsapp");
  if (!(await crmWaConfig())) return { sent: 0, failed: 0, reason: "WhatsApp not connected" };
  const db = await getDb();
  const L = schema.crmLeads;
  const R = schema.crmAutomationRuns;
  const week = new Date(now.getTime() - 7 * 86400_000);
  const leads = await db.select().from(L).where(and(SHOWN, inArray(L.stage, OPEN_STAGES), isNotNull(L.mobile), isNull(L.waOptOutAt), ne(L.quality, "junk"),
    or(and(isNotNull(L.firstMessagedAt), gte(L.firstMessagedAt, new Date(now.getTime() - 45 * 86400_000))), gte(L.stageChangedAt, week)))).limit(1000);
  if (!leads.length) return { sent: 0, failed: 0 };
  const runs = await db.select().from(R).where(inArray(R.leadId, leads.map((l) => l.id)));
  let sent = 0, failed = 0;
  for (const l of leads) {
    if (sent + failed >= limit) break;
    const rule = dueRule(l, s, runs.filter((r) => r.leadId === l.id), now);
    if (!rule) continue;
    const prev = runs.find((r) => r.leadId === l.id && r.ruleId === rule.id);
    const claimed = prev
      ? await db.update(R).set({ status: "sending", attempts: sql`${R.attempts} + 1`, updatedAt: now }).where(and(eq(R.id, prev.id), eq(R.status, "failed"))).returning({ id: R.id })
      : await db.insert(R).values({ id: newId("car"), leadId: l.id, ruleId: rule.id, template: rule.template, status: "sending" }).onConflictDoNothing().returning({ id: R.id });
    if (!claimed.length) continue;
    const r = await sendTemplate(l.id, rule.template, "", undefined, { automation: rule.id }).catch((e: Error) => ({ ok: false as const, message: e.message }));
    await db.update(R).set({ status: r.ok ? "sent" : "failed", message: r.message.slice(0, 300), template: rule.template, updatedAt: now, ...(r.ok ? { createdAt: now } : {}) }).where(eq(R.id, claimed[0].id));
    if (r.ok) sent++; else failed++;
  }
  return { sent, failed };
}

/** Last automated sends with the lead, for the screen. */
export async function recentRuns(a: Actor, limit = 30) {
  const db = await getDb();
  const R = schema.crmAutomationRuns;
  const L = schema.crmLeads;
  return db.select({ id: R.id, leadId: R.leadId, ruleId: R.ruleId, template: R.template, status: R.status, attempts: R.attempts, message: R.message, at: R.updatedAt, name: L.name, leadNo: L.leadNo })
    .from(R).innerJoin(L, eq(L.id, R.leadId)).where(isMgr(a) ? undefined : eq(L.assignedTo, a.userId)).orderBy(desc(R.updatedAt)).limit(limit);
}

export async function autoStats(now = new Date()) {
  const db = await getDb();
  const R = schema.crmAutomationRuns;
  const since = new Date(now.getTime() - 30 * 86400_000);
  const rows = await db.select({ ruleId: R.ruleId, status: R.status, n: sql<number>`count(*)::int` }).from(R).where(gte(R.updatedAt, since)).groupBy(R.ruleId, R.status);
  const optOuts = await db.select({ n: sql<number>`count(*)::int` }).from(schema.crmLeads).where(gte(schema.crmLeads.waOptOutAt, since));
  return { byRule: rows.map((r) => ({ ...r, n: Number(r.n) })), optOuts: Number(optOuts[0]?.n ?? 0) };
}
