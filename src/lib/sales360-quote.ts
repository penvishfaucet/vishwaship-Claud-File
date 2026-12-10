/**
 * Sales360 phase 4: quotations and the calendar. A quotation is the existing customised rate link (Rate Studio: page,
 * PDF, calculator at the default rates ± margin points) tied to a lead, with a status and a profit guard:
 * - every courier keeps at least the minimum margin (floorBps) over cost after the discount;
 * - an executive may discount up to execMaxBps, a sales manager up to mgrMaxBps; more needs the owner's approval.
 */
export type QuoteSettings = { execMaxBps: number; mgrMaxBps: number; floorBps: number; validDays: number };
export const QUOTE_SETTING = "sales360_quote_rules";
export const DEFAULT_QUOTE_SETTINGS: QuoteSettings = { execMaxBps: 0, mgrMaxBps: 300, floorBps: 500, validDays: 15 };

export function cleanQuoteSettings(v: Partial<QuoteSettings> | null | undefined): QuoteSettings {
  const n = (x: unknown, d: number, lo: number, hi: number) => (Number.isFinite(Number(x)) ? Math.max(lo, Math.min(hi, Math.round(Number(x)))) : d);
  const d = DEFAULT_QUOTE_SETTINGS;
  const execMaxBps = n(v?.execMaxBps, d.execMaxBps, 0, 2000);
  return { execMaxBps, mgrMaxBps: Math.max(execMaxBps, n(v?.mgrMaxBps, d.mgrMaxBps, 0, 2000)), floorBps: n(v?.floorBps, d.floorBps, 0, 5000), validDays: n(v?.validDays, d.validDays, 1, 90) };
}

export const QUOTE_STATUSES = [
  { key: "pending_approval", label: "Waiting for owner approval", tone: "orange" },
  { key: "ready", label: "Ready to send", tone: "blue" },
  { key: "sent", label: "Sent", tone: "blue" },
  { key: "accepted", label: "Accepted", tone: "green" },
  { key: "rejected", label: "Rejected", tone: "red" },
  { key: "expired", label: "Expired", tone: "grey" },
  { key: "withdrawn", label: "Withdrawn", tone: "grey" },
] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number]["key"];
export const quoteStatus = (k: string) => QUOTE_STATUSES.find((s) => s.key === k) ?? { key: k, label: k, tone: "grey" };
/** Open quotations by their stored status ("draft" is shown as Ready to send). */
export const OPEN_QUOTE: string[] = ["pending_approval", "draft", "sent"];

export const PLANS = [
  { key: "zone", label: "Zone-wise rates" },
  { key: "flat", label: "Flat rate (one price all India)" },
  { key: "net", label: "Forward + RTO cover" },
] as const;

/**
 * The profit check for a discount (adjBps < 0) against the default margin table. Returns what is allowed for this
 * role: ok to create now, needs the owner's approval, or refused (below the minimum margin, for anyone).
 */
export function quoteGuard(adjBps: number, role: "owner" | "manager" | "executive" | "finance", defaults: Record<string, number>, s: QuoteSettings):
  { ok: true; needsApproval: boolean } | { ok: false; reason: string } {
  if (role === "finance") return { ok: false, reason: "Finance cannot make quotations" };
  if (!Number.isInteger(adjBps) || Math.abs(adjBps) > 5000) return { ok: false, reason: "Margin change must be between -50 and +50 points" };
  const margins = Object.values(defaults);
  const lowest = margins.length ? Math.min(...margins) : 0;
  if (adjBps < 0 && lowest + adjBps < s.floorBps) {
    const max = Math.max(0, lowest - s.floorBps);
    return { ok: false, reason: `That discount takes a courier below the ${pctText(s.floorBps)} minimum margin. Largest discount allowed: ${pts(max)}.` };
  }
  const discount = Math.max(0, -adjBps);
  const limit = role === "owner" ? Infinity : role === "manager" ? s.mgrMaxBps : s.execMaxBps;
  return { ok: true, needsApproval: discount > limit };
}

const num = (bps: number) => { const n = bps / 100; return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, ""); };
export const pts = (bps: number) => `${num(bps)} point${bps === 100 ? "" : "s"}`;
export const pctText = (bps: number) => `${num(bps)}%`;

// ---------------- calendar ----------------
export const EVENT_KINDS = [
  { key: "call", label: "Call" },
  { key: "meeting", label: "Meeting" },
  { key: "demo", label: "Demo" },
  { key: "visit", label: "Visit" },
] as const;
export type EventKind = (typeof EVENT_KINDS)[number]["key"];
export const isEventKind = (k: unknown): k is EventKind => EVENT_KINDS.some((e) => e.key === k);
export const REMINDER_MIN = 30;

/** Monday 00:00 IST of the week containing d (or of a YYYY-MM-DD string). */
export function weekStartIst(d: Date | string = new Date()): Date {
  const base = typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00+05:30`) : d instanceof Date ? d : new Date();
  const ist = new Date(base.getTime() + 5.5 * 3600_000);
  const dow = (ist.getUTCDay() + 6) % 7; // Monday = 0
  const day = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - dow));
  return new Date(day.getTime() - 5.5 * 3600_000);
}
export const istDate = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
