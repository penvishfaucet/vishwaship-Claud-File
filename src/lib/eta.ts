/**
 * Estimated delivery date (owner 2026-12-25: it must always be visible in tracking).
 * The courier's own date always wins. Without one the client sees our estimate, and it is called an estimate.
 * Once the day has passed and the parcel is still on its way, the line says so instead of showing an old date as a promise.
 */
const ENDED = new Set(["delivered", "cancelled", "lost", "rto_initiated", "rto_in_transit", "rto_delivered", "reverse_delivered"]);
const DAY = 86400_000, IST = 5.5 * 3600_000;
const istDay = (d: Date) => Math.floor((d.getTime() + IST) / DAY);

export type EtaView = { label: string; date: string; short: string; note: string; late: boolean };

export function etaView(s: { status: string; etaDate: Date | string | null; etaByCourier?: boolean | null; deliveredAt?: Date | string | null }, now = new Date()): EtaView | null {
  if (!s.etaDate || s.deliveredAt || ENDED.has(s.status)) return null;
  const d = new Date(s.etaDate);
  if (Number.isNaN(d.getTime())) return null;
  const fmt = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", ...o });
  const late = istDay(d) < istDay(now);
  return {
    label: late ? "Delivery was expected by" : "Estimated delivery",
    date: fmt({ weekday: "short", day: "2-digit", month: "short", year: "numeric" }), short: fmt({ weekday: "short", day: "2-digit", month: "short" }),
    note: late ? "Running late. The new date shows here as soon as the courier gives it." : s.etaByCourier ? "Date given by the courier" : "Our estimate. The courier has not given a date yet.",
    late,
  };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/**
 * A courier partner's delivery date in any of the ways they write it (2026-12-28, 28-12-2026, 28/12/2026, 28 Dec 2026, full
 * timestamps). Day comes before month, as everywhere in India. Empty, "--" and impossible dates → undefined.
 */
export function courierDate(text: string | null | undefined, now = new Date()): string | undefined {
  const t = (text ?? "").trim();
  let ms = NaN;
  const dmy = t.match(/^(\d{1,2})[-/. ](\d{1,2}|[A-Za-z]{3,9})[-/., ]+(\d{4})\b/), ymd = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  // a day without a clock = the end of that day in India
  const endOf = (y: number, m: number, d: number) => { const x = new Date(Date.UTC(y, m, d)); return x.getUTCMonth() === m && x.getUTCDate() === d ? x.getTime() + DAY - IST - 1000 : NaN; };
  if (dmy) ms = endOf(+dmy[3], /^\d/.test(dmy[2]) ? +dmy[2] - 1 : MONTHS.indexOf(dmy[2].slice(0, 3).toLowerCase()), +dmy[1]);
  else if (ymd) ms = endOf(+ymd[1], +ymd[2] - 1, +ymd[3]);
  else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(t)) ms = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(t) ? t : `${t.replace(" ", "T")}+05:30`).getTime();
  return Number.isFinite(ms) && Math.abs(ms - now.getTime()) < 180 * DAY ? new Date(ms).toISOString() : undefined;
}
