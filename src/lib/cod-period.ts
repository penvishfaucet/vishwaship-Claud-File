/**
 * COD by period (owner 2026-12-05): this week / this month / this quarter … or any dates, on the Admin and customer COD
 * pages and in their Excel. An order counts in the period of its delivery day (IST); an order not delivered yet counts
 * in the period of its booking day. Weeks start on Monday; quarters are Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec.
 */
export const COD_PERIODS: Array<[string, string]> = [
  ["all", "All time"], ["this_week", "This week"], ["last_week", "Last week"], ["this_month", "This month"], ["last_month", "Last month"],
  ["this_quarter", "This quarter"], ["last_quarter", "Last quarter"], ["custom", "Custom dates"],
];
export type CodRange = { period: string; from: string; to: string; label: string };

const DAY = 86_400_000;
const isDay = (v?: string | null) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const nice = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** The dates (YYYY-MM-DD, both included, IST) of a period; null = all time. */
export function codRange(period?: string | null, from?: string | null, to?: string | null, now = new Date()): CodRange | null {
  if ((!period || period === "all") && (isDay(from) || isDay(to))) period = "custom"; // dates picked without choosing "Custom"
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const y = ist.getUTCFullYear(), m = ist.getUTCMonth();
  const today = Date.UTC(y, m, ist.getUTCDate());
  const monday = today - ((ist.getUTCDay() + 6) % 7) * DAY;
  const q = Math.floor(m / 3) * 3;
  const r = (a: number, b: number) => ({ from: fmt(a), to: fmt(b) });
  let x: { from: string; to: string } | null = null;
  switch (period) {
    case "this_week": x = r(monday, monday + 6 * DAY); break;
    case "last_week": x = r(monday - 7 * DAY, monday - DAY); break;
    case "this_month": x = r(Date.UTC(y, m, 1), Date.UTC(y, m + 1, 0)); break;
    case "last_month": x = r(Date.UTC(y, m - 1, 1), Date.UTC(y, m, 0)); break;
    case "this_quarter": x = r(Date.UTC(y, q, 1), Date.UTC(y, q + 3, 0)); break;
    case "last_quarter": x = r(Date.UTC(y, q - 3, 1), Date.UTC(y, q, 0)); break;
    case "custom": {
      if (!isDay(from) && !isDay(to)) return null;
      const a = isDay(from) ? from! : "2000-01-01", b = isDay(to) ? to! : fmt(today);
      x = a <= b ? { from: a, to: b } : { from: b, to: a };
      break;
    }
    default: return null;
  }
  const name = COD_PERIODS.find(([k]) => k === period)?.[1] ?? "";
  return { period: period!, ...x, label: `${period === "custom" ? "" : `${name}: `}${nice(x.from)} – ${nice(x.to)}` };
}

/** The day an order counts on: delivery day, else booking day (IST). */
export const codLineDay = (l: { deliveredAt: Date | null; bookedAt: Date }) => new Date((l.deliveredAt ?? l.bookedAt).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
export const inCodRange = (l: { deliveredAt: Date | null; bookedAt: Date }, r: CodRange | null) => !r || (codLineDay(l) >= r.from && codLineDay(l) <= r.to);

/** "&period=…&from=…&to=…" for links and Excel URLs ("" = all time). */
export const codRangeQuery = (r: CodRange | null) => (r ? `&period=${r.period}${r.period === "custom" ? `&from=${r.from}&to=${r.to}` : ""}` : "");
