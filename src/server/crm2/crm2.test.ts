import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, isNull, sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { DEFAULT_CRM2, cleanCrm2, deriveLife, fillVars, presetAt, reattemptAt, slotOf } from "@/lib/crm2";
import { DEFAULT_CRM_APP } from "@/lib/crm-app";

/** Acceptance test of the guided work (CRM 2.0 spec §44): assignment, Start Work, outcomes, follow-ups and the lifecycle from real portal records. */
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ ok: true }) }));
vi.mock("@/server/push/web-push", () => ({ sendToSubscriptions: async () => null }));

const core = await import("@/server/sales360/core");
const { createLead, sweepSignedUp } = await import("@/server/crm/leads");
const bulk = await import("@/server/crm-app/bulk");
const flow = await import("./flow");
const work = await import("./work");
const sync = await import("./sync");
const { listCounts } = await import("./lists");
const { control, funnelBy } = await import("./control");
const { previewImport, runImport } = await import("./import");

const L = schema.crmLeads, A = schema.crmActivities, N = schema.crmNotifications;
const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const, name: "Owner" };
const person = (id: string, name: string) => ({ userId: id, role: "sales" as const, s360: "executive" as const, name });
const ankit = person("u_a", "Ankit Kumar"), ravi = person("u_b", "Ravi"), sonu = person("u_c", "Sonu"), meena = person("u_d", "Meena");
const lead = async (id: string) => (await db.select().from(L).where(eq(L.id, id)))[0];
const acts = (id: string, kind: string) => db.select().from(A).where(and(eq(A.leadId, id), eq(A.kind, kind)));
let k = 0;
const key = () => `key-${String(++k).padStart(8, "0")}`;
let mob = 9820000000;
const newLead = async (name: string, to: string | null = "u_a") => (await createLead({ name, mobile: String(++mob), source: "manual", assignedTo: to }, "u_owner")).id;
/** A lead whose WhatsApp introduction is confirmed. */
const introduced = async (name: string, to = ankit) => { const id = await newLead(name, to.userId); await flow.recordMessage(to, id, "intro", "confirmed"); return id; };
const account = async (id: string, kyc: "not_started" | "pending" | "approved" | "changes_requested" | "rejected" = "not_started", mobile?: string) => {
  await db.insert(schema.orgs).values({ id, name: id, businessName: `${id} Traders`, kycStatus: kyc });
  await db.insert(schema.users).values({ id: `u_${id}`, kind: "customer", name: id, orgId: id, mobile: mobile ?? null, email: `${id}@example.test` });
};
const setKyc = (org: string, kycStatus: "pending" | "approved" | "changes_requested") => db.update(schema.orgs).set({ kycStatus }).where(eq(schema.orgs.id, org));
const recharge = (id: string, orgId: string, status: string, method = "razorpay") => db.insert(schema.recharges).values({ id, orgId, amountPaise: 200000, method, status, paidAt: new Date() } as never);
const shipment = async (id: string, orgId: string, at = new Date()) => {
  await db.execute(sql`set session_replication_role = replica`); // no full order needed for this test
  await db.insert(schema.shipments).values({ id, orgId, orderId: `o_${id}`, status: "booked", createdAt: at, providerAccountId: "p", provider: "mock", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "confirmed", quoteId: "q", sellPaise: 100, costPaise: 90, chargeableWeightGrams: 500 } as never);
  await db.execute(sql`set session_replication_role = default`);
};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const p of [owner, ankit, ravi, sonu, meena]) await db.insert(schema.users).values({ id: p.userId, kind: "staff", name: p.name, email: `${p.userId}@example.test`, staffRole: p.role, mobile: p === ankit ? "9811111111" : null });
});

