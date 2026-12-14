import { describe, expect, it } from "vitest";
import {
  DEFAULT_CRM_APP, businessMinutes, callResult, cleanCrmApp, delayBucket, fmtDelay, inBusinessHours, istDate, liveState, periodRange, quickTime, scoreTotal,
} from "./crm-app";

const ist = (s: string) => new Date(`${s}+05:30`);
const base = { lastSeenAt: null, lastActiveAt: null, lastLogoutAt: null, workStatus: null, workStatusAt: null, currentLeadAt: null, dialAt: null, callLoggedAt: null, waOutAt: null, lastCrmActionAt: null };

describe("liveState", () => {
  const now = ist("2026-12-15T12:00:00");
  const m = (n: number) => new Date(now.getTime() - n * 60_000);
  it("is offline / disconnected without a heartbeat", () => {
    expect(liveState({ ...base, lastSeenAt: m(10) }, now)).toEqual({ state: "disconnected", verified: true });
    expect(liveState({ ...base, lastSeenAt: m(10), lastLogoutAt: m(9) }, now).state).toBe("offline");
    expect(liveState({ ...base, lastSeenAt: m(90) }, now).state).toBe("offline");
  });
  it("self-reported statuses are never verified", () => {
    expect(liveState({ ...base, lastSeenAt: m(1), workStatus: "break", workStatusAt: m(5) }, now)).toEqual({ state: "break", verified: false });
  });
  it("dialer opened is 'on call' but not verified, and ends when the call report is saved", () => {
    expect(liveState({ ...base, lastSeenAt: m(1), dialAt: m(4) }, now)).toEqual({ state: "on_call", verified: false });
    expect(liveState({ ...base, lastSeenAt: m(1), dialAt: m(4), callLoggedAt: m(1), currentLeadAt: m(1) }, now).state).toBe("on_lead");
  });
  it("WhatsApp sent through the CRM is verified", () => {
    expect(liveState({ ...base, lastSeenAt: m(1), waOutAt: m(1) }, now)).toEqual({ state: "whatsapp", verified: true });
  });
});

describe("business hours", () => {
  const s = DEFAULT_CRM_APP; // 10:00–19:00 Mon–Sat
  it("knows working time", () => {
    expect(inBusinessHours(ist("2026-12-15T11:00:00"), s)).toBe(true); // Tuesday
    expect(inBusinessHours(ist("2026-12-15T20:00:00"), s)).toBe(false);
    expect(inBusinessHours(ist("2026-12-20T11:00:00"), s)).toBe(false); // Sunday
  });
  it("pauses outside working hours and on Sunday / holidays", () => {
    expect(businessMinutes(ist("2026-12-15T18:30:00"), ist("2026-12-16T10:30:00"), s)).toBe(60);
    expect(businessMinutes(ist("2026-12-19T18:00:00"), ist("2026-12-21T11:00:00"), s)).toBe(120); // Sat 1 h + Mon 1 h
    expect(businessMinutes(ist("2026-12-15T10:00:00"), ist("2026-12-16T19:00:00"), { ...s, holidays: ["2026-12-16"] })).toBe(540);
    expect(businessMinutes(ist("2026-12-16T10:00:00"), ist("2026-12-15T10:00:00"), s)).toBe(0);
  });
});

describe("delays, quick times, scores", () => {
  it("buckets and formats delays", () => {
    expect(delayBucket(10)).toBe("lt30");
    expect(delayBucket(45)).toBe("30_60");
    expect(delayBucket(60 * 30)).toBe("1_3d");
    expect(delayBucket(60 * 24 * 9)).toBe("gt7d");
    expect(fmtDelay(135)).toBe("2 h 15 min");
  });
  it("quick follow-up times are in IST", () => {
    const now = ist("2026-12-15T12:00:00");
    expect(quickTime("1h", now)!.getTime()).toBe(now.getTime() + 3600_000);
    expect(quickTime("tomorrow", now)!.toISOString()).toBe(ist("2026-12-16T11:00:00").toISOString());
    expect(quickTime("evening", now)!.toISOString()).toBe(ist("2026-12-15T18:00:00").toISOString());
    expect(quickTime("evening", ist("2026-12-15T17:30:00"))!.toISOString()).toBe(ist("2026-12-15T19:30:00").toISOString());
    expect(quickTime("bad", now)).toBeNull();
  });
  it("score skips areas without data (no penalty)", () => {
    const w = DEFAULT_CRM_APP.weights;
    expect(scoreTotal({ conversion: 100, followups: null }, w)).toBe(100);
    expect(scoreTotal({ conversion: 50, followups: 100 }, w)).toBe(Math.round((50 * 25 + 100 * 20) / 45));
    expect(scoreTotal({}, w)).toBeNull();
  });
  it("call results map to Sales360 outcomes", () => {
    expect(callResult("not_interested")).toMatchObject({ outcome: "info_sent", stage: "closed", reason: "not_interested" });
    expect(callResult("switched_off")).toMatchObject({ outcome: "no_answer", connected: false });
    expect(callResult("nope")).toBeUndefined();
  });
});

describe("settings and periods", () => {
  it("cleans bad settings to safe values", () => {
    const c = cleanCrmApp({ inactivityMinutes: 1, workStart: "9", workDays: [9, 1, 1], weights: { conversion: 500 }, disclosure: "short" });
    expect(c.inactivityMinutes).toBe(5);
    expect(c.workStart).toBe("10:00");
    expect(c.workDays).toEqual([1]);
    expect(c.weights.conversion).toBe(100);
    expect(c.disclosure).toBe(DEFAULT_CRM_APP.disclosure);
  });
  it("periods are IST days", () => {
    const now = ist("2026-12-15T01:00:00");
    expect(istDate(now)).toBe("2026-12-15");
    const t = periodRange("today", now);
    expect(t.start.toISOString()).toBe(ist("2026-12-15T00:00:00").toISOString());
    const lm = periodRange("last_month", now);
    expect(lm.start.toISOString()).toBe(ist("2026-11-01T00:00:00").toISOString());
    expect(lm.end.toISOString()).toBe(ist("2026-12-01T00:00:00").toISOString());
    const c = periodRange("custom", now, "2026-12-01", "2026-12-03");
    expect(c.end.getTime() - c.start.getTime()).toBe(3 * 86400_000);
  });
});
