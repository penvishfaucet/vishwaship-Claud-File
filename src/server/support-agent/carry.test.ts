import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, desc, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { type TicketCare, whyOpen } from "@/lib/support";
import type { OutMail } from "./mailbox";

// Every ticket is carried to closed: real Postgres semantics, Claude and the mail server are faked.
const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/tracking/service", () => ({ refreshFromCarrier: async () => ({ ok: true }) }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
const A = await import("./agent");
const AI = await import("./ai");
const MB = await import("./mailbox");
const C = await import("./carry");

const T = schema.tickets, M = schema.ticketMessages, E = schema.partnerEscalations, H = 3600_000;
const base = { verdict: "courier", why: "Parcel is still in transit", next: "Courier must deliver", language: "English", customerMessage: "", issueType: "delivery_delayed", partnerSubject: "", partnerBody: "" };
let review: Record<string, unknown> = base, calls: string[] = [], during: null | (() => Promise<unknown>) = null;
AI.__setAgentClient({ beta: { messages: { create: async (p: { system: string; messages: Array<{ content: unknown }> }) => {
  calls.push(String(p.messages[0].content));
  if (during) { const f = during; during = null; await f(); }
  return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(review) }] };
} } } } as never);
const sent: OutMail[] = [];
MB.__setMailFactory({ transport: () => ({ verify: async () => undefined, send: async (m) => { sent.push(m); } }), inbox: () => ({ open: async () => ({ uidValidity: "1", uidNext: 1 }), fetchSince: async () => [], close: async () => undefined }) });

// 11 AM IST
const NOON = new Date("2026-12-16T05:30:00Z");
let n = 0;
async function ticket(o: { last?: "staff" | "customer"; idleH?: number; category?: string; status?: string; provider?: string } = {}) {
  const i = ++n, id = `t${i}`, at = new Date(NOON.getTime() - (o.idleH ?? 30) * H);
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: "org", orderNumber: `VS-${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 1000, consignee: { name: "Ravi", city: "Jaipur", pincode: "302001" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `s${i}`, orgId: "org", orderId: `o${i}`, providerAccountId: "p", provider: o.provider ?? "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${9000 + i}`, bookingStatus: "confirmed", status: "in_transit", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
  await db.insert(T).values({ id, orgId: "org", number: `VT${i}`, category: o.category ?? "shipment", subject: "s", shipmentId: `s${i}`, awb: `AWB${9000 + i}`, status: o.status ?? "open", updatedAt: at });
  await db.insert(M).values({ id: `m${i}a`, ticketId: id, authorUserId: "u1", authorKind: "customer", body: "Parcel kab aayega", createdAt: new Date(at.getTime() - H) });
  if ((o.last ?? "staff") === "staff") await db.insert(M).values({ id: `m${i}b`, ticketId: id, authorUserId: "staff1", authorKind: "staff", body: "We are checking", createdAt: at });
  return id;
}
const row = async (id: string) => { const [t] = await db.select().from(T).where(eq(T.id, id)); return { ...t, care: t.care as TicketCare | null }; };
const lastMsg = async (id: string) => (await db.select().from(M).where(eq(M.ticketId, id)).orderBy(desc(M.createdAt)).limit(1))[0];
/** Our messages are stamped with the real clock: put them where the test's clock is. */
const age = (id: string, at: Date) => db.update(M).set({ createdAt: at }).where(and(eq(M.ticketId, id), eq(M.authorUserId, A.AGENT_USER)));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "S", businessName: "Shree", kycStatus: "approved" });
  await db.insert(schema.users).values({ id: "u1", orgId: "org", kind: "customer", name: "Ramesh", email: "r@s.in" });
  await MB.saveMailbox(null, { label: "x", email: "us@gmail.com", displayName: "V", kind: "gmail", password: "abcd efgh ijkl mnop" }, "o");
  await A.saveContact({ provider: "shipmozo", to: "help@shipmozo.com", cc: "" }, "o");
  await A.saveAgentSettings({ enabled: true, partnerMails: "each", mode: "auto", carry: true }, "o");
});
beforeEach(() => { review = base; calls = []; sent.length = 0; during = null; });

