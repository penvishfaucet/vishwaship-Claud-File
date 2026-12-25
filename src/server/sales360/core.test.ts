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
    const hot = lib.leadScore({ quality: "hot", monthlyOrders: 3000, stage: "interested", source: "referral", company: "X", email: "a@b.in", connectedAt: new Date(), lastWaInAt: new Date() });
    expect(hot.score).toBe(100);
    expect(hot.reasons.map((r) => r.label)).toContain("Replied on WhatsApp");
    expect(lib.leadScore({ quality: "junk", monthlyOrders: 5000 }).score).toBe(0);
    const cold = lib.leadScore({ quality: "cold", monthlyOrders: 10, callAttempts: 5 });
    expect(cold.score).toBe(0);
  });
  it("six steps + Closed; quotations move only forward; old status is derived", () => {
    expect(lib.STAGES.map((s) => s.key)).toEqual(["new", "potential", "follow_up", "interested", "recharge_pending", "converted", "closed"]);
    expect(lib.forwardStage("interested", "follow_up")).toBe("interested");
    expect(lib.forwardStage("new", "follow_up")).toBe("follow_up");
    expect(lib.forwardStage("converted", "closed")).toBe("converted");
    expect(lib.forwardStage("quotation", "potential")).toBe("follow_up"); // an old key in history is read as its new step
    expect(lib.legacyStatus("potential")).toBe("contacted");
    expect(lib.legacyStatus("closed", "not_interested")).toBe("not_interested");
    expect(lib.legacyStatus("closed", "junk")).toBe("lost");
    expect(lib.legacyStatus("recharge_pending")).toBe("signed_up");
    expect(lib.stageFromLegacy("contacted")).toBe("potential");
    expect(lib.S360_OUTCOMES.map((o) => o.label)).toEqual(["Connected", "Not answered", "Busy", "Call back later", "Invalid number"]);
  });
  it("follow-up presets in IST", () => {
    const now = new Date("2026-12-10T08:00:00Z"); // 1:30 PM IST
    expect(lib.presetTime("today", now)!.toISOString()).toBe("2026-12-10T11:30:00.000Z"); // later today = 5 PM IST
    expect(lib.presetTime("today", new Date("2026-12-10T11:00:00Z"))!.toISOString()).toBe("2026-12-10T13:00:00.000Z"); // after 3 PM: +2 h
    expect(lib.presetTime("tomorrow", now)!.toISOString()).toBe("2026-12-11T05:30:00.000Z"); // 11 AM IST
    expect(lib.presetTime("2d", now)!.toISOString()).toBe("2026-12-12T05:30:00.000Z");
    expect(lib.presetTime("7d", now)!.toISOString()).toBe("2026-12-17T05:30:00.000Z");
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
    const a = await leads.createLead({ name: "Rahul Sharma", mobile: "+91 98765 43210", email: "Rahul@Example.com", volume: "1,500", source: "meta_form", fromAd: true }, null);
    const l = await get(a.id);
    expect(l.leadNo).toBeGreaterThanOrEqual(1001);
    expect(l.stage).toBe("new");
    expect(l.monthlyShipments).toBe(1500);
    expect(l.emailNorm).toBe("rahul@example.com");
    expect(l.score).toBeGreaterThan(0);
    expect(l.slaDueAt!.getTime() - l.createdAt.getTime()).toBeGreaterThan(29 * 60_000);
    expect((await leads.createLead({ name: "Same mobile", mobile: "9876543210", fromAd: true }, null)).existing).toBe(true);
    const byEmail = await leads.createLead({ name: "Same email", mobile: "9111111111", email: "rahul@example.com ", fromAd: true }, null);
    expect(byEmail).toEqual({ id: a.id, existing: true });
  });

  it("smart / round-robin assignment with history; executives cannot assign or see others' leads", async () => {
    await setMode("smart");
    const x = await leads.createLead({ name: "Auto One", mobile: "9000000001", fromAd: true }, null);
    const y = await leads.createLead({ name: "Auto Two", mobile: "9000000002", fromAd: true }, null);
    const [lx, ly] = [await get(x.id), await get(y.id)];
    expect(new Set([lx.assignedTo, ly.assignedTo])).toEqual(new Set(["u_ravi", "u_sonu"])); // fewest open leads first
    expect(lx.stage).toBe("new"); // owner is not a step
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
    expect((await get(x.id)).assignedTo).toBeNull();
    expect(await s360.bulkAssign(owner, [x.id, y.id], null, "round_robin")).toBe(2);
    await setMode("manual");
    const z = await leads.createLead({ name: "Manual mode", mobile: "9000000003", fromAd: true }, null);
    expect((await get(z.id)).assignedTo).toBeNull();
  });

  it("an unanswered call moves New to Follow-up and nothing else (no auto-junk); invalid number → Closed; next step on the same screen", async () => {
    const { id } = await leads.createLead({ name: "Caller", mobile: "9000000010", assignedTo: "u_ravi" }, "u_owner");
    const now = new Date("2026-12-10T06:00:00Z");
    const r1 = await s360.logCall(ravi, id, "no_answer", null, null, now);
    expect(r1.stage).toBe("follow_up"); // called once: no longer "First call pending" (owner 2026-12-25)
    expect(r1.next).not.toBeNull(); // automatic retry time
    let l = await get(id);
    expect(l.slaDueAt).toBeNull();
    expect(l.firstContactAt).not.toBeNull();
    for (let i = 0; i < 6; i++) await s360.logCall(ravi, id, "busy", null, null, now);
    l = await get(id);
    expect(l).toMatchObject({ stage: "follow_up", callAttempts: 7 }); // never closed automatically
    // CRM 2.0: after 5 unanswered calls in a row a manager reviews the lead, no further automatic retry
    expect(l).toMatchObject({ nextFollowUpAt: null, nextAction: "review", naStreak: 7 });
    expect(l.reviewAt).not.toBeNull();

    const b = await leads.createLead({ name: "Wrong", mobile: "9000000011", assignedTo: "u_ravi" }, "u_owner");
    await s360.logCall(ravi, b.id, "wrong_number", null, null, now);
    expect(await get(b.id)).toMatchObject({ stage: "closed", lostReason: "invalid", score: 0, status: "lost", nextFollowUpAt: null });

    const c = await leads.createLead({ name: "Talker", mobile: "9000000012", assignedTo: "u_ravi", volume: "800" }, "u_owner");
    const fu = new Date("2026-12-10T11:00:00Z");
    const r3 = await s360.logCall(ravi, c.id, "info_sent", "Needs COD rates", fu, now, { stage: "potential" });
    expect(r3.stage).toBe("potential");
    l = await get(c.id);
    expect(l).toMatchObject({ stage: "potential", status: "contacted", lastCallOutcome: "info_sent" });
    const acts = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.leadId, c.id));
    expect(acts.map((x) => x.kind)).toEqual(expect.arrayContaining(["call", "status"]));
    await expect(s360.logCall(ravi, c.id, "info_sent", null, null, now, { stage: "closed" })).rejects.toThrow(/why/);
    expect(l.nextFollowUpAt!.toISOString()).toBe(fu.toISOString());
    expect(l.connectedAt).not.toBeNull();
  });

  it("Move Lead: any step in one click; Recharge Pending / Converted need the real account; Closed needs a reason; reopen", async () => {
    const { id } = await leads.createLead({ name: "Stager", mobile: "9000000020", assignedTo: "u_ravi" }, "u_owner");
    await expect(s360.setStage(ravi, id, "converted")).rejects.toThrow(/verified recharge/);
    await expect(s360.setStage(ravi, id, "recharge_pending")).rejects.toThrow(/KYC/);
    await expect(s360.setStage(ravi, id, "closed")).rejects.toThrow(/why/);
    await expect(s360.setStage(ravi, id, "closed", "price")).rejects.toThrow(/why/); // only the six close reasons
    await s360.setStage(ravi, id, "interested");
    expect(await get(id)).toMatchObject({ stage: "interested", status: "interested" });
    await s360.setStage(ravi, id, "potential"); // backwards is allowed too
    await s360.setStage(ravi, id, "closed", "not_interested");
    expect(await get(id)).toMatchObject({ stage: "closed", status: "not_interested", lostReason: "not_interested" });
    await s360.setStage(ravi, id, "follow_up"); // reactivation
    expect(await get(id)).toMatchObject({ stage: "follow_up", lostReason: null, status: "follow_up" });
    const audits = await db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, id));
    expect(audits.filter((x) => x.action === "sales360.stage")).toHaveLength(4);
    await s360.setQuality(ravi, id, "hot");
    expect((await get(id)).temperature).toBe("hot");
    await expect(s360.setQuality(ravi, id, "junk")).rejects.toThrow(/Hot/);
  });

  it("reconcile: old-CRM status changes and real customer milestones (KYC, first verified recharge)", async () => {
    const { id } = await leads.createLead({ name: "Old page", mobile: "9000000030", assignedTo: "u_ravi" }, "u_owner");
    await db.update(schema.crmLeads).set({ status: "interested" }).where(eq(schema.crmLeads.id, id)); // changed by the old CRM page
    await db.insert(schema.orgs).values({ id: "org_w", name: "Won Co", businessName: "Won Co", kycStatus: "approved" });
    await db.update(schema.crmLeads).set({ status: "signed_up", stage: "interested", orgId: "org_w" }).where(eq(schema.crmLeads.id, (await leads.createLead({ name: "Won", mobile: "9000000031" }, "u_owner")).id));
    await s360.reconcile();
    expect((await get(id)).stage).toBe("interested");
    const won = (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.orgId, "org_w")))[0];
    expect(won.stage).toBe("recharge_pending"); // KYC approved = account active
    await db.insert(schema.recharges).values({ id: "rc1", orgId: "org_w", amountPaise: 500_000, status: "payment_pending" });
    await s360.reconcile();
    expect((await get(won.id)).stage).toBe("recharge_pending"); // an unpaid request is not a conversion
    await db.insert(schema.recharges).values({ id: "rc0", orgId: "org_w", amountPaise: 100_000, method: "demo", status: "credited" });
    await s360.reconcile();
    expect((await get(won.id)).stage).toBe("recharge_pending"); // demo money is not a conversion
    await db.update(schema.recharges).set({ status: "credited" }).where(eq(schema.recharges.id, "rc1"));
    await s360.reconcile();
    expect(await get(won.id)).toMatchObject({ stage: "converted", firstRechargePaise: 500_000, status: "signed_up" });
    expect((await get(won.id)).convertedAt).not.toBeNull();
    await s360.reconcile(); // once only
    const conv = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "sales360.converted"));
    expect(conv.filter((x) => x.targetId === won.id)).toHaveLength(1);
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
    expect(lib.requirementText(l)).toBe("D2C / B2C parcels + COD");
  });
});
