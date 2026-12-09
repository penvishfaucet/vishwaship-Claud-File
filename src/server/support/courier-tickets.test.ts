import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Courier Tickets on real Postgres semantics (PGlite + project migrations); e-mail is captured, not sent.
const client = new PGlite();
const db = drizzle(client, { schema });
const stored = new Map<string, Buffer>();
const mails: Array<{ to: string; vars: Record<string, string>; attachments?: Array<{ filename: string }> }> = [];
let failMail = false;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/storage", () => ({
  putPrivate: async (k: string, b: Buffer) => { stored.set(k, b); },
  getPrivate: async (k: string) => stored.get(k)!,
  newKey: (p: string, ext: string) => `${p}/k${stored.size + 1}.${ext}`,
}));
vi.mock("@/server/email/service", () => ({
  sendEmail: async (a: { to: string; vars: Record<string, string>; attachments?: Array<{ filename: string }> }) => {
    if (failMail) return { status: "failed", error: "SMTP down" };
    mails.push(a); return { status: "sent" };
  },
}));
const ct = await import("./courier-tickets");
const { TicketError } = await import("./tickets");

const M4A = Buffer.from("\x00\x00\x00\x20ftypM4A \x00\x00\x00\x00", "latin1");
const file = (buf: Buffer, name: string) => new File([new Uint8Array(buf)], name);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "migrations" });
  await db.insert(schema.orgs).values({ id: "org_a", name: "A", businessName: "Agni auto" });
  await db.insert(schema.orders).values({
    id: "ord_1", orgId: "org_a", orderNumber: "VS-1", mode: "B2C", paymentType: "cod", codAmountPaise: 260000, declaredValuePaise: 260000,
    pickupSnapshot: { city: "North Delhi", state: "Delhi" },
    consignee: { name: "Buyer", mobile: "9876543210", line1: "Village", city: "Nagaur", state: "Rajasthan", pincode: "341305" }, status: "booked",
  });
  await db.insert(schema.shipments).values({
    id: "shp_1", orgId: "org_a", orderId: "ord_1", providerAccountId: "pa_v", provider: "velocity", carrierCode: "ekart", carrierName: "Ekart", serviceName: "Ekart Standard 3Kg",
    awb: "VETC0377792607", bookingStatus: "confirmed", pickupStatus: "scheduled", status: "pickup_pending", quoteId: "q", sellPaise: 9255, costPaise: 6200, chargeableWeightGrams: 970,
  });
});

describe("courier ticket e-mail text", () => {
  it("is short: AWB, courier, issue, pickup and delivery city/state", () => {
    const v = ct.courierTicketVars({ ticketId: "t", number: "CT1001", partner: "Velocity B2C", issue: "pickup_not_updated", awb: "AWB1", courier: "Ekart",
      pickup: { city: "North Delhi", state: "Delhi" }, delivery: { city: "Nagaur", state: "Rajasthan" }, note: "", reminder: false });
    expect(v).toMatchObject({ awb_number: "AWB1", issue: "Picked up but not showing In Transit", pickup_place: "North Delhi, Delhi", delivery_place: "Nagaur, Rajasthan", prefix: "", details: "" });
    const r = ct.courierTicketVars({ ticketId: "t", number: "CT1001", partner: "Velocity", issue: "other", awb: null, lrNumber: "LR9", courier: "X", pickup: null, delivery: {}, note: "Hi", partnerRef: "128637", reminder: true });
    expect(r).toMatchObject({ awb_number: "LR9", pickup_place: "—", prefix: "Reminder: ", details: "Hi\nYour ticket number: 128637" });
  });
});

