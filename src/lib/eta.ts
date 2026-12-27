/**
 * Estimated delivery date (owner 2026-12-25: it must always be visible in tracking).
 * The courier's own date always wins. Without one the client sees our estimate, and it is called an estimate.
 * Once the day has passed and the parcel still moves (a scan in the last 3 days), a new day is worked out from the last scan and
 * called our estimate (2026-12-27: many partners never send the new date their courier's website shows). A parcel that stands
 * still gets no new day: the line says that it is late.
 */
const ENDED = new Set(["delivered", "cancelled", "lost", "rto_initiated", "rto_in_transit", "rto_delivered", "reverse_delivered"]);
const DAY = 86400_000, IST = 5.5 * 3600_000;
const istDay = (d: Date) => Math.floor((d.getTime() + IST) / DAY);

export type EtaView = { label: string; date: string; short: string; note: string; late: boolean; /** late, and the date is our new one */ revised: boolean; iso: string };

/** Working days (no Sunday) from the last scan to the door. */
const DAYS_LEFT: Record<string, number> = { picked_up: 3, in_transit: 2, at_delivery_center: 1, ndr: 1, out_for_delivery: 0 };
const MOVING_MS = 3 * DAY;

function revisedDate(status: string, lastEventAt: Date | string | null | undefined, now: Date): Date | null {
  const left = DAYS_LEFT[status], last = lastEventAt ? new Date(lastEventAt).getTime() : NaN;
  if (left === undefined || Number.isNaN(last) || now.getTime() - last > MOVING_MS) return null;
  const sunday = (day: number) => (day + 4) % 7 === 0; // day 0 = Thursday, 1 Jan 1970
  let day = istDay(new Date(last));
  for (let n = left; n > 0;) { day++; if (!sunday(day)) n--; }
  // never in the past, and not today unless it is out for delivery
  const first = istDay(now) + (left ? 1 : 0);
  if (day < first) { day = first; if (left && sunday(day)) day++; }
  return new Date(day * DAY + DAY - IST - 1000); // the end of that day in India
}

export function etaView(s: { status: string; etaDate: Date | string | null; etaByCourier?: boolean | null; deliveredAt?: Date | string | null; lastEventAt?: Date | string | null }, now = new Date()): EtaView | null {
  if (!s.etaDate || s.deliveredAt || ENDED.has(s.status)) return null;
  const d = new Date(s.etaDate);
  if (Number.isNaN(d.getTime())) return null;
  const late = istDay(d) < istDay(now);
  const next = late ? revisedDate(s.status, s.lastEventAt, now) : null;
  const show = next ?? d;
  const fmt = (o: Intl.DateTimeFormatOptions, x = show) => x.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", ...o });
  return {
    label: next ? "New estimated delivery" : late ? "Delivery was expected by" : "Estimated delivery",
    date: fmt({ weekday: "short", day: "2-digit", month: "short", year: "numeric" }), short: fmt({ weekday: "short", day: "2-digit", month: "short" }),
    note: next ? `Our new estimate. The first date, ${fmt({ day: "2-digit", month: "short" }, d)}, has passed.` : late ? "Running late. The new date shows here as soon as the courier gives it." : s.etaByCourier ? "Date given by the courier" : "Our estimate. The courier has not given a date yet.",
    late, revised: !!next, iso: show.toISOString(),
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