describe("rules", () => {
  const H = DEFAULT_CRM_APP, S = DEFAULT_CRM2;
  const ist = (s: string) => new Date(`${s}+05:30`);
  it("re-attempt and one-tap times respect the working hours", () => {
    const wed = ist("2026-12-16T12:00:00"); // Wednesday
    expect(reattemptAt("busy", S, H, wed)).toEqual(ist("2026-12-16T13:00:00"));
    expect(reattemptAt("not_answered", S, H, wed)).toEqual(ist("2026-12-16T15:00:00"));
    expect(reattemptAt("not_answered", S, H, ist("2026-12-16T17:30:00"))).toEqual(ist("2026-12-17T11:00:00"));
    expect(reattemptAt("switched_off", S, H, wed)).toEqual(ist("2026-12-17T11:00:00"));
    expect(reattemptAt("not_reachable", S, H, ist("2026-12-19T12:00:00"))).toEqual(ist("2026-12-21T11:00:00")); // Saturday → Monday
    expect(presetAt("evening", H, S, wed)).toEqual(ist("2026-12-16T17:30:00"));
    expect(presetAt("evening", H, S, ist("2026-12-16T18:30:00"))).toEqual(ist("2026-12-17T11:00:00"));
    expect(presetAt("tomorrow_pm", H, S, wed)).toEqual(ist("2026-12-17T15:00:00"));
  });
  it("the lifecycle is the same whatever order the events arrive in", () => {
    const x = { stage: "converted", firstContactAt: new Date(), signupLinkAt: new Date(), reviewAt: null, life: "recharge_pending", lifeAt: new Date() };
    const acc = (kyc: string, recharged: boolean, days?: number) => ({ kyc, recharged, shipments: days === undefined ? 0 : 1, lastShipmentAt: days === undefined ? null : new Date(Date.now() - days * 86400_000) });
    expect(deriveLife({ ...x, account: acc("pending", true, 1) }, S)).toBe("active"); // first shipment seen before the KYC event
    expect(deriveLife({ ...x, account: acc("approved", true) }, S)).toBe("first_booking");
    expect(deriveLife({ ...x, account: acc("approved", false) }, S)).toBe("recharge_pending");
    expect(deriveLife({ ...x, account: acc("rejected", false) }, S)).toBe("kyc_fix");
    expect(deriveLife({ ...x, account: acc("approved", true, 20) }, S)).toBe("inactive");
    expect(deriveLife({ ...x, life: "inactive", account: acc("approved", true, 0) }, S)).toBe("reactivated");
    expect(deriveLife({ ...x, stage: "closed", account: null }, S)).toBe("closed");
  });
  it("settings are cleaned, unknown values use the defaults; templates leave no empty gaps", () => {
    const c = cleanCrm2({ maxAttempts: 999, queue: ["new", "bogus"], reattempt: { busy: { hours: 2 } }, messages: { intro: "x" } });
    expect(c.maxAttempts).toBe(20); expect(c.queue[0]).toBe("new"); expect(c.queue).toHaveLength(DEFAULT_CRM2.queue.length); expect(c.reattempt.busy.hours).toBe(2); expect(c.messages.intro).toBe(DEFAULT_CRM2.messages.intro);
    expect(fillVars("Hello {customer_name}, {x}", {})).toBe("Hello, {x}");
  });
});

