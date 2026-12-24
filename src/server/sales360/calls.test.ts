import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { callLine, callListOf } from "@/lib/sales360-calls";

// Call lists (owner 2026-12-15) on real SQL (in-memory PGlite, all migrations).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));

const s360 = await import("./core");
const calls = await import("./calls");
const bulk = await import("@/server/crm-app/bulk");
const leads = await import("@/server/crm/leads");
const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const L = schema.crmLeads;
const get = async (id: string) => (await db.select().from(L).where(eq(L.id, id)))[0];
const listed = async (a: typeof owner | typeof ravi, f: Parameters<typeof s360.listLeads>[1]) => (await s360.listLeads(a, f)).rows.map((r) => r.id);
let n = 10;
const lead = async (stage: string, to: string | null = "u_ravi") => {
  const { id } = await leads.createLead({ name: `Lead ${n}`, mobile: `90000001${n++}`, source: "website", fromAd: true }, null);
  if (to) await s360.assignLead(owner, id, to);
  await db.update(L).set({ stage }).where(eq(L.id, id));
  return id;
};
const tomorrow = () => new Date(Date.now() + 86400_000);
const strict = { strict: true };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, name, role] of [["u_owner", "Owner", "owner"], ["u_ravi", "Ravi", "sales"], ["u_sana", "Sana", "sales"]] as const)
    await db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });
});

describe("call lists", () => {
  it("a Follow-up lead goes Not called → 1st → 2nd → 3rd call, one list at a time", async () => {
    const id = await lead("follow_up");
    for (const want of ["none", "c1", "c2", "c3"]) {
      for (const k of ["none", "c1", "c2", "c3", "na", "later"]) expect((await listed(ravi, { stage: "follow_up", call: k })).includes(id), `${want} in ${k}`).toBe(k === want);
      const r = await s360.logCall(ravi, id, "info_sent", "Talked about rates", null, new Date(), strict);
      expect(r.stage).toBe("follow_up");
    }
  });
  it("not picked up → Not answered; picked up on the next call → 2nd call list", async () => {
    const id = await lead("follow_up");
    expect((await s360.logCall(ravi, id, "no_answer", null, null, new Date(), strict)).list).toBe("na");
    expect(await listed(ravi, { stage: "follow_up", call: "na" })).toContain(id);
    expect((await s360.logCall(ravi, id, "info_sent", "Spoke now", null, new Date(), strict)).list).toBe("c2");
    expect(await listed(ravi, { stage: "follow_up", call: "na" })).not.toContain(id);
  });
  it("call back later needs a time and moves New / Potential to Follow-up, never a later step back", async () => {
    const a = await lead("new"), b = await lead("potential"), c = await lead("interested");
    await expect(s360.logCall(ravi, a, "callback", "Busy now", null, new Date(), strict)).rejects.toThrow(/when to call back/);
    expect((await get(a)).callAttempts).toBe(0);
    for (const id of [a, b, c]) expect((await s360.logCall(ravi, id, "callback", "Busy now", tomorrow(), new Date(), strict)).list).toBe("later");
    expect([(await get(a)).stage, (await get(b)).stage, (await get(c)).stage]).toEqual(["follow_up", "follow_up", "interested"]);
    expect((await get(a)).nextFollowUpAt).not.toBeNull();
  });
  it("SQL and the card use the same rule", async () => {
    const id = await lead("new");
    for (const callAttempts of [0, 1, 4, 5, 9]) for (const lastCallOutcome of [null, "info_sent", "no_answer", "busy", "switched_off", "callback", "interested"]) {
      await db.update(L).set({ callAttempts, lastCallOutcome }).where(eq(L.id, id));
      const [r] = await db.select({ k: calls.callListSql }).from(L).where(eq(L.id, id));
      expect(r.k).toBe(callListOf({ callAttempts, lastCallOutcome }));
    }
    await db.update(L).set({ callAttempts: 0, lastCallOutcome: null }).where(eq(L.id, id));
  });
  it("waiting time, no-message filter, oldest first, and the counts match the lists", async () => {
    const old = await lead("new"), mid = await lead("new", null);
    await db.update(L).set({ createdAt: new Date(Date.now() - 8 * 86400_000) }).where(eq(L.id, old));
    await db.update(L).set({ createdAt: new Date(Date.now() - 4 * 86400_000) }).where(eq(L.id, mid));
    expect(await listed(owner, { stage: "open", call: "none", wait: "3d", sort: "waiting" })).toEqual([old, mid]);
    expect(await listed(owner, { stage: "open", call: "none", wait: "7d" })).toEqual([old]);
    await s360.markWhatsAppOpened(ravi, old);
    expect(await listed(owner, { stage: "open", wait: "nc" })).not.toContain(old);
    expect(callLine(await get(old))).toBe("Not called yet · lead came 8 days ago · message sent");
    expect(callLine(await get(mid))).toMatch(/no message either/);
    const t = await calls.callTracker(owner);
    for (const [k, c] of Object.entries(t.counts.lists)) expect(await listed(owner, { stage: "open", call: k }), k).toHaveLength(c);
    for (const [k, c] of Object.entries(t.counts.wait)) expect(await listed(owner, { stage: "open", call: "none", wait: k }), k).toHaveLength(c);
    const r = t.people.find((p) => p.id === "u_ravi")!;
    expect(await listed(owner, { stage: "open", owner: "u_ravi" })).toHaveLength(r.total);
    expect(Date.now() - r.oldest!.getTime()).toBeGreaterThan(7 * 86400_000);
    expect(t.waiting[0].id).toBe(old);
    // a salesman sees only his own leads
    expect((await calls.callTracker(ravi)).waiting.map((l) => l.id)).not.toContain(mid);
  });
  it("All open never includes customers or closed leads — also in a bulk transfer of a call list", async () => {
    const closed = await lead("closed"), won = await lead("converted");
    const open = await listed(owner, { stage: "open" });
    expect(open).not.toContain(closed);
    expect(open).not.toContain(won);
    const none = await listed(owner, { stage: "open", owner: "u_ravi", call: "none" });
    const { id } = await bulk.bulkStart(owner, { kind: "assign", mode: "one", to: ["u_sana"], filter: { stage: "open", owner: "u_ravi", call: "none" } });
    expect((await bulk.bulkStep(id, owner)).changed).toBe(none.length);
    const moved = await db.select({ n: sql<number>`count(*)::int` }).from(L).where(eq(L.assignedTo, "u_sana"));
    expect(moved[0].n).toBe(none.length);
    expect((await get(closed)).assignedTo).toBe("u_ravi");
  });
});
