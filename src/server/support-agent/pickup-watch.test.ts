import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import type { OutMail } from "./mailbox";

// Bookings not picked up after 8 hours: real Postgres semantics, the mail server, the courier and the email service are faked.
const db = drizzle(new PGlite(), { schema });
const emails: string[] = [];
let onRefresh: null | ((id: string) => Promise<unknown>) = null;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/tracking/service", () => ({ refreshFromCarrier: async (id: string) => { await onRefresh?.(id); return { ok: true }; } }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
vi.mock("@/server/email/service", () => ({ sendEmail: async (a: { event: string }) => { emails.push(a.event); return { status: "sent" }; } }));
const A = await import("./agent");
const MB = await import("./mailbox");
const W = await import("./pickup-watch");
const P = await import("./pickup-timing");
const { shipmentFacts } = await import("./context");
const { sendTicketNotice } = await import("@/server/support/notify");
const sent: OutMail[] = [];
MB.__setMailFactory({ transport: () => ({ verify: async () => undefined, send: async (m) => { sent.push(m); } }), inbox: () => ({ open: async () => ({ uidValidity: "1", uidNext: 1 }), fetchSince: async () => [], close: async () => undefined }) });

const S = schema.shipments, E = schema.partnerEscalations, T = schema.tickets, TM = schema.ticketMessages, SM = schema.supportAgentMessages;
const ist = (s: string) => new Date(`${s}:00+05:30`);
let n = 0;
async function book(bookedAt: string, o: Partial<typeof S.$inferInsert> = {}) {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: "org", orderNumber: `VS-${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 1000, consignee: { name: "Ravi", city: "Jaipur", pincode: "302001" }, pickupSnapshot: { city: "Haridwar", pincode: "249403" }, status: "booked" });
  await db.insert(S).values({ id: `s${i}`, orgId: "org", orderId: `o${i}`, providerAccountId: "p", provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${7000 + i}`, bookingStatus: "confirmed", status: "pickup_pending", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500, createdAt: ist(bookedAt), ...o });
  return `s${i}`;
}
const escOf = async (id: string) => (await db.select().from(E).where(eq(E.shipmentId, id)))[0];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "Shree", businessName: "Shree Traders" });
  await db.insert(schema.users).values({ id: "u1", orgId: "org", kind: "customer", name: "Ramesh", email: "ramesh@shree.in" });
  await MB.saveMailbox(null, { label: "G", email: "owner@gmail.com", displayName: "V", kind: "gmail", password: "abcd efgh ijkl mnop" }, "own");
  await A.saveContact({ provider: "shipmozo", to: "help@shipmozo.com", cc: "" }, "own");
  await A.saveAgentSettings({ enabled: true, partnerMails: "each", mode: "auto" }, "own");
});
beforeEach(async () => { sent.length = 0; emails.length = 0; onRefresh = null; await db.update(S).set({ status: "delivered" }); await W.closeCollected(); });

describe("when the 8 hours are over (Dec 2026: 21 = Monday, 26 = Saturday)", () => {
  it.each([
    ["2026-12-21T10:00", null, "2026-12-21T18:00"], // pickup the same day
    ["2026-12-21T07:00", null, "2026-12-21T17:00"], // before opening: from 9 AM
    ["2026-12-21T20:00", null, "2026-12-22T17:00"], // evening: the courier comes the next day
    ["2026-12-26T18:00", null, "2026-12-28T17:00"], // Saturday evening: Monday
    ["2026-12-21T10:00", "2026-12-24", "2026-12-24T17:00"], // the customer chose a later day
    ["2026-12-22T19:24", "2026-12-22", "2026-12-23T17:00"], // booked in the evening, the courier wrote the same day: still the next day
  ])("booked %s, pickup date %s → %s", (booked, day, want) =>
    expect(P.pickupComplaintAt({ createdAt: ist(booked), pickupDate: day ? ist(`${day}T00:00`) : null })).toEqual(ist(want)));
});

