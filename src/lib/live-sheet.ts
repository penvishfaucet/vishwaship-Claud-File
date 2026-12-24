/**
 * Live Sheet (owner 2026-12-24): the leads as a workbook with one tab per position. The same layout is used by the
 * Google Sheet that stays in sync (lib/live-sheet-script.ts) and by the Excel file. No database here (unit-tested).
 *
 * Customers with an account sit in a tab that follows KYC, first recharge and booking and is never set by hand; the
 * other tabs follow the lead's Sales360 step. The salesman is a separate column, so it never decides the tab.
 */
export const TABS = [
  { key: "new", name: "New - only contacted", account: false, color: "#1D4ED8" },
  { key: "follow", name: "Need follow-up", account: false, color: "#F26B1D" },
  { key: "potential", name: "Potential", account: false, color: "#16803C" },
  { key: "interested", name: "Interested", account: false, color: "#0E9F6E" },
  { key: "not_interested", name: "Not interested", account: false, color: "#6B7280" },
  { key: "junk", name: "Junk", account: false, color: "#9CA3AF" },
  { key: "kyc_pending", name: "Account made - KYC pending", account: true, color: "#B45309" },
  { key: "recharge_pending", name: "KYC done - Recharge pending", account: true, color: "#7C3AED" },
  { key: "booking_pending", name: "Recharged - Booking pending", account: true, color: "#4F46E5" },
  { key: "converted", name: "Converted", account: true, color: "#15803D" },
] as const;
export type TabKey = (typeof TABS)[number]["key"];
export const SUMMARY_TAB = "Summary";
export const tabName = (k: string) => TABS.find((t) => t.key === k)?.name ?? "";
/** What a person may choose in the Status column. */
export const STATUS_CHOICES = TABS.filter((t) => !t.account).map((t) => t.name);
const flat = (t: unknown) => String(t ?? "").toLowerCase().replace(/[^a-z]/g, "");
export const tabFromText = (t: unknown): TabKey | null => (flat(t) ? TABS.find((x) => flat(x.name) === flat(t))?.key ?? null : null);

export type TabFacts = { stage: string; lostReason: string | null; account: null | { kycApproved: boolean; recharged: boolean; booked: boolean } };
export function tabOf(f: TabFacts): TabKey {
  if (f.account) {
    if (!f.account.kycApproved) return "kyc_pending";
    if (!f.account.recharged) return "recharge_pending";
    return f.account.booked ? "converted" : "booking_pending";
  }
  if (f.stage === "closed") return f.lostReason === "not_interested" ? "not_interested" : "junk";
  if (f.stage === "follow_up") return "follow";
  if (f.stage === "potential") return "potential";
  return f.stage === "new" ? "new" : "interested";
}

/** Columns, left to right. edit = staff may change it; the last two are hidden and tell the system what the row is. */
export const COLS = [
  { key: "ref", head: "Lead", width: 80 },
  { key: "name", head: "Name", width: 150 },
  { key: "company", head: "Business", width: 150 },
  { key: "mobile", head: "Mobile", width: 105 },
  { key: "city", head: "City", width: 100 },
  { key: "owner", head: "Salesman", width: 140, edit: true },
  { key: "note", head: "New note", width: 190, edit: true },
  { key: "follow", head: "Next follow-up", width: 140, edit: true },
  { key: "status", head: "Status", width: 190, edit: true },
  { key: "last", head: "Last note", width: 220 },
  { key: "calls", head: "Calls", width: 55 },
  { key: "source", head: "Source", width: 110 },
  { key: "campaign", head: "Campaign", width: 150 },
  { key: "came", head: "Came on", width: 130 },
  { key: "kyc", head: "KYC", width: 100 },
  { key: "recharge", head: "First recharge (Rs)", width: 120 },
  { key: "rechargeOn", head: "Recharge date", width: 130 },
  { key: "booked", head: "Booking started", width: 110 },
  { key: "email", head: "Email", width: 170 },
  { key: "sync", head: "Message", width: 220 },
  { key: "id", head: "Key (do not change)", width: 60, hidden: true },
  { key: "saved", head: "Saved (do not change)", width: 60, hidden: true },
] as const;
export type ColKey = (typeof COLS)[number]["key"];
export const colNo = (k: ColKey) => COLS.findIndex((c) => c.key === k);

/** "2026-12-25 14:30" / "2026-12-25" (IST) → time. A date without a time means 11 AM, or soon when that has passed today. */
export function followTime(s: string, now = new Date()): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(s.trim());
  if (!m) return null;
  const dateOnly = !m[2] || m[2] === "00:00";
  const d = new Date(`${m[1]}T${dateOnly ? "11:00" : m[2]}:00+05:30`);
  if (isNaN(+d)) return null;
  const today = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  return dateOnly && m[1] === today && d <= now ? new Date(now.getTime() + 30 * 60_000) : d;
}
