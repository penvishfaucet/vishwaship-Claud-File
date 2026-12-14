import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

/**
 * Acceptance test for the six-step workflow (owner 2026-12-11): 10 leads through the real /start ad form
 * (3 manufacturer, 3 D2C, 2 courier, 2 traders who ship manually), filters, the full journey to Converted,
 * commission beneficiary kept apart from the lead owner, no duplicates, counts, XLSX export and the analytics.
 */
const client = new PGlite();
const db = drizzle(client, { schema });
const mails: Array<{ to: string; dedupeKey?: string; vars: Record<string, string> }> = [];
let actor: { userId: string; role: string; s360: string; name: string } | null = null;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));
vi.mock("@/server/security/rate-limit", () => ({ rateLimit: async () => ({ ok: true }), clientIp: () => "203.0.113.9" }));
vi.mock("@/server/marketing/meta-capi", () => ({ sendCapiLead: async () => null }));
vi.mock("@/server/email/service", () => ({ sendEmail: async (m: { to: string; dedupeKey?: string; vars: Record<string, string> }) => { mails.push(m); return { ok: true }; } }));
vi.mock("@/server/sales360/actor", () => ({ apiActor: async () => actor, pageActor: async () => actor }));

const s360 = await import("./core");
const work = await import("./work");
const rep = await import("./reports");
const form = await import("@/app/api/start/lead/route");
const exportRoute = await import("@/app/api/admin/sales360/export/route");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const sonu = { userId: "u_sonu", role: "sales" as const, s360: "executive" as const };
const staff = (id: string, name: string, role: "sales" | "owner") => db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });
const L = schema.crmLeads;
const byName = async (name: string) => (await db.select().from(L).where(eq(L.name, name)))[0];
const submit = (b: Record<string, string>) => form.POST(new Request("http://x/api/start/lead", { method: "POST", body: JSON.stringify({ volume: "200-500", weight: "under10", channel: "shopify", utmCampaign: "Dec D2C", ...b }) }));

const FORM = [
  { name: "Mfg One", mobile: "9810000001", business: "manufacturer", weight: "over10", channel: "manual", utmCampaign: "Dec Manufacturer" },
  { name: "Mfg Two", mobile: "9810000002", business: "manufacturer", weight: "over10", channel: "website", utmCampaign: "Dec Manufacturer" },
  { name: "Mfg Three", mobile: "9810000003", business: "manufacturer", weight: "under10", channel: "shopify", utmCampaign: "Dec Manufacturer" },
  { name: "D2C One", mobile: "9810000004", business: "d2c", channel: "shopify" },
  { name: "D2C Two", mobile: "9810000005", business: "d2c", channel: "social" },
  { name: "D2C Three", mobile: "9810000006", business: "d2c", channel: "shopify" },
  { name: "Courier One", mobile: "9810000007", business: "courier", weight: "over10", channel: "manual", utmCampaign: "Dec Courier" },
  { name: "Courier Two", mobile: "9810000008", business: "courier", channel: "website", utmCampaign: "Dec Courier" },
  { name: "Trader One", mobile: "9810000009", business: "trader", channel: "manual" },
  { name: "Trader Two", mobile: "9810000010", business: "trader", weight: "over10", channel: "manual" },
];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await staff("u_owner", "Owner", "owner"); await staff("u_ravi", "Ravi", "sales"); await staff("u_sonu", "Sonu", "sales");
  await s360.saveS360Settings(owner, { assignMode: "round_robin", slaMinutes: 30 });
});

