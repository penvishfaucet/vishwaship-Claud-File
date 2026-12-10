import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Sales360 phase 1 on real SQL (in-memory PGlite, all migrations).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));

const s360 = await import("./core");
const leads = await import("@/server/crm/leads");
const lib = await import("@/lib/sales360");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const sonu = { userId: "u_sonu", role: "sales" as const, s360: "executive" as const };
const fin = { userId: "u_fin", role: "finance" as const, s360: "finance" as const };
const staff = (id: string, name: string, role: "sales" | "owner" | "finance") => db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });
const get = async (id: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id)))[0];
const setMode = (assignMode: "manual" | "round_robin" | "smart") => s360.saveS360Settings(owner, { assignMode, slaMinutes: 30 });

beforeAll(async () => {
  // an old-CRM lead that exists before the migration runs gets a stage, number and quality from the backfill
  await migrate(db, { migrationsFolder: "./migrations" });
  await staff("u_owner", "Owner", "owner"); await staff("u_ravi", "Ravi", "sales"); await staff("u_sonu", "Sonu", "sales"); await staff("u_fin", "Fin", "finance");
});

describe("Sales360 rules (pure)", () => {
  it("monthly orders are read, never invented", () => {
    expect(lib.parseMonthlyOrders("1,500")).toBe(1500);
    expect(lib.parseMonthlyOrders("1,001–3,000 orders")).toBe(1001);
    expect(lib.parseMonthlyOrders("50-200 parcels per day")).toBe(1500);
    expect(lib.parseMonthlyOrders("2k")).toBe(2000);
    expect(lib.parseMonthlyOrders("just starting")).toBeNull();
    expect(lib.parseMonthlyOrders(null)).toBeNull();
  });
  it("score 0-100 with reasons; junk is 0", () => {
    const hot = lib.leadScore({ quality: "hot", monthlyOrders: 3000, stage: "quotation", source: "referral", company: "X", email: "a@b.in", connectedAt: new Date(), lastWaInAt: new Date() });
    expect(hot.score).toBe(100);
    expect(hot.reasons.map((r) => r.label)).toContain("Replied on WhatsApp");
    expect(lib.leadScore({ quality: "junk", monthlyOrders: 5000 }).score).toBe(0);
    const cold = lib.leadScore({ quality: "cold", monthlyOrders: 10, callAttempts: 5 });
    expect(cold.score).toBe(0);
  });
  it("stage moves only forward; old status is derived", () => {
    expect(lib.forwardStage("quotation", "contacted")).toBe("quotation");
    expect(lib.forwardStage("assigned", "attempted")).toBe("attempted");
    expect(lib.forwardStage("converted", "lost")).toBe("converted");
    expect(lib.forwardStage("contacted", "lost")).toBe("lost");
    expect(lib.legacyStatus("negotiation")).toBe("interested");
    expect(lib.legacyStatus("lost", "not_interested")).toBe("not_interested");
    expect(lib.legacyStatus("kyc_pending")).toBe("signed_up");
    expect(lib.STAGES).toHaveLength(14);
  });
  it("follow-up presets in IST", () => {
    const now = new Date("2026-12-10T08:00:00Z"); // 1:30 PM IST
    expect(lib.presetTime("30m", now)!.toISOString()).toBe("2026-12-10T08:30:00.000Z");
    expect(lib.presetTime("tomorrow", now)!.toISOString()).toBe("2026-12-11T05:30:00.000Z"); // 11 AM IST
    expect(lib.presetTime("custom", now)).toBeNull();
    expect(lib.normEmail("  Rahul@Example.COM ")).toBe("rahul@example.com");
    expect(lib.normEmail("not-an-email")).toBeNull();
  });
});

