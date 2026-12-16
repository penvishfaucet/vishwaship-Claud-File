/**
 * Vishwaship CRM app (owner 2026-12-15): pure helpers shared by the server and the mobile screens.
 * Nothing here touches the database. Times are stored in UTC and shown in IST.
 */

/** Statuses the salesman picks himself (always shown as "self-reported"). */
export const WORK_STATUSES = [
  { key: "available", label: "Available", tone: "green" },
  { key: "meeting", label: "In customer meeting", tone: "blue" },
  { key: "demo", label: "Giving dashboard demo", tone: "blue" },
  { key: "break", label: "On break", tone: "orange" },
  { key: "away", label: "Away", tone: "grey" },
  { key: "leave", label: "On leave", tone: "grey" },
] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number]["key"];
export const isWorkStatus = (s: unknown): s is WorkStatus => WORK_STATUSES.some((x) => x.key === s);

/** What the admin sees for a person right now. `verified` = read from CRM records, not typed by the person. */
export type LiveState =
  | "offline" | "disconnected" | "leave" | "break" | "away" | "meeting" | "demo"
  | "on_call" | "whatsapp" | "on_lead" | "available" | "online";
export const LIVE_LABEL: Record<LiveState, string> = {
  offline: "Offline", disconnected: "Session disconnected", leave: "On leave", break: "On break", away: "Away",
  meeting: "In customer meeting", demo: "Giving dashboard demo", on_call: "On customer call", whatsapp: "Sending WhatsApp",
  on_lead: "Working on lead", available: "Available", online: "Online",
};
export const LIVE_TONE: Record<LiveState, string> = {
  offline: "grey", disconnected: "red", leave: "grey", break: "orange", away: "orange", meeting: "blue", demo: "blue",
  on_call: "green", whatsapp: "green", on_lead: "green", available: "green", online: "green",
};

export type PresenceInput = {
  lastSeenAt: Date | null; lastActiveAt: Date | null; lastLogoutAt?: Date | null;
  workStatus: string | null; workStatusAt: Date | null;
  currentLeadAt: Date | null; dialAt: Date | null; callLoggedAt: Date | null; waOutAt: Date | null; lastCrmActionAt: Date | null;
};

/**
 * One live state for a person. Order matters:
 *  1. no heartbeat for 3 min → offline (or "session disconnected" when the app went quiet without logging out, < 30 min)
 *  2. leave / break / away / meeting / demo as the person set it (self-reported)
 *  3. dialer opened in the last 20 min and no call report yet → on call (dialer opened = not a verified call)
 *  4. WhatsApp sent through the CRM in the last 3 min → sending WhatsApp (verified: the CRM sent it)
 *  5. a lead open on screen in the last 5 min → working on lead
 *  6. else available
 */
export function liveState(p: PresenceInput, now = new Date()): { state: LiveState; verified: boolean } {
  const ago = (d: Date | null | undefined) => (d ? now.getTime() - d.getTime() : Infinity);
  if (ago(p.lastSeenAt) > 3 * 60_000) {
    if (p.workStatus === "leave" && ago(p.workStatusAt) < 24 * 3600_000) return { state: "leave", verified: false };
    const loggedOut = p.lastLogoutAt && p.lastSeenAt && p.lastLogoutAt >= p.lastSeenAt;
    if (!loggedOut && ago(p.lastSeenAt) < 30 * 60_000) return { state: "disconnected", verified: true };
    return { state: "offline", verified: true };
  }
  if (p.workStatus && ["leave", "break", "away", "meeting", "demo"].includes(p.workStatus)) return { state: p.workStatus as LiveState, verified: false };
  if (ago(p.dialAt) < 20 * 60_000 && (!p.callLoggedAt || p.callLoggedAt < p.dialAt!)) return { state: "on_call", verified: false };
  if (ago(p.waOutAt) < 3 * 60_000) return { state: "whatsapp", verified: true };
  if (ago(p.currentLeadAt) < 5 * 60_000) return { state: "on_lead", verified: true };
  return { state: p.workStatus === "available" ? "available" : "online", verified: p.workStatus !== "available" };
}

