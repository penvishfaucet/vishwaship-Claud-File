import type { JoiningTerms } from "@/lib/staff-joining";

/**
 * Salary of one month from the attendance (owner 2026-12-26). Pure: used by the staff member's own page, the owner's
 * salary page, the payslip and the tests.
 *  - One day's pay = monthly salary ÷ calendar days of the month. Weekly offs and company holidays are paid.
 *  - The first `freeLeaves` absent days of a month are paid; every further one costs one day's pay (half day = half).
 *  - Coming late (beyond the grace minutes) or leaving early costs exactly the minutes missed at the hourly rate,
 *    never more: the law allows a deduction for absence only in proportion to the time missed.
 *  - Days are YYYY-MM-DD, India time. Today and future days never count as absent.
 */
export type PayTerms = Pick<JoiningTerms, "salary" | "weeklyOff" | "timeFrom" | "timeTo" | "freeLeaves" | "graceMinutes" | "lateCut">;
export type AttRow = { day: string; status: string; checkInAt: Date | null; checkOutAt: Date | null; excused: boolean };
export type DayKind = "off" | "holiday" | "present" | "half" | "absent" | "leave" | "excused" | "before" | "waiting" | "future" | "not_employed";
export type DayPay = { day: string; kind: DayKind; label: string; in: Date | null; out: Date | null; lateMin: number; earlyMin: number; workedMin: number; noExit: boolean; leaveUnits: number; cutPaise: number };
export type MonthPay = {
  month: string; days: DayPay[]; daysInMonth: number; employedDays: number;
  present: number; half: number; absent: number; offs: number; holidays: number; lateMin: number; earlyMin: number; noExit: number;
  /** Absent days (half days count 0.5), how many of them were free and how many are cut. */
  leaveUsed: number; leaveFree: number; leaveCut: number; freeLeaves: number;
  salaryPaise: number; leaveCutPaise: number; lateCutPaise: number; netPaise: number;
};

