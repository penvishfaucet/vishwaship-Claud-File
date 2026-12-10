import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Sales360 phases 4 + 5: quotations (profit guard, approval, rate link lifecycle), calendar, targets. Real SQL (PGlite).
const client = new PGlite();
const db = drizzle(client, { schema });
const emails: Array<{ to: string; vars: Record<string, string> }> = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => undefined }));
vi.mock("@/server/email/service", () => ({ sendEmail: async (e: { to: string; vars: Record<string, string> }) => { emails.push(e); return { status: "sent" }; } }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
// default margins: 15% on one courier, 20% on the rest → lowest 15%
vi.mock("@/server/rate-studio", () => ({ defaultMarginTable: async () => ({ dtdc: 1500, "*": 2000 }) }));

const lib = await import("@/lib/sales360-quote");
const tlib = await import("@/lib/sales360-targets");
const Q = await import("./quotes");
const cal = await import("./calendar");
const tgt = await import("./targets");
const s360 = await import("./core");
const leads = await import("@/server/crm/leads");
const links = await import("@/server/customer-rate-links");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const mgr = { userId: "u_mgr", role: "sales" as const, s360: "manager" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const sonu = { userId: "u_sonu", role: "sales" as const, s360: "executive" as const };
const quote = async (id: string) => (await db.select().from(schema.salesQuotes).where(eq(schema.salesQuotes.id, id)))[0];
const lead = async (id: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id)))[0];
const linkExists = async (id: string | null) => !!id && !!(await links.getCustomerRateLink(id));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([
    { id: "u_owner", kind: "staff", name: "Owner", email: "o@example.test", staffRole: "owner" },
    { id: "u_mgr", kind: "staff", name: "Meera", email: "m@example.test", staffRole: "sales" },
    { id: "u_ravi", kind: "staff", name: "Ravi", email: "r@example.test", staffRole: "sales" },
    { id: "u_sonu", kind: "staff", name: "Sonu", email: "s@example.test", staffRole: "sales" },
  ]);
  await db.insert(schema.salesReps).values({ userId: "u_mgr", isManager: true });
});

describe("profit guard (pure)", () => {
  const s = lib.DEFAULT_QUOTE_SETTINGS; // exec 0, manager 3 points, floor 5%
  const d = { dtdc: 1500, "*": 2000 };
  it("limits by role, owner approval above the limit, nobody below the minimum margin", () => {
    expect(lib.quoteGuard(0, "executive", d, s)).toEqual({ ok: true, needsApproval: false });
    expect(lib.quoteGuard(-100, "executive", d, s)).toEqual({ ok: true, needsApproval: true });
    expect(lib.quoteGuard(-300, "manager", d, s)).toEqual({ ok: true, needsApproval: false });
    expect(lib.quoteGuard(-500, "manager", d, s)).toEqual({ ok: true, needsApproval: true });
    expect(lib.quoteGuard(-1000, "owner", d, s)).toEqual({ ok: true, needsApproval: false }); // 15% - 10 = 5% = floor
    expect(lib.quoteGuard(-1001, "owner", d, s)).toMatchObject({ ok: false, reason: expect.stringMatching(/5% minimum margin.*10 points/) });
    expect(lib.quoteGuard(0, "finance", d, s).ok).toBe(false);
    expect(lib.cleanQuoteSettings({ execMaxBps: 500, mgrMaxBps: 100 })).toMatchObject({ execMaxBps: 500, mgrMaxBps: 500 }); // manager never below executive
  });
  it("weeks start Monday IST; targets cleaned; progress and ranking", () => {
    expect(lib.istDate(lib.weekStartIst("2026-12-11"))).toBe("2026-12-07"); // Friday → Monday 7 Dec
    expect(lib.istDate(lib.weekStartIst("2026-12-07"))).toBe("2026-12-07");
    expect(tlib.cleanTargets({ callsPerDay: -4, qualified: "10", conversions: 2.6, rechargePaise: "x" })).toEqual({ callsPerDay: 0, qualified: 10, conversions: 3, rechargePaise: 0 });
    expect(tlib.monthEnd("2026-12").toISOString()).toBe("2026-12-31T18:30:00.000Z");
    expect(tlib.overall({ qualified: 5, conversions: 30, rechargePaise: 0 }, { callsPerDay: 50, qualified: 10, conversions: 20, rechargePaise: 0 })).toBe(75);
    expect(tlib.rank([{ userId: "a", conversions: 1, rechargePaise: 9, progress: 1 }, { userId: "b", conversions: 2, rechargePaise: 0, progress: 0 }]).map((r) => r.userId)).toEqual(["b", "a"]);
  });
});

