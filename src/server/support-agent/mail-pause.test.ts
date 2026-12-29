import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import type { OutMail } from "./mailbox";

// Owner 2026-12-29: automatic mails to courier partners are paused. Every issue must be kept, nobody may be told it was sent.
const db = drizzle(new PGlite(), { schema });
const emails: Array<{ event: string; toKind: string }> = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/tracking/service", () => ({ refreshFromCarrier: async () => ({ ok: true }) }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
vi.mock("@/server/email/service", () => ({ sendEmail: async (a: { event: string; toKind: string }) => { emails.push(a); return { status: "sent" }; } }));
const A = await import("./agent");
const MB = await import("./mailbox");
const W = await import("./pickup-watch");
const { mailCancel } = await import("./cancel-mail");
const { shipmentFacts } = await import("./context");
const { askPartners } = await import("@/server/finance/partner-refunds");
const sent: OutMail[] = [];
MB.__setMailFactory({ transport: () => ({ verify: async () => undefined, send: async (m) => { sent.push(m); } }), inbox: () => null });

const S = schema.shipments, E = schema.partnerEscalations, M = schema.supportAgentMessages, T = schema.tickets;
const ist = (s: string) => new Date(`${s}:00+05:30`);
let n = 0;
async function book(o: Partial<typeof S.$inferInsert> = {}) {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: "org", orderNumber: `VS-${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 1000, consignee: { name: "Ravi", city: "Jaipur", pincode: "302001" }, pickupSnapshot: { city: "Haridwar", pincode: "249403" }, status: "booked" });
  await db.insert(S).values({ id: `s${i}`, orgId: "org", orderId: `o${i}`, providerAccountId: "p", provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${7000 + i}`, bookingStatus: "confirmed", status: "in_transit", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500, createdAt: ist("2026-12-21T10:00"), ...o });
  return `s${i}`;
}
const msgs = (shipmentId: string) => db.select({ m: M, e: E }).from(M).innerJoin(E, eq(E.id, M.escalationId)).where(eq(E.shipmentId, shipmentId));
const mail = (x: string) => ({ subject: `${x} subject`, body: `Dear Team,\n\n${x}` });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "Shree", businessName: "Shree Traders" });
  await MB.saveMailbox(null, { label: "G", email: "owner@gmail.com", displayName: "V", kind: "gmail", password: "abcd efgh ijkl mnop" }, "own");
  await A.saveContact({ provider: "shipmozo", to: "help@shipmozo.com", cc: "" }, "own");
  await A.saveAgentSettings({ enabled: true, mode: "auto" }, "own");
});
beforeEach(async () => { sent.length = 0; emails.length = 0; await db.delete(schema.staffAlerts); });

