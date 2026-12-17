import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Support Chat on real Postgres semantics (PGlite + project migrations): a chat is a ticket, unread counts, read ticks.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/storage", () => ({ putPrivate: async () => undefined, newKey: (p: string, ext: string) => `${p}/k.${ext}` }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => undefined }));
const chat = await import("./chat");
const { TicketError, createTicket } = await import("./tickets");

const ORG = "org_a", OTHER = "org_b";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "migrations" });
  await db.insert(schema.orgs).values([{ id: ORG, name: "A", businessName: "A Co" }, { id: OTHER, name: "B", businessName: "B Co" }]);
  await db.insert(schema.users).values([{ id: "u1", kind: "customer", orgId: ORG, name: "Asha", email: "a@example.test" }, { id: "st1", kind: "staff", name: "Ravi" }]);
  for (const [org, n] of [[ORG, "A1"], [OTHER, "B1"]] as const) {
    await db.insert(schema.orders).values({
      id: `ord_${n}`, orgId: org, orderNumber: `VS-${n}`, mode: "B2C", paymentType: "cod", codAmountPaise: 99900, declaredValuePaise: 99900,
      consignee: { name: "Buyer", mobile: "9876543210", line1: "1 Road", city: "Mumbai", state: "MH", pincode: "400001" }, status: "booked",
    });
    await db.insert(schema.shipments).values({
      id: `shp_${n}`, orgId: org, orderId: `ord_${n}`, providerAccountId: "pa", provider: "demo", carrierCode: "demo", carrierName: "Demo", serviceName: "Surface",
      awb: `AWB${n}`, bookingStatus: "confirmed", pickupStatus: "not_scheduled", status: "in_transit", quoteId: "q", sellPaise: 10000, costPaise: 8000, chargeableWeightGrams: 500,
    });
  }
});