describe("quotations", () => {
  let leadId = "";
  it("standard rates: ready at once with a private rate link; lead moves to Quotation", async () => {
    leadId = (await leads.createLead({ name: "Rahul Sharma", company: "XYZ Fashion Hub", mobile: "9876500031", assignedTo: "u_ravi" }, "u_owner")).id;
    await expect(Q.createQuotation(ravi, leadId, { plan: "zone", origin: "0302", adjBps: 0 })).rejects.toThrow(/PIN/);
    const r = await Q.createQuotation(ravi, leadId, { plan: "zone", origin: "302001", adjBps: 0 });
    expect(r).toMatchObject({ number: expect.stringMatching(/^Q-\d{5}$/), needsApproval: false });
    const q = await quote(r.id);
    expect(q).toMatchObject({ status: "draft", plan: "zone", origin: "302001", adjBps: 0, approvedBy: "u_ravi" });
    expect(await linkExists(q.linkId)).toBe(true);
    expect((await links.getCustomerRateLink(q.linkId))).toMatchObject({ brand: "XYZ Fashion Hub", origin: "302001", plan: "zone", adjBps: 0 });
    expect((await lead(leadId)).stage).toBe("quotation");
    // another executive cannot see or send it
    await expect(Q.sendQuotation(sonu, r.id, "shared")).rejects.toMatchObject({ code: "not_found" });
    await Q.sendQuotation(ravi, r.id, "shared");
    expect((await quote(r.id)).status).toBe("sent");
    await expect(Q.closeQuotation(ravi, r.id, "lost")).rejects.toThrow(/why/);
    await Q.closeQuotation(ravi, r.id, "accepted");
    expect((await quote(r.id)).status).toBe("accepted");
    expect(await linkExists(q.linkId)).toBe(true); // an accepted client keeps the page
    expect((await lead(leadId)).stage).toBe("negotiation");
  });

  it("discount above the executive's limit waits for the owner; owner approves; below the floor nobody can", async () => {
    const r = await Q.createQuotation(ravi, leadId, { plan: "flat", origin: "302001", adjBps: -200 });
    expect(r.needsApproval).toBe(true);
    const q = await quote(r.id);
    expect(q).toMatchObject({ status: "pending_approval", linkId: null });
    expect(emails.some((e) => e.to === "o@example.test" && e.vars.lead_list.includes(r.number))).toBe(true);
    await expect(Q.createQuotation(ravi, leadId, { plan: "zone", origin: "302001", adjBps: 0 })).rejects.toThrow(/waiting/);
    await expect(Q.sendQuotation(ravi, r.id, "shared")).rejects.toThrow(/approval/);
    await expect(Q.decideQuotation(mgr, r.id, true)).rejects.toMatchObject({ code: "forbidden" });
    await Q.decideQuotation(owner, r.id, true);
    const ok = await quote(r.id);
    expect(ok).toMatchObject({ status: "draft", approvedBy: "u_owner" });
    expect((await links.getCustomerRateLink(ok.linkId))).toMatchObject({ plan: "flat", adjBps: -200 });
    await expect(Q.decideQuotation(owner, r.id, true)).rejects.toMatchObject({ code: "conflict" });
    await expect(Q.createQuotation(owner, leadId, { plan: "zone", origin: "302001", adjBps: -1100 })).rejects.toThrow(/minimum margin/);
    await expect(Q.createQuotation(mgr, leadId, { plan: "zone", origin: "302001", adjBps: -300 })).resolves.toMatchObject({ needsApproval: false });
    // withdraw: the page stops working
    await Q.closeQuotation(ravi, r.id, "withdrawn");
    expect(await linkExists(ok.linkId)).toBe(false);
  });

  it("expired quotations close and their rate page stops; only the owner sets the limits", async () => {
    const r = await Q.createQuotation(ravi, leadId, { plan: "net", origin: "302001", adjBps: 0, coverPct: 25 });
    const q = await quote(r.id);
    expect((await links.getCustomerRateLink(q.linkId))?.coverBps).toBe(2500);
    expect(await Q.sweepQuotes(new Date(Date.now() + 40 * 86400_000))).toBeGreaterThanOrEqual(1);
    expect((await quote(r.id)).status).toBe("expired");
    expect(await linkExists(q.linkId)).toBe(false);
    await expect(Q.saveQuoteSettings(mgr, { execMaxBps: 500 })).rejects.toMatchObject({ code: "forbidden" });
    expect(await Q.saveQuoteSettings(owner, { execMaxBps: 100, mgrMaxBps: 400, floorBps: 600, validDays: 10 })).toEqual({ execMaxBps: 100, mgrMaxBps: 400, floorBps: 600, validDays: 10 });
    expect((await Q.listQuotations(sonu)).length).toBe(0);
    expect((await Q.listQuotations(ravi)).length).toBeGreaterThanOrEqual(3);
  });
});