describe("paused (the default)", () => {
  it("a missed pickup is recorded once and not mailed; the customer gets no ticket saying it was", async () => {
    expect((await A.getAgentSettings()).partnerMails).toBe("hold");
    const id = await book({ status: "pickup_pending" });
    expect(await W.sweepPickupWatch(ist("2026-12-21T18:30"))).toMatchObject({ held: 1, sent: 0, failed: 0 });
    expect(await W.sweepPickupWatch(ist("2026-12-21T18:40"))).toMatchObject({ held: 0 });
    const [x] = await msgs(id);
    expect(x).toMatchObject({ m: { status: "held", issueType: "pickup_delayed", toEmails: ["help@shipmozo.com"] }, e: { status: "draft", lastSentAt: null } });
    expect(sent).toHaveLength(0);
    expect(await db.select().from(T)).toHaveLength(0);
    expect(await A.pendingDrafts()).toHaveLength(0); // not a job for a person
    expect(await A.heldCounts()).toEqual([{ provider: "shipmozo", n: 1 }]);
    // collected meanwhile: closed, nothing left to mail
    await db.update(S).set({ status: "in_transit" }).where(eq(S.id, id));
    await W.closeCollected();
    expect((await msgs(id))[0]).toMatchObject({ m: { status: "discarded" }, e: { status: "resolved" } });
  });

  it("two issues of one parcel wait on one complaint; asking again replaces the older request", async () => {
    const id = await book(), f = (await shipmentFacts(id))!;
    expect(await A.mailPartner({ f, issueType: "reattempt", mail: mail("one") })).toMatchObject({ sent: false, held: true, note: expect.stringContaining("paused") });
    await A.mailPartner({ f, issueType: "weight_dispute", mail: mail("weight") });
    await A.mailPartner({ f, issueType: "weight_dispute", mail: mail("weight again") });
    const all = await msgs(id);
    expect(new Set(all.map((x) => x.e.id)).size).toBe(1);
    expect(all.filter((x) => x.m.status === "held").map((x) => x.m.body.split("\n")[2]).sort()).toEqual(["one", "weight again"]);
    expect(sent).toHaveLength(0);
  });

  it("a ticket's news on another issue does not push out the mail that waits", async () => {
    const id = await book(), f = (await shipmentFacts(id))!;
    await db.insert(T).values({ id: "t1", orgId: "org", number: "VT1", category: "shipment", subject: "x", status: "open", shipmentId: id });
    const say = async (issueType: "weight_dispute" | "delivery_delayed", x: string) => A.autoSend((await A.raiseWithPartner({ f, ticketId: "t1", issueType, mail: mail(x) }))!, await A.getAgentSettings());
    expect(await say("weight_dispute", "w")).toBe(""); // nothing for staff to approve
    await say("delivery_delayed", "d1"); await say("delivery_delayed", "d2");
    const held = (await msgs(id)).filter((x) => x.m.status === "held");
    expect(held.map((x) => x.m.issueType).sort()).toEqual(["delivery_delayed", "weight_dispute"]);
    expect(held.find((x) => x.m.issueType === "delivery_delayed")!.m.body).toContain("d2");
  });

  it("no reminders, and a mail that failed before is kept instead of sent again; panel complaints still ring for staff", async () => {
    const id = await book(), late = new Date(Date.now() - 3600_000);
    await db.insert(E).values({ id: "old", ref: "VSE-OLDOLD", shipmentId: id, awb: "AWBOLD", provider: "shipmozo", issueType: "delivery_delayed", status: "awaiting_reply", subject: "s", lastSentAt: late, nextFollowUpAt: late, createdBy: "x" });
    await db.insert(M).values([{ id: "m1", kind: "partner_email", escalationId: "old", toEmails: ["help@shipmozo.com"], body: "b", status: "sent" }, { id: "m2", kind: "partner_update", escalationId: "old", toEmails: ["help@shipmozo.com"], body: "b", status: "failed", error: "limit" }]);
    await db.insert(E).values({ id: "panel", ref: "VSE-PANELS", shipmentId: id, awb: "AWBPANEL", provider: "ekart", issueType: "delivery_delayed", status: "awaiting_reply", subject: "s", lastSentAt: late, nextFollowUpAt: late, createdBy: "x" });
    await db.insert(M).values({ id: "m3", kind: "partner_email", escalationId: "panel", toEmails: [], body: "b", status: "sent" });
    await A.sweepFollowUps(); await A.retryFailedMails();
    expect(sent).toHaveLength(0);
    expect((await db.select().from(E).where(eq(E.id, "old")))[0]).toMatchObject({ followUps: 0, nextFollowUpAt: late });
    expect((await db.select().from(M).where(eq(M.id, "m2")))[0].status).toBe("held");
    expect((await db.select().from(schema.staffAlerts)).map((a) => a.title)).toEqual([expect.stringContaining("AWBPANEL")]);
  });

  it("a cancellation waits too, and the caller knows that nobody was told (the owner gets the alert)", async () => {
    const id = await book({ status: "pickup_pending" });
    expect(await mailCancel(id)).toBe(false);
    expect((await msgs(id))[0]).toMatchObject({ m: { status: "held", issueType: "cancel_request" }, e: { createdBy: "system:cancel" } });
    expect(await db.select().from(T).where(eq(T.shipmentId, id))).toHaveLength(0);
  });

  it("refund mails wait without being counted as asked", async () => {
    await askPartners([{ shipmentId: "s1", orderId: "o1", orgId: "org", provider: "shipmozo", awb: "AWB7001", orderNumber: "VS-1", paise: 5000 }]);
    expect(sent).toHaveLength(0);
    expect(await db.select().from(schema.staffAlerts)).toHaveLength(0);
  });

  it("a person who presses Send still sends", async () => {
    const id = await book();
    const c = await A.createComplaint({ shipmentId: id, issueType: "delivery_delayed", by: "own", useAi: false });
    expect(c.ok && (await A.sendDraft(c.messageId, {}, "own"))).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
  });

  it("back to one mail per issue: what waited goes to approval, not out in a burst", async () => {
    await A.saveAgentSettings({ partnerMails: "each" }, "own");
    expect(await db.select().from(M).where(eq(M.status, "held"))).toHaveLength(0);
    expect((await A.pendingDrafts()).length).toBeGreaterThan(3);
    expect(sent).toHaveLength(0);
    await A.saveAgentSettings({ partnerMails: "hold" }, "own");
  });
});

describe("one mail a day", () => {
  it("a cancellation waits for the daily mail, unless urgent mails are switched on", async () => {
    await A.saveAgentSettings({ partnerMails: "digest" }, "own");
    expect(await mailCancel(await book({ status: "pickup_pending" }))).toBe("waits");
    await A.saveAgentSettings({ urgentMails: true }, "own");
    expect(await mailCancel(await book({ status: "pickup_pending" }))).toBe(true);
    expect(sent).toHaveLength(1);
    const f = (await shipmentFacts(await book()))!;
    expect(await A.mailPartner({ f, issueType: "reattempt", mail: mail("x") })).toMatchObject({ held: true });
    expect(await db.select().from(M).where(and(eq(M.status, "sent"), eq(M.issueType, "reattempt")))).toHaveLength(0);
    await A.saveAgentSettings({ partnerMails: "hold", urgentMails: false }, "own");
  });
});