describe("the customer asks for a quick pickup before it is due", () => {
  const mail = { subject: "Priority Pickup Required", body: "Dear Team,\n\nPlease pick up." };
  afterEach(() => { vi.useRealTimers(); });
  it("booked 7:24 PM: the AI gets the next day to tell, the courier gets no mail; the missed day is raised by itself", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: ist("2026-12-22T20:09") });
    const id = await book("2026-12-22T19:24", { pickupDate: ist("2026-12-22T00:00") });
    const f = (await shipmentFacts(id))!;
    expect(P.pickupNote(f)).toMatch(/booked on 22 Dec.*Wednesday.*23 Dec.*\(tomorrow\)/);
    const raise = (issueType: "pickup_delayed" | "other", answering?: boolean) => A.raiseWithPartner({ f, ticketId: "tk_early", issueType, mail, answering });
    expect(await raise("pickup_delayed")).toBeNull();
    expect(await escOf(id)).toBeUndefined();
    expect((await W.sweepPickupWatch(ist("2026-12-23T16:50"))).sent).toBe(0);
    expect((await W.sweepPickupWatch(ist("2026-12-23T17:00"))).sent).toBe(1);
    expect(sent[0].subject).toContain("URGENT: Pickup not done");
  });
  it("after the pickup day, for another problem, or when the partner itself asked, the courier is written to", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: ist("2026-12-22T20:09") });
    const a = await book("2026-12-22T19:24"), fa = (await shipmentFacts(a))!;
    const first = await A.raiseWithPartner({ f: fa, ticketId: "tk_a", issueType: "other", mail });
    expect(first).toBeTruthy();
    await db.update(E).set({ status: "awaiting_reply" }).where(eq(E.shipmentId, a));
    await db.update(SM).set({ status: "sent" }).where(eq(SM.id, first!));
    expect(await A.raiseWithPartner({ f: fa, ticketId: "tk_a", issueType: "pickup_delayed", mail })).toBeNull();
    await db.update(E).set({ status: "replied" }).where(eq(E.shipmentId, a));
    expect(await A.raiseWithPartner({ f: fa, ticketId: "tk_a", issueType: "pickup_delayed", mail })).toBeTruthy();
    vi.setSystemTime(ist("2026-12-23T18:00"));
    const b = await book("2026-12-22T19:24"), fb = (await shipmentFacts(b))!;
    expect(P.pickupNote(fb)).toBeNull();
    expect(await A.raiseWithPartner({ f: fb, ticketId: "tk_b", issueType: "pickup_delayed", mail })).toBeTruthy();
  });
});

