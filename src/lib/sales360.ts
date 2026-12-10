/**
 * Sales360 rules shared by pages, the API and the server (no database here, so it is unit-tested directly).
 * Stage, call outcome, quality and follow-up are four separate fields (spec): a call outcome may move the stage
 * forward, but never backwards, and never changes quality except "invalid number" → junk.
 */
import { fromIstInput, istInput } from "@/lib/crm";

/**
 * Six sales steps + Closed (owner 2026-12-11). Business type, selling channel and shipping type are separate
 * filters (sales360-class.ts), never stages. Priority (Hot / Warm / Cold) is a tag, not a stage.
 * Moves are manual, except: account created → Interested, KYC approved → Recharge Pending, first verified
 * recharge → Converted (from the customer's real records).
 */
export const STAGES = [
  { key: "new", label: "New Leads", short: "New", legacy: "new" },
  { key: "potential", label: "Potential", short: "Potential", legacy: "contacted" },
  { key: "follow_up", label: "Follow-up", short: "Follow-up", legacy: "follow_up" },
  { key: "interested", label: "Interested", short: "Interested", legacy: "interested" },
  { key: "recharge_pending", label: "Recharge Pending", short: "Recharge", legacy: "signed_up" },
  { key: "converted", label: "Converted", short: "Converted", legacy: "signed_up" },
  { key: "closed", label: "Closed", short: "Closed", legacy: "lost" },
] as const;
export type Stage = (typeof STAGES)[number]["key"];
export const STAGE_KEYS = STAGES.map((s) => s.key) as Stage[];
export const isStage = (s: unknown): s is Stage => STAGE_KEYS.includes(s as Stage);
/** Old (14-stage) keys still found in history → their new step. */
export const V1_STAGE: Record<string, Stage> = {
  new: "new", assigned: "new", attempted: "new", contacted: "new", qualified: "potential", requirement: "potential",
  quotation: "follow_up", negotiation: "follow_up", signup_sent: "interested", registered: "interested", kyc_pending: "interested",
  activated: "recharge_pending", converted: "converted", lost: "closed",
};
const V1_LABEL: Record<string, string> = { assigned: "Assigned", attempted: "Contact attempted", contacted: "Contacted", qualified: "Qualified", requirement: "Requirement captured",
  quotation: "Quotation sent", negotiation: "Negotiation", signup_sent: "Signup link sent", registered: "Registered", kyc_pending: "KYC pending", activated: "Account active", lost: "Lost" };
export const stageLabel = (s: string) => STAGES.find((x) => x.key === s)?.label ?? V1_LABEL[s] ?? s;
export const stageIndex = (s: string) => STAGE_KEYS.indexOf((isStage(s) ? s : V1_STAGE[s] ?? s) as Stage);
/** The six steps (tabs). */
export const BOARD_STAGES: Stage[] = ["new", "potential", "follow_up", "interested", "recharge_pending", "converted"];
/** Reached only from a verified recharge — never set by hand. */
export const SYSTEM_STAGES: Stage[] = ["converted"];
/** Still being worked by sales. */
export const OPEN_STAGES: Stage[] = ["new", "potential", "follow_up", "interested", "recharge_pending"];
/** Customers (first verified recharge). */
export const WON_STAGES: Stage[] = ["converted"];
/** Genuine, relevant leads (Potential or later) — what "qualified" means in reports and for Meta. */
export const QUALIFIED_STAGES: Stage[] = ["potential", "follow_up", "interested", "recharge_pending", "converted"];
/** Account created (Interested may be before or after signup; these two are after). */
export const SIGNED_STAGES: Stage[] = ["recharge_pending", "converted"];

/** Why a lead is closed (the Closed archive's filters). */
export const CLOSE_REASONS = [
  { key: "junk", label: "Junk lead" },
  { key: "not_interested", label: "Not interested" },
  { key: "invalid", label: "Invalid number" },
  { key: "duplicate", label: "Duplicate lead" },
  { key: "dnc", label: "Do not contact" },
  { key: "other", label: "Other closed" },
] as const;
export const isCloseReason = (k: unknown) => CLOSE_REASONS.some((r) => r.key === k);
/** Reasons a quotation was rejected (and old lead reasons kept in history). */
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
export const SEGMENTS = [{ key: "b2c", label: "D2C / B2C parcels" }, { key: "b2b", label: "B2B cargo" }, { key: "both", label: "Both B2B & B2C" }, { key: "other", label: "Other requirement" }] as const;
export const COD_NEEDS = [{ key: "none", label: "No COD" }, { key: "some", label: "Some COD" }, { key: "mostly", label: "Mostly COD" }] as const;
/** "B2C + COD" for the workspace. */
export const requirementText = (l: { segment?: string | null; codNeed?: string | null }) =>
  [SEGMENTS.find((s) => s.key === l.segment)?.label, l.codNeed === "mostly" || l.codNeed === "some" ? "COD" : l.codNeed === "none" ? "Prepaid" : null].filter(Boolean).join(" + ");
export const lostReasonLabel = (k: string | null | undefined) => CLOSE_REASONS.find((r) => r.key === k)?.label ?? LOST_REASONS.find((r) => r.key === k)?.label ?? (k || "");

/** The old CRM status for a step, so the old pages, sweeps, badges and the team portal keep working. */
export function legacyStatus(stage: string, lostReason?: string | null): string {
  if (stage === "closed") return lostReason === "not_interested" ? "not_interested" : "lost";
  return STAGES.find((s) => s.key === stage)?.legacy ?? "new";
}
/** Step for a lead whose old status was changed outside Sales360 (old CRM page, team portal). */
export function stageFromLegacy(status: string, _l?: unknown): Stage {
  switch (status) {
    case "new": return "new";
    case "contacted": return "potential";
    case "follow_up": return "follow_up";
    case "interested": return "interested";
    case "signed_up": return "interested";
    default: return "closed";
  }
}