describe("assignment and Start Work", () => {
  it("100 unassigned leads → 4 salespeople, 25 each", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) ids.push(await newLead(`Bulk ${i}`, null));
    expect((await listCounts(owner, { keys: ["unassigned"] })).unassigned).toBe(100);
    const job = await bulk.bulkStart(owner, { ids, mode: "equal", to: ["u_a", "u_b", "u_c", "u_d"], reason: "test" } as never) as { id: string };
    for (let i = 0; i < 20; i++) await bulk.bulkStep(job.id, owner);
    const r = await db.select({ u: L.assignedTo, n: sql<number>`count(*)::int` }).from(L).groupBy(L.assignedTo);
    expect(r.map((x) => [x.u, Number(x.n)]).sort()).toEqual([["u_a", 25], ["u_b", 25], ["u_c", 25], ["u_d", 25]]);
  }, 60_000);

  it("one customer at a time: save opens the next one, the place is kept, a double tap saves once", async () => {
    const w1 = await work.startWork(ankit, "all");
    expect(w1).toMatchObject({ index: 1, total: 25, done: 0 });
    expect((await work.nextWork(ankit)).leadId).toBe(w1.leadId); // browser closed and opened again
    expect((await work.startWork(ankit, "all")).leadId).toBe(w1.leadId);
    const id = w1.leadId!;
    // the introduction comes first; opening WhatsApp is not "sent"
    await flow.recordMessage(ankit, id, "intro", "opened");
    expect((await flow.flowLead(ankit, id)).introDone).toBe(false);
    expect((await lead(id)).life).toBe("new");
    await expect(flow.saveWork(ankit, { key: key(), leadId: id, result: "not_answered" })).rejects.toThrow(/introduction/);
    await flow.recordMessage(ankit, id, "intro", "confirmed");
    const K = key();
    const [x, y] = await Promise.allSettled([flow.saveWork(ankit, { key: K, leadId: id, result: "not_answered" }), flow.saveWork(ankit, { key: K, leadId: id, result: "not_answered" })]);
    expect([x.status, y.status]).toContain("fulfilled");
    expect((await flow.saveWork(ankit, { key: K, leadId: id, result: "not_answered" })).ok).toBe(true); // retry after lost internet
    expect((await lead(id)).callAttempts).toBe(1);
    expect(await acts(id, "call")).toHaveLength(1);
    const w2 = await work.nextWork(ankit);
    expect(w2.leadId).not.toBe(id);
    expect(w2).toMatchObject({ index: 2, total: 25, done: 1, prev: id });
    await expect(work.skipWork(ankit, w2.leadId!, "nope", "")).rejects.toThrow(/why/);
    const w3 = await work.skipWork(ankit, w2.leadId!, "in_meeting", "");
    expect(w3).toMatchObject({ index: 3, skipped: 1 });
    expect((await work.returnSkipped(ankit)).skipped).toBe(0);
  });

  it("a customer who wrote on WhatsApp comes first once, then the next lead opens", async () => {
    const p = person("u_w", "Wasim");
    await db.insert(schema.users).values({ id: p.userId, kind: "staff", name: p.name, email: "w@example.test", staffRole: p.role });
    const [a1, b1, c1] = [await introduced("Wrote one", p), await introduced("Wrote two", p), await introduced("Quiet", p)];
    const wrote = (id: string, at: Date) => db.update(L).set({ waUnread: 1, lastWaInAt: at }).where(eq(L.id, id));
    await wrote(a1, new Date(Date.now() - 120_000)); await wrote(b1, new Date(Date.now() - 60_000));
    const save = (id: string, result: string, remark = "") => flow.saveWork(p, { leadId: id, key: key(), result, remark } as never);
    const first = (await work.startWork(p, "all")).leadId!;
    expect([a1, b1]).toContain(first);
    await save(first, "interested", "Told the COD charges");
    expect((await lead(first)).waUnread).toBe(0); // answered on the call
    const second = (await work.nextWork(p)).leadId!;
    expect(second).toBe(first === a1 ? b1 : a1);
    await save(second, "not_answered");
    expect((await lead(second)).waUnread).toBe(1); // not answered yet, but it must not block the list
    expect((await work.nextWork(p)).leadId).toBe(c1);
    await save(c1, "busy");
    expect((await work.nextWork(p)).leadId).toBeNull();
    await wrote(first, new Date()); // writes again: comes back
    expect((await work.nextWork(p)).leadId).toBe(first);
    await flow.recordMessage(p, first, "chat", "confirmed");
    expect((await lead(first)).waUnread).toBe(0);
  });
  it("an executive never reaches another person's lead", async () => {
    const id = await newLead("Private", "u_b");
    await expect(flow.flowLead(ankit, id)).rejects.toThrow(/not found/);
    await expect(flow.saveWork(ankit, { key: key(), leadId: id, result: "busy" })).rejects.toThrow(/not found/);
    await expect(flow.setLife(ankit, id, "potential", "because")).rejects.toThrow(/manager/);
    await expect(control(ankit)).rejects.toThrow(/manager/);
  });
});

