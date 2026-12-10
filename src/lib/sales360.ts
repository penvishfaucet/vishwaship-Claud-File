/**
 * Sales360 rules shared by pages, the API and the server (no database here, so it is unit-tested directly).
 * Stage, call outcome, quality and follow-up are four separate fields (spec): a call outcome may move the stage
 * forward, but never backwards, and never changes quality except "invalid number" → junk.
 */
import { fromIstInput, istInput } from "@/lib/crm";

export const STAGES = [
  { key: "new", label: "New", legacy: "new" },
  { key: "assigned", label: "Assigned", legacy: "new" },
  { key: "attempted", label: "Contact attempted", legacy: "contacted" },
  { key: "contacted", label: "Contacted", legacy: "contacted" },
  { key: "qualified", label: "Qualified", legacy: "interested" },
  { key: "requirement", label: "Requirement captured", legacy: "interested" },
  { key: "quotation", label: "Quotation sent", legacy: "interested" },
  { key: "negotiation", label: "Negotiation", legacy: "interested" },
  { key: "signup_sent", label: "Signup link sent", legacy: "interested" },
  { key: "registered", label: "Registered", legacy: "signed_up" },
  { key: "kyc_pending", label: "KYC pending", legacy: "signed_up" },
  { key: "activated", label: "Account active", legacy: "signed_up" },
  { key: "converted", label: "Converted", legacy: "signed_up" },
  { key: "lost", label: "Lost", legacy: "lost" },
] as const;
export type Stage = (typeof STAGES)[number]["key"];
export const STAGE_KEYS = STAGES.map((s) => s.key) as Stage[];
export const isStage = (s: unknown): s is Stage => STAGE_KEYS.includes(s as Stage);
export const stageLabel = (s: string) => STAGES.find((x) => x.key === s)?.label ?? s;
export const stageIndex = (s: string) => STAGE_KEYS.indexOf(s as Stage);
/** Stages reached only from verified customer events (signup, KYC, wallet) — never set by hand. */
export const SYSTEM_STAGES: Stage[] = ["registered", "kyc_pending", "activated", "converted"];
/** Open = still being worked by sales. */
export const OPEN_STAGES: Stage[] = ["new", "assigned", "attempted", "contacted", "qualified", "requirement", "quotation", "negotiation", "signup_sent"];
export const WON_STAGES: Stage[] = ["registered", "kyc_pending", "activated", "converted"];
/** Columns of the Kanban board. */
export const BOARD_STAGES: Stage[] = ["new", "assigned", "attempted", "contacted", "qualified", "requirement", "quotation", "negotiation", "signup_sent", "registered", "kyc_pending", "activated", "converted"];

/** Same keys as the team portal Sales workspace (server/team/dept/sales.ts), plus a few for calls. */
export const LOST_REASONS = [
  { key: "not_interested", label: "Not interested" },
  { key: "price", label: "Price too high" },
  { key: "competitor", label: "Chose another company" },
  { key: "no_need", label: "No need right now" },
  { key: "serviceability", label: "We do not serve their pincodes" },
  { key: "no_response", label: "Never reachable / stopped responding" },
  { key: "invalid", label: "Invalid / wrong number" },
  { key: "not_a_fit", label: "Not a fit (volume or product)" },
  { key: "duplicate", label: "Duplicate" },
  { key: "other", label: "Other" },
] as const;
export const SEGMENTS = [{ key: "b2c", label: "B2C" }, { key: "b2b", label: "B2B" }, { key: "both", label: "B2B + B2C" }] as const;
export const COD_NEEDS = [{ key: "none", label: "No COD" }, { key: "some", label: "Some COD" }, { key: "mostly", label: "Mostly COD" }] as const;
/** "B2C + COD" for the workspace. */
export const requirementText = (l: { segment?: string | null; codNeed?: string | null }) =>
  [SEGMENTS.find((s) => s.key === l.segment)?.label, l.codNeed === "mostly" || l.codNeed === "some" ? "COD" : l.codNeed === "none" ? "Prepaid" : null].filter(Boolean).join(" + ");
export const lostReasonLabel = (k: string | null | undefined) => LOST_REASONS.find((r) => r.key === k)?.label ?? (k || "");