/** Move only forward along the six steps (used by quotations). Closed / converted are kept. */
export function forwardStage(cur: string, to: Stage): Stage {
  const c = isStage(cur) ? cur : V1_STAGE[cur] ?? "new";
  if (c === "closed" || c === "converted") return c;
  if (to === "closed") return "closed";
  return stageIndex(to) > stageIndex(c) ? to : c;
}

/** Priority tags (not stages). Old "potential" / "junk" values were mapped by migration 0097. */
export const QUALITIES = [
  { key: "unrated", label: "No tag", tone: "muted" },
  { key: "hot", label: "Hot", tone: "green" },
  { key: "warm", label: "Warm", tone: "orange" },
  { key: "cold", label: "Cold", tone: "grey" },
] as const;
export type Quality = (typeof QUALITIES)[number]["key"] | "potential" | "junk";
export const isQuality = (q: unknown): q is Quality => QUALITIES.some((x) => x.key === q);
export const qualityLabel = (q: string) => QUALITIES.find((x) => x.key === q)?.label ?? (q === "junk" ? "Junk" : q === "potential" ? "Warm" : q);
/** The old CRM's Hot / Potential / Cold. */
export const qualityToTemp = (q: string): "hot" | "potential" | "cold" | null =>
  q === "hot" ? "hot" : q === "warm" || q === "potential" ? "potential" : q === "cold" || q === "junk" ? "cold" : null;

/** Call outcomes (owner 2026-12-11: five). A call never moves the step by itself, except Invalid number → Closed. */
export const S360_OUTCOMES = [
  // "info_sent" is the old CRM key for "spoke to them", so Team Live and the old pages count it as connected
  { key: "info_sent", label: "Connected", connected: true },
  { key: "no_answer", label: "Not answered", connected: false },
  { key: "busy", label: "Busy", connected: false },
  { key: "callback", label: "Call back later", connected: true },
  { key: "wrong_number", label: "Invalid number", connected: false },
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
  if (l.quality === "junk" || l.lostReason === "invalid" || l.lostReason === "junk") return { score: 0, reasons: [{ label: l.lostReason === "invalid" ? "Invalid number" : "Marked junk", points: 0 }] };
  const r: ScoreReason[] = [];
  const add = (label: string, points: number) => { if (points) r.push({ label, points }); };
  const o = l.monthlyOrders;
  if (o != null) add(`${o.toLocaleString("en-IN")} orders / month`, o >= 3000 ? 35 : o >= 1000 ? 30 : o >= 300 ? 22 : o >= 100 ? 15 : o >= 30 ? 8 : 3);
  add(`Quality: ${qualityLabel(l.quality ?? "unrated")}`, ({ hot: 25, warm: 15, potential: 10, cold: -10 } as Record<string, number>)[l.quality ?? ""] ?? 0);
  if (l.lastWaInAt) add("Replied on WhatsApp", 10);
  if (l.connectedAt) add("Spoke on a call", 10);
  const si = stageIndex(l.stage ?? "new");
  add("Sales step", l.stage === "closed" ? 0 : si >= stageIndex("interested") ? 20 : si >= stageIndex("follow_up") ? 15 : si >= stageIndex("potential") ? 10 : 0);
  add(`Source: ${l.source ?? "manual"}`, l.source === "referral" ? 8 : l.source === "meta_form" || l.source === "website" ? 4 : 0);
  add("Business details given", (l.company ? 3 : 0) + (l.email ? 2 : 0) + (l.salesChannel ? 2 : 0));
  if (!l.connectedAt && (l.callAttempts ?? 0) >= 4) add(`${l.callAttempts} calls, never reached`, -10);
  const last = l.lastActivityAt ?? l.createdAt;
  if (last && now.getTime() - last.getTime() > 14 * 86400_000) add("No activity for 14+ days", -10);
  if (l.stage === "closed") add("Closed", -30);
  const score = Math.max(0, Math.min(100, r.reduce((s, x) => s + x.points, 0)));
  return { score, reasons: r };
}

/** Quick follow-up buttons (design p.7). Times are IST; "tomorrow" = 11 AM IST tomorrow. */
export const FOLLOW_UP_PRESETS = [
  { key: "today", label: "Later today" }, { key: "tomorrow", label: "Tomorrow" }, { key: "2d", label: "After 2 days" }, { key: "3d", label: "After 3 days" }, { key: "7d", label: "After 7 days" },
] as const;
export function presetTime(key: string, now = new Date()): Date | null {
  const day11 = (days: number) => fromIstInput(`${istInput(new Date(now.getTime() + days * 86400_000)).slice(0, 10)}T11:00`);
  switch (key) {
    case "30m": return new Date(now.getTime() + 30 * 60_000);
    case "1h": return new Date(now.getTime() + 3600_000);
    case "3h": return new Date(now.getTime() + 3 * 3600_000);
    case "today": { const h = new Date(now.getTime() + 5.5 * 3600_000).getUTCHours(); const five = fromIstInput(`${istInput(now).slice(0, 10)}T17:00`); return h < 15 && five ? five : new Date(now.getTime() + 2 * 3600_000); }
    case "tomorrow": return day11(1);
    case "2d": return day11(2);
    case "3d": return day11(3);
    case "7d": return day11(7);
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
