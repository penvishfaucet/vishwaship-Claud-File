import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { DAILY_WORK_SCHEMA, recommendOffer, routeTicket } from "@/lib/client-daily";
import { ORG_SETTING_SCHEMAS } from "@/lib/org-settings";

/**
 * Phase 3 (easy daily work for clients): real SQL on an in-memory database with every migration applied.
 * Synthetic data only. Nothing is booked, charged or sent.
 */
vi.setConfig({ testTimeout: 30_000 });
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const D = await import("./daily");
const T = await import("@/server/support/tickets");
const { presentOffer } = await import("@/server/quotes/present");
const { saveOrgSetting } = await import("@/server/couriers");

const A = "org_p3_a", B = "org_p3_b";
let n = 0;
async function order(orgId: string, ship: null | { status: string; carrier?: string; deliveredAt?: Date; pickup?: string }) {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `p3o${i}`, orgId, orderNumber: `VS-P3-${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 50000,
    consignee: { name: "Synthetic Buyer", mobile: "9000000001", line1: "1 Test Road", city: "Ahmedabad", state: "GJ", pincode: "380001" }, status: ship ? "booked" : "ready" });
  if (!ship) return { orderId: `p3o${i}`, shipmentId: null as string | null, awb: null as string | null };
  await db.insert(schema.shipments).values({ id: `p3s${i}`, orgId, orderId: `p3o${i}`, providerAccountId: "pa_p3", provider: "demo", carrierCode: ship.carrier ?? "demo", carrierName: ship.carrier ?? "Demo", serviceName: "Surface",
    awb: `P3AWB${i}`, bookingStatus: "confirmed", pickupStatus: ship.pickup ?? "picked_up", status: ship.status, quoteId: "q", sellPaise: 10000, costPaise: 8000, chargeableWeightGrams: 500, deliveredAt: ship.deliveredAt ?? null });
  return { orderId: `p3o${i}`, shipmentId: `p3s${i}`, awb: `P3AWB${i}` };
}
const alerts = (orgId: string) => db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, orgId));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values({ id: "u_p3_sales", kind: "staff", name: "Test Salesperson", email: "sales.p3@example.test" });
  await db.insert(schema.orgs).values([{ id: A, name: "P3 A", businessName: "Synthetic Store A", salesUserId: "u_p3_sales", salesFrom: new Date() }, { id: B, name: "P3 B", businessName: "Synthetic Store B" }]);
  await db.insert(schema.users).values([{ id: "u_p3_a", kind: "customer", orgId: A, name: "Client A", email: "a.p3@example.test" }, { id: "u_p3_staff", kind: "staff", name: "Test Support", email: "support.p3@example.test" }]);
  await db.insert(schema.providerAccounts).values({ id: "pa_p3", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" });
  await db.insert(schema.wallets).values([{ id: "w_p3_a", orgId: A, postedPaise: 30000, reservedPaise: 5000 }, { id: "w_p3_b", orgId: B, postedPaise: 0, reservedPaise: 0 }]);
}, 120_000);

describe("courier recommendation", () => {
  const offers = [
    { quoteId: "q1", carrierCode: "alpha", total: 90, etaDays: 5 },
    { quoteId: "q2", carrierCode: "beta", total: 120, etaDays: 2 },
    { quoteId: "q3", carrierCode: "gamma", total: 100, etaDays: 2 },
  ];
  it("cheapest is the default and never changes a price", () => {
    expect(recommendOffer(offers, "cheapest")!.offer.quoteId).toBe("q1");
    expect(DAILY_WORK_SCHEMA.parse({}).recommend).toBe("cheapest");
    expect(recommendOffer([], "cheapest")).toBeNull();
    expect(offers.map((o) => o.total)).toEqual([90, 120, 100]); // input untouched
  });
  it("fastest picks the shortest time, price breaks a tie, and falls back when times are unknown", () => {
    expect(recommendOffer(offers, "fastest")!.offer.quoteId).toBe("q3");
    const r = recommendOffer(offers.map((o) => ({ ...o, etaDays: null })), "fastest")!;
    expect(r.offer.quoteId).toBe("q1"); expect(r.reason).toMatch(/not known/);
  });
  it("best delivery rate uses only couriers with enough of the client's own parcels", () => {
    const rates = [{ carrierCode: "alpha", delivered: 14, total: 20 }, { carrierCode: "beta", delivered: 19, total: 20 }, { carrierCode: "gamma", delivered: 5, total: 5 }];
    expect(recommendOffer(offers, "best_delivery", rates)!.offer.quoteId).toBe("q2"); // gamma is 100% but only 5 parcels
    const none = recommendOffer(offers, "best_delivery", [])!;
    expect(none.offer.quoteId).toBe("q1"); expect(none.reason).toMatch(/Not enough/);
  });
  it("delivery rates come from the client's own finished parcels only", async () => {
    for (let i = 0; i < 3; i++) await order(A, { status: "delivered", carrier: "alpha", deliveredAt: new Date(Date.now() - 3 * 86400_000) });
    await order(A, { status: "rto_delivered", carrier: "alpha" });
    await order(B, { status: "rto_delivered", carrier: "alpha" }); // another client: must not count
    const r = (await D.carrierDeliveryRates(A)).find((x) => x.carrierCode === "alpha")!;
    expect(r).toEqual({ carrierCode: "alpha", delivered: 3, total: 4 });
  });
});

describe("today's numbers", () => {
  it("counts the client's own work and nobody else's", async () => {
    await order(A, null); await order(A, null); // two new orders, no courier yet
    await order(A, { status: "booked", pickup: "not_scheduled" }); // courier assigned, pickup not scheduled
    await order(A, { status: "in_transit" }); await order(A, { status: "out_for_delivery" });
    await order(A, { status: "delivered", deliveredAt: new Date() });
    const ndr1 = await order(A, { status: "ndr" }), ndr2 = await order(A, { status: "ndr" });
    await db.insert(schema.ndrCases).values([
      { id: "p3n1", orgId: A, shipmentId: ndr1.shipmentId!, kind: "ndr", status: "open", deadlineAt: new Date(Date.now() + 5 * 3600_000) },
      { id: "p3n2", orgId: A, shipmentId: ndr2.shipmentId!, kind: "ndr", status: "action_requested", deadlineAt: new Date(Date.now() + 5 * 3600_000) }, // already acted on
    ]);
    await order(B, null); await order(B, { status: "in_transit" });
    const t = await D.clientToday(A);
    expect(t.toShip).toBe(3); expect(t.inTransit).toBe(2); expect(t.deliveredToday).toBe(1);
    expect(t.ndr.open).toBe(1); expect(t.ndr.overdue).toBe(0); expect(t.ndr.nextDeadline).toBeInstanceOf(Date);
    expect(t.wallet).toEqual({ availablePaise: 25000, thresholdPaise: 0, low: false }); // no alert level set: never "low"
    expect(t.cod.duePaise).toBeGreaterThanOrEqual(0);
    const b = await D.clientToday(B);
    expect(b.toShip).toBe(1); expect(b.inTransit).toBe(1); expect(b.ndr.open).toBe(0);
  });
});

describe("low-wallet alert and reminders", () => {
  it("the setting is validated, and the wallet is 'low' only below the client's own level", async () => {
    expect(ORG_SETTING_SCHEMAS.daily_work.safeParse({ recommend: "random" }).success).toBe(false);
    expect(ORG_SETTING_SCHEMAS.daily_work.safeParse({ lowWalletPaise: -5 }).success).toBe(false);
    await saveOrgSetting(A, "daily_work", { recommend: "fastest", lowWalletPaise: 50000, reminders: true });
    expect((await D.dailyWorkSettings(A)).recommend).toBe("fastest");
    expect((await D.clientToday(A)).wallet.low).toBe(true);
    expect((await D.dailyWorkSettings(B))).toEqual({ recommend: "cheapest", lowWalletPaise: 0, reminders: true });
  });
  it("reminds once a day about a low wallet and once per failed delivery, and never touches money", async () => {
    const before = await db.select().from(schema.wallets);
    const ledger = (await db.select().from(schema.ledgerEntries)).length, recharges = (await db.select().from(schema.recharges)).length;
    const now = new Date();
    expect(await D.runClientReminders(now)).toEqual({ lowWallet: 1, ndr: 1 });
    expect(await D.runClientReminders(now)).toEqual({ lowWallet: 0, ndr: 0 }); // same day: nothing twice
    const a = await alerts(A);
    expect(a.filter((x) => x.kind === "billing" && /below your alert level/.test(x.title)).length).toBe(1);
    expect(a.filter((x) => x.kind === "ndr").length).toBe(1); // only the open case, not the one already acted on
    expect((await alerts(B)).length).toBe(0); // no level set
    expect((await D.runClientReminders(new Date(+now + 86400_000))).lowWallet).toBe(1); // next day, still low: one more
    expect(await db.select().from(schema.wallets)).toEqual(before);
    expect((await db.select().from(schema.ledgerEntries)).length).toBe(ledger);
    expect((await db.select().from(schema.recharges)).length).toBe(recharges);
  });
  it("sends nothing when the client switched reminders off", async () => {
    await saveOrgSetting(A, "daily_work", { recommend: "cheapest", lowWalletPaise: 50000, reminders: false });
    const nd = await order(A, { status: "ndr" });
    await db.insert(schema.ndrCases).values({ id: "p3n3", orgId: A, shipmentId: nd.shipmentId!, kind: "ndr", status: "open", deadlineAt: new Date(Date.now() + 2 * 3600_000) });
    const count = (await alerts(A)).length;
    expect(await D.runClientReminders(new Date(Date.now() + 3 * 86400_000 - 70 * 3600_000))).toEqual({ lowWallet: 0, ndr: 0 });
    expect((await alerts(A)).length).toBe(count);
  });
});

describe("first-run checklist and Sales handoff", () => {
  it("shows the four steps from real account data and the Sales contact", async () => {
    const a = await D.clientChecklist(A);
    expect(a.steps.map((s) => [s.key, s.done])).toEqual([["kyc", false], ["pickup", false], ["wallet", true], ["first_shipment", true]]);
    expect(a.complete).toBe(false); expect(a.handoff?.salesName).toBe("Test Salesperson");
    const b = await D.clientChecklist(B);
    expect(b.doneCount).toBe(1); expect(b.handoff).toBeNull(); // B has one shipment, nothing else
  });
  it("a handoff note is saved by staff, audited, and shown to that client only", async () => {
    await expect(D.recordHandoff({ orgId: A, staffUserId: "u_p3_staff", note: "  " })).rejects.toThrow(/handoff note/);
    await D.recordHandoff({ orgId: A, staffUserId: "u_p3_staff", note: "Ships 30 parcels a day, mostly COD." });
    expect((await D.clientChecklist(A)).handoff).toMatchObject({ salesName: "Test Salesperson", note: "Ships 30 parcels a day, mostly COD." });
    expect((await D.clientChecklist(B)).handoff).toBeNull();
    expect((await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "client.handoff"), eq(schema.auditLog.orgId, A)))).length).toBe(1);
  });
  it("can be hidden, and marks itself complete when every step is done", async () => {
    await D.dismissChecklist(A);
    expect((await D.clientChecklist(A)).dismissed).toBe(true);
    await db.update(schema.orgs).set({ profileCompletedAt: new Date(), kycStatus: "approved" }).where(eq(schema.orgs.id, A));
    await db.insert(schema.warehouses).values({ id: "wh_p3", orgId: A, label: "Main", contactName: "Client A", mobile: "9000000002", line1: "2 Test Road", city: "Ahmedabad", state: "GJ", pincode: "380001" } as typeof schema.warehouses.$inferInsert);
    const c = await D.clientChecklist(A);
    expect(c.complete).toBe(true);
    expect((await db.select().from(schema.clientChecklists).where(eq(schema.clientChecklists.orgId, A)))[0].completedAt).toBeInstanceOf(Date);
  });
});

describe("support: routing and reply-by time", () => {
  it("routes each kind of ticket to its team with a reply-by time", () => {
    const at = new Date("2026-12-09T10:00:00+05:30");
    expect(routeTicket("recharge", at)).toMatchObject({ team: "finance", priority: "urgent", slaHours: 2 });
    expect(+routeTicket("recharge", at).slaDueAt - +at).toBe(2 * 3600_000);
    expect(routeTicket("lost_damage", at)).toMatchObject({ team: "operations", priority: "urgent" });
    expect(routeTicket("account", at).team).toBe("accounts");
    expect(routeTicket("something_old", at)).toMatchObject({ team: "operations", priority: "normal", slaHours: 24 }); // legacy categories still get a team
  });
  it("a ticket raised from a shipment keeps working as before and gains team, priority and reply-by", async () => {
    const o = await order(A, { status: "in_transit" });
    const r = await T.createTicket({ orgId: A, userId: "u_p3_a", category: "pickup", ref: o.awb!, comment: "Pickup did not happen today.", idemKey: "p3-idem-1" });
    expect(r.replay).toBe(false);
    expect(await T.createTicket({ orgId: A, userId: "u_p3_a", category: "pickup", ref: o.awb!, comment: "Pickup did not happen today.", idemKey: "p3-idem-1" })).toEqual({ id: r.id, replay: true }); // same contract as before
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, r.id));
    expect(t).toMatchObject({ category: "pickup", status: "open", awb: o.awb, shipmentId: o.shipmentId, team: "operations", priority: "high" });
    expect(+t.slaDueAt! - +t.createdAt).toBeGreaterThan(3.9 * 3600_000); expect(t.firstResponseAt).toBeNull();
    await T.addMessage({ ticketId: r.id, userId: "u_p3_a", authorKind: "customer", body: "Any update?", clientId: "p3-m1" });
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, r.id)))[0].firstResponseAt).toBeNull(); // the client's own message is not our reply
    await T.addMessage({ ticketId: r.id, userId: "system:support-agent", authorKind: "staff", body: "Thank you, we have received your ticket.", clientId: "p3-ack" });
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, r.id)))[0].firstResponseAt).toBeNull(); // an automatic note is not a reply
    await T.addMessage({ ticketId: r.id, userId: "u_p3_staff", authorKind: "staff", body: "Pickup is arranged for tomorrow morning.", clientId: "p3-m2" });
    const first = (await db.select().from(schema.tickets).where(eq(schema.tickets.id, r.id)))[0].firstResponseAt!;
    expect(first).toBeInstanceOf(Date);
    await T.addMessage({ ticketId: r.id, userId: "u_p3_staff", authorKind: "staff", body: "Done.", clientId: "p3-m3", status: "resolved" });
    expect(+(await db.select().from(schema.tickets).where(eq(schema.tickets.id, r.id)))[0].firstResponseAt!).toBe(+first); // recorded once
  });
});

describe("backward compatibility", () => {
  it("the customer-facing offer keeps every field it had; Phase 3 adds nothing to it (\u201cfeatured\u201d added 2026-12-11)", () => {
    const o = presentOffer({ quoteId: "q", carrierCode: "demo", carrierName: "Demo", serviceName: "Surface", mode: "B2C", etaDays: 3, chargeableWeightGrams: 500, lines: [{ code: "freight", label: "Freight", sellPreTax: 100 }],
      sellingSubtotal: 100, gst: 18, total: 118, expiresAt: "2026-12-10T00:00:00.000Z", isDemo: true, paymentMode: "prepaid", payer: { sender: 118, receiver: 0 } } as unknown as Parameters<typeof presentOffer>[0]);
    expect(Object.keys(o).sort()).toEqual(["carrierCode", "carrierName", "chargeableWeightGrams", "etaDays", "expiresAt", "featured", "gst", "isDemo", "isPilot", "lines", "mode", "partnerCode", "payer", "paymentMode", "pending", "plan", "push", "quoteId", "recommended", "scores", "sellingSubtotal", "serviceName", "total", "warning"].sort());
  });
  it("existing account settings are still accepted exactly as before", () => {
    expect(ORG_SETTING_SCHEMAS.courier_prefs.safeParse({ disabled: [], priority: [] }).success).toBe(true);
    expect(Object.keys(ORG_SETTING_SCHEMAS)).toEqual(expect.arrayContaining(["courier_prefs", "label_settings", "invoice_settings", "edd_widget", "cod_message", "oms", "daily_work"]));
  });
});