describe("the sweep", () => {
  it("complains once, after 8 hours, and opens the customer's ticket without an email", async () => {
    const id = await book("2026-12-21T09:30");
    expect((await W.sweepPickupWatch(ist("2026-12-21T17:20"))).sent).toBe(0);
    expect((await W.sweepPickupWatch(ist("2026-12-21T17:30"))).sent).toBe(1);
    expect(sent[0]).toMatchObject({ to: ["help@shipmozo.com"] });
    expect(sent[0].subject).toContain("URGENT: Pickup not done");
    expect(sent[0].text).toMatch(/booked 8 hours ago[\s\S]*Haridwar 249403/);
    const e = await escOf(id);
    expect(e).toMatchObject({ status: "awaiting_reply", issueType: "pickup_delayed" });
    expect(e.nextFollowUpAt).toEqual(ist("2026-12-22T10:00"));
    const [t] = await db.select().from(T).where(eq(T.id, e.ticketId!));
    expect(t).toMatchObject({ category: "pickup", status: "open" });
    const [note] = await db.select().from(TM).where(eq(TM.ticketId, t.id));
    expect(note.body).not.toMatch(/shipmozo/i);
    expect(await sendTicketNotice({ kind: "reply", ticketId: t.id, messageId: note.id })).toEqual(["skip"]);
    expect((await W.sweepPickupWatch(ist("2026-12-21T17:40"))).sent).toBe(0); // once

    // the reminder pushes for the pickup; after the pickup scan nothing more goes out and the ticket is solved
    sent.length = 0;
    await A.sweepFollowUps(ist("2026-12-22T10:05"));
    expect(sent[0].text).toContain("still not been picked up");
    sent.length = 0;
    await db.update(S).set({ status: "in_transit" }).where(eq(S.id, id));
    expect((await W.sweepPickupWatch(ist("2026-12-22T21:00"))).closed).toBe(1); // also outside mail hours
    await A.sweepFollowUps(ist("2026-12-25T10:00"));
    expect(sent).toHaveLength(0);
    expect((await escOf(id)).status).toBe("resolved");
    expect((await db.select().from(T).where(eq(T.id, t.id)))[0].status).toBe("resolved");
    const last = (await db.select().from(TM).where(eq(TM.ticketId, t.id))).find((m) => m.clientId?.startsWith("picked_"))!;
    expect(await sendTicketNotice({ kind: "status", ticketId: t.id, status: "resolved", messageId: last.id, at: 1 })).toEqual(["skip"]);
    expect(emails).toHaveLength(0);
  });
  it("sends nothing at night, for a parcel just collected, an old booking, India Post or a complaint already running", async () => {
    const night = await book("2026-12-21T12:30");
    expect((await W.sweepPickupWatch(ist("2026-12-21T21:00"))).sent).toBe(0);
    onRefresh = (id) => db.update(S).set({ status: "picked_up" }).where(eq(S.id, id)); // the fresh tracking shows the pickup
    expect((await W.sweepPickupWatch(ist("2026-12-22T09:05"))).sent).toBe(0);
    expect(await escOf(night)).toBeUndefined();
    onRefresh = null;
    await book("2026-12-10T10:00");
    await book("2026-12-21T10:00", { provider: "indiapost" });
    const running = await book("2026-12-21T10:00");
    await A.createComplaint({ shipmentId: running, issueType: "other", by: "staff1", useAi: false });
    expect(await W.sweepPickupWatch(ist("2026-12-21T18:30"))).toMatchObject({ sent: 0, waiting: 0 });
  });
  it("a partner without an email address: the complaint waits for staff, with one alert for all", async () => {
    await db.delete(schema.staffAlerts);
    const a = await book("2026-12-21T10:00", { provider: "ekart" });
    await book("2026-12-21T10:00", { provider: "ekart" });
    expect(await W.sweepPickupWatch(ist("2026-12-21T18:30"))).toMatchObject({ sent: 0, waiting: 2 });
    const alerts = await db.select().from(schema.staffAlerts);
    expect(alerts.map((x) => x.title)).toEqual(["2 parcels not picked up (Ekart): raise in their panel, see To approve"]);
    await db.update(S).set({ status: "in_transit" }).where(eq(S.id, a));
    await W.closeCollected();
    expect((await db.select().from(SM).where(eq(SM.escalationId, (await escOf(a)).id)))[0].status).toBe("discarded");
  });
  it("keeps the ticket open when the customer has written on it, and can be switched off", async () => {
    const id = await book("2026-12-21T10:00");
    await W.sweepPickupWatch(ist("2026-12-21T18:30"));
    const e = await escOf(id);
    await db.insert(TM).values({ id: "cm1", ticketId: e.ticketId!, authorUserId: "u1", authorKind: "customer", body: "Please also change the address" });
    await db.update(S).set({ status: "in_transit" }).where(eq(S.id, id));
    await W.closeCollected();
    expect((await db.select().from(T).where(eq(T.id, e.ticketId!)))[0].status).toBe("open");
    await A.saveAgentSettings({ pickupWatch: false }, "own");
    await book("2026-12-21T10:00");
    expect((await W.sweepPickupWatch(ist("2026-12-21T18:30"))).sent).toBe(0);
  });
});

describe("a cancellation the courier partner did not do by API (owner 2026-12-24)", () => {
  it("the partner is mailed once to cancel and refund; no pickup complaint; the ticket is solved when it is cancelled", async () => {
    const { mailCancel } = await import("./cancel-mail");
    const id = await book("2026-12-21T09:30");
    await db.update(schema.orders).set({ meta: { cancelRequest: { at: "x", error: "y" } } }).where(eq(schema.orders.id, id.replace("s", "o")));
    expect((await W.sweepPickupWatch(ist("2026-12-21T17:30"))).sent).toBe(0); // nobody should come for it
    expect(await mailCancel(id)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ["help@shipmozo.com"] });
    expect(sent[0].subject).toContain("Cancel shipment and refund");
    expect(sent[0].text).toMatch(/not collected[\s\S]*Refund the full shipping charge/);
    const e = await escOf(id);
    await db.update(S).set({ status: "cancelled", bookingStatus: "cancelled" }).where(eq(S.id, id));
    await W.closeCollected();
    const [t] = await db.select().from(T).where(eq(T.id, e.ticketId!));
    expect(t.status).toBe("resolved");
    const notes = await db.select().from(TM).where(eq(TM.ticketId, t.id));
    expect(notes.map((x) => x.body).join()).toMatch(/refunded to your wallet/);
    expect(notes.map((x) => x.body).join()).not.toMatch(/shipmozo/i);
  });
});
