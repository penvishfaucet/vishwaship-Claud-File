import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const { isNszError, isNszPin, nszMessage, rememberNsz, NSZ_DAYS, isServiceabilityError, rejectedPin, serviceabilityMessage, rememberUnserviceable, unserviceableCheck } = await import("./nsz");
const { nszFlag } = await import("@/server/providers/delhivery-b2b");

beforeAll(async () => { await migrate(db, { migrationsFolder: "./migrations" }); });

describe("Delhivery B2B non-serviceable zone (NSZ)", () => {
  it("recognises the booking rejection seen in production", () => {
    expect(isNszError("Delhivery B2B rejected the request (HTTP 400): RemoteError<Pincode Error. <200>:Reason: Destination Center is NSZ>")).toBe(true);
    expect(isNszError("Pickup is in a non-serviceable zone")).toBe(true);
    expect(isNszError("Delhivery B2B rejected the request (HTTP 400): invalid weight")).toBe(false);
  });

  it("customer message names the PIN, says nothing was charged and what to do — no raw courier text", () => {
    const m = nszMessage("Delhivery B2B Surface (LTL)", "752001");
    expect(m).toContain("752001");
    expect(m).toMatch(/Nothing was charged/);
    expect(m).toMatch(/choose another courier/);
    expect(m).not.toMatch(/RemoteError|HTTP 400/);
  });

  it("reads an NSZ flag or an NSZ centre type in the pincode-serviceability response", () => {
    expect(nszFlag({ data: [{ pincode: 752001, is_nsz: true }] })).toBe(true);
    expect(nszFlag({ data: { center: { type: "NSZ" } } })).toBe(true);
    expect(nszFlag({ data: [{ pincode: 110001, is_nsz: false, oda: "N" }] })).toBe(false);
    expect(nszFlag({ serviceable: true })).toBe(false);
  });

  it("a PIN rejected as NSZ is remembered per integration and forgotten after NSZ_DAYS", async () => {
    const t0 = new Date("2026-11-20T10:00:00Z");
    await rememberNsz("delhivery_b2b", "752001", t0);
    expect(await isNszPin("delhivery_b2b", "752001", t0)).toBe(true);
    expect(await isNszPin("delhivery_b2b", "110001", t0)).toBe(false);
    expect(await isNszPin("shipmozo", "752001", t0)).toBe(false); // other couriers are still offered
    const later = new Date(t0.getTime() + (NSZ_DAYS + 1) * 86_400_000);
    expect(await isNszPin("delhivery_b2b", "752001", later)).toBe(false);
    // a second PIN keeps the first while it is fresh
    await rememberNsz("delhivery_b2b", "752002", new Date(t0.getTime() + 86_400_000));
    expect(await isNszPin("delhivery_b2b", "752001", new Date(t0.getTime() + 86_400_000))).toBe(true);
  });
});

describe("serviceability refusals at booking, per courier", () => {
  const seen = "Delhivery - Error due to serviceability for pincode: 121003";
  it("recognises the booking rejection seen in production (2026-12-07) and NSZ, not other errors", () => {
    expect(isServiceabilityError(seen)).toBe(true);
    expect(isServiceabilityError("Destination Center is NSZ")).toBe(true);
    expect(isServiceabilityError("Courier does not deliver to this pincode")).toBe(true);
    expect(isServiceabilityError("Pincode not serviceable")).toBe(true);
    expect(isServiceabilityError("Destination pincode is out of service area")).toBe(true);
    expect(isServiceabilityError("No courier partner available for pincode 795134")).toBe(true);
    expect(isServiceabilityError("Delivery not available at 795134")).toBe(true);
    expect(isServiceabilityError("Pincode is not covered")).toBe(true);
    expect(isServiceabilityError("Courier does not serve this pincode")).toBe(true);
    expect(isServiceabilityError("Insufficient balance in courier partner wallet")).toBe(false);
    expect(isServiceabilityError("Invoice number is not available")).toBe(false);
    expect(isServiceabilityError("Label not available yet")).toBe(false);
    expect(isServiceabilityError("Special characters are not allowed in address line one")).toBe(false);
  });

  it("finds which PIN was refused: pickup only when the message names it alone", () => {
    expect(rejectedPin(seen, "121003", "110001")).toEqual({ side: "o", pin: "121003" });
    expect(rejectedPin(seen, "249401", "121003")).toEqual({ side: "d", pin: "121003" });
    expect(rejectedPin("Not serviceable", "249401", "121003")).toEqual({ side: "d", pin: "121003" });
  });

  it("customer message: courier, PIN, nothing charged, choose another — no raw courier text", () => {
    const m = serviceabilityMessage("Delhivery", "o", "121003");
    expect(m).toMatch(/Delhivery cannot pick up from PIN 121003/);
    expect(m).toMatch(/Nothing was charged/);
    expect(m).not.toMatch(/Error due to/);
    expect(serviceabilityMessage("DTDC", "d", "110001")).toMatch(/cannot deliver to PIN 110001/);
  });

  it("leaves out only that courier of that integration, on that side, until NSZ_DAYS pass", async () => {
    const t0 = new Date("2026-12-07T10:00:00Z");
    await rememberUnserviceable("shipmozo", "delhivery", "d", "121003", t0);
    const check = await unserviceableCheck("shipmozo", "249401", "121003", t0);
    expect(check("delhivery")).toBe(true);
    expect(check("xpressbees")).toBe(false); // other couriers of the same partner are still offered
    expect((await unserviceableCheck("velocity", "249401", "121003", t0))("delhivery")).toBe(false); // other partners too
    expect((await unserviceableCheck("shipmozo", "121003", "110001", t0))("delhivery")).toBe(false); // as pickup it was not refused
    await rememberUnserviceable("shipmozo", "delhivery", "o", "121004", t0);
    expect((await unserviceableCheck("shipmozo", "121004", "560034", t0))("delhivery")).toBe(true);
    const later = new Date(t0.getTime() + (NSZ_DAYS + 1) * 86_400_000);
    expect((await unserviceableCheck("shipmozo", "249401", "121003", later))("delhivery")).toBe(false);
  });
});
