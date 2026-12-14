import { describe, expect, it } from "vitest";
import { AnnouncementBar, activeAnnouncements, safeLink, scheduleState } from "./store-announcement";
import { defaultTheme, readGallery, readTheme } from "./store-themes";
import { autoSku, comboCount, comboKey, combinations, guessSwatch, priceRange, readOptionStyles } from "./store-variants";

describe("variant helpers", () => {
  it("builds every combination and counts them", () => {
    expect(combinations([["Gold", "Silver"], ["6", "7", "8"]])).toHaveLength(6);
    expect(combinations([["Gold", "Silver"], ["6", "7"]])[3]).toEqual(["Silver", "7"]);
    expect(comboCount([["a", "b"], ["c", "d", "e"], ["f"]])).toBe(6);
    expect(comboCount([])).toBe(0);
    expect(comboKey([" Gold ", "SIX"])).toBe(comboKey(["gold", "six"]));
  });
  it("makes readable SKUs and price ranges, guesses swatch colours", () => {
    const sku = autoSku("Ring Classic", ["Rose Gold", "7"]);
    expect(sku).toMatch(/^[A-Z0-9-]+$/);
    expect(sku).toContain("7");
    expect(priceRange([59900, 39900, 49900])).toMatchObject({ min: 39900, max: 59900 });
    expect(guessSwatch("Gold")).toMatch(/^#/);
    expect(guessSwatch("Unknown-shade-xyz")).toBeNull();
    expect(readOptionStyles({ Colour: { style: "swatch", swatches: { Gold: "#d4af37" } }, bad: 5 })).toHaveProperty("Colour");
  });
});

describe("announcement bar", () => {
  const bar = AnnouncementBar.parse({
    enabled: true, items: [
      { id: "a1", text: "Free shipping", priority: 1 },
      { id: "a2", text: "Diwali sale", priority: 5, startsAt: "2026-10-20T00:00", endsAt: "2026-10-25T00:00" },
      { id: "a3", text: "Rings only", pages: ["product"] },
      { id: "a4", text: "Off", enabled: false },
    ],
  });
  const at = (iso: string) => new Date(iso);
  it("shows only live announcements, highest priority first, by page", () => {
    const during = activeAnnouncements(bar, "home", at("2026-10-21T06:00:00Z")).map((a) => a.id);
    expect(during).toEqual(["a2", "a1"]);
    const after = activeAnnouncements(bar, "product", at("2026-11-01T06:00:00Z")).map((a) => a.id);
    expect(after).toEqual(["a1", "a3"]);
    expect(activeAnnouncements({ ...bar, enabled: false }, "home")).toEqual([]);
  });
  it("uses India time for the schedule (start is inclusive, end exclusive)", () => {
    const a = bar.items[1];
    expect(scheduleState(a, "Asia/Kolkata", at("2026-10-19T18:29:00Z"))).toBe("scheduled"); // 23:59 IST on the 19th
    expect(scheduleState(a, "Asia/Kolkata", at("2026-10-19T18:30:00Z"))).toBe("live"); // 00:00 IST on the 20th
    expect(scheduleState(a, "Asia/Kolkata", at("2026-10-24T18:30:00Z"))).toBe("ended");
    expect(scheduleState(bar.items[3], "Asia/Kolkata")).toBe("off");
  });
  it("accepts only store pages or https links", () => {
    expect(safeLink.safeParse("/shop/").success).toBe(true);
    expect(safeLink.safeParse("https://example.com/x").success).toBe(true);
    expect(safeLink.safeParse("javascript:alert(1)").success).toBe(false);
    expect(safeLink.safeParse("http://insecure.example").success).toBe(false);
    expect(safeLink.safeParse("//evil.example").success).toBe(false);
    expect(safeLink.safeParse("/\\evil.example").success).toBe(false);
  });
});

describe("theme add-ons", () => {
  it("gallery defaults to whole-photo (contain) view", () => {
    expect(readGallery(undefined)).toMatchObject({ layout: "bottom", fit: "contain", hoverZoom: true });
    expect(readGallery({ layout: "nope" }).layout).toBe("bottom");
  });
  it("a broken announcement bar never resets the merchant's design", () => {
    const t = { ...defaultTheme("minimal"), colors: { ...defaultTheme("minimal").colors, primary: "#123456" } };
    const read = readTheme({ ...t, announcementBar: { enabled: "yes", items: "bad" } }, "minimal");
    expect(read.colors.primary).toBe("#123456");
    expect(read.announcementBar).toBeUndefined();
  });
});