/** Minutes since the last real CRM action (call log, message, note, status change …), or null. */
export const idleMinutes = (lastCrmActionAt: Date | null, now = new Date()) => (lastCrmActionAt ? Math.floor((now.getTime() - lastCrmActionAt.getTime()) / 60_000) : null);

// ---------------- settings (Admin → CRM app settings) ----------------
export type CrmAppSettings = {
  /** "No CRM activity recorded in the last N minutes" */
  inactivityMinutes: number;
  /** Working day in IST, "10:00"–"19:00", days 0 = Sunday … 6 = Saturday. */
  workStart: string; workEnd: string; workDays: number[];
  holidays: string[]; // YYYY-MM-DD
  /** SLA (minutes) */
  slaFirstWhatsapp: number; slaFirstCall: number; slaReply: number; slaQuoteHours: number;
  /** Escalation: minutes overdue before level 2 (manager) and level 3 (admin); hours before level 4 (suggest reassignment). */
  escManagerMin: number; escAdminMin: number; escReassignHours: number;
  /** A follow-up moved this many times is shown for review. */
  rescheduleFlag: number;
  /** Scorecard weights (sum 100). */
  weights: Record<ScoreKey, number>;
  /** IST hour the daily report is sent to managers (0 = off). */
  dailyReportHour: number;
  /** Disclosure shown to every salesman on first use of the app. */
  disclosure: string;
};
export const SCORE_KEYS = [
  { key: "conversion", label: "Customer conversion" },
  { key: "followups", label: "Follow-up completion" },
  { key: "sla", label: "First response & SLA" },
  { key: "contact", label: "Meaningful customer contact" },
  { key: "onboarding", label: "Registration & onboarding" },
  { key: "recharge", label: "Recharge performance" },
  { key: "quality", label: "Communication quality" },
  { key: "docs", label: "CRM documentation" },
] as const;
export type ScoreKey = (typeof SCORE_KEYS)[number]["key"];
export const DEFAULT_WEIGHTS: Record<ScoreKey, number> = { conversion: 25, followups: 20, sla: 15, contact: 10, onboarding: 10, recharge: 10, quality: 5, docs: 5 };
export const CRM_APP_KEY = "crm_app_settings";
export const DEFAULT_DISCLOSURE =
  "Vishwaship CRM records your work in the CRM only: sign-in time, app open time, calls and messages you log or send through the CRM, follow-ups, meetings and notes. It does not use your microphone, camera, location, personal WhatsApp or other apps, and does not record your screen. Your manager can see these work records.";