describe("Sales360 six steps — acceptance (10 form leads)", () => {
  it("form leads are classified automatically, once each, and land in New Leads", async () => {
    for (const f of FORM) expect((await submit(f)).status).toBe(200);
    expect((await submit(FORM[3])).status).toBe(200); // the same person again: no second lead
    const all = await db.select().from(L);
    expect(all).toHaveLength(10);
    expect(all.every((l) => l.stage === "new" && l.classifiedAt && l.assignedTo)).toBe(true);
    expect(await byName("Mfg One")).toMatchObject({ businessType: "manufacturer", sellChannel: "manual", segment: "b2b" });
    expect(await byName("D2C Two")).toMatchObject({ businessType: "d2c", sellChannel: "social", segment: "b2c" });
    // a lead typed in by staff with no form answers → not specified (never guessed)
    const { createLead } = await import("@/server/crm/leads");
    const m = await createLead({ name: "Walk-in", mobile: "9810000099", source: "manual", assignedTo: "u_ravi" }, "u_owner");
    expect((await db.select().from(L).where(eq(L.id, m.id)))[0]).toMatchObject({ businessType: null, sellChannel: null, segment: null });
    await db.delete(schema.crmActivities).where(eq(schema.crmActivities.leadId, m.id));
    await db.delete(schema.crmLeadAssignments).where(eq(schema.crmLeadAssignments.leadId, m.id));
    await db.delete(L).where(eq(L.id, m.id));
  });

  it("the two filters work together in every step, with counts per tab", async () => {
    const c = (f: Record<string, string>) => s360.stageCounts(owner, f);
    expect((await c({})).new).toBe(10);
    expect((await c({ biz: "b:manufacturer" })).new).toBe(3);
    expect((await c({ biz: "b:d2c" })).new).toBe(3);
    expect((await c({ biz: "b:courier" })).new).toBe(2);
    expect((await c({ biz: "c:manual" })).new).toBe(4); // a lead shows in its business type AND its channel
    expect((await c({ ship: "b2b" })).new).toBe(4);
    expect((await c({ biz: "b:manufacturer", ship: "b2b" })).new).toBe(2);
    expect((await c({ ship: "none" })).new ?? 0).toBe(0);
    expect((await s360.listLeads(owner, { stage: "new", biz: "b:courier", ship: "b2b" })).rows.map((r) => r.name)).toEqual(["Courier One"]);
  });

  it("full journey: New → Potential → Follow-up → Interested → Recharge Pending → Converted, from real records", async () => {
    const lead = await byName("Mfg One");
    const me = lead.assignedTo === "u_ravi" ? ravi : sonu;
    const now = new Date();
    // call + next step on the same screen, follow-up tomorrow
    await s360.logCall(me, lead.id, "info_sent", "Needs B2B rates from Surat", null, now, { stage: "potential" });
    await s360.setStage(me, lead.id, "follow_up");
    const tomorrow = (await import("@/lib/sales360")).presetTime("tomorrow")!; // 11 AM IST tomorrow, whatever the clock says now
    await s360.setFollowUp(me, lead.id, tomorrow);
    expect((await s360.listLeads(owner, { stage: "follow_up", fu: "tomorrow" })).rows.map((r) => r.id)).toEqual([lead.id]);
    expect((await s360.listLeads(owner, { stage: "follow_up", fu: "overdue" })).total).toBe(0);
    await s360.setStage(me, lead.id, "interested");
    await expect(s360.setStage(me, lead.id, "recharge_pending")).rejects.toThrow(/account/);
    await expect(s360.setStage(me, lead.id, "converted")).rejects.toThrow(/verified recharge/);
    // the customer signs up (account owner for commission is Sonu — kept apart from the lead owner)
    await db.insert(schema.orgs).values({ id: "org_m1", name: "Mfg One", businessName: "Mfg One Pvt Ltd", kycStatus: "pending", salesUserId: "u_sonu" });
    await db.update(L).set({ orgId: "org_m1" }).where(eq(L.id, lead.id));
    await s360.reconcile();
    expect((await byName("Mfg One")).stage).toBe("interested");
    let [card] = await work.workCards(owner, [await byName("Mfg One")], new Map(), "");
    expect(card.account).toMatchObject({ registered: true, kyc: "pending", activated: false });
    await db.update(schema.orgs).set({ kycStatus: "approved" }).where(eq(schema.orgs.id, "org_m1"));
    await s360.reconcile();
    expect((await byName("Mfg One")).stage).toBe("recharge_pending");
    // failed, pending and demo money never convert
    await db.insert(schema.recharges).values([
      { id: "r1", orgId: "org_m1", amountPaise: 900_000, status: "failed", method: "razorpay" },
      { id: "r2", orgId: "org_m1", amountPaise: 800_000, status: "pending_verification", method: "manual" },
      { id: "r3", orgId: "org_m1", amountPaise: 100_000, status: "credited", method: "demo" },
    ]);
    await s360.reconcile();
    expect((await byName("Mfg One")).stage).toBe("recharge_pending");
    await expect(s360.setStage(me, lead.id, "converted")).rejects.toThrow(/verified recharge/);
    await db.insert(schema.recharges).values({ id: "r4", orgId: "org_m1", amountPaise: 500_000, status: "credited", method: "razorpay", paidAt: new Date() });
    await s360.reconcile();
    const won = await byName("Mfg One");
    expect(won).toMatchObject({ stage: "converted", firstRechargePaise: 500_000, assignedTo: me.userId, status: "signed_up" });
    expect(won.convertedAt).not.toBeNull();
    expect(mails.filter((x) => x.dedupeKey === `s360-converted:${lead.id}`)).toHaveLength(1); // the executive is told once
    await s360.reconcile();
    expect(mails.filter((x) => x.dedupeKey === `s360-converted:${lead.id}`)).toHaveLength(1);
    // commission from the existing module (per shipment, to the account's sales owner)
    await db.insert(schema.salesCommissions).values({ id: "sc1", userId: "u_sonu", orgId: "org_m1", kind: "shipment", amountPaise: 4_500 });
    [card] = await work.workCards(owner, [won], new Map([[me.userId, me === ravi ? "Ravi" : "Sonu"]]), "");
    expect(card.account).toMatchObject({ recharged: true, firstRecharge: 5000, rechargeCount: 1, rechargeTotal: 5000, commission: 45, beneficiary: "Sonu" });
    // timeline + audit for every move
    const moves = await db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, lead.id));
    expect(moves.map((x) => x.action)).toEqual(expect.arrayContaining(["sales360.stage", "sales360.converted"]));
    const tl = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.leadId, lead.id));
    expect(tl.filter((x) => x.kind === "status").map((x) => (x.meta as { to?: string }).to)).toEqual(expect.arrayContaining(["potential", "follow_up", "interested", "recharge_pending", "converted"]));
  });

  it("closed is separate with reasons; reopening works; counts stay right", async () => {
    const junk = await byName("D2C Three");
    await s360.setStage(owner, junk.id, "closed", "junk");
    const dup = await byName("Trader Two");
    await s360.setStage(owner, dup.id, "closed", "duplicate");
    const c = await s360.stageCounts(owner, {});
    expect(c).toMatchObject({ new: 7, converted: 1, closed: 2 });
    expect((await s360.listLeads(owner, { stage: "closed", reason: "junk" })).rows.map((r) => r.name)).toEqual(["D2C Three"]);
    await s360.setStage(owner, dup.id, "potential"); // reactivated
    expect(await s360.stageCounts(owner, {})).toMatchObject({ new: 7, potential: 1, closed: 1 });
  });

  it("visibility: executives see their own leads; with team view on they can open others' read-only", async () => {
    const mine = await s360.listLeads(ravi, { view: "all" });
    expect(mine.rows.every((r) => r.assignedTo === "u_ravi")).toBe(true);
    const other = (await db.select().from(L)).find((l) => l.assignedTo === "u_sonu")!;
    await expect(s360.leadForView(ravi, other.id)).rejects.toMatchObject({ code: "not_found" });
    await s360.saveS360Settings(owner, { assignMode: "round_robin", slaMinutes: 30, teamVisible: true });
    expect((await s360.listLeads(ravi, { view: "all" })).total).toBe(10);
    expect(await s360.leadForView(ravi, other.id)).toMatchObject({ canWork: false });
    await expect(s360.addNote(ravi, other.id, "x")).rejects.toMatchObject({ code: "not_found" }); // still cannot change it
    await s360.saveS360Settings(owner, { assignMode: "round_robin", slaMinutes: 30, teamVisible: false });
  });

  it("XLSX export follows the tab and filters; executives cannot export; no KYC or bank data", async () => {
    actor = { ...ravi, name: "Ravi" };
    expect((await exportRoute.GET(new Request("http://x/api/admin/sales360/export?stage=new"))).status).toBe(403);
    actor = { ...owner, name: "Owner" };
    const res = await exportRoute.GET(new Request("http://x/api/admin/sales360/export?stage=new&biz=b%3Ad2c"));
    expect(res.headers.get("content-type")).toMatch(/spreadsheetml/);
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.worksheets[0];
    const head = (ws.getRow(1).values as string[]).filter(Boolean);
    expect(head).toEqual(expect.arrayContaining(["Business type", "Shipping", "Step", "Executive"]));
    expect(head.join(" ")).not.toMatch(/KYC|Bank|IFSC|GST/i);
    expect(ws.rowCount - 1).toBe(2); // D2C One + D2C Two (D2C Three is closed)
    const conv = await exportRoute.GET(new Request("http://x/api/admin/sales360/export?stage=converted&format=csv"));
    expect(await conv.text()).toMatch(/Mfg One.*Converted/s);
  });

  it("admin analytics by category and campaign", async () => {
    const r = await rep.report(owner);
    const mfg = r.byBusiness.find((x) => x.key === "manufacturer")!;
    expect(mfg).toMatchObject({ leads: 3, converted: 1, rechargePaise: 500_000 });
    expect(rep.rate(mfg.converted, mfg.leads)).toBe("33.3%");
    expect(r.byBusiness.find((x) => x.key === "d2c")).toMatchObject({ leads: 3, junk: 1, converted: 0 });
    expect(r.byShip.find((x) => x.key === "b2b")).toMatchObject({ converted: 1 });
    expect(r.byChannel.find((x) => x.key === "manual")).toMatchObject({ leads: 4, converted: 1 });
    expect(r.byCampaign.find((x) => x.key === "Dec Manufacturer")).toMatchObject({ leads: 3, converted: 1 });
  });
});