describe("calendar", () => {
  it("own events, managers plan for others, week shows events + follow-ups, one reminder 30 min before", async () => {
    const l = (await leads.createLead({ name: "Priya", mobile: "9876500041", assignedTo: "u_ravi" }, "u_owner")).id;
    const start = new Date(Date.now() + 20 * 60_000);
    await expect(cal.scheduleEvent(ravi, { kind: "lunch", startsAt: start })).rejects.toThrow(/call, meeting/);
    await expect(cal.scheduleEvent(ravi, { kind: "call", startsAt: start, userId: "u_sonu" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(cal.scheduleEvent(sonu, { kind: "call", startsAt: start, leadId: l })).rejects.toMatchObject({ code: "not_found" });
    const e1 = await cal.scheduleEvent(ravi, { kind: "meeting", startsAt: start, leadId: l, minutes: 45 });
    await cal.scheduleEvent(mgr, { kind: "demo", startsAt: new Date(Date.now() + 3 * 3600_000), userId: "u_sonu", title: "Demo for Sonu" });
    await s360.setFollowUp(ravi, l, new Date(Date.now() + 3600_000));
    const wr = await cal.week(ravi);
    expect(wr.items.map((i) => i.kind).sort()).toEqual(["followup", "meeting"]);
    expect(wr.items.find((i) => i.kind === "meeting")).toMatchObject({ title: "Meeting — Priya", leadId: l });
    expect((await cal.week(mgr)).items.map((i) => i.title)).toContain("Demo for Sonu");
    expect((await cal.week(mgr, undefined, "u_sonu")).items.map((i) => i.kind)).toEqual(["demo"]);
    const n0 = emails.length;
    expect(await cal.sweepReminders()).toBe(1);
    expect(emails.slice(n0).map((e) => e.to)).toEqual(["r@example.test"]);
    expect(await cal.sweepReminders()).toBe(0);
    await expect(cal.setEventStatus(sonu, e1, "done")).rejects.toMatchObject({ code: "not_found" });
    await cal.setEventStatus(ravi, e1, "done");
    await expect(cal.setEventStatus(ravi, e1, "cancelled")).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("targets", () => {
  it("managers set team default and personal targets; progress is counted from records", async () => {
    const m = tlib.monthOf();
    await expect(tgt.setTargets(ravi, m, null, { qualified: 5 })).rejects.toMatchObject({ code: "forbidden" });
    await tgt.setTargets(mgr, m, null, { callsPerDay: 20, qualified: 10, conversions: 4, rechargePaise: 10_000_000 });
    await tgt.setTargets(owner, m, "u_ravi", { callsPerDay: 50, qualified: 2, conversions: 1, rechargePaise: 5_000_000 });
    await tgt.setTargets(owner, m, "u_ravi", { callsPerDay: 40, qualified: 2, conversions: 1, rechargePaise: 5_000_000 }); // update, not a second row
    expect((await db.select().from(schema.salesTargets)).length).toBe(2);

    const x = (await leads.createLead({ name: "Karan", mobile: "9876500051", assignedTo: "u_ravi" }, "u_owner")).id;
    await s360.logCall(ravi, x, "interested", null, null);
    await s360.setStage(ravi, x, "qualified");
    await db.insert(schema.orgs).values({ id: "org_k", name: "Karan", businessName: "Karan Exports", salesUserId: "u_ravi" });
    await db.insert(schema.recharges).values([
      { id: "rc1", orgId: "org_k", amountPaise: 2_500_000, status: "credited", method: "razorpay", paidAt: new Date() },
      { id: "rc2", orgId: "org_k", amountPaise: 9_900_000, status: "failed", method: "razorpay" },
      { id: "rc3", orgId: "org_k", amountPaise: 1_000_000, status: "credited", method: "demo" },
    ]);
    await db.update(schema.crmLeads).set({ stage: "converted", stageChangedAt: new Date() }).where(eq(schema.crmLeads.id, x));
    const b = await tgt.board(ravi, m);
    expect(b.me).toMatchObject({ userId: "u_ravi", callsToday: 1, qualified: 2, conversions: 1, rechargePaise: 2_500_000, targets: { callsPerDay: 40, qualified: 2, own: true } });
    expect(b.me!.progress).toBe(83); // qualified 100% (the quoted lead counts too), conversions 100%, recharge 50%
    expect(b.rows.find((r) => r.userId === "u_sonu")?.targets).toMatchObject({ qualified: 10, own: false }); // team default
    expect(b.rows[0].userId).toBe("u_ravi");
  });
});