describe("Sales360 on the CRM leads", () => {
  it("roles: owner, executive, finance, manager flag", async () => {
    expect(await s360.s360Role({ userId: "u_owner", role: "owner" })).toBe("owner");
    expect(await s360.s360Role({ userId: "u_ravi", role: "sales" })).toBe("executive");
    expect(await s360.s360Role({ userId: "u_fin", role: "finance" })).toBe("finance");
    expect(await s360.s360Role({ userId: "x", role: "readonly" })).toBeNull();
    await expect(s360.setRepManager(ravi, "u_sonu", true)).rejects.toThrow(/owner/);
    await s360.setRepManager(owner, "u_sonu", true);
    expect(await s360.s360Role({ userId: "u_sonu", role: "sales" })).toBe("manager");
    await s360.setRepManager(owner, "u_sonu", false);
  });

  it("new lead: number, stage, SLA, score; dedupe by mobile and by email", async () => {
    const a = await leads.createLead({ name: "Rahul Sharma", mobile: "+91 98765 43210", email: "Rahul@Example.com", volume: "1,500", source: "meta_form" }, null);
    const l = await get(a.id);
    expect(l.leadNo).toBeGreaterThanOrEqual(1001);
    expect(l.stage).toBe("new");
    expect(l.monthlyShipments).toBe(1500);
    expect(l.emailNorm).toBe("rahul@example.com");
    expect(l.score).toBeGreaterThan(0);
    expect(l.slaDueAt!.getTime() - l.createdAt.getTime()).toBeGreaterThan(29 * 60_000);
    expect((await leads.createLead({ name: "Same mobile", mobile: "9876543210" }, null)).existing).toBe(true);
    const byEmail = await leads.createLead({ name: "Same email", mobile: "9111111111", email: "rahul@example.com " }, null);
    expect(byEmail).toEqual({ id: a.id, existing: true });
  });

  it("smart / round-robin assignment with history; executives cannot assign or see others' leads", async () => {
    await setMode("smart");
    const x = await leads.createLead({ name: "Auto One", mobile: "9000000001" }, null);
    const y = await leads.createLead({ name: "Auto Two", mobile: "9000000002" }, null);
    const [lx, ly] = [await get(x.id), await get(y.id)];
    expect(new Set([lx.assignedTo, ly.assignedTo])).toEqual(new Set(["u_ravi", "u_sonu"])); // fewest open leads first
    expect(lx.stage).toBe("assigned");
    const hist = await db.select().from(schema.crmLeadAssignments).where(eq(schema.crmLeadAssignments.leadId, x.id));
    expect(hist[0].mode).toBe("smart");
    const mineX = lx.assignedTo === "u_ravi" ? ravi : sonu;
    const other = mineX === ravi ? sonu : ravi;
    await expect(s360.leadFor(other, x.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(s360.assignLead(mineX, x.id, other.userId)).rejects.toMatchObject({ code: "forbidden" });
    await expect(s360.addNote(fin, x.id, "hi")).rejects.toMatchObject({ code: "forbidden" });
    // manager reassigns: history keeps from → to
    await s360.assignLead(owner, x.id, other.userId, { reason: "Hindi speaker" });
    const h2 = await db.select().from(schema.crmLeadAssignments).where(eq(schema.crmLeadAssignments.leadId, x.id));
    expect(h2).toHaveLength(2);
    expect(h2.find((r) => r.reason === "Hindi speaker")).toMatchObject({ fromUserId: mineX.userId, toUserId: other.userId, byUserId: "u_owner" });
    // bulk: unassign then round robin
    await s360.bulkAssign(owner, [x.id, y.id], null, "manual");
    expect((await get(x.id)).stage).toBe("new");
    expect(await s360.bulkAssign(owner, [x.id, y.id], null, "round_robin")).toBe(2);
    await setMode("manual");
    const z = await leads.createLead({ name: "Manual mode", mobile: "9000000003" }, null);
    expect((await get(z.id)).assignedTo).toBeNull();
  });

  it("calls: no answer → attempted + retry; 5 misses → lost; invalid → junk; connected → contacted", async () => {
    const { id } = await leads.createLead({ name: "Caller", mobile: "9000000010", assignedTo: "u_ravi" }, "u_owner");
    const now = new Date("2026-12-10T06:00:00Z");
    const r1 = await s360.logCall(ravi, id, "no_answer", null, null, now);
    expect(r1.stage).toBe("attempted");
    expect(r1.next).not.toBeNull();
    let l = await get(id);
    expect(l.status).toBe("contacted");
    expect(l.slaDueAt).toBeNull();
    expect(l.firstContactAt).not.toBeNull();
    for (let i = 0; i < 4; i++) await s360.logCall(ravi, id, "busy", null, null, now);
    l = await get(id);
    expect(l).toMatchObject({ stage: "lost", lostReason: "no_response", status: "lost", nextFollowUpAt: null });

    const b = await leads.createLead({ name: "Wrong", mobile: "9000000011", assignedTo: "u_ravi" }, "u_owner");
    await s360.logCall(ravi, b.id, "wrong_number", null, null, now);
    expect(await get(b.id)).toMatchObject({ stage: "lost", lostReason: "invalid", quality: "junk", score: 0, temperature: "cold" });

    const c = await leads.createLead({ name: "Talker", mobile: "9000000012", assignedTo: "u_ravi", volume: "800" }, "u_owner");
    const fu = new Date("2026-12-10T11:00:00Z");
    await s360.logCall(ravi, c.id, "interested", "Needs COD rates", fu, now);
    l = await get(c.id);
    expect(l).toMatchObject({ stage: "qualified", status: "interested", lastCallOutcome: "interested" });
    expect(l.nextFollowUpAt!.toISOString()).toBe(fu.toISOString());
    expect(l.connectedAt).not.toBeNull();
  });

  it("stage rules: no hand-set customer stages, lost needs a reason, old status stays in sync", async () => {
    const { id } = await leads.createLead({ name: "Stager", mobile: "9000000020", assignedTo: "u_ravi" }, "u_owner");
    await expect(s360.setStage(ravi, id, "converted")).rejects.toThrow(/real signup/);
    await expect(s360.setStage(ravi, id, "lost")).rejects.toThrow(/why/);
    await s360.setStage(ravi, id, "quotation");
    expect(await get(id)).toMatchObject({ stage: "quotation", status: "interested" });
    await s360.setStage(ravi, id, "lost", "price");
    expect(await get(id)).toMatchObject({ stage: "lost", status: "lost", lostReason: "price" });
    await s360.setQuality(ravi, id, "hot");
    expect((await get(id)).temperature).toBe("hot");
  });

  it("reconcile: old-CRM status changes and real customer milestones (KYC, first verified recharge)", async () => {
    const { id } = await leads.createLead({ name: "Old page", mobile: "9000000030", assignedTo: "u_ravi" }, "u_owner");
    await db.update(schema.crmLeads).set({ status: "interested" }).where(eq(schema.crmLeads.id, id)); // changed by the old CRM page
    await db.insert(schema.orgs).values({ id: "org_w", name: "Won Co", businessName: "Won Co", kycStatus: "approved" });
    await db.update(schema.crmLeads).set({ status: "signed_up", stage: "registered", orgId: "org_w" }).where(eq(schema.crmLeads.id, (await leads.createLead({ name: "Won", mobile: "9000000031" }, "u_owner")).id));
    await s360.reconcile();
    expect((await get(id)).stage).toBe("qualified");
    const won = (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.orgId, "org_w")))[0];
    expect(won.stage).toBe("activated");
    await db.insert(schema.recharges).values({ id: "rc1", orgId: "org_w", amountPaise: 500_000, status: "payment_pending" });
    await s360.reconcile();
    expect((await get(won.id)).stage).toBe("activated"); // an unpaid request is not a conversion
    await db.update(schema.recharges).set({ status: "credited" }).where(eq(schema.recharges.id, "rc1"));
    await s360.reconcile();
    expect((await get(won.id)).stage).toBe("converted");
  });

  it("lists, search by lead number, queue order and KPIs respect the role", async () => {
    const all = await s360.listLeads(owner, { view: "all" });
    const mine = await s360.listLeads(ravi, { view: "all" });
    expect(all.total).toBeGreaterThan(mine.total);
    expect(mine.rows.every((r) => r.assignedTo === "u_ravi")).toBe(true);
    expect((await s360.listLeads(fin, { view: "all" })).total).toBe(0);
    const rahul = (await s360.listLeads(owner, { q: "rahul" })).rows[0];
    expect((await s360.listLeads(owner, { q: `#VS-${rahul.leadNo}` })).rows.map((r) => r.id)).toEqual([rahul.id]);
    expect((await s360.listLeads(owner, { q: "43210" })).rows.map((r) => r.id)).toContain(rahul.id);

    const due = await leads.createLead({ name: "Due now", mobile: "9000000040", assignedTo: "u_sonu" }, "u_owner");
    const fresh = await leads.createLead({ name: "Fresh", mobile: "9000000041", assignedTo: "u_sonu", volume: "3000" }, "u_owner");
    await db.update(schema.crmLeads).set({ nextFollowUpAt: new Date(Date.now() - 60_000), firstContactAt: new Date() }).where(eq(schema.crmLeads.id, due.id));
    const q = await s360.workQueue(sonu);
    expect(q[0].id).toBe(due.id);
    expect(q.map((l) => l.id)).toContain(fresh.id);
    expect(await s360.nextLeadId(sonu, due.id)).not.toBe(due.id);
    const k = await s360.kpis(owner);
    expect(k.total).toBe(all.total + 2);
    expect(k.byStage.converted).toBe(1);
    expect((await s360.teamTable(owner)).find((p) => p.id === "u_ravi")!.callsToday).toBeGreaterThanOrEqual(0);
    await expect(s360.teamTable(ravi)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("profile: duplicate mobile on another open lead is refused", async () => {
    const a = await leads.createLead({ name: "P1", mobile: "9000000050", assignedTo: "u_ravi" }, "u_owner");
    await leads.createLead({ name: "P2", mobile: "9000000051", assignedTo: "u_ravi" }, "u_owner");
    const base = { name: "P1", mobile: "9000000051", email: "", company: "", city: "", salesChannel: "", segment: "b2c", codNeed: "mostly", interest: "", volume: "", monthlyOrders: "1200", dailyOrders: "40" };
    await expect(s360.updateProfile(ravi, a.id, base)).rejects.toMatchObject({ code: "conflict" });
    await s360.updateProfile(ravi, a.id, { ...base, mobile: "9000000050" });
    const l = await get(a.id);
    expect(l).toMatchObject({ monthlyShipments: 1200, dailyOrders: 40, segment: "b2c", codNeed: "mostly" });
    expect(lib.requirementText(l)).toBe("B2C + COD");
  });
});
