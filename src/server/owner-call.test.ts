import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// "Talk to this customer yourself" mails, on real Postgres semantics. The mail server is faked.
const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
type Mail = { to: string; subject: string; html: string; text: string };
const sent: Mail[] = [];
let down = false;
vi.mock("@/server/email/transport", () => ({
  deliver: async (m: Mail) => { if (down) return { ok: false, error: "mail server down", retryable: true }; sent.push(m); return { ok: true, providerId: "x" }; },
  senderVerification: async () => ({ status: "verified", detail: "" }),
}));
const O = await import("./owner-call");
const { ownerCallMobile } = await import("@/lib/owner-call");
const { saveAgentSettings } = await import("@/server/support-agent/agent");

const ME = "owner@example.com";
const ago = (min: number) => new Date(Date.now() - min * 60_000);
let n = 0;
async function ticket(a: { min?: number; category?: string; status?: string; replied?: "person" | "ack"; body?: string } = {}) {
  const id = `tkt_${++n}`, at = ago(a.min ?? 5);
  await db.insert(schema.tickets).values({ id, orgId: "o1", number: `VST-${n}`, category: a.category ?? "chat", subject: "x", awb: "AWB77", status: a.status ?? "open", createdAt: at, updatedAt: at });
  await db.insert(schema.ticketMessages).values({ id: `m_${n}`, ticketId: id, authorUserId: "u2", authorKind: "customer", body: a.body ?? "Teen din se <b>pareshan</b> hun", createdAt: at });
  if (a.replied) await db.insert(schema.ticketMessages).values({ id: `r_${n}`, ticketId: id, authorUserId: "s1", authorKind: "staff", body: "ok", clientId: a.replied === "ack" ? `ack_${id}` : null, createdAt: new Date(at.getTime() + 1000) });
  return id;
}
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "o1", name: "Shree", businessName: "Shree Traders" });
  await db.insert(schema.users).values([
    { id: "u1", orgId: "o1", kind: "customer", name: "Ramesh", email: "r@x.in", mobile: "9811100001" },
    { id: "u2", orgId: "o1", kind: "customer", name: "Suresh", email: "s@x.in", mobile: "+91 98111 00002" },
  ]);
  await saveAgentSettings({ ownerCallEmails: [ME] }, "s1");
});
beforeEach(() => { sent.length = 0; down = false; });