describe("outcomes and follow-ups", () => {
  it("busy → a re-attempt; the lead keeps its step; after the last attempt a manager reviews it", async () => {
    const id = await introduced("Busy One");
    await flow.saveWork(ankit, { key: key(), leadId: id, result: "interested", remark: "Ships 200 a month", preset: "2d" });
    expect(await lead(id)).toMatchObject({ stage: "potential", life: "potential", nextAction: "decision" });
    const r = await flow.saveWork(ankit, { key: key(), leadId: id, result: "busy" });
    expect(r.nextFollowUpAt).toBeTruthy();
    expect(await lead(id)).toMatchObject({ stage: "potential", life: "potential", nextAction: "reattempt", lastCallResult: "busy", naStreak: 1 });
    for (let i = 0; i < 4; i++) await flow.saveWork(ankit, { key: key(), leadId: id, result: "switched_off" });
    expect(await lead(id)).toMatchObject({ stage: "potential", life: "review", naStreak: 5, nextFollowUpAt: null });
    await flow.retryReview(owner, id);
    expect(await lead(id)).toMatchObject({ life: "potential", naStreak: 0, nextAction: "call" });
  });
  it("callback tomorrow 11 AM shows the earlier discussion; moving it needs a reason", async () => {
    const id = await introduced("Callback One");
    await expect(flow.saveWork(ankit, { key: key(), leadId: id, result: "callback", remark: "In a meeting" })).rejects.toThrow(/when/);
    await expect(flow.saveWork(ankit, { key: key(), leadId: id, result: "callback", preset: "tomorrow_am" })).rejects.toThrow(/remark/);
    await flow.saveWork(ankit, { key: key(), leadId: id, result: "callback", remark: "Call when the owner is back", preset: "tomorrow_am" });
    const v = await flow.flowLead(ankit, id);
    expect(v.nextFollowUpAt!.toISOString()).toMatch(/T05:30:00/);
    expect(v.talks[0].body).toContain("owner is back");
    expect(v.nextLabel).toMatch(/customer asked/);
    await expect(flow.reschedule(ankit, id, { preset: "2d", reason: "" })).rejects.toThrow(/why/);
    await flow.reschedule(ankit, id, { preset: "2d", reason: "customer_asked" });
    expect((await lead(id)).fuReschedules).toBe(1);
  });
  it("an overdue follow-up stays overdue until it is worked", async () => {
    const id = await introduced("Late One");
    await db.update(L).set({ nextFollowUpAt: new Date(Date.now() - 2 * 86400_000), nextAction: "callback" }).where(eq(L.id, id));
    const f = await work.followUps(ankit, "overdue");
    expect(f.rows.map((r) => r.id)).toContain(id);
    expect((await work.home(ankit)).plan.buckets.find((b) => b.key === "overdue")?.n).toBeGreaterThan(0);
  });
  it("wrong number closes a lead but never a customer with an account; do not contact stops the messages", async () => {
    const a = await introduced("Wrong One");
    expect((await flow.saveWork(ankit, { key: key(), leadId: a, result: "invalid_number" })).closed).toBe(true);
    expect(await lead(a)).toMatchObject({ stage: "closed", lostReason: "invalid", life: "closed", nextAction: null });
    const b = await introduced("Wrong Two");
    await account("org_wrong"); await db.update(L).set({ orgId: "org_wrong" }).where(eq(L.id, b));
    await flow.saveWork(ankit, { key: key(), leadId: b, result: "wrong_number" });
    const l = await lead(b);
    expect(l.stage).not.toBe("closed"); expect(l.nextAction).toBe("fix_number");
    const c = await introduced("Dnc One");
    await flow.saveWork(ankit, { key: key(), leadId: c, result: "dnc", remark: "Asked us to stop" });
    expect(await flow.flowLead(ankit, c)).toMatchObject({ quiet: true, tel: "", wa: "" });
    await expect(flow.recordMessage(ankit, c, "signup", "opened")).rejects.toThrow(/not to be contacted/);
    await expect(flow.restoreLead(ankit, a, "again")).rejects.toThrow(/manager/);
    await flow.restoreLead(owner, a, "New number received");
    expect(await lead(a)).toMatchObject({ stage: "follow_up", life: "contacted", nextAction: "call" });
  });
  it("the same person enquiring again goes into the old history, never a second lead", async () => {
    const id = await introduced("Again One");
    await flow.junkLead(ankit, id, "not_interested", "");
    const l = await lead(id);
    const r = await createLead({ name: "Again", mobile: l.mobile, source: "website" }, null);
    expect(r).toEqual({ id, existing: true });
    expect(await lead(id)).toMatchObject({ stage: "new", life: "contacted", nextAction: "call", assignedTo: "u_a" });
    expect(await acts(id, "form")).toHaveLength(1);
  });
});

