import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const V = await import("./view");
const { orderStatusText, tabOf } = await import("@/lib/order-view");
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const F = (sp: Record<string, string> = {}) => V.parseOrderFilters({ from: "2020-01-01", to: today, ...sp });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: "org_x", name: "X", businessName: "Xylo Traders" }, { id: "org_y", name: "Y", businessName: "Yarn House" }]);
  const mk = async (id: string, org: string, mode: "B2B" | "B2C", ship?: { status: string; pickup?: string }) => {
    await db.insert(schema.orders).values({ id, orgId: org, orderNumber: `VS-${id}`, mode, paymentType: "prepaid", declaredValuePaise: 1000, status: ship ? "booked" : "ready", consignee: { name: "c", mobile: "9876543210" } });
    if (ship) await db.insert(schema.shipments).values({ id: `s_${id}`, orgId: org, orderId: id, providerAccountId: "pa", provider: "demo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "S", awb: `AWB${id}`, bookingStatus: "confirmed", pickupStatus: ship.pickup ?? "scheduled", status: ship.status, quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
  };
  await mk("x1", "org_x", "B2C", { status: "in_transit" });
  await mk("x2", "org_x", "B2B", { status: "delivered" });
  await mk("x3", "org_x", "B2C");
  await mk("y1", "org_y", "B2C", { status: "in_transit" });
  await mk("y2", "org_y", "B2C", { status: "cancelled" });
});

describe("Admin All Shipments uses the portal's status logic", () => {
  it("lists every customer; counts per tab add up across customers", async () => {
    const all = await V.adminOrderRows(F());
    expect(new Set(all.rows.map((r) => r.customer.name))).toEqual(new Set(["Xylo Traders", "Yarn House"]));
    const c = await V.tabCounts(null, F());
    expect(c.in_transit).toBe(2);
    expect(c.delivered).toBe(1);
    expect(c.new).toBe(1);
  });
  it("customer filter, customer-name search, type and status filters", async () => {
    expect((await V.adminOrderRows(F({ customer: "org_y" }))).rows.map((r) => r.orderNumber).sort()).toEqual(["VS-y1", "VS-y2"]);
    expect((await V.adminOrderRows(F({ q: "xylo" }))).total).toBe(3);
    expect((await V.adminOrderRows(F({ type: "B2B" }))).rows.map((r) => r.orderNumber)).toEqual(["VS-x2"]);
    expect((await V.adminOrderRows(F({ status: "cancelled" }))).rows.map((r) => r.orderNumber)).toEqual(["VS-y2"]);
    expect((await V.adminOrderRows(F({ tab: "in_transit" }))).total).toBe(2);
  });
  it("the customer's own list never includes another customer, and the status text is the same in both", async () => {
    const mine = await V.listOrderRows("org_x", F());
    expect(mine.rows.every((r) => r.orderNumber.startsWith("VS-x"))).toBe(true);
    expect((await V.tabCounts("org_x", F())).in_transit).toBe(1);
    const admin = (await V.adminOrderRows(F({ customer: "org_x" }))).rows;
    for (const r of mine.rows) {
      const a = admin.find((x) => x.id === r.id)!;
      expect(orderStatusText(a)).toEqual(orderStatusText(r));
      expect(tabOf({ archived: a.archived, orderStatus: a.orderStatus, shipment: a.shipment })).toBe(tabOf({ archived: r.archived, orderStatus: r.orderStatus, shipment: r.shipment }));
    }
  });
  it("Admin Orders (Shipmozo-style view): full rows for every customer, each with its customer", async () => {
    const all = await V.listOrderRows(null, F());
    expect(all.total).toBe(5);
    expect(new Set(all.rows.map((r) => r.customer.name))).toEqual(new Set(["Xylo Traders", "Yarn House"]));
    for (const r of all.rows) expect(r.customer.id).toBe(r.orderNumber.startsWith("VS-x") ? "org_x" : "org_y");
    // same rows / tab counts as the customer sees, per customer
    const onlyY = await V.listOrderRows(null, F({ customer: "org_y" }));
    expect(onlyY.rows.map((r) => r.orderNumber).sort()).toEqual((await V.listOrderRows("org_y", F())).rows.map((r) => r.orderNumber).sort());
    expect((await V.listOrderRows(null, F({ tab: "in_transit" }))).rows.map((r) => r.customer.name).sort()).toEqual(["Xylo Traders", "Yarn House"]);
    // a customer's own list never carries another customer's rows
    expect((await V.listOrderRows("org_x", F())).rows.every((r) => r.customer.id === "org_x")).toBe(true);
  });
});

describe("Courier partner badge (owner 2026-12-29): staff in Admin view only", () => {
  const ship = async (opts?: { withPartner?: boolean }) => (await V.listOrderRows("org_x", F(), opts)).rows.find((r) => r.id === "x1")!.shipment!;
  it("the customer's own list names neither the partner nor the provider; Admin view and Admin lists do", async () => {
    await db.insert(schema.providerAccounts).values({ id: "pa_sm", category: "shipping", adapter: "shipmozo", label: "Shipmozo", configPublic: { service: "B2C" } } as typeof schema.providerAccounts.$inferInsert);
    await db.update(schema.shipments).set({ provider: "shipmozo", providerAccountId: "pa_sm", lastSyncError: "Shipmozo: timeout" }).where(eq(schema.shipments.id, "s_x1"));
    const own = await ship();
    expect(own.partner).toBeNull();
    expect(JSON.stringify(own)).not.toMatch(/shipmozo/i);
    expect((await ship({ withPartner: true })).partner?.label).toBe("Shipmozo B2C");
    expect((await V.listOrderRows(null, F())).rows.find((r) => r.id === "x1")!.shipment!.partner?.label).toBe("Shipmozo B2C");
  });
  it("partner per shipment stays inside the account that is open", async () => {
    const { partnersForShipments } = await import("@/server/finance/admin-view-costs");
    expect((await partnersForShipments("org_x", ["s_x1", null]))["s_x1"].label).toBe("Shipmozo B2C");
    expect(await partnersForShipments("org_y", ["s_x1"])).toEqual({});
  });
  it("Customer view turns the staff figures off; customers and franchises never have them", async () => {
    const { isAdminView, isStaffSession } = await import("@/server/finance/admin-view-costs");
    const staff = { impersonatorId: "u_staff", impersonatorKind: "staff" };
    expect(isAdminView(staff)).toBe(true);
    expect(isAdminView({ ...staff, customerPreview: true })).toBe(false);
    expect(isStaffSession({ ...staff, customerPreview: true })).toBe(true);
    expect(isAdminView({ impersonatorId: null, impersonatorKind: null })).toBe(false);
    expect(isAdminView({ impersonatorId: "u_fr", impersonatorKind: "franchise" })).toBe(false);
  });
});

describe("Track / COD dialog data", () => {
  it("customers only see their own shipment; Admin sees any", async () => {
    const D = await import("./detail-views");
    expect(await D.shipmentTimeline("s_y1", "org_x", { customerSafe: true })).toBeNull();
    expect((await D.shipmentTimeline("s_y1", "org_y", { customerSafe: true }))?.awb).toBe("AWBy1");
    expect((await D.shipmentTimeline("s_y1", null, { customerSafe: false }))?.awb).toBe("AWBy1");
    expect(await D.codHistory("y1", "org_x")).toBeNull();
    expect((await D.codHistory("y1", null))?.orderNumber).toBe("VS-y1");
  });
});
