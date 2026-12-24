import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Lead assignment first + contact plan (owner 2026-12-14) on real SQL (in-memory PGlite, all migrations).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));

const s360 = await import("./core");
const leads = await import("@/server/crm/leads");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const sonu = { userId: "u_sonu", role: "sales" as const, s360: "executive" as const };
const staff = (id: string, name: string, role: "sales" | "owner") => db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });
const get = async (id: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id)))[0];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await staff("u_owner", "Owner", "owner"); await staff("u_ravi", "Ravi Kumar", "sales"); await staff("u_sonu", "Sonu", "sales");
});

describe("assignment first", () => {
  it("default is manual: a lead from an ad waits unassigned, invisible to salesmen", async () => {
    const { id } = await leads.createLead({ name: "Chandrahan Farm", mobile: "7888737687", source: "meta_form", fromAd: true }, null);
    const l = await get(id);
    expect(l.assignedTo).toBeNull();
    expect(l.cadenceStartAt).toBeNull();
    expect((await s360.listLeads(ravi, { stage: "new" })).rows.map((r) => r.id)).not.toContain(id);
    expect((await s360.listLeads(owner, { stage: "new", owner: "none" })).rows.map((r) => r.id)).toContain(id);
    // assigned → his New Leads, and the contact plan starts with Message 1
    await s360.assignLead(owner, id, "u_ravi");
    const a = await get(id);
    expect(a.cadenceStartAt).not.toBeNull();
    expect(a.cadenceNext).toBe("msg:1");
    expect((await s360.listLeads(ravi, { stage: "new" })).rows.map((r) => r.id)).toContain(id);
    expect((await s360.listLeads(sonu, { stage: "new" })).rows.map((r) => r.id)).not.toContain(id);
  });

  it("rules ON: share, daily cap and routes decide; OFF again = manual", async () => {
    await s360.saveS360Settings(owner, { assignMode: "round_robin", slaMinutes: 30, rules: { people: [{ userId: "u_ravi", share: 1, dailyCap: 1 }, { userId: "u_sonu", share: 1, dailyCap: null }], routes: [{ field: "ship", value: "b2b", to: ["u_ravi"] }] } });
    const one = await leads.createLead({ name: "A", mobile: "9000000001", source: "website", fromAd: true }, null);
    const two = await leads.createLead({ name: "B", mobile: "9000000002", source: "website", fromAd: true }, null);
    const owners = [(await get(one.id)).assignedTo, (await get(two.id)).assignedTo];
    expect(owners).toEqual(["u_sonu", "u_sonu"]); // Ravi already got 1 lead today = his cap
    expect((await get(one.id)).cadenceNext).toBe("msg:1");
    await expect(s360.saveS360Settings(owner, { assignMode: "smart", slaMinutes: 30, rules: { people: [], routes: [] } })).rejects.toThrow(/at least one/);
    await s360.saveS360Settings(owner, { assignMode: "manual", slaMinutes: 30 });
    const three = await leads.createLead({ name: "C", mobile: "9000000003", source: "website", fromAd: true }, null);
    expect((await get(three.id)).assignedTo).toBeNull();
  });
});

describe("contact plan", () => {
  it("Msg 1 → Call 1 → Msg 2; the first talk must move the lead; call notes are required", async () => {
    const { id } = await leads.createLead({ name: "Plan Lead", mobile: "9000000009", source: "website", fromAd: true }, null);
    await s360.assignLead(owner, id, "u_ravi");
    expect(await s360.markWhatsAppOpened(ravi, id, 2)).toBe(false); // out of order: not counted
    expect(await s360.markWhatsAppOpened(ravi, id, 1)).toBe(true);
    let l = await get(id);
    expect([l.waSteps, l.cadenceNext]).toEqual([1, "call:1"]);
    await expect(s360.logCall(ravi, id, "info_sent", "", null, new Date(), { strict: true, stage: "follow_up" })).rejects.toThrow(/discussed/);
    await expect(s360.logCall(ravi, id, "info_sent", "Wants COD rates", null, new Date(), { strict: true })).rejects.toThrow(/Follow-up/);
    await s360.logCall(ravi, id, "info_sent", "Wants COD rates", null, new Date(), { strict: true, stage: "follow_up" });
    l = await get(id);
    expect([l.stage, l.callAttempts, l.cadenceNext]).toEqual(["follow_up", 1, "msg:2"]);
    expect(l.cadenceNextAt!.getTime() - l.cadenceStartAt!.getTime()).toBe(24 * 3600_000);
    // a missed call needs no note and no move
    await s360.logCall(ravi, id, "no_answer", null, null, new Date(), { strict: true });
    // contact plan settings change → every lead's next step is updated
    const plan = await s360.cadenceSettings();
    await s360.saveCadence(owner, { ...plan, messages: plan.messages.map((m, i) => (i === 1 ? { ...m, afterHours: 48 } : m)), calls: plan.calls.map((c, i) => (i === 1 ? { afterHours: 48 } : c)) });
    l = await get(id);
    expect(l.cadenceNext).toBe("msg:2");
    expect(l.cadenceNextAt!.getTime() - l.cadenceStartAt!.getTime()).toBe(48 * 3600_000);
    // closed as junk → the plan stops
    await s360.setStage(ravi, id, "closed", "junk");
    expect((await get(id)).cadenceNextAt).toBeNull();
  });

  it("due steps show in My tasks", async () => {
    const { id } = await leads.createLead({ name: "Task Lead", mobile: "9000000010", source: "website", fromAd: true }, null);
    await s360.assignLead(owner, id, "u_sonu");
    await s360.markWhatsAppOpened(sonu, id, 1);
    await s360.logCall(sonu, id, "busy", null, null);
    const q = await s360.workQueue(sonu, 30, new Date(Date.now() + 25 * 3600_000));
    const row = q.find((x) => x.id === id)!;
    expect(row).toBeTruthy();
    expect(s360.bucketText(row)).toMatch(/Message 2 due|Follow-up due/);
  });
});