describe("the customer's real account moves the lead", () => {
  let id = "";
  it("registration link → account pending; an independent sign-up closes that task", async () => {
    id = await introduced("Journey One");
    await flow.saveWork(ankit, { key: key(), leadId: id, result: "link_requested", remark: "Wants to register" });
    await flow.recordMessage(ankit, id, "signup", "opened");
    expect((await lead(id)).life).toBe("potential");
    await flow.recordMessage(ankit, id, "signup", "confirmed");
    expect(await lead(id)).toMatchObject({ life: "account_pending", nextAction: "check_signup" });
    await account("org_j", "not_started", (await lead(id)).mobile!);
    await sweepSignedUp(); await core.reconcile(); await sync.sweepLife(new Date(), true);
    expect(await lead(id)).toMatchObject({ orgId: "org_j", life: "kyc_pending", nextAction: "kyc_help", stage: "interested" });
  });
  it("KYC submitted: nothing to ask; approved → recharge pending", async () => {
    await setKyc("org_j", "pending"); await sync.sweepLife(new Date(), true);
    expect(await lead(id)).toMatchObject({ life: "kyc_review", nextAction: "kyc_wait", nextFollowUpAt: null });
    await setKyc("org_j", "changes_requested"); await sync.sweepLife(new Date(), true);
    expect(await lead(id)).toMatchObject({ life: "kyc_fix", nextAction: "kyc_fix" });
    await setKyc("org_j", "approved"); await core.reconcile(); await sync.sweepLife(new Date(), true);
    expect(await lead(id)).toMatchObject({ life: "recharge_pending", nextAction: "recharge_help", stage: "recharge_pending" });
    // the customer does not pick up: the step stays
    await flow.saveWork(ankit, { key: key(), leadId: id, result: "not_answered" });
    expect(await lead(id)).toMatchObject({ life: "recharge_pending", lastCallResult: "not_answered", nextAction: "reattempt" });
  });
  it("failed, pending and demo payments never convert; a credited recharge does, once", async () => {
    await recharge("r1", "org_j", "failed"); await recharge("r2", "org_j", "created"); await recharge("r3", "org_j", "credited", "demo");
    await core.reconcile(); await sync.sweepLife(new Date(), true);
    expect((await lead(id)).stage).toBe("recharge_pending");
    await recharge("r4", "org_j", "credited");
    await Promise.all([core.reconcile(), core.reconcile()]);
    await sync.sweepLife(new Date(), true); await sync.sweepLife(new Date(), true);
    const l = await lead(id);
    expect(l).toMatchObject({ stage: "converted", life: "first_booking", nextAction: "first_booking", firstRechargePaise: 200000 });
    expect(l.nextFollowUpAt).toBeTruthy();
    expect((await acts(id, "status")).filter((a) => a.body?.includes("→ Converted"))).toHaveLength(1);
  });
  it("first shipment → active customer, told once; 20 quiet days → inactive; a new one → reactivated", async () => {
    await shipment("s1", "org_j");
    for (let i = 0; i < 3; i++) await sync.sweepLife(new Date(), true);
    expect(await lead(id)).toMatchObject({ life: "active", nextAction: "retention", stage: "converted" });
    expect(await db.select().from(N).where(and(eq(N.userId, "u_a"), eq(N.title, "First shipment booked 🎉")))).toHaveLength(1);
    const later = new Date(Date.now() + 20 * 86400_000);
    await sync.sweepLife(later, true);
    expect(await lead(id)).toMatchObject({ life: "inactive", nextAction: "winback" });
    await shipment("s2", "org_j", later); await sync.sweepLife(later, true);
    expect((await lead(id)).life).toBe("reactivated");
  });
  it("a transfer keeps the whole history; the new owner sees it", async () => {
    const before = (await db.select().from(A).where(eq(A.leadId, id))).length;
    await core.assignLead(owner, id, "u_d", { reason: "On leave" });
    const v = await flow.flowLead(meena, id);
    expect(v.talks.length).toBeGreaterThan(0);
    expect((await db.select().from(A).where(eq(A.leadId, id))).length).toBe(before + 1);
    await expect(flow.flowLead(ankit, id)).rejects.toThrow(/not found/);
  });
  it("a manual step is kept until the real account says more, and can be switched back", async () => {
    const m = await introduced("Manual One");
    await expect(flow.setLife(owner, m, "active", "please")).rejects.toThrow(/real account/);
    await flow.setLife(owner, m, "account_pending", "Told us on the phone");
    await core.recompute(m);
    expect((await lead(m)).life).toBe("account_pending");
    await flow.clearLife(owner, m);
    expect((await lead(m)).life).toBe("contacted");
    await flow.setLife(owner, m, "potential", "Good customer");
    await account("org_m", "approved"); await flow.linkAccount(owner, m, "org_m@example.test");
    expect(await lead(m)).toMatchObject({ life: "recharge_pending", lifeHold: null });
  });
});

