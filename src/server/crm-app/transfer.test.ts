import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Transfer leads between salesmen (owner 2026-12-15) on real SQL (in-memory PGlite, all migrations).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));

const bulk = await import("./bulk");
const s360 = await import("@/server/sales360/core");
const leads = await import("@/server/crm/leads");
const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ankit = { userId: "u_ankit", role: "sales" as const, s360: "executive" as const };
const L = schema.crmLeads;
const get = async (id: string) => (await db.select().from(L).where(eq(L.id, id)))[0];
const STEPS = ["new", "potential", "follow_up", "interested", "recharge_pending", "converted", "closed"];
const ids: Record<string, string> = {};
const later = new Date(Date.now() + 86400_000);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, name, role] of [["u_owner", "Owner", "owner"], ["u_ankit", "Ankit", "sales"], ["u_tanmay", "Tanmay", "sales"]] as const)
    await db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });
  await db.insert(schema.orgs).values({ id: "org_c", name: "Customer", businessName: "Customer", salesUserId: "u_ankit", salesFrom: new Date() });
  for (const [i, stage] of STEPS.entries()) {
    const { id } = await leads.createLead({ name: `Lead ${stage}`, mobile: `90000000${10 + i}`, source: "website" }, null);
    await s360.assignLead(owner, id, "u_ankit");
    await db.update(L).set({ stage, ...(stage === "converted" ? { orgId: "org_c" } : {}) }).where(eq(L.id, id));
    ids[stage] = id;
  }
  await db.insert(schema.crmCommitments).values([
    { id: "c_open", leadId: ids.new, userId: "u_ankit", details: "Send rates", dueAt: later },
    { id: "c_done", leadId: ids.new, userId: "u_ankit", details: "Old", dueAt: later, status: "done" },
  ]);
  await db.insert(schema.crmEvents).values([
    { id: "e_his", leadId: ids.new, userId: "u_ankit", title: "Demo", startsAt: later },
    { id: "e_mgr", leadId: ids.new, userId: "u_owner", title: "Owner call", startsAt: later },
  ]);
});
const transfer = async (from: string, to: string, stages?: string) => {
  const { id } = await bulk.bulkStart(owner, { kind: "assign", mode: "one", to: [to], filter: { owner: from, ...(stages ? { stages } : {}) } });
  return bulk.bulkStep(id, owner);
};

describe("transfer leads", () => {
  it("only the owner / manager may do it", async () => {
    await expect(bulk.transferOptions(ankit)).rejects.toThrow(/Only the owner/);
    await expect(bulk.bulkStart(ankit, { mode: "one", to: ["u_tanmay"], filter: { owner: "u_ankit" } })).rejects.toThrow(/Only the owner/);
    await expect(s360.assignLead(ankit, ids.new, "u_tanmay")).rejects.toThrow(/Only the owner/);
  });
  it("shows how many leads each person has in every step", async () => {
    const o = await bulk.transferOptions(owner);
    const p = o.from.find((x) => x.id === "u_ankit")!;
    expect(p.total).toBe(7);
    expect(Object.keys(p.stages).sort()).toEqual([...STEPS].sort());
  });
  it("chosen steps only; a wrong step is refused", async () => {
    await expect(transfer("u_ankit", "u_tanmay", "nonsense")).rejects.toThrow(/step/);
    expect((await transfer("u_ankit", "u_tanmay", "potential,closed")).changed).toBe(2);
    expect((await get(ids.potential)).assignedTo).toBe("u_tanmay");
    expect((await get(ids.new)).assignedTo).toBe("u_ankit");
  });
  it("all steps: the step stays, open work moves, commission owner does not change", async () => {
    const r = await transfer("u_ankit", "u_tanmay");
    expect([r.changed, r.failed, r.status]).toEqual([5, 0, "done"]);
    for (const s of STEPS) { const l = await get(ids[s]); expect([l.assignedTo, l.stage]).toEqual(["u_tanmay", s]); }
    const who = async (t: typeof schema.crmCommitments | typeof schema.crmEvents, id: string) => (await db.select({ u: t.userId }).from(t).where(eq(t.id, id)))[0].u;
    expect(await who(schema.crmCommitments, "c_open")).toBe("u_tanmay");
    expect(await who(schema.crmCommitments, "c_done")).toBe("u_ankit");
    expect(await who(schema.crmEvents, "e_his")).toBe("u_tanmay");
    expect(await who(schema.crmEvents, "e_mgr")).toBe("u_owner");
    expect((await db.select().from(schema.orgs).where(eq(schema.orgs.id, "org_c")))[0].salesUserId).toBe("u_ankit");
    const h = await db.select().from(schema.crmLeadAssignments).where(eq(schema.crmLeadAssignments.leadId, ids.new));
    expect(h.some((x) => x.fromUserId === "u_ankit" && x.toUserId === "u_tanmay" && x.byUserId === "u_owner")).toBe(true);
  });
  it("one lead at a time, also converted; leads of a person who left can be taken over", async () => {
    await s360.assignLead(owner, ids.converted, "u_ankit");
    await s360.assignLead(owner, ids.new, "u_ankit");
    expect((await db.select().from(schema.crmCommitments).where(eq(schema.crmCommitments.id, "c_open")))[0].userId).toBe("u_ankit");
    await db.update(schema.users).set({ active: false }).where(eq(schema.users.id, "u_ankit"));
    expect((await bulk.transferOptions(owner)).from.find((x) => x.id === "u_ankit")).toMatchObject({ active: false, total: 2 });
    expect((await transfer("u_ankit", "u_tanmay")).changed).toBe(2);
    await expect(transfer("u_tanmay", "u_ankit")).rejects.toThrow(/Pick who/);
  });
});