describe("the mail", () => {
  it("has call, WhatsApp and chat buttons for the person who wrote, and the customer's words escaped", async () => {
    const id = await ticket();
    expect(await O.sendOwnerCall({ reason: "upset", ticketId: id, why: "Parcel ruka hai.", next: "Call karke samjhaiye." })).toBe("sent");
    const [m] = sent;
    expect(m.to).toBe(ME);
    expect(m.subject).toContain("Shree Traders"); expect(m.subject).toContain("pareshan hai");
    expect(m.html).toContain('href="tel:+919811100002"');
    expect(m.html).toContain('href="https://wa.me/919811100002?text=');
    expect(m.html).toContain(`/admin/tickets/?open=${id}"`);
    expect(m.html).toContain("Call karke samjhaiye."); expect(m.html).toContain("AWB77");
    expect(m.html).not.toContain("<b>pareshan</b>");
    expect(m.html).not.toContain("Admin mein dekhein"); // button without a link is left out
    expect(m.html + m.subject + m.text).not.toMatch(/[\u0900-\u097f]/); // Hinglish only
    expect(m.html).not.toMatch(/\{\{/);
    expect(m.html.indexOf("tel:")).toBeLessThan(m.html.indexOf("Parcel ruka hai")); // buttons come first
  });
  it("one per customer problem in six hours, but anger still gets through", async () => {
    const id = await ticket();
    expect(await O.sendOwnerCall({ reason: "team", ticketId: id })).toBe("sent");
    expect(await O.sendOwnerCall({ reason: "team", ticketId: id })).toBe("told already");
    expect(await O.sendOwnerCall({ reason: "waiting", ticketId: id })).toBe("told already");
    expect(await O.sendOwnerCall({ reason: "upset", ticketId: id })).toBe("sent");
    expect(sent).toHaveLength(2);
  });
  it("a mail that failed is tried again and arrives once", async () => {
    const id = await ticket();
    down = true;
    await expect(O.sendOwnerCall({ reason: "person", ticketId: id })).rejects.toThrow("down");
    down = false;
    expect(await O.sendOwnerCall({ reason: "person", ticketId: id })).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(await O.sendOwnerCall({ reason: "person", ticketId: id })).toBe("told already");
  });
  it("nothing for a solved ticket (except its rating), nor without an address", async () => {
    const id = await ticket({ status: "resolved" });
    expect(await O.sendOwnerCall({ reason: "upset", ticketId: id })).toBe("not needed");
    expect(await O.sendOwnerCall({ reason: "rating", ticketId: id })).toBe("sent");
    await saveAgentSettings({ ownerCallEmails: [] }, "s1");
    expect(await O.sendOwnerCall({ reason: "upset", ticketId: await ticket() })).toBe("off");
    await saveAgentSettings({ ownerCallEmails: [ME] }, "s1");
  });
});

describe("calls", () => {
  it("missed call: call and WhatsApp the caller; the same number is not mailed twice; not after a call back", async () => {
    const call = (id: string, more = {}) => db.insert(schema.careCalls).values({ id, callUuid: id, mobile: "9811100009", topic: "delivery", status: "missed", ...more });
    await call("c1"); await call("c2"); await call("c3", { mobile: "9811100008", backAt: new Date() });
    expect(await O.sendOwnerCall({ reason: "missed_call", careCallId: "c1" })).toBe("sent");
    expect(sent[0].html).toContain("tel:+919811100009"); expect(sent[0].html).toContain("/admin/customer-care/"); expect(sent[0].html).toContain("Kis baare mein"); expect(sent[0].html).toContain("Delivery");
    expect(await O.sendOwnerCall({ reason: "missed_call", careCallId: "c2" })).toBe("told already");
    expect(await O.sendOwnerCall({ reason: "missed_call", careCallId: "c3" })).toBe("not needed");
  });
  it("requested call uses the number the customer gave", async () => {
    await db.insert(schema.callbackRequests).values({ id: "cb1", orgId: "o1", userId: "u1", name: "Ramesh", mobile: "9811100007", topic: "other", note: "Jaldi", dueAt: new Date() });
    expect(await O.sendOwnerCall({ reason: "callback", callbackId: "cb1" })).toBe("sent");
    expect(sent[0].html).toContain("tel:+919811100007"); expect(sent[0].html).toContain("Jaldi");
  });
  it("only a real mobile becomes a button", () => {
    expect(ownerCallMobile("+91-98111 00002")).toBe("9811100002");
    for (const x of ["", null, "0133 422 1234", "12345"]) expect(ownerCallMobile(x)).toBe("");
  });
});

describe("the whole problem is in the mail", () => {
  it("parcel, what was done, what to say and the customer's words; without the AI the parcel and the words still come", async () => {
    await db.insert(schema.orders).values({ id: "ord1", orgId: "o1", orderNumber: "VS-1", mode: "B2C", paymentType: "cod", codAmountPaise: 129900, declaredValuePaise: 129900, consignee: { name: "Ravi", mobile: "9876543210", city: "Jaipur", pincode: "302001" }, pickupSnapshot: { city: "Haridwar", pincode: "249403" }, status: "booked" });
    await db.insert(schema.shipments).values({ id: "shp1", orgId: "o1", orderId: "ord1", providerAccountId: "pa", provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: "AWB77", bookingStatus: "confirmed", status: "in_transit", quoteId: "q", sellPaise: 9000, costPaise: 7000, chargeableWeightGrams: 500, etaDate: ago(2 * 1440), lastEventAt: ago(4 * 1440), lastLocation: "Jaipur Hub" });
    const AI = await import("@/server/support-agent/ai");
    const asked: string[] = [];
    AI.__setAgentClient({ beta: { messages: { create: async (p: { messages: Array<{ content: string }> }) => { asked.push(p.messages[0].content); return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ problem: "Parcel Jaipur hub par ruka hai.", soFar: "Courier ko complaint nahi gayi hai.", say: "- Maafi maangiye\n- Aaj hi complaint kijiye" }) }] }; } } } } as never);
    const id = await ticket();
    await db.update(schema.tickets).set({ shipmentId: "shp1" }).where(eq(schema.tickets.id, id));
    expect(await O.sendOwnerCall({ reason: "upset", ticketId: id })).toBe("sent");
    for (const x of ["Parcel Jaipur hub par ruka hai.", "Ab tak kya hua", "Courier ko complaint nahi gayi hai.", "Aaj hi complaint kijiye", "Jaipur Hub", "Delhivery", "Raaste mein", "nikal chuki hai", "₹1,299", "Teen din se"]) expect(sent[0].html, x).toContain(x);
    expect(asked[0]).toContain("Teen din se"); expect(asked[0]).toContain("AWB77");
    // a missed call of the same customer explains the problem they wrote about
    await db.insert(schema.careCalls).values({ id: "c9", callUuid: "c9", mobile: "9811100001", orgId: "o1", name: "Shree Traders", status: "missed" });
    expect(await O.sendOwnerCall({ reason: "missed_call", careCallId: "c9" })).toBe("sent");
    expect(sent[1].html).toContain("Parcel Jaipur hub par ruka hai."); expect(sent[1].html).toContain("/admin/tickets/?open=");
    // reminders about the same ticket use the same explanation until something changes on it
    const asks = asked.length;
    const remind = (step: number, now = new Date()) => O.sendOwnerCall({ reason: "promise", ticketId: id, promise: { key: "k", step, hours: step + 1 } }, now);
    for (const step of [1, 2, 3]) expect(await remind(step)).toBe("sent");
    expect(asked.length).toBe(asks);
    expect(sent.at(-1)!.html).toContain("Parcel Jaipur hub par ruka hai.");
    await db.insert(schema.ticketMessages).values({ id: "again1", ticketId: id, authorUserId: "u1", authorKind: "customer", body: "Ab bhi nahi aaya" });
    await remind(4); expect(asked.length).toBe(asks + 1); expect(asked.at(-1)).toContain("Ab bhi nahi aaya");
    await db.update(schema.shipments).set({ status: "out_for_delivery" }).where(eq(schema.shipments.id, "shp1"));
    await remind(5); expect(asked.length).toBe(asks + 2);
    await remind(6, new Date(Date.now() + 25 * 3600_000)); expect(asked.length).toBe(asks + 3);
    await db.update(schema.shipments).set({ status: "in_transit" }).where(eq(schema.shipments.id, "shp1"));
    sent.length = 2;
    // AI down
    AI.__setAgentClient({ beta: { messages: { create: async () => { throw new Error("busy"); } } } } as never);
    const two = await ticket(); await db.update(schema.tickets).set({ shipmentId: "shp1" }).where(eq(schema.tickets.id, two));
    expect(await O.sendOwnerCall({ reason: "waiting", ticketId: two })).toBe("sent");
    expect(sent[2].html).toContain("Jaipur Hub"); expect(sent[2].html).not.toContain("Ab tak kya hua"); expect(sent[2].html).not.toMatch(/\{\{/);
    AI.__setAgentClient(null);
  });
});

describe("waiting for an hour", () => {
  it("finds only customers whose last word has no real answer, and drops the mail when we answered meanwhile", async () => {
    await db.delete(schema.ticketMessages); await db.delete(schema.tickets); await db.delete(schema.jobs);
    const late = await ticket({ min: 70 }), acked = await ticket({ min: 80, replied: "ack" });
    await ticket({ min: 30 }); await ticket({ min: 90, replied: "person" }); await ticket({ min: 90, status: "closed" }); await ticket({ min: 90, category: "wallet_recharge" });
    await ticket({ min: 60 * 50 }); // old backlog
    expect(await O.sweepWaitingCustomers()).toBe(2);
    await O.sweepWaitingCustomers();
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "owner.call"));
    expect(jobs.map((j) => (j.payload as { ticketId: string }).ticketId).sort()).toEqual([late, acked].sort());
    await db.insert(schema.ticketMessages).values({ id: "late_r", ticketId: late, authorUserId: "s1", authorKind: "staff", body: "Dekh rahe hain" });
    expect(await O.sendOwnerCall({ reason: "waiting", ticketId: late })).toBe("not needed");
    expect(await O.sendOwnerCall({ reason: "waiting", ticketId: acked })).toBe("sent");
  });
});
