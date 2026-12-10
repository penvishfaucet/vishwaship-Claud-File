/**
 * Sales360 phase 3: WhatsApp automation (design p.15). Admin-editable, OFF until the owner switches it on.
 * - First message: the existing automatic intro (CRM → Messages setting crm_auto_intro), shown and edited here.
 * - Follow-up sequence: approved template N hours after the previous message, stopped for good as soon as the lead
 *   replies, is won / lost / junk, or sends STOP.
 * - Stage message: approved template once when a lead reaches a stage (e.g. rate card after Qualified).
 * Every rule sends at most once per lead (crm_automation_runs), only approved templates, only 10 AM–8 PM IST.
 */
import { type Stage, OPEN_STAGES, V1_STAGE, isStage } from "./sales360";

export type AutoRule = { id: string; kind: "followup" | "stage"; name: string; template: string; delayHours: number; stage?: Stage; active: boolean };
export type AutoSettings = { enabled: boolean; rules: AutoRule[] };
export const AUTO_SETTING = "sales360_automation";
export const MAX_RULES = 10;
export const MAX_FAILED_TRIES = 3;

export const DEFAULT_AUTO: AutoSettings = {
  enabled: false,
  rules: [
    { id: "fu1", kind: "followup", name: "Follow-up", template: "", delayHours: 24, active: false },
    { id: "st_qualified", kind: "stage", name: "Rate card", template: "", delayHours: 0, stage: "potential", active: false },
    { id: "fu2", kind: "followup", name: "Final follow-up", template: "", delayHours: 144, active: false },
  ],
};

export function cleanAuto(v: unknown): AutoSettings {
  const o = (v ?? {}) as Partial<AutoSettings>;
  if (!Array.isArray(o.rules)) return { ...DEFAULT_AUTO, enabled: !!o.enabled };
  const seen = new Set<string>();
  const rules: AutoRule[] = [];
  for (const r of o.rules.slice(0, MAX_RULES)) {
    const id = String(r?.id ?? "").slice(0, 30);
    if (!/^[a-z0-9_]{1,30}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const kind = r.kind === "stage" ? "stage" : "followup";
    rules.push({ id, kind, name: String(r.name ?? "").trim().slice(0, 60) || "Message", template: String(r.template ?? "").trim().slice(0, 512),
      delayHours: Math.min(24 * 30, Math.max(0, Math.round(Number(r.delayHours) || 0))), active: !!r.active,
      ...(kind === "stage" ? { stage: ((st) => (st && OPEN_STAGES.includes(st) ? st : "potential"))(isStage(r.stage) ? r.stage : V1_STAGE[String(r.stage)]) } : {}) });
  }
  return { enabled: !!o.enabled, rules };
}

/** Problems that stop a rule from being switched on (shown on the screen, refused on save). */
export function ruleProblems(r: AutoRule, approved: string[] | null): string | null {
  if (!r.active) return null;
  if (!r.template) return `“${r.name}”: pick an approved template`;
  if (approved && !approved.includes(r.template)) return `“${r.name}”: template “${r.template}” is not approved on WhatsApp`;
  if (r.kind === "followup" && r.delayHours < 1) return `“${r.name}”: wait at least 1 hour`;
  return null;
}

/** 10:00–19:59 IST: automated messages are never sent at night. */
export const sendingHours = (now: Date) => { const h = new Date(now.getTime() + 5.5 * 3600_000).getUTCHours(); return h >= 10 && h < 20; };

export type AutoLead = {
  mobile: string | null; stage: string; quality: string; waOptOutAt: Date | null; firstMessagedAt: Date | null; lastWaInAt: Date | null; stageChangedAt: Date | null;
};
export type AutoRun = { ruleId: string; status: string; attempts: number; createdAt: Date; updatedAt: Date };

/** Why this lead gets no automated message at all (null = it may). */
export function blocked(l: AutoLead): string | null {
  if (!l.mobile) return "no mobile";
  if (l.waOptOutAt) return "sent STOP";
  if (!OPEN_STAGES.includes(l.stage as Stage)) return "won or lost";
  if (l.quality === "junk") return "junk";
  return null;
}

/**
 * The one rule due for this lead now, or null. Follow-ups run in their order on the screen, each N hours after the
 * previous message sent (step 1: after the first message, by anyone); any WhatsApp reply after the first message
 * ends the sequence. Stage messages: once, N hours after the lead reached that stage (within 7 days).
 */
export function dueRule(l: AutoLead, s: AutoSettings, runs: AutoRun[], now = new Date()): AutoRule | null {
  if (!s.enabled || blocked(l)) return null;
  const runOf = (id: string) => runs.find((r) => r.ruleId === id);
  const retryable = (id: string) => { const r = runOf(id); return !r || (r.status === "failed" && r.attempts < MAX_FAILED_TRIES && now.getTime() - r.updatedAt.getTime() >= 30 * 60_000); };
  const h = (n: number) => n * 3600_000;
  for (const r of s.rules) {
    if (!r.active || !r.template || r.kind !== "stage" || r.stage !== l.stage || !l.stageChangedAt) continue;
    if (now.getTime() - l.stageChangedAt.getTime() > 7 * 86400_000) continue;
    if (retryable(r.id) && now.getTime() >= l.stageChangedAt.getTime() + h(r.delayHours)) return r;
  }
  if (!l.firstMessagedAt) return null;
  if (l.lastWaInAt && l.lastWaInAt > l.firstMessagedAt) return null; // they replied: a person takes over
  let anchor = l.firstMessagedAt;
  for (const r of s.rules) {
    if (!r.active || !r.template || r.kind !== "followup") continue;
    const run = runOf(r.id);
    if (run?.status === "sent") { anchor = run.createdAt; continue; }
    if (run && !retryable(r.id)) return null; // a step gave up: the sequence stops there
    return now.getTime() >= anchor.getTime() + h(r.delayHours) ? r : null;
  }
  return null;
}