/** The old CRM status for a stage, so the old pages, sweeps, badges and the team portal keep working. */
export function legacyStatus(stage: string, lostReason?: string | null): string {
  if (stage === "lost") return lostReason === "not_interested" ? "not_interested" : "lost";
  return STAGES.find((s) => s.key === stage)?.legacy ?? "new";
}
/** Stage for a lead whose old status was changed outside Sales360 (old CRM page, team portal, signup sweep). */
export function stageFromLegacy(status: string, l: { assignedTo?: string | null; connectedAt?: Date | null; lastWaInAt?: Date | null }): Stage {
  switch (status) {
    case "new": return l.assignedTo ? "assigned" : "new";
    case "contacted": case "follow_up": return l.connectedAt || l.lastWaInAt ? "contacted" : "attempted";
    case "interested": return "qualified";
    case "signed_up": return "registered";
    default: return "lost";
  }
}

/** Move only forward (a later call never pulls a Quotation lead back to Contacted). Lost / won are kept. */
export function forwardStage(cur: string, to: Stage): Stage {
  if (!isStage(cur)) return to;
  if (cur === "lost" || WON_STAGES.includes(cur)) return cur;
  if (to === "lost") return "lost";
  return stageIndex(to) > stageIndex(cur) ? to : cur;
}

export const QUALITIES = [
  { key: "unrated", label: "New", tone: "muted" },
  { key: "hot", label: "Hot", tone: "green" },
  { key: "warm", label: "Warm", tone: "orange" },
  { key: "potential", label: "Potential", tone: "blue" },
  { key: "cold", label: "Cold", tone: "grey" },
  { key: "junk", label: "Junk", tone: "red" },
] as const;
export type Quality = (typeof QUALITIES)[number]["key"];
export const isQuality = (q: unknown): q is Quality => QUALITIES.some((x) => x.key === q);
export const qualityLabel = (q: string) => QUALITIES.find((x) => x.key === q)?.label ?? q;
/** The old CRM's Hot / Potential / Cold. */
export const qualityToTemp = (q: string): "hot" | "potential" | "cold" | null =>
  q === "hot" ? "hot" : q === "warm" || q === "potential" ? "potential" : q === "cold" || q === "junk" ? "cold" : null;

/** Call outcomes (design p.7). `stage` is the furthest it can move the lead; `connected` = we spoke. */
export const S360_OUTCOMES = [
  // "info_sent" is the old CRM key for "spoke to them", so Team Live and the old pages count it as connected
  { key: "info_sent", label: "Connected", stage: "contacted", connected: true },
  { key: "interested", label: "Connected — interested", stage: "qualified", connected: true },
  { key: "callback", label: "Call back", stage: "contacted", connected: true },
  { key: "no_answer", label: "No answer", stage: "attempted", connected: false },
  { key: "busy", label: "Busy", stage: "attempted", connected: false },
  { key: "switched_off", label: "Switched off", stage: "attempted", connected: false },
  { key: "wrong_number", label: "Invalid number", stage: "lost", connected: false },
  { key: "not_interested", label: "Not interested", stage: "lost", connected: true },
] as const;
export type S360Outcome = (typeof S360_OUTCOMES)[number]["key"];
export const s360Outcome = (k: string | null | undefined) => S360_OUTCOMES.find((o) => o.key === k);

export const normEmail = (e: string | null | undefined) => { const v = String(e ?? "").trim().toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null; };

/**
 * Monthly orders from what the lead typed: "1,500", "1,001–3,000 orders" (lower end), "1000+", "50-200 parcels per
 * day" (× 30). Null when it is not a number (never invented).
 */
export function parseMonthlyOrders(raw: string | null | undefined): number | null {
  const t = String(raw ?? "").toLowerCase().replace(/[–—]/g, "-").replace(/(\d),(\d)/g, "$1$2");
  const m = t.match(/(\d+(?:\.\d+)?)\s*(k)?/);
  if (!m) return null;
  let n = Number(m[1]) * (m[2] ? 1000 : 1);
  if (!Number.isFinite(n)) return null;
  if (/per day|daily|\/ ?day|a day|parcels? (per|a) day/.test(t)) n *= 30;
  return Math.round(n);
}