const IST = 330 * 60_000;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const istDate = (d: Date) => new Date(+d + IST).toISOString().slice(0, 10);
/** Minutes after midnight, India time. */
export const istMinutes = (d: Date) => { const x = new Date(+d + IST); return x.getUTCHours() * 60 + x.getUTCMinutes(); };
export const minutesOf = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
export const isMonth = (m: string) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(m);
export const monthDays = (month: string) => { const [y, m] = month.split("-").map(Number); const n = new Date(Date.UTC(y, m, 0)).getUTCDate(); return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`); };
export const shiftMonth = (month: string, by: number) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7); };
export const monthLabel = (month: string) => new Date(`${month}-15T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });
export const isWeeklyOff = (day: string, weeklyOff: string) => weeklyOff.includes(DAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]);
export const hm = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`);

/** Late and early minutes of one worked day. The grace covers coming late only; one minute over it counts from the start time. */
export function missedMinutes(t: PayTerms, checkIn: Date | null, checkOut: Date | null, day: string) {
  const from = minutesOf(t.timeFrom), to = minutesOf(t.timeTo), shift = to - from;
  const late = checkIn ? Math.min(shift, Math.max(0, istMinutes(checkIn) - from)) : 0;
  const outMin = checkOut ? (istDate(checkOut) > day ? to : istMinutes(checkOut)) : to;
  const early = Math.max(0, to - Math.max(outMin, from));
  const lateMin = late > t.graceMinutes ? late : 0;
  return { shift, lateMin, earlyMin: Math.min(early, shift - lateMin) };
}

export function monthPay(i: { month: string; today: string; startDay: string; lastDay?: string | null; attendanceFrom: string; termsOn: (day: string) => PayTerms; holidays: Map<string, string>; rows: AttRow[] }): MonthPay {
  const all = monthDays(i.month), byDay = new Map(i.rows.map((r) => [r.day, r]));
  const free = i.termsOn(all[all.length - 1]).freeLeaves;
  let left = free, salary = 0, leaveCut = 0, lateCut = 0;
  const m: MonthPay = { month: i.month, days: [], daysInMonth: all.length, employedDays: 0, present: 0, half: 0, absent: 0, offs: 0, holidays: 0, lateMin: 0, earlyMin: 0, noExit: 0, leaveUsed: 0, leaveFree: 0, leaveCut: 0, freeLeaves: free, salaryPaise: 0, leaveCutPaise: 0, lateCutPaise: 0, netPaise: 0 };
  for (const day of all) {
    const t = i.termsOn(day), dayPay = (t.salary * 100) / all.length, r = byDay.get(day);
    const d: DayPay = { day, kind: "present", label: "", in: r?.checkInAt ?? null, out: r?.checkOutAt ?? null, lateMin: 0, earlyMin: 0, workedMin: 0, noExit: false, leaveUnits: 0, cutPaise: 0 };
    m.days.push(d);
    if (day < i.startDay || (i.lastDay && day > i.lastDay)) { d.kind = "not_employed"; d.label = "Not employed"; continue; }
    m.employedDays++; salary += dayPay;
    const off = isWeeklyOff(day, t.weeklyOff), holiday = i.holidays.get(day);
    const cameIn = !!r?.checkInAt && !["absent", "leave", "half_day"].includes(r.status);
    if (d.in && d.out) d.workedMin = Math.max(0, Math.round((+d.out - +d.in) / 60_000));
    // a day off stays paid even when the person came in for a while
    if (off || holiday) { d.kind = holiday ? "holiday" : "off"; d.label = holiday ?? "Weekly off"; if (holiday) m.holidays++; else m.offs++; continue; }
    if (!r && day > i.today) { d.kind = "future"; continue; }
    if (r?.excused) { d.kind = "excused"; d.label = "Paid in full"; m.present++; continue; }
    if (day < i.attendanceFrom && !r) { d.kind = "before"; d.label = "Before selfie attendance"; m.present++; continue; }
    if (r && !cameIn && ["absent", "leave", "half_day"].includes(r.status)) {
      d.leaveUnits = r.status === "half_day" ? 0.5 : 1;
      d.kind = r.status === "half_day" ? "half" : r.status === "leave" ? "leave" : "absent"; d.label = { half: "Half day", leave: "Leave", absent: "Absent" }[d.kind as "half" | "leave" | "absent"];
    } else if (!r) {
      if (day === i.today) { d.kind = "waiting"; d.label = "Not in yet"; continue; }
      d.kind = "absent"; d.label = "Absent"; d.leaveUnits = 1;
    } else {
      m.present++; d.label = "Present";
      if (d.in && !d.out) { d.noExit = day < i.today; if (d.noExit) { m.noExit++; d.label = "Exit missing"; } }
      // while the person is still at work today, leaving early is not counted
      const x = missedMinutes(t, d.in, d.out, day);
      d.lateMin = x.lateMin; d.earlyMin = d.out ? x.earlyMin : 0;
      m.lateMin += d.lateMin; m.earlyMin += d.earlyMin;
      if (t.lateCut && x.shift > 0) { d.cutPaise = (dayPay * (d.lateMin + d.earlyMin)) / x.shift; lateCut += d.cutPaise; }
      continue;
    }
    if (d.kind === "half") m.half++; else m.absent++;
    const freeNow = Math.min(left, d.leaveUnits); left -= freeNow;
    m.leaveUsed += d.leaveUnits; m.leaveFree += freeNow; m.leaveCut += d.leaveUnits - freeNow;
    d.cutPaise = dayPay * (d.leaveUnits - freeNow); leaveCut += d.cutPaise;
    if (freeNow === d.leaveUnits) d.label += " (free leave)";
  }
  // whole rupees, and the lines on the payslip always add up
  const rupee = (p: number) => Math.round(p / 100) * 100;
  m.salaryPaise = rupee(salary); m.leaveCutPaise = Math.min(m.salaryPaise, rupee(leaveCut)); m.lateCutPaise = Math.min(m.salaryPaise - m.leaveCutPaise, rupee(lateCut));
  m.netPaise = m.salaryPaise - m.leaveCutPaise - m.lateCutPaise;
  for (const d of m.days) d.cutPaise = Math.round(d.cutPaise);
  return m;
}
