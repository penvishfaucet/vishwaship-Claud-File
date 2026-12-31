import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import type { StaffRole } from "@/server/auth/rbac";

// Support boxes on real Postgres semantics (PGlite + project migrations): sorting, sharing out, and what a salesman may see.
const client = new PGlite();
const db = drizzle(client, { schema });
const ai = { ready: false, box: "delivery" as string, fail: "" };
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/storage", () => ({ putPrivate: async () => undefined, newKey: (p: string, ext: string) => `${p}/k.${ext}` }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => undefined }));
vi.mock("@/server/auth/session", () => ({ apiStaff: async () => null, requireStaff: async () => null }));
vi.mock("@/server/support-agent/agent", () => ({ getAgentSettings: async () => ({ enabled: ai.ready }) }));
vi.mock("@/server/support-agent/ai", () => ({ aiReady: async () => ai.ready, chooseBox: async () => { if (ai.fail) throw new Error(ai.fail); return ai.box; } }));
const B = await import("./boxes");
const { supportActor } = await import("./access");
const chat = await import("./chat");
const T = schema.tickets;
const ORG = "org_a";
const actor = async (id: string, role: string) => supportActor({ userId: id, name: id, role: role as StaffRole });
const get = async (id: string) => (await db.select().from(T).where(eq(T.id, id)))[0];
let n = 0;
const ticket = async (v: Partial<typeof T.$inferInsert> = {}) => { const id = `tk${++n}`; await db.insert(T).values({ id, orgId: ORG, number: `VT${n}`, category: "pickup", subject: "Pickup nahi hua", ...v }); return id; };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "A", businessName: "A Co" });
  await db.insert(schema.users).values([{ id: "cu", kind: "customer", orgId: ORG, name: "Asha" }, ...["own", "s1", "s2", "sup"].map((id) => ({ id, kind: "staff" as const, name: id }))]);
});
beforeEach(async () => {
  Object.assign(ai, { ready: false, box: "delivery", fail: "" });
  await db.delete(schema.ticketMessages); await db.delete(T); await db.delete(schema.pricingSettings);
});

