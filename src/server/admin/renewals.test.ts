import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => ({}), schema: {} }));
import { alertsFrom, daysLeft, domainExpiry, type Renewal } from "./renewals";

// 2026-12-12 10:00 IST
const NOW = new Date("2026-12-12T04:30:00Z");
const item = (id: string, renewsOn: string | null): Renewal => ({ id, name: id, kind: "other", renewsOn, auto: false });

describe("renewals", () => {
  it("counts whole days in India time", () => {
    expect(daysLeft("2026-12-12", NOW)).toBe(0);
    expect(daysLeft("2026-12-14", NOW)).toBe(2);
    expect(daysLeft("2026-12-10", NOW)).toBe(-2);
    expect(daysLeft(null, NOW)).toBeNull();
    // 23:00 IST on the 12th is still the 12th
    expect(daysLeft("2026-12-13", new Date("2026-12-12T17:30:00Z"))).toBe(1);
  });

  it("popup from 2 days before (and after the date), strip from 7 days, nothing earlier", () => {
    const a = alertsFrom([item("far", "2027-01-30"), item("week", "2026-12-18"), item("two", "2026-12-14"), item("gone", "2026-12-01"), item("none", null)], NOW);
    expect(a.map((x) => [x.id, x.level])).toEqual([["gone", "popup"], ["two", "popup"], ["week", "banner"]]);
  });

  it("reads the expiry date from the registry answer", async () => {
    const f = (async () => new Response(JSON.stringify({ events: [{ eventAction: "registration", eventDate: "2025-11-17T00:00:00Z" }, { eventAction: "expiration", eventDate: "2027-11-17T19:25:56Z" }] }), { status: 200 })) as unknown as typeof fetch;
    expect(await domainExpiry("vishwaship.in", f)).toBe("2027-11-17");
    const bad = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    await expect(domainExpiry("x.in", bad)).rejects.toThrow("404");
  });
});

describe("auto-renewing services", () => {
  const auto = (renewsOn: string, renewsEvery: 1 | 12): Renewal => ({ ...item("host", renewsOn), renewsEvery });
  const at = (d: string) => new Date(d + "T04:30:00Z");
  it("no strip or popup; one email 2 days before the charge", async () => {
    const { dueEmails } = await import("./renewals");
    const r = auto("2026-12-18", 1);
    for (const d of ["2026-12-12", "2026-12-17", "2026-12-18", "2026-12-25"]) expect(alertsFrom([r], at(d))).toEqual([]);
    expect(["2026-12-12", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"].map((d) => dueEmails([r], at(d)).length)).toEqual([0, 1, 0, 0, 0]);
  });
  it("the date moves on only after it has passed, by month or year; by-hand services never move", async () => {
    const { rollForward, addMonths } = await import("./renewals");
    const list = [auto("2026-12-15", 1), auto("2026-12-15", 12), item("hand", "2026-12-15"), auto("2026-10-31", 1)];
    rollForward(list, at("2026-12-15"));
    expect(list.map((x) => x.renewsOn)).toEqual(["2026-12-15", "2026-12-15", "2026-12-15", "2026-12-31"]);
    rollForward(list, at("2026-12-16"));
    expect(list.map((x) => x.renewsOn)).toEqual(["2027-01-15", "2027-12-15", "2026-12-15", "2026-12-31"]);
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
  });
});

describe("rdapUrl", () => {
  it("asks the registry directly for .com and .in", async () => {
    const { rdapUrl } = await import("./renewals");
    expect(rdapUrl("vishwaship.com")).toBe("https://rdap.verisign.com/com/v1/domain/vishwaship.com");
    expect(rdapUrl("vishwaship.in")).toBe("https://rdap.nixiregistry.in/rdap/domain/vishwaship.in");
    expect(rdapUrl("brand.store")).toBe("https://rdap.org/domain/brand.store");
  });
});

describe("reminder emails", () => {
  it("one email at 7, 2, 1 and 0 days, then every day after the date; a new date starts over", async () => {
    const { dueEmails } = await import("./renewals");
    const r = item("h", "2026-12-15");
    const at = (d: string) => dueEmails([r], new Date(d + "T04:30:00Z")).map((x) => x.days);
    expect(at("2026-12-01")).toEqual([]); // 14 days
    expect(at("2026-12-12")).toEqual([3]); // inside 7 days: the 7-day email
    expect(at("2026-12-12")).toEqual([]); // not twice
    expect(at("2026-12-13")).toEqual([2]);
    expect(at("2026-12-14")).toEqual([1]);
    expect(at("2026-12-15")).toEqual([0]);
    expect(at("2026-12-16")).toEqual([-1]);
    expect(at("2026-12-17")).toEqual([-2]);
    r.renewsOn = "2027-12-15";
    expect(at("2026-12-17")).toEqual([]);
    expect(at("2027-12-10")).toEqual([5]);
  });
});
