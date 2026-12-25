/** Finance & Accounts (Admin): periods, status groups, expense categories, recurring bills. Pure; India time (IST), April–March years. */
import { addMonths, fyOf, istYmd } from "@/lib/fin";

export const FC_PRESETS = [
  ["today", "Today"], ["yesterday", "Yesterday"], ["last_7", "Last 7 Days"], ["this_week", "This Week"], ["last_week", "Last Week"], ["this_month", "This Month"], ["last_month", "Last Month"],
  ["last_30", "Last 30 Days"], ["this_quarter", "Current Quarter"], ["last_quarter", "Last Quarter"], ["this_fy", "Current Financial Year"], ["last_fy", "Previous Financial Year"], ["all", "All Time"], ["custom", "Custom Range"],
] as const;
export type FcPreset = (typeof FC_PRESETS)[number][0];
export type Period = { preset: FcPreset; from: string; to: string; label: string };
const isDay = (s?: string): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
export const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const monthEnd = (p: string) => plusDays(`${addMonths(p, 1)}-01`, -1);
/** The first day Vishwaship could have data: "All time" starts here. */
export const DAY_ONE = "2020-01-01";

export function fcPeriod(preset: string | undefined, now = new Date(), custom: { from?: string; to?: string } = {}): Period {
  const key = (FC_PRESETS.some(([k]) => k === preset) ? preset : "this_month") as FcPreset;
  const t = istYmd(now), m = t.slice(0, 7), dow = (new Date(`${t}T00:00:00Z`).getUTCDay() + 6) % 7, fy = fyOf(now); // Monday = 0
  const qStart = addMonths(m, -((Number(m.slice(5)) + 8) % 3)); // Apr, Jul, Oct, Jan
  const label = FC_PRESETS.find(([k]) => k === key)![1];
  const out = (from: string, to: string): Period => ({ preset: key, from, to, label });
  switch (key) {
    case "today": return out(t, t);
    case "yesterday": return out(plusDays(t, -1), plusDays(t, -1));
    case "last_7": return out(plusDays(t, -6), t);
    case "this_week": return out(plusDays(t, -dow), t);
    case "last_week": return out(plusDays(t, -dow - 7), plusDays(t, -dow - 1));
    case "last_month": return out(`${addMonths(m, -1)}-01`, monthEnd(addMonths(m, -1)));
    case "last_30": return out(plusDays(t, -29), t);
    case "this_quarter": return out(`${qStart}-01`, t);
    case "last_quarter": return out(`${addMonths(qStart, -3)}-01`, monthEnd(addMonths(qStart, -1)));
    case "this_fy": return out(`${fy}-04-01`, t);
    case "last_fy": return out(`${fy - 1}-04-01`, `${fy}-03-31`);
    case "all": return out(DAY_ONE, t);
    case "custom": { const to = isDay(custom.to) ? custom.to : t, from = isDay(custom.from) ? custom.from : `${m}-01`; return from <= to ? out(from, to) : out(to, from); }
    default: return out(`${m}-01`, t);
  }
}
/** The period of the same length just before (a whole month is compared with the whole month before). */
export function previousPeriod(p: { from: string; to: string; preset?: string }): { from: string; to: string } | null {
  if (p.preset === "all") return null;
  const whole = p.from.endsWith("-01") && p.to === monthEnd(p.to.slice(0, 7));
  if (whole) {
    const n = (Number(p.to.slice(0, 4)) - Number(p.from.slice(0, 4))) * 12 + Number(p.to.slice(5, 7)) - Number(p.from.slice(5, 7)) + 1;
    return { from: `${addMonths(p.from.slice(0, 7), -n)}-01`, to: plusDays(p.from, -1) };
  }
  // a month, quarter or year that is still running: the same days of the one before
  const running = { this_month: 1, this_quarter: 3, this_fy: 12 }[p.preset ?? ""];
  if (running) return { from: addMonthsDay(p.from, -running), to: addMonthsDay(p.to, -running) };
  const days = Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86400_000) + 1;
  return { from: plusDays(p.from, -days), to: plusDays(p.from, -1) };
}

/** Which date puts a shipment in a period. */
export const BASES = { booking: "Booking date", delivery: "Delivery / return date" } as const;
export type Basis = keyof typeof BASES;

/** One group per shipment, used by the status filter and the status sheets of the Excel report. */
export const GROUPS = {
  pickup: { label: "Pickup & Manifest", statuses: ["booked", "pickup_pending"] },
  transit: { label: "In Transit", statuses: ["picked_up", "in_transit", "at_delivery_center", "reverse_in_transit"] },
  ofd: { label: "Out for Delivery", statuses: ["out_for_delivery"] },
  delivered: { label: "Delivered", statuses: ["delivered", "reverse_delivered"] },
  ndr: { label: "NDR", statuses: ["ndr"] },
  rto: { label: "RTO", statuses: ["rto_initiated", "rto_in_transit", "rto_delivered"] },
  cancelled: { label: "Cancelled", statuses: ["cancelled"] },
  lost: { label: "Lost & Damaged", statuses: ["lost", "damaged"] },
} as const;
export type Group = keyof typeof GROUPS;
export const groupOf = (status: string): Group => (Object.keys(GROUPS) as Group[]).find((g) => (GROUPS[g].statuses as readonly string[]).includes(status)) ?? "transit";
export const FINISHED = ["delivered", "reverse_delivered", "rto_delivered", "cancelled", "lost", "damaged"];

