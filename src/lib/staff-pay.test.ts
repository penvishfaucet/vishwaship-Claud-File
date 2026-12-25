import { describe, expect, it } from "vitest";
import { type AttRow, monthDays, monthPay, type PayTerms } from "./staff-pay";

// April 2027: 30 days, starts on a Thursday, Sundays 4, 11, 18, 25. Rs. 15,000 -> Rs. 500 a day, 9 h shift.
const T: PayTerms = { salary: 15_000, weeklyOff: "Sunday", timeFrom: "10:00", timeTo: "19:00", freeLeaves: 2, graceMinutes: 10, lateCut: true };
const at = (day: string, t: string) => new Date(`${day}T${t}:00+05:30`);
const row = (day: string, i: string | null = "09:55", o: string | null = "19:05", over: Partial<AttRow> = {}): AttRow => ({ day, status: "present", checkInAt: i ? at(day, i) : null, checkOutAt: o ? at(day, o) : null, excused: false, ...over });
const work = monthDays("2027-04").filter((d) => new Date(d).getUTCDay() !== 0);
const calc = (rows: AttRow[], over: Partial<Parameters<typeof monthPay>[0]> = {}) => monthPay({ month: "2027-04", today: "2027-05-01", startDay: "2027-01-01", attendanceFrom: "2027-01-01", termsOn: () => T, holidays: new Map(), rows, ...over });
const without = (...days: string[]) => work.filter((d) => !days.includes(d)).map((d) => row(d));
const patch = (r: AttRow) => work.map((d) => (d === r.day ? r : row(d)));

describe("salary of a month", () => {
  it("full attendance pays the full salary; Sundays are paid", () => {
    expect(calc(without())).toMatchObject({ salaryPaise: 1_500_000, netPaise: 1_500_000, offs: 4, present: 26, leaveUsed: 0 });
  });
  it("2 absent days are free, every further day costs one day", () => {
    expect(calc(without("2027-04-05", "2027-04-06"))).toMatchObject({ leaveUsed: 2, leaveCut: 0, netPaise: 1_500_000 });
    expect(calc(without("2027-04-05", "2027-04-06", "2027-04-07", "2027-04-08"))).toMatchObject({ leaveFree: 2, leaveCut: 2, leaveCutPaise: 100_000, netPaise: 1_400_000 });
  });
  it("a half day uses half a leave", () => {
    const rows = [...without("2027-04-05", "2027-04-06", "2027-04-07"), row("2027-04-07", null, null, { status: "half_day" })];
    expect(calc(rows)).toMatchObject({ leaveUsed: 2.5, leaveCut: 0.5, netPaise: 1_475_000 });
  });
  it("a holiday and work on a Sunday change nothing", () => {
    expect(calc([...without("2027-04-14"), row("2027-04-04", "12:00", "13:00")], { holidays: new Map([["2027-04-14", "Ambedkar Jayanti"]]) })).toMatchObject({ holidays: 1, leaveUsed: 0, netPaise: 1_500_000 });
  });
  it("late within the grace is free; over it, only the time missed is cut", () => {
    expect(calc(patch(row("2027-04-05", "10:10")))).toMatchObject({ lateMin: 0, netPaise: 1_500_000 });
    // 90 of 540 minutes of Rs. 500 = Rs. 83.33
    expect(calc(patch(row("2027-04-05", "11:30")))).toMatchObject({ lateMin: 90, lateCutPaise: 8_300 });
    expect(calc(patch(row("2027-04-05", "09:55", "17:00")))).toMatchObject({ earlyMin: 120, lateCutPaise: 11_100 });
    expect(calc(patch(row("2027-04-05", "11:30")), { termsOn: () => ({ ...T, lateCut: false }) })).toMatchObject({ lateMin: 90, netPaise: 1_500_000 });
  });
  it("late and early together never cost more than the day", () => {
    expect(calc(patch(row("2027-04-05", "18:50", "18:55"))).lateCutPaise).toBeLessThanOrEqual(50_000);
    expect(calc(patch(row("2027-04-05", "08:00", "08:30"))).lateCutPaise).toBe(50_000);
  });
  it("a missing exit is flagged and not cut; leaving after midnight is not early", () => {
    expect(calc(patch(row("2027-04-05", "09:55", null)))).toMatchObject({ noExit: 1, netPaise: 1_500_000 });
    expect(calc(patch(row("2027-04-05", "09:55", null, { checkOutAt: at("2027-04-06", "00:20") }))).earlyMin).toBe(0);
  });
  it("paid in full, and corrected to absent although the person came in", () => {
    expect(calc(patch(row("2027-04-05", "15:00", "16:00", { excused: true })))).toMatchObject({ lateMin: 0, netPaise: 1_500_000 });
    expect(calc(patch(row("2027-04-05", "09:55", "10:05", { status: "absent" }))).leaveUsed).toBe(1);
  });
  it("joining or leaving in the middle pays only those days", () => {
    expect(calc(without(), { startDay: "2027-04-16" })).toMatchObject({ employedDays: 15, salaryPaise: 750_000, netPaise: 750_000 });
    expect(calc(without(), { lastDay: "2027-04-10" })).toMatchObject({ employedDays: 10, salaryPaise: 500_000 });
  });
  it("days before the selfie start are paid; today and later are not absent, but a told leave today counts", () => {
    const m = calc([row("2027-04-15", "09:50", null)], { attendanceFrom: "2027-04-15", today: "2027-04-16" });
    expect(m).toMatchObject({ leaveUsed: 0, noExit: 1, netPaise: 1_500_000 });
    expect(m.days.find((d) => d.day === "2027-04-16")!.kind).toBe("waiting");
    expect(calc([row("2027-04-16", null, null, { status: "leave" })], { attendanceFrom: "2027-04-16", today: "2027-04-16" }).leaveUsed).toBe(1);
  });
  it("new terms in the middle of the month count from their day", () => {
    expect(calc(without(), { termsOn: (d) => (d >= "2027-04-16" ? { ...T, salary: 30_000 } : T) }).salaryPaise).toBe(2_250_000);
  });
  it("commission only (no salary) never goes below zero", () => {
    expect(calc([], { termsOn: () => ({ ...T, salary: 0 }) }).netPaise).toBe(0);
    expect(calc([]).netPaise).toBeGreaterThanOrEqual(0);
  });
});