export const DEFAULT_CRM_APP: CrmAppSettings = {
  inactivityMinutes: 20, workStart: "10:00", workEnd: "19:00", workDays: [1, 2, 3, 4, 5, 6], holidays: [],
  slaFirstWhatsapp: 10, slaFirstCall: 30, slaReply: 15, slaQuoteHours: 4,
  escManagerMin: 60, escAdminMin: 180, escReassignHours: 24, rescheduleFlag: 3,
  weights: DEFAULT_WEIGHTS, dailyReportHour: 20, disclosure: DEFAULT_DISCLOSURE,
};
const clampInt = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const hhmm = (v: unknown, d: string) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
export function cleanCrmApp(v: unknown): CrmAppSettings {
  const o = (v && typeof v === "object" ? v : {}) as Partial<Record<keyof CrmAppSettings, unknown>>;
  const D = DEFAULT_CRM_APP;
  const w = (o.weights && typeof o.weights === "object" ? o.weights : {}) as Record<string, unknown>;
  const weights = Object.fromEntries(SCORE_KEYS.map((k) => [k.key, clampInt(w[k.key], 0, 100, D.weights[k.key])])) as Record<ScoreKey, number>;
  const days = Array.isArray(o.workDays) ? [...new Set(o.workDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : D.workDays;
  const holidays = Array.isArray(o.holidays) ? o.holidays.filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 60) : [];
  return {
    inactivityMinutes: clampInt(o.inactivityMinutes, 5, 240, D.inactivityMinutes),
    workStart: hhmm(o.workStart, D.workStart), workEnd: hhmm(o.workEnd, D.workEnd), workDays: days.length ? days : D.workDays, holidays,
    slaFirstWhatsapp: clampInt(o.slaFirstWhatsapp, 1, 1440, D.slaFirstWhatsapp), slaFirstCall: clampInt(o.slaFirstCall, 1, 1440, D.slaFirstCall),
    slaReply: clampInt(o.slaReply, 1, 1440, D.slaReply), slaQuoteHours: clampInt(o.slaQuoteHours, 1, 168, D.slaQuoteHours),
    escManagerMin: clampInt(o.escManagerMin, 5, 1440, D.escManagerMin), escAdminMin: clampInt(o.escAdminMin, 10, 2880, D.escAdminMin),
    escReassignHours: clampInt(o.escReassignHours, 1, 720, D.escReassignHours), rescheduleFlag: clampInt(o.rescheduleFlag, 2, 20, D.rescheduleFlag),
    weights, dailyReportHour: clampInt(o.dailyReportHour, 0, 23, D.dailyReportHour),
    disclosure: typeof o.disclosure === "string" && o.disclosure.trim().length >= 20 ? o.disclosure.trim().slice(0, 1500) : D.disclosure,
  };
}

// ---------------- business hours ----------------
const IST = 5.5 * 3600_000;
const minOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** True when `at` is inside the working day (IST, working weekday, not a holiday). */
export function inBusinessHours(at: Date, s: Pick<CrmAppSettings, "workStart" | "workEnd" | "workDays" | "holidays">) {
  const ist = new Date(at.getTime() + IST);
  if (!s.workDays.includes(ist.getUTCDay()) || s.holidays.includes(ist.toISOString().slice(0, 10))) return false;
  const m = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return m >= minOf(s.workStart) && m < minOf(s.workEnd);
}
/**
 * Business minutes between two times (timers pause outside working hours, on off days and holidays).
 * Walks day by day, so it is exact and cheap even over weeks.
 */
export function businessMinutes(from: Date, to: Date, s: Pick<CrmAppSettings, "workStart" | "workEnd" | "workDays" | "holidays">) {
  if (to <= from) return 0;
  let total = 0;
  const a = minOf(s.workStart), b = minOf(s.workEnd);
  let dayStart = Math.floor((from.getTime() + IST) / 86400_000) * 86400_000 - IST; // IST midnight (as UTC ms)
  for (let i = 0; i < 400 && dayStart < to.getTime(); i++, dayStart += 86400_000) {
    const ist = new Date(dayStart + IST);
    if (!s.workDays.includes(ist.getUTCDay()) || s.holidays.includes(ist.toISOString().slice(0, 10))) continue;
    const ws = dayStart + a * 60_000, we = dayStart + b * 60_000;
    const lo = Math.max(ws, from.getTime()), hi = Math.min(we, to.getTime());
    if (hi > lo) total += (hi - lo) / 60_000;
  }
  return Math.floor(total);
}

// ---------------- delay buckets (Lead negligence) ----------------
export const DELAY_BUCKETS = [
  { key: "lt30", label: "< 30 min", max: 30 },
  { key: "30_60", label: "30–60 min", max: 60 },
  { key: "1_3h", label: "1–3 hours", max: 180 },
  { key: "3_24h", label: "3–24 hours", max: 1440 },
  { key: "1_3d", label: "1–3 days", max: 4320 },
  { key: "3_7d", label: "3–7 days", max: 10080 },
  { key: "gt7d", label: "> 7 days", max: Infinity },
] as const;
export const delayBucket = (minutes: number) => DELAY_BUCKETS.find((b) => minutes < b.max)!.key;
export const fmtDelay = (m: number) => (m < 60 ? `${Math.max(0, Math.round(m))} min` : m < 1440 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`);

// ---------------- meetings & demos ----------------
export const MEETING_PLATFORMS = [
  { key: "google_meet", label: "Google Meet" }, { key: "anydesk", label: "AnyDesk" }, { key: "teams", label: "Microsoft Teams" },
  { key: "zoom", label: "Zoom" }, { key: "phone", label: "Phone demo" }, { key: "in_person", label: "In-person meeting" }, { key: "other", label: "Other" },
] as const;
export const MEETING_PURPOSES = [
  { key: "dashboard", label: "Dashboard overview" }, { key: "booking", label: "Shipment booking training" }, { key: "rates", label: "Rate calculator demo" },
  { key: "recharge", label: "Wallet recharge help" }, { key: "kyc", label: "KYC help" }, { key: "first_shipment", label: "First shipment help" }, { key: "support", label: "Technical support" },
] as const;
export const MEETING_STATUSES = [
  { key: "planned", label: "Scheduled" }, { key: "done", label: "Completed" }, { key: "cancelled", label: "Cancelled" }, { key: "rescheduled", label: "Rescheduled" },
  { key: "no_customer", label: "Customer did not join" }, { key: "no_staff", label: "Employee did not join" },
] as const;
export const DEMO_STATUSES = [
  { key: "not_discussed", label: "Not discussed" }, { key: "offered", label: "Offered to customer" }, { key: "interested", label: "Customer interested" },
  { key: "declined", label: "Customer declined" }, { key: "not_required", label: "Not required" }, { key: "scheduled", label: "Scheduled" },
  { key: "completed", label: "Completed" }, { key: "reschedule", label: "Reschedule required" }, { key: "pending", label: "Pending" }, { key: "not_verified", label: "Completion not verified" },
] as const;
export const DEMO_FEATURES = [
  "Login & dashboard", "Shipment creation", "B2B & B2C booking", "Rate calculator", "Wallet recharge", "Courier selection",
  "Label download", "Manifest download", "Shipment tracking", "COD settlement", "NDR management", "Support tickets",
] as const;

// ---------------- post-call report ----------------
/** Post-call outcomes in the app → the Sales360 call outcome + an optional next step. */
export const CALL_RESULTS = [
  { key: "connected", label: "Connected", outcome: "info_sent", connected: true },
  { key: "interested", label: "Interested", outcome: "info_sent", connected: true, stage: "interested" },
  { key: "rates", label: "Rates requested", outcome: "info_sent", connected: true },
  { key: "demo", label: "Demo requested", outcome: "info_sent", connected: true },
  { key: "callback", label: "Callback requested", outcome: "callback", connected: true },
  { key: "account", label: "Account created", outcome: "info_sent", connected: true },
  { key: "not_interested", label: "Not interested", outcome: "info_sent", connected: true, stage: "closed", reason: "not_interested" },
  { key: "no_answer", label: "Not answered", outcome: "no_answer", connected: false },
  { key: "busy", label: "Busy", outcome: "busy", connected: false },
  { key: "switched_off", label: "Switched off", outcome: "no_answer", connected: false },
  { key: "wrong_number", label: "Wrong number", outcome: "wrong_number", connected: false },
  { key: "other", label: "Other", outcome: "info_sent", connected: true },
] as const;
export type CallResult = (typeof CALL_RESULTS)[number]["key"];
export const callResult = (k: unknown) => CALL_RESULTS.find((r) => r.key === k);

export const COMMITMENT_KINDS = [
  { key: "rates", label: "Send revised rates" }, { key: "callback", label: "Call back" }, { key: "quote", label: "Share quotation" },
  { key: "meet", label: "Arrange Google Meet" }, { key: "demo", label: "Dashboard demo" }, { key: "kyc", label: "Resolve KYC issue" },
  { key: "activation", label: "Account activation" }, { key: "recharge", label: "Wallet recharge help" }, { key: "first_shipment", label: "First shipment help" }, { key: "other", label: "Other" },
] as const;

// ---------------- notifications ----------------
/** Each category is its own Android notification channel (own sound) in the Vishwaship CRM app. */
export const NOTIFY_CATEGORIES = [
  { key: "new_lead", label: "New lead" }, { key: "assigned", label: "Lead assigned" }, { key: "whatsapp", label: "Incoming WhatsApp" },
  { key: "followup", label: "Follow-up reminder" }, { key: "overdue", label: "Overdue follow-up" }, { key: "meeting", label: "Meeting reminder" },
  { key: "recharge", label: "Customer recharge" }, { key: "conversion", label: "Customer conversion" }, { key: "activation", label: "Account, KYC and booking news" }, { key: "instruction", label: "Admin instruction" },
  { key: "escalation", label: "Critical escalation" },
] as const;
export type NotifyCategory = (typeof NOTIFY_CATEGORIES)[number]["key"];
export const isNotifyCategory = (k: unknown): k is NotifyCategory => NOTIFY_CATEGORIES.some((c) => c.key === k);

// ---------------- scorecard ----------------
/** 0–100 per area → weighted total. Areas without data (nothing assigned) get no penalty: their weight is dropped. */
export function scoreTotal(parts: Partial<Record<ScoreKey, number | null>>, weights: Record<ScoreKey, number>) {
  let sum = 0, w = 0;
  for (const k of SCORE_KEYS) {
    const v = parts[k.key];
    if (v == null || !Number.isFinite(v)) continue;
    sum += Math.max(0, Math.min(100, v)) * weights[k.key];
    w += weights[k.key];
  }
  return w ? Math.round(sum / w) : null;
}
export const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

// ---------------- follow-up quick times ----------------
export const QUICK_FOLLOWUPS = [
  { key: "30m", label: "30 min" }, { key: "1h", label: "1 hour" }, { key: "evening", label: "This evening" },
  { key: "tomorrow", label: "Tomorrow" }, { key: "2d", label: "2 days" }, { key: "7d", label: "1 week" },
] as const;
/** Quick follow-up time. Evening = 6 PM IST today (or +2 h when already past 5 PM); days = 11 AM IST. */
export function quickTime(key: string, now = new Date()): Date | null {
  const istDay = (d: number) => new Date(Math.floor((now.getTime() + IST) / 86400_000) * 86400_000 + d * 86400_000 - IST);
  switch (key) {
    case "30m": return new Date(now.getTime() + 30 * 60_000);
    case "1h": return new Date(now.getTime() + 3600_000);
    case "evening": { const six = new Date(istDay(0).getTime() + 18 * 3600_000); return six.getTime() - now.getTime() > 3600_000 ? six : new Date(now.getTime() + 2 * 3600_000); }
    case "tomorrow": return new Date(istDay(1).getTime() + 11 * 3600_000);
    case "2d": return new Date(istDay(2).getTime() + 11 * 3600_000);
    case "7d": return new Date(istDay(7).getTime() + 11 * 3600_000);
    default: return null;
  }
}

export const IST_MS = IST;
export const istDate = (d = new Date()) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
/** [start, end) of an IST day as UTC Dates. */
export const istDayRange = (day: string) => { const start = new Date(new Date(`${day}T00:00:00Z`).getTime() - IST); return { start, end: new Date(start.getTime() + 86400_000) }; };
/** Report periods. */
export const PERIODS = [
  { key: "today", label: "Today" }, { key: "yesterday", label: "Yesterday" }, { key: "7d", label: "Last 7 days" }, { key: "15d", label: "Last 15 days" },
  { key: "month", label: "This month" }, { key: "last_month", label: "Last month" },
] as const;
export function periodRange(key: string, now = new Date(), from?: string, to?: string): { start: Date; end: Date; label: string } {
  const today = istDate(now);
  const { start: t0, end: t1 } = istDayRange(today);
  const day = 86400_000;
  if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
    const a = istDayRange(from).start, b = istDayRange(to).end;
    if (b > a && b.getTime() - a.getTime() <= 400 * day) return { start: a, end: b, label: `${from} – ${to}` };
  }
  switch (key) {
    case "yesterday": return { start: new Date(t0.getTime() - day), end: t0, label: "Yesterday" };
    case "7d": return { start: new Date(t1.getTime() - 7 * day), end: t1, label: "Last 7 days" };
    case "15d": return { start: new Date(t1.getTime() - 15 * day), end: t1, label: "Last 15 days" };
    case "month": return { start: istDayRange(`${today.slice(0, 7)}-01`).start, end: t1, label: "This month" };
    case "last_month": {
      const m = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); m.setUTCMonth(m.getUTCMonth() - 1);
      const s = m.toISOString().slice(0, 10);
      return { start: istDayRange(s).start, end: istDayRange(`${today.slice(0, 7)}-01`).start, label: "Last month" };
    }
    default: return { start: t0, end: t1, label: "Today" };
  }
}