/** Expense heads. Meta ads, the WhatsApp bill, gateway charges and sales commission come by themselves and are not here. */
export const EXPENSE_GROUPS: Record<string, string[]> = {
  "Advertising & Marketing": ["Google ads", "Marketing software", "Creative production", "Other marketing"],
  Communication: ["SMS notifications", "Email service (Resend)", "Business email", "Calling software", "AI NDR calling", "Other communication"],
  "Technology & AI": ["Claude subscription", "AI API credits", "OpenAI services", "Hosting (Hostinger)", "Domain renewal", "Cloud server", "Database hosting", "Cloud storage & CDN", "Software & tools", "Other API costs"],
  "Staff & Office": ["Staff salary", "Sales team salary", "Incentives", "Office rent", "Electricity", "Internet", "Accounting charges", "Legal & professional fees", "Bank charges", "Office expenses", "Miscellaneous"],
  "Logistics operations": ["Packaging & material", "Pickup expenses", "Travel", "Transportation", "Lost shipment losses", "Damage claims", "Customer compensation", "Unrecoverable courier charges"],
};
export const groupOfCategory = (c: string) => Object.entries(EXPENSE_GROUPS).find(([, l]) => l.includes(c))?.[0] ?? (/meta ads|ads\b/i.test(c) ? "Advertising & Marketing" : /whatsapp/i.test(c) ? "Communication" : "Other");

export const FREQUENCIES = { daily: "Every day", weekly: "Every week", monthly: "Every month", quarterly: "Every 3 months", annual: "Every year" } as const;
export type Frequency = keyof typeof FREQUENCIES;
function addMonthsDay(d: string, n: number) { const p = addMonths(d.slice(0, 7), n), last = Number(monthEnd(p).slice(8)); return `${p}-${String(Math.min(Number(d.slice(8)), last)).padStart(2, "0")}`; }
export type Due = { key: string; day: string; amountPaise: number; gstPaise: number; period: string };
/**
 * Every expense row a recurring bill gives up to `until` (IST day). `key` is stable, so making them twice adds nothing.
 * A bill for 3 or 12 months can be spread: each month carries its share and the last share takes the rounding.
 */
export function scheduleDue(s: { startsOn: string; endsOn: string | null; frequency: string; spread: boolean; amountPaise: number; gstPaise: number }, until: string): Due[] {
  const out: Due[] = [], step = { monthly: 1, quarterly: 3, annual: 12 }[s.frequency], stop = s.endsOn && s.endsOn < until ? s.endsOn : until;
  for (let i = 0; i < 5000; i++) {
    const day = step ? addMonthsDay(s.startsOn, i * step) : plusDays(s.startsOn, i * (s.frequency === "weekly" ? 7 : 1));
    if (day > stop) break;
    const end = step ? plusDays(addMonthsDay(s.startsOn, (i + 1) * step), -1) : s.frequency === "weekly" ? plusDays(day, 6) : day, period = day === end ? day : `${day} to ${end}`;
    if (!s.spread || !step || step === 1) { out.push({ key: day, day, amountPaise: s.amountPaise, gstPaise: s.gstPaise, period }); continue; }
    const share = (t: number, k: number) => (k === step - 1 ? t - Math.floor(t / step) * (step - 1) : Math.floor(t / step));
    for (let k = 0; k < step; k++) {
      const d = addMonthsDay(s.startsOn, i * step + k);
      if (d > until) break; // a share already paid for is still counted after the bill stops
      out.push({ key: `${day}:${k + 1}`, day: d, amountPaise: share(s.amountPaise, k), gstPaise: share(s.gstPaise, k), period });
    }
  }
  return out;
}
/** Next date the bill comes after `after`, or null when it has ended. */
export function nextDue(s: Parameters<typeof scheduleDue>[0], after: string): string | null {
  const far = scheduleDue({ ...s, spread: false }, plusDays(after, 400)).find((d) => d.day > after);
  return far?.day ?? null;
}

export const marginPct = (profit: number, revenue: number) => (revenue > 0 ? Math.round((profit * 1000) / revenue) / 10 : null);
/** Change against the period before, in %; null when there is nothing to compare with. */
export const changePct = (now: number, before: number | null | undefined) => (before ? Math.round(((now - before) * 1000) / Math.abs(before)) / 10 : null);
export const reportFile = (p: { from: string; to: string }, ext: string, kind = "Financial_Report") => `Vishwaship_${kind}_${p.from}_to_${p.to}.${ext}`;