export type ScoreReason = { label: string; points: number };
export type ScoreInput = {
  quality?: string | null; stage?: string | null; source?: string | null; monthlyOrders?: number | null;
  company?: string | null; email?: string | null; salesChannel?: string | null;
  connectedAt?: Date | null; lastWaInAt?: Date | null; callAttempts?: number | null; lastActivityAt?: Date | null; createdAt?: Date | null;
  lostReason?: string | null;
};
/** Lead score 0–100 with the reasons (shown on the workspace). Junk / invalid = 0. */
export function leadScore(l: ScoreInput, now = new Date()): { score: number; reasons: ScoreReason[] } {
  if (l.quality === "junk" || l.lostReason === "invalid") return { score: 0, reasons: [{ label: l.quality === "junk" ? "Marked junk" : "Invalid number", points: 0 }] };
  const r: ScoreReason[] = [];
  const add = (label: string, points: number) => { if (points) r.push({ label, points }); };
  const o = l.monthlyOrders;
  if (o != null) add(`${o.toLocaleString("en-IN")} orders / month`, o >= 3000 ? 35 : o >= 1000 ? 30 : o >= 300 ? 22 : o >= 100 ? 15 : o >= 30 ? 8 : 3);
  add(`Quality: ${qualityLabel(l.quality ?? "unrated")}`, ({ hot: 25, warm: 15, potential: 10, cold: -10 } as Record<string, number>)[l.quality ?? ""] ?? 0);
  if (l.lastWaInAt) add("Replied on WhatsApp", 10);
  if (l.connectedAt) add("Spoke on a call", 10);
  const si = stageIndex(l.stage ?? "new");
  add("Pipeline progress", si >= stageIndex("signup_sent") && l.stage !== "lost" ? 20 : si >= stageIndex("quotation") && l.stage !== "lost" ? 15 : si >= stageIndex("qualified") && l.stage !== "lost" ? 10 : 0);
  add(`Source: ${l.source ?? "manual"}`, l.source === "referral" ? 8 : l.source === "meta_form" || l.source === "website" ? 4 : 0);
  add("Business details given", (l.company ? 3 : 0) + (l.email ? 2 : 0) + (l.salesChannel ? 2 : 0));
  if (!l.connectedAt && (l.callAttempts ?? 0) >= 4) add(`${l.callAttempts} calls, never reached`, -10);
  const last = l.lastActivityAt ?? l.createdAt;
  if (last && now.getTime() - last.getTime() > 14 * 86400_000) add("No activity for 14+ days", -10);
  if (l.stage === "lost") add("Lost", -30);
  const score = Math.max(0, Math.min(100, r.reduce((s, x) => s + x.points, 0)));
  return { score, reasons: r };
}

/** Quick follow-up buttons (design p.7). Times are IST; "tomorrow" = 11 AM IST tomorrow. */
export const FOLLOW_UP_PRESETS = [
  { key: "30m", label: "30 min" }, { key: "1h", label: "1 hour" }, { key: "3h", label: "3 hours" }, { key: "tomorrow", label: "Tomorrow 11 AM" }, { key: "3d", label: "In 3 days" },
] as const;
export function presetTime(key: string, now = new Date()): Date | null {
  const day11 = (days: number) => fromIstInput(`${istInput(new Date(now.getTime() + days * 86400_000)).slice(0, 10)}T11:00`);
  switch (key) {
    case "30m": return new Date(now.getTime() + 30 * 60_000);
    case "1h": return new Date(now.getTime() + 3600_000);
    case "3h": return new Date(now.getTime() + 3 * 3600_000);
    case "tomorrow": return day11(1);
    case "3d": return day11(3);
    default: return null;
  }
}

/** Assignment modes. */
export const ASSIGN_MODES = [
  { key: "manual", label: "Manual (manager picks)" },
  { key: "round_robin", label: "Round robin (in turn)" },
  { key: "smart", label: "Smart (fewest open leads first)" },
] as const;
export type AssignMode = (typeof ASSIGN_MODES)[number]["key"];

export const leadRef = (n: number | null | undefined) => (n ? `#VS-${n}` : "");