describe("support chat", () => {
  let ticketId = "";

  it("first message from an AWB starts a chat ticket with the quick reply and the bot's answer before it", async () => {
    const r = await chat.customerSend({ orgId: ORG, userId: "u1", shipmentId: "shp_A1", topic: "delay", body: "5 din se same status hai", clientId: "cid-start-0001" });
    ticketId = r.ticketId;
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId));
    expect(t).toMatchObject({ category: "chat", chatTopic: "delay", awb: "AWBA1", orderNumber: "VS-A1", shipmentId: "shp_A1", status: "open" });
    const th = await chat.customerThread(ORG, ticketId);
    expect(th.messages.map((m) => [m.from, m.body])).toEqual([
      ["customer", "Delay / not delivered"], ["bot", expect.stringContaining("late hai")], ["customer", "5 din se same status hai"],
    ]);
    expect(th.chat.topic).toBe("Delay / not delivered");
  });

  it("a retried send does not duplicate; the next message from the same AWB continues the same chat", async () => {
    const again = await chat.customerSend({ orgId: ORG, userId: "u1", shipmentId: "shp_A1", topic: "delay", body: "5 din se same status hai", clientId: "cid-start-0001" });
    expect(again).toMatchObject({ ticketId, replay: true });
    const more = await chat.customerSend({ orgId: ORG, userId: "u1", shipmentId: "shp_A1", body: "Please check", clientId: "cid-more-0002" });
    expect(more.ticketId).toBe(ticketId);
    const chats = await db.select().from(schema.tickets).where(eq(schema.tickets.orgId, ORG));
    expect(chats).toHaveLength(1);
  });

  it("another account cannot use someone else's shipment or chat", async () => {
    await expect(chat.customerSend({ orgId: OTHER, userId: "u2", shipmentId: "shp_A1", body: "hi", clientId: "cid-other-0003" })).rejects.toBeInstanceOf(TicketError);
    await expect(chat.customerSend({ orgId: OTHER, userId: "u2", ticketId, body: "hi", clientId: "cid-other-0004" })).rejects.toBeInstanceOf(TicketError);
    await expect(chat.customerThread(OTHER, ticketId)).rejects.toBeInstanceOf(TicketError);
  });

  it("admin inbox shows the chat unread; opening it marks it read (customer sees blue ticks)", async () => {
    const inbox = await chat.staffInbox();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ id: ticketId, business: "A Co", awb: "AWBA1", unread: 3, last: { body: "Please check", from: "customer" } });
    expect((await chat.staffUnread())).toMatchObject({ chats: 1, unread: 3, latest: { ticketId, body: "Please check", business: "A Co" } });
    expect((await chat.customerThread(ORG, ticketId)).messages.at(-1)?.read).toBe(false);
    const th = await chat.staffThread(ticketId, { markRead: true });
    expect(th?.shipment).toMatchObject({ awb: "AWBA1", carrier: "Demo", payment: "cod", codPaise: 99900, city: "Mumbai" });
    expect(th?.customer).toMatchObject({ business: "A Co", name: "Asha" });
    expect((await chat.staffUnread()).chats).toBe(0);
    expect((await chat.customerThread(ORG, ticketId)).messages.at(-1)?.read).toBe(true);
  });

  it("staff reply: the customer gets an unread count and the newest reply (for the popup); opening the chat clears it", async () => {
    await sleep(5);
    await chat.staffReply({ ticketId, userId: "st1", body: "Courier se baat ho gayi, kal deliver hoga.", clientId: "staff-reply-0001" });
    const u = await chat.customerUnread(ORG);
    expect(u).toMatchObject({ unread: 1, latest: { ticketId, awb: "AWBA1", body: "Courier se baat ho gayi, kal deliver hoga." } });
    expect((await chat.customerUnread(OTHER)).unread).toBe(0);
    expect((await chat.customerChats(ORG))[0]).toMatchObject({ id: ticketId, unread: 1, last: { from: "support" } });
    const staffView = await chat.staffThread(ticketId);
    expect(staffView?.messages.at(-1)).toMatchObject({ from: "support", by: "Ravi", read: false });
    await chat.customerThread(ORG, ticketId, { markRead: true });
    expect((await chat.customerUnread(ORG))).toEqual({ unread: 0, latest: null });
    expect((await chat.staffThread(ticketId))?.messages.at(-1)?.read).toBe(true);
  });

  it("closed chat: the customer cannot write on it, and a new message from the AWB starts a new chat", async () => {
    await chat.staffReply({ ticketId, userId: "st1", body: "", clientId: "staff-close-0001", status: "closed" });
    expect((await chat.staffInbox({ filter: "open" }))).toHaveLength(0);
    expect((await chat.staffInbox({ filter: "closed" }))).toHaveLength(1);
    await expect(chat.customerSend({ orgId: ORG, userId: "u1", ticketId, body: "hello?", clientId: "cid-closed-0005" })).rejects.toMatchObject({ status: 409 });
    const fresh = await chat.customerSend({ orgId: ORG, userId: "u1", shipmentId: "shp_A1", topic: "other", body: "Ek aur sawal", clientId: "cid-new-0006" });
    expect(fresh.ticketId).not.toBe(ticketId);
    expect((await chat.customerChats(ORG))).toHaveLength(2);
  });

  it("general chat without a shipment, and a search in the inbox", async () => {
    const g = await chat.customerSend({ orgId: OTHER, userId: "u2", body: "Recharge nahi hua", clientId: "cid-gen-0007" });
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, g.ticketId));
    expect(t).toMatchObject({ shipmentId: null, chatTopic: null, category: "chat" });
    expect((await chat.customerThread(OTHER, g.ticketId)).messages).toHaveLength(1);
    expect((await chat.staffInbox({ filter: "all", q: "B Co" })).map((c) => c.id)).toEqual([g.ticketId]);
    expect(await chat.staffThread("tkt_missing")).toBeNull();
  });

  it("support is online only while someone has the Admin panel open", async () => {
    expect(await chat.supportOnline()).toBe(false);
    await db.insert(schema.staffPresence).values({ userId: "st1", day: "2026-12-06", lastSeenAt: new Date() });
    expect(await chat.supportOnline()).toBe(true);
    expect(await chat.supportOnline(new Date(Date.now() + 10 * 60_000))).toBe(false);
  });

  it("typing…: on while our team types, over when the reply is sent, runs out by itself, only for the customer's own chat", async () => {
    const { setTyping, typingState, STAFF_TYPING_MS } = await import("./typing");
    const { ticketId: id } = await chat.customerSend({ orgId: ORG, userId: "u1", body: "Ek sawaal hai", clientId: "cid-typing-001" });
    const typing = async () => (await chat.customerThread(ORG, id)).typing;
    expect(await typing()).toBe(false);
    await setTyping(id, STAFF_TYPING_MS);
    expect(await typing()).toBe(true);
    expect(await typingState(ORG, id)).toMatchObject({ typing: true });
    expect(await typingState(OTHER, id)).toBeNull();
    await chat.staffReply({ ticketId: id, userId: "st1", body: "Ji bataiye", clientId: "cid-typing-002" });
    expect(await typing()).toBe(false);
    await setTyping(id, 30);
    await sleep(50);
    expect(await typing()).toBe(false);
    await setTyping(id, STAFF_TYPING_MS);
    await setTyping(id, 0); // the box was emptied
    expect(await typing()).toBe(false);
  });
});

describe("one running ticket per complaint", () => {
  const say = (topic: string | null, n: number) => chat.customerSend({ orgId: OTHER, userId: "u2", shipmentId: "shp_B1", topic, body: "Pickup nahi hua", clientId: `cid-dup-000${n}` });
  it("a chat about a problem that already has a ticket is refused with its number; another problem starts a chat", async () => {
    const t = await createTicket({ orgId: OTHER, userId: "u2", category: "pickup", ref: "AWBB1", comment: "Not picked up", idemKey: "idem-chat-dup-1" });
    await expect(say("pickup", 1)).rejects.toMatchObject({ status: 409, ticket: { id: t.id } });
    expect(await db.select().from(schema.tickets).where(eq(schema.tickets.shipmentId, "shp_B1"))).toHaveLength(1);
    const c = await say("delay", 2);
    expect(c.ticketId).not.toBe(t.id);
    // and the form is refused while a chat about that problem runs
    await expect(createTicket({ orgId: OTHER, userId: "u2", category: "shipment", ref: "AWBB1", comment: "Late", idemKey: "idem-chat-dup-2" })).rejects.toMatchObject({ ticket: { id: c.ticketId } });
  });
});
