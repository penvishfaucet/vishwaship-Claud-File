import { describe, expect, it, vi } from "vitest";
import { MODULES } from "@/lib/modules";
import { CUSTOMER_NAV, flatNav, visibleNav } from "./nav";
import { quickActions } from "./quick-actions";

vi.mock("server-only", () => ({}));
vi.mock("@/components/app/AppPanel", () => ({ AppCard: () => null }));
vi.mock("./ProfileAvatar", () => ({ EditableAvatar: () => null }));
const { SECTIONS } = await import("./MoreMenu");
const mods = (sameDay: boolean) => Object.fromEntries(MODULES.map((m) => [m.key, { enabled: ["same_day_porter", "franchise_lite", "client_crm"].includes(m.key) ? sameDay : true, lockable: m.needsPlan }]));

describe("phone menus", () => {
  it("every sidebar entry can be reached on a phone", () => {
    const more = new Set(SECTIONS("1").flatMap((s) => s.rows.flatMap((r) => (r.kind === "nav" ? [r.id] : r.kind === "group" ? r.ids : []))));
    const bottomBar = ["dashboard", "orders", "ndr"];
    expect(CUSTOMER_NAV.map((n) => n.id).filter((id) => !more.has(id) && !bottomBar.includes(id))).toEqual([]);
  });
  it("Same Day, Franchise Lite and CRM show only on accounts that have it", () => {
    for (const on of [true, false]) {
      expect(flatNav(visibleNav(mods(on), {})).some((n) => n.id === "same_day")).toBe(on);
      expect(flatNav(visibleNav(mods(on), {})).some((n) => n.id === "franchise_lite")).toBe(on);
      expect(flatNav(visibleNav(mods(on), {})).some((n) => n.id === "client_crm")).toBe(on);
      expect(quickActions(mods(on)).some((a) => a.id === "same_day")).toBe(on);
    }
  });
});