describe("raise a courier ticket", () => {
  it("refuses until the partner's support e-mail is saved", async () => {
    await expect(ct.createCourierTicket({ shipmentId: "shp_1", issue: "pickup_not_updated", note: "", files: [], userId: "u1" })).rejects.toThrow(/support e-mail first/);
  });
  it("validates partner addresses", async () => {
    expect(await ct.savePartnerMail({ provider: "velocity", to: "not-an-email", cc: "" }, "u1")).toMatchObject({ ok: false });
    expect(await ct.savePartnerMail({ provider: "velocity", to: "Support.Shipping@velocity.in", cc: "me@vishwaship.com" }, "u1")).toMatchObject({ ok: true });
    expect((await ct.partnerMailSettings()).velocity).toEqual({ to: ["support.shipping@velocity.in"], cc: ["me@vishwaship.com"] });
  });
  it("creates the ticket and e-mails the partner (To + CC) with the proof attached", async () => {
    const r = await ct.createCourierTicket({ shipmentId: "shp_1", issue: "pickup_not_updated", note: "Pickup boy scanned it.", files: [file(M4A, "call.m4a")], userId: "u1" });
    expect(r).toMatchObject({ number: "CT1001", partner: "Velocity B2C", ok: true });
    expect(mails.map((m) => m.to)).toEqual(["support.shipping@velocity.in", "me@vishwaship.com"]);
    expect(mails[0].vars).toMatchObject({ awb_number: "VETC0377792607", courier_name: "Ekart", pickup_place: "North Delhi, Delhi", delivery_place: "Nagaur, Rajasthan" });
    expect(mails[0].attachments?.[0].filename).toBe("call.m4a");
    const [t] = await db.select().from(schema.courierTickets).where(eq(schema.courierTickets.id, r.id));
    expect(t).toMatchObject({ status: "open", provider: "velocity", awb: "VETC0377792607", lastError: null });
    expect(t.sends).toHaveLength(1);
  });
  it("rejects unknown issues, notes for Other, and disallowed files", async () => {
    await expect(ct.createCourierTicket({ shipmentId: "shp_1", issue: "nope", note: "", files: [], userId: "u1" })).rejects.toBeInstanceOf(TicketError);
    await expect(ct.createCourierTicket({ shipmentId: "shp_1", issue: "other", note: " ", files: [], userId: "u1" })).rejects.toThrow(/note/);
    await expect(ct.createCourierTicket({ shipmentId: "shp_1", issue: "delivery_delay", note: "", files: [file(Buffer.from("MZ\x90\x00"), "x.exe")], userId: "u1" })).rejects.toThrow(/not allowed/);
  });
  it("keeps the ticket when the e-mail fails, then reminder, partner number, close and reopen", async () => {
    failMail = true;
    const r = await ct.createCourierTicket({ shipmentId: "shp_1", issue: "delivery_delay", note: "", files: [], userId: "u1" });
    failMail = false;
    expect(r.ok).toBe(false);
    let [t] = await db.select().from(schema.courierTickets).where(eq(schema.courierTickets.id, r.id));
    expect(t.lastError).toMatch(/SMTP down/);
    expect(await ct.sendCourierTicket(r.id, "new", "u1")).toMatchObject({ ok: true });
    await ct.updateCourierTicket(r.id, { partnerRef: " 128637 " }, "u1");
    mails.length = 0;
    expect(await ct.sendCourierTicket(r.id, "reminder", "u1")).toMatchObject({ ok: true, message: expect.stringMatching(/^Reminder sent/) });
    expect(mails[0].vars).toMatchObject({ prefix: "Reminder: ", details: "Your ticket number: 128637" });
    await ct.updateCourierTicket(r.id, { status: "closed" }, "u1");
    expect(await ct.sendCourierTicket(r.id, "reminder", "u1")).toMatchObject({ ok: false });
    [t] = await db.select().from(schema.courierTickets).where(eq(schema.courierTickets.id, r.id));
    expect(t.closedAt).not.toBeNull();
    await ct.updateCourierTicket(r.id, { status: "open" }, "u1");
    expect(await ct.openCourierTicketCounts()).toEqual({ velocity: 2 });
    expect((await ct.listCourierTickets({ q: "128637" })).map((x) => x.id)).toEqual([r.id]);
    expect((await ct.listCourierTickets({ q: "agni" })).length).toBe(2);
  });
});