describe("support boxes", () => {
  it("a new chat is boxed with its first message", async () => {
    const r = await chat.customerSend({ orgId: ORG, userId: "cu", topic: "other", body: "COD ka paisa nahi aaya", clientId: "cid-box-0001" });
    expect(await get(r.ticketId)).toMatchObject({ box: "cod", boxBy: "rule" });
  });

  it("the AI corrects the rules, a person has the last word", async () => {
    const id = await ticket();
    await B.boxTicket(id);
    expect(await B.setBox(id, "ndr", "ai")).toBe(true);
    await B.setBox(id, "rto", "staff");
    expect(await B.setBox(id, "cod", "ai")).toBe(false);
    expect(await B.setBox(id, "cod", "rule")).toBe(false);
    expect(await get(id)).toMatchObject({ box: "rto", boxBy: "staff" });
  });

  it("the team of a box shares its tickets; a new ticket goes to whoever has the fewest", async () => {
    const ids = [await ticket(), await ticket(), await ticket()];
    for (const id of ids) await B.boxTicket(id);
    expect(await B.saveBoxPeople("pickup", ["s1", "s2", "nobody"], "own")).toEqual({ shared: 3 });
    const count = async (u: string) => (await db.select().from(T).where(eq(T.assignedTo, u))).length;
    expect([await count("s1"), await count("s2")].sort()).toEqual([1, 2]);
    await B.boxTicket(await ticket());
    expect([await count("s1"), await count("s2")]).toEqual([2, 2]);
    // taken off the box: the tickets go to those who stay
    await B.saveBoxPeople("pickup", ["s2"], "own");
    expect([await count("s1"), await count("s2")]).toEqual([0, 4]);
    // moved to a box without a team: nobody keeps it by accident
    await B.setBox(ids[0], "account", "ai");
    expect((await get(ids[0])).assignedTo).toBeNull();
  });

  it("a salesman sees and answers only his box and the tickets given to him", async () => {
    const mine = await ticket(), other = await ticket({ category: "cod_remittance", subject: "COD" }), given = await ticket({ category: "kyc", subject: "KYC", assignedTo: "s1" });
    for (const id of [mine, other]) await B.boxTicket(id);
    await db.update(T).set({ box: "account" }).where(eq(T.id, given));
    expect(await actor("s2", "sales")).toBeNull();
    await B.saveBoxPeople("pickup", ["s1"], "own");
    const a = (await actor("s1", "sales"))!;
    expect(a).toMatchObject({ only: ["pickup"], canWrite: true, canAssign: false });
    expect((await chat.staffInbox({ actor: a, userId: "s1" })).map((r) => r.id).sort()).toEqual([mine, given].sort());
    expect(await chat.staffInbox({ actor: a, userId: "s1", box: "cod" })).toEqual([]);
    expect(await chat.staffThread(other, { actor: a })).toBeNull();
    await expect(chat.staffReply({ actor: a, ticketId: other, userId: "s1", body: "hi", clientId: "cid-no-00001" })).rejects.toThrow("not found");
    expect(await B.placeTicket(a, other, { box: "pickup" })).toBe("Ticket not found");
    expect(await B.placeTicket(a, mine, { assignedTo: "s2" })).toContain("Only our support team");
    const th = (await chat.staffThread(mine, { actor: a }))!;
    expect(th).toMatchObject({ limited: true, staff: [], customer: { walletPaise: null } });
    expect((await chat.staffReply({ actor: a, ticketId: mine, userId: "s1", body: "Dekh rahe hain", clientId: "cid-yes-0001" })).id).toBeTruthy();
    expect((await B.boxOverview(a)).boxes.map((b) => b.key)).toEqual(["pickup", "account"]);
  });

  it("the owner sees every box, support staff everything but not the team choice", async () => {
    await ticket(); await ticket({ category: "wallet_recharge", subject: "Manual wallet recharge" }); await ticket({ status: "closed" });
    const own = (await actor("own", "owner"))!, o = await B.boxOverview(own);
    expect(o.boxes).toHaveLength(11);
    expect(o.total).toBe(2);
    expect(o.boxes.reduce((s, b) => s + b.open, 0)).toBe(2);
    expect(o.staff?.length).toBe(4);
    expect(await actor("sup", "support")).toMatchObject({ canWrite: true, canAssign: false, only: null });
    expect(await actor("sup", "readonly")).toMatchObject({ canWrite: false, only: null });
  });

  it("older tickets are boxed, then read once by the AI; a busy AI is asked again later", async () => {
    const id = await ticket({ category: "shipment", subject: "help", updatedAt: new Date(Date.now() - 3600_000) });
    await db.insert(schema.ticketMessages).values({ id: "m1", ticketId: id, authorUserId: "cu", authorKind: "customer", body: "hello" });
    expect(await B.sweepBoxes()).toEqual({ boxed: 1, read: 0 });
    Object.assign(ai, { ready: true, fail: "Claude is busy (rate limit)." });
    expect((await B.sweepBoxes()).read).toBe(0);
    expect((await get(id)).boxBy).toBe("rule");
    Object.assign(ai, { fail: "", box: "wrong_transit" });
    expect((await B.sweepBoxes()).read).toBe(1);
    expect(await get(id)).toMatchObject({ box: "wrong_transit", boxBy: "ai" });
    expect((await B.sweepBoxes()).read).toBe(0);
  });
});

describe("Urgent call and Solved (owner 2026-12-31)", () => {
  const promise = async (id: string) => { await db.insert(schema.ticketMessages).values({ id: `p_${id}`, ticketId: id, authorUserId: "system:support-agent", authorKind: "staff", body: "Our team will call you shortly." }); };
  it("both boxes count and list their tickets; a salesman of the call box sees only those", async () => {
    const { forgetCalls } = await import("@/server/owner-promise");
    const a = await ticket({ box: "cod" }), b = await ticket({ box: "cod" }), c = await ticket({ box: "cod", status: "resolved" }), e = await ticket({ box: "cod", status: "closed" });
    await promise(a); await promise(c); forgetCalls();
    const own = (await actor("own", "owner"))!;
    const o = await B.boxOverview(own);
    expect(o.call).toMatchObject({ open: 1, people: [] }); expect(o.solved.n).toBe(2);
    const list = async (box: string, who = own) => (await chat.staffInbox({ box, actor: who, userId: who.userId })).map((r) => r.id).sort();
    expect(await list("call")).toEqual([a]); expect(await list("solved")).toEqual([c, e].sort()); expect(await list("cod")).toEqual([a, b].sort());
    expect(await actor("s1", "sales")).toBeNull();
    await B.saveBoxPeople("call", ["s1"], "own");
    const s1 = (await actor("s1", "sales"))!;
    expect(await list("call", s1)).toEqual([a]); expect(await B.maySee(s1, a)).toBe(true); expect(await B.maySee(s1, b)).toBe(false);
    expect((await chat.staffCalls(s1)).list.map((x) => x.ticketId)).toEqual([a]);
    expect((await chat.staffThread(a, { actor: s1 }))?.callSince).toBeTruthy(); expect((await chat.staffThread(b, { actor: own }))?.callSince).toBeNull();
  });
});