describe("every ticket is carried to closed", () => {
  it("solved: the customer is told, the complaint stops, three quiet days later it is closed", async () => {
    const id = await ticket();
    await db.insert(E).values({ id: "e1", ref: "VSE-AAAAAA", shipmentId: `s${n}`, awb: `AWB${9000 + n}`, provider: "shipmozo", ticketId: id, issueType: "delivery_delayed", status: "awaiting_reply", subject: "s", createdBy: "x", lastSentAt: new Date(), nextFollowUpAt: new Date() });
    review = { ...base, verdict: "solved", why: "Delivered on 16 Dec", customerMessage: "Delivered via Shipmozo on 16 Dec. Marked as solved." };
    expect(await C.carryTicket(id, { now: NOON })).toBe("solved");
    expect((await row(id)).status).toBe("resolved");
    expect((await lastMsg(id)).body).not.toContain("Shipmozo");
    expect((await db.select().from(E).where(eq(E.id, "e1")))[0].status).toBe("resolved");
    expect(await C.closeSolved(new Date(Date.now() + 71 * H))).toBe(0);
    expect(await C.closeSolved(new Date(Date.now() + 73 * H))).toBe(1);
    expect((await row(id)).status).toBe("closed");
  });
  it("a ticket written on today is left alone; the same ticket is not read twice a day", async () => {
    expect(await C.carryTicket(await ticket({ idleH: 5 }), { now: NOON })).toBe("not_due");
    const id = await ticket();
    expect(await C.carryTicket(id, { now: NOON })).toBe("courier");
    expect(await C.carryTicket(id, { now: new Date(NOON.getTime() + H) })).toBe("not_due");
    // news from the tracking: looked at again without waiting for the next day
    await db.update(schema.shipments).set({ status: "delivered" }).where(eq(schema.shipments.id, `s${n}`));
    expect(await C.carryTicket(id, { now: new Date(NOON.getTime() + 4 * H) })).toBe("courier");
    expect(calls).toHaveLength(2);
  });
  it("waiting for the customer: two reminders two days apart, then solved with a way back", async () => {
    const id = await ticket();
    review = { ...base, verdict: "customer", why: "Invoice not received", customerMessage: "Please send the invoice." };
    let now = NOON;
    for (const nudges of [1, 2]) {
      expect(await C.carryTicket(id, { now })).toBe("customer");
      await age(id, now);
      expect((await row(id)).care).toMatchObject({ on: "customer", nudges, why: "Invoice not received" });
      expect(await C.carryTicket(id, { now: new Date(now.getTime() + 30 * H) })).toBe("not_due");
      now = new Date(now.getTime() + 49 * H);
    }
    expect(await C.carryTicket(id, { now })).toBe("solved");
    expect((await row(id)).status).toBe("resolved");
    expect((await db.select().from(M).where(eq(M.ticketId, id))).filter((m) => m.body.includes("It will open again"))).toHaveLength(1);
  });
  it("the courier must act and nobody has asked them: the complaint goes out", async () => {
    const id = await ticket();
    review = { ...base, partnerSubject: "Delayed", partnerBody: "Dear Team,\n\nPlease deliver.", customerMessage: "We have asked the courier." };
    expect(await C.carryTicket(id, { now: NOON })).toBe("courier");
    expect(sent).toHaveLength(1);
    expect((await row(id)).care).toMatchObject({ on: "courier", esc: "awaiting_reply" });
    expect(calls[0]).toContain("Customer's name: Ramesh");
    expect(calls[0]).toMatch(/- Ticket VT1 \(.*\): /); // what else is open for this customer
    expect(calls[0]).toContain("- Shipment AWB9001");
    // no reply after the last reminder: a person must call
    await db.update(E).set({ followUps: 10, nextFollowUpAt: null }).where(eq(E.ticketId, id));
    expect(await C.carryTicket(id, { now: NOON, force: true })).toBe("team");
    expect((await row(id)).care!.next).toMatch(/^Call Shipmozo about AWB/);
    expect(sent).toHaveLength(1);
    expect((await db.select().from(schema.staffAlerts)).some((x) => x.title.includes("needs you"))).toBe(true);
  });
  it("the customer writes while the AI reads: nothing is sent, their message comes first", async () => {
    const id = await ticket();
    review = { ...base, verdict: "solved", customerMessage: "Solved." };
    during = () => db.insert(M).values({ id: "late1", ticketId: id, authorUserId: "u1", authorKind: "customer", body: "not received!" });
    expect(await C.carryTicket(id, { now: NOON })).toBe("superseded");
    expect(await row(id)).toMatchObject({ status: "open", care: null });
  });
  it("money tickets are never solved by the AI, and the AI failing leaves the ticket for the next run", async () => {
    const id = await ticket({ category: "secure_claim" });
    expect(await C.carryTicket(id, { now: NOON, force: true })).toBe("team");
    expect(calls).toHaveLength(0);
    const b = await ticket();
    during = async () => { throw new Error("down"); };
    await expect(C.carryTicket(b, { now: NOON })).rejects.toThrow("down");
    expect((await row(b)).care).toBeNull();
  });
  it("nobody is written to at night, and nothing happens while the switch is off", async () => {
    const id = await ticket();
    await C.carryTickets(new Date("2026-12-16T16:00:00Z")); // 9:30 PM IST
    expect((await row(id)).care).toBeNull();
    await A.saveAgentSettings({ carry: false }, "o");
    await C.carryTickets(NOON);
    expect((await row(id)).care).toBeNull();
    await A.saveAgentSettings({ carry: true }, "o");
    await C.carryTickets(NOON);
    expect((await row(id)).care?.why).toBe(base.why);
  });
  it("the reason shown is dropped once something new happened", () => {
    const care = { at: NOON.toISOString(), on: "courier", why: "X", next: "Y", nudges: 0 };
    expect(whyOpen({ care, updatedAt: NOON }, "with_courier")).toMatchObject({ why: "X" });
    expect(whyOpen({ care, updatedAt: NOON }, "pending")).toMatchObject({ on: "team" });
    expect(whyOpen({ care, updatedAt: new Date(NOON.getTime() + H) }, "in_progress")).toMatchObject({ on: "auto" });
    expect(whyOpen({ care, updatedAt: NOON }, "resolved")).toBeNull();
  });
});