describe("plan, control, import", () => {
  it("the plan counts every customer once and the counters open the same leads", async () => {
    const p = await work.planner("u_b");
    expect(p.total).toBe(p.left + p.done);
    expect(p.buckets.reduce((s, b) => s + b.n, 0)).toBe(p.left);
    const c = await listCounts(ankit);
    expect(c.unassigned).toBeUndefined();
    const { rows, total } = await core.listLeads(ankit, { list: "potential" });
    expect(total).toBe(c.potential); expect(rows.every((r) => r.assignedTo === "u_a" && r.life === "potential")).toBe(true);
    expect(slotOf({ ...(await lead((await introduced("X")))), nextFollowUpAt: null }, DEFAULT_CRM2)).toEqual({ when: "now", bucket: "no_next" });
  });
  it("control centre, day summary and funnel come from records", async () => {
    await db.update(L).set({ createdAt: new Date(Date.now() - 3600_000) }).where(eq(L.id, await newLead("Nobody's", null)));
    const c = await control(owner);
    expect(c.alerts.map((x) => x.key)).toContain("late_unassigned");
    expect(c.rows.find((r) => r.id === "u_a")!.calls).toBeGreaterThan(5);
    const d = await work.daySummary(owner, "u_a", "");
    expect(d.reported.calls).toBe(c.rows.find((r) => r.id === "u_a")!.calls);
    await expect(work.daySummary(ravi, "u_a", "")).rejects.toThrow(/manager/);
    const f = await funnelBy(owner, "person", "month");
    expect(f.rows.reduce((s, r) => s + r.v[0], 0)).toBe((await db.select().from(L)).length);
    expect((await funnelBy(sonu, "person", "month")).rows).toHaveLength(1);
  });
  it("import checks every row and adds only new people, unassigned", async () => {
    const known = (await db.select().from(L).where(isNull(L.orgId)).limit(1))[0];
    const csv = `Name,Mobile No,Company,City\n"Kumar, Anil",98300 00001,Anil Stores,Haridwar\nSame,+91 9830000001,,\nOld,${known.mobile},,\nBad,12345,,\n`;
    const file = { name: "list.csv", data: Buffer.from(csv) };
    await expect(previewImport(ankit, file)).rejects.toThrow(/manager/);
    expect((await previewImport(owner, file)).counts).toEqual({ new: 1, exists: 1, repeat: 1, error: 1 });
    expect(await runImport(owner, file, "Expo list")).toEqual({ made: 1, existing: 0, skipped: 3 });
    expect((await db.select().from(L).where(eq(L.mobile, "9830000001")))[0]).toMatchObject({ name: "Kumar, Anil", source: "import", campaign: "Expo list", assignedTo: null, life: "new" });
    expect((await runImport(owner, file, "")).made).toBe(0);
  });
});