describe("the AWB's own tracking settles a ticket", () => {
  const scan = (status: string, at: Date, o: { source?: string; seen?: Date } = {}) => db.insert(schema.shipmentEvents).values({ id: `ev${n}_${status}_${at.getTime()}`, shipmentId: `s${n}`, dedupeKey: `d${n}_${status}_${at.getTime()}`, status, occurredAt: at, source: o.source ?? "poll", createdAt: o.seen ?? at });
  const make = async (box: string, status: string, o: { text?: string; category?: string } = {}) => {
    const id = await ticket({ idleH: 5, category: o.category });
    await db.update(T).set({ box, boxBy: "rule" }).where(eq(T.id, id));
    await db.update(schema.shipments).set({ status, lastSyncAt: NOON }).where(eq(schema.shipments.id, `s${n}`));
    if (o.text) await db.update(M).set({ body: o.text }).where(eq(M.id, `m${n}a`));
    return id;
  };
  const after = new Date(NOON.getTime() - 2 * H), before = new Date(NOON.getTime() - 20 * H); // the customer wrote 6 h before noon
  const solve = async (id: string) => C.solveByTracking(await row(id) as never, NOON);

  it("pickup done after the complaint: told in their language, Solved, the courier is no longer reminded, no AI", async () => {
    const id = await make("pickup", "in_transit", { text: "Pickup abhi tak nahi hua" });
    await scan("pickup_pending", before, { source: "manual" }); await scan("picked_up", after);
    await db.insert(E).values([{ id: "p1", issueType: "pickup_delayed" }, { id: "p2", issueType: "weight_dispute" }].map((x) => ({ ...x, ref: `VSE-${x.id}`, shipmentId: `s${n}`, awb: `AWB${9000 + n}`, provider: "shipmozo", ticketId: id, status: "awaiting_reply", subject: "s", createdBy: "x" })));
    expect(await solve(id)).toBe("picked_up");
    expect((await row(id)).status).toBe("resolved");
    expect((await lastMsg(id)).body).toMatch(/pickup kar liya hai[\s\S]*solved/);
    expect((await db.select().from(E).where(eq(E.id, "p1")))[0].status).toBe("resolved");
    expect((await db.select().from(E).where(eq(E.id, "p2")))[0].status).toBe("awaiting_reply");
    expect(calls).toHaveLength(0);
    expect(await solve(id)).toBeNull(); // once
  });
  it("delivered after the complaint: Solved by the 10-minute round, although the courier never answered", async () => {
    const id = await make("delivery", "delivered", { text: "Not delivered yet, please check" });
    await scan("delivered", after);
    await C.verifyTickets(NOON);
    expect((await row(id)).status).toBe("resolved");
    expect((await lastMsg(id)).body).toContain("was delivered on 16 Dec 2026");
  });
  it("still on the way, or only our own pickup line: stays open", async () => {
    expect(await solve(await make("delivery", "in_transit"))).toBeNull();
    const id = await make("pickup", "pickup_pending"); await scan("pickup_pending", after);
    expect(await solve(id)).toBeNull();
  });
  it("the customer wrote after the delivery scan: never closed by rule, the AI reads it at once", async () => {
    const id = await make("delivery", "delivered", { text: "Parcel nahi mila" });
    await scan("delivered", before);
    expect(await solve(id)).toBeNull();
    review = { ...base, why: "Receiver says not received" };
    expect(await C.carryTicket(id, { now: NOON })).toBe("courier");
    expect(await C.carryTicket(id, { now: new Date(NOON.getTime() + H) })).toBe("not_due"); // once for this status
    expect((await row(id)).status).toBe("open");
  });
  it("shows delivered but not received, money, proof of delivery, another parcel: never closed by rule", async () => {
    for (const [box, text] of [["cod", "x"], ["weight", "x"], ["lost_damage", "x"], ["delivery", "Late, and refund my charge"], ["delivery", "Please send POD"], ["pickup", "please cancel this order"], ["pickup", "We had 5 shipments, none of them picked up"], ["pickup", "dono parcel ka pickup nahi hua"], ["delivery", "AWB9001 also not delivered"]]) {
      const id = await make(box, "delivered", { text }); await scan("delivered", after);
      expect(await solve(id), `${box} ${text}`).toBeNull();
    }
    const money = await make("delivery", "delivered", { category: "secure_claim" }); await scan("delivered", after);
    expect(await solve(money)).toBeNull();
  });
  it("\"not received\" written before the delivery only meant late: solved; written after it, or set by our team: not by rule", async () => {
    const id = await make("not_received", "delivered", { text: "parcel still not delivered" }); await scan("delivered", after);
    expect(await solve(id)).toBe("delivered");
    const real = await make("not_received", "delivered", { text: "Delivered dikha raha hai par mila nahi" }); await scan("delivered", before);
    expect(await solve(real)).toBeNull();
    const byStaff = await make("not_received", "delivered", { text: "not received" }); await scan("delivered", after);
    await db.update(T).set({ boxBy: "staff" }).where(eq(T.id, byStaff));
    expect(await solve(byStaff)).toBeNull();
  });
  it("opened by our own team, no word from the customer: solved after delivery, chased while it is not", async () => {
    const make2 = async (status: string) => {
      const id = await make("ndr", status, { category: "reattempt" });
      await db.delete(M).where(eq(M.ticketId, id));
      await db.insert(M).values({ id: `m${n}r`, ticketId: id, authorUserId: "system:x", authorKind: "staff", body: "Our team has raised this with the courier", clientId: `raised_${n}`, createdAt: new Date(NOON.getTime() - 30 * H) });
      await db.update(T).set({ createdAt: new Date(NOON.getTime() - 30 * H) }).where(eq(T.id, id));
      return id;
    };
    const done = await make2("delivered"); await scan("delivered", after);
    expect(await solve(done)).toBe("delivered");
    const open = await make2("ndr");
    expect(await solve(open)).toBeNull();
    expect(await C.carryTicket(open, { now: NOON })).toBe("courier");
  });
  it("something else is still owed to the customer: the parcel's arrival does not close it, a new status is read by the AI", async () => {
    const id = await make("delivery", "delivered", { text: "Not delivered yet" }); await scan("delivered", after);
    const care = { at: NOON.toISOString(), on: "team", why: "Training was promised", next: "x", nudges: 0, ship: "delivered" };
    await db.update(T).set({ care }).where(eq(T.id, id));
    expect(await solve(id)).toBeNull();
    expect(await C.carryTicket(id, { now: NOON })).toBe("not_due");
    await db.update(T).set({ care: { ...care, at: before.toISOString(), ship: "in_transit" } }).where(eq(T.id, id));
    review = { ...base, verdict: "team" };
    expect(await C.carryTicket(id, { now: NOON })).toBe("team");
  });
  it("pickup denied after a wrong scan: the next scan settles it, with the pickup date", async () => {
    const id = await make("pickup", "in_transit", { text: "Pickup not done, wrong scan" });
    await scan("picked_up", before); expect(await solve(id)).toBeNull();
    await scan("in_transit", after); expect(await solve(id)).toBe("picked_up");
  });
  it("the box looks at the status of the day the customer wrote", async () => {
    const { boxTicket } = await import("@/server/support/boxes");
    for (const [at, box] of [[after, "delivery"], [before, "not_received"]] as const) {
      const id = await make("delivery", "delivered", { text: "parcel still not delivered" });
      await db.update(T).set({ box: null, boxBy: null }).where(eq(T.id, id));
      await db.update(schema.shipments).set({ deliveredAt: at }).where(eq(schema.shipments.id, `s${n}`));
      await boxTicket(id);
      expect((await row(id)).box).toBe(box);
    }
  });
  it("delivered but we showed in transit: solved when our status followed", async () => {
    const id = await make("wrong_transit", "delivered", { text: "Parcel delivered ho gaya hai, status galat hai" });
    await scan("delivered", before, { seen: after });
    expect(await solve(id)).toBe("status_fixed");
    expect((await lastMsg(id)).body).toContain("ab Delivered dikh raha hai");
  });
});
