import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Sales360 phase 6: reports, campaign spend, Conversions API (lead_id only), retention, conversion checklist. Real SQL.
const client = new PGlite();
const db = drizzle(client, { schema });
const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
let services: Record<string, Record<string, string> | null> = {};
let metaAnswer: () => { ok: boolean; status: number; j: unknown } = () => ({ ok: true, status: 200, j: { events_received: 1 } });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => undefined }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ status: "sent" }) }));
vi.mock("@/server/integrations/services", () => ({
  activeService: async (k: string) => services[k] ?? null,
  serviceRow: async (k: string) => ({ id: `pa_${k}`, secretsEnc: services[k] ? "x" : null, configPublic: {} }),
}));
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: { body?: string } = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
    if (url.includes("/insights")) return { ok: true, status: 200, json: async () => ({ data: [
      { campaign_id: "c1", campaign_name: "D2C Shipping", spend: "1000.50", date_start: "2026-12-05", account_currency: "INR" },
      { campaign_id: "c1", campaign_name: "D2C Shipping", spend: "500", date_start: "2026-12-06", account_currency: "INR" },
      { campaign_id: "c2", campaign_name: "B2B Cargo", spend: "0", date_start: "2026-12-06", account_currency: "INR" },
    ] }) };
    const a = metaAnswer();
    return { ok: a.ok, status: a.status, json: async () => a.j };
  },
}));

const capi = await import("./capi");
const rep = await import("./reports");
const ret = await import("./retention");
const conv = await import("./conversion");
const leads = await import("@/server/crm/leads");
const s360 = await import("./core");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const fin = { userId: "u_fin", role: "finance" as const, s360: "finance" as const };
const now = new Date("2026-12-10T08:00:00Z");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([
    { id: "u_owner", kind: "staff", name: "Owner", email: "o@example.test", staffRole: "owner" },
    { id: "u_ravi", kind: "staff", name: "Ravi", email: "r@example.test", staffRole: "sales" },
    { id: "u_fin", kind: "staff", name: "Fin", email: "f@example.test", staffRole: "finance" },
  ]);
});

describe("Conversions API (CRM)", () => {
  it("payload carries Meta's lead ID only — no name, phone or email", () => {
    const p = capi.capiPayload("1234567", "Qualified lead", new Date(1_700_000_000_000));
    expect(p).toEqual({ data: [{ action_source: "system_generated", event_name: "Qualified lead", event_time: 1_700_000_000, user_data: { lead_id: "1234567" }, custom_data: { event_source: "crm", lead_event_source: "Vishwaship Sales360" } }] });
    expect(Object.keys(p.data[0].user_data)).toEqual(["lead_id"]);
    expect(JSON.stringify(p)).not.toMatch(/phone|email|"ph"|"em"|"fn"/);
  });

  it("off until connected; then each event once per lead, failures retried, old stage changes left alone", async () => {
    const a = await leads.createLead({ name: "Meta One", mobile: "9876500061", source: "meta_form", metaLeadId: "555001", assignedTo: "u_ravi" }, "u_owner");
    const b = await leads.createLead({ name: "Old Meta", mobile: "9876500062", source: "meta_form", metaLeadId: "555002" }, "u_owner");
    const c = await leads.createLead({ name: "Not Meta", mobile: "9876500063" }, "u_owner");
    await s360.setStage(ravi, a.id, "potential");
    await s360.setStage(owner, c.id, "potential");
    await db.update(schema.crmLeads).set({ stage: "potential", stageChangedAt: new Date(Date.now() - 9 * 86400_000) }).where(eq(schema.crmLeads.id, b.id));
    expect(await capi.sweepCapi()).toMatchObject({ off: true, sent: 0 });
    services.meta_capi = { datasetId: "999888777", accessToken: "EAAtest" };
    expect(await capi.sweepCapi()).toMatchObject({ sent: 1, failed: 0 });
    expect(calls.at(-1)!.url).toContain("/999888777/events");
    expect(calls.at(-1)!.body).toMatchObject({ data: [{ event_name: "Qualified lead", user_data: { lead_id: "555001" } }] });
    expect(await capi.sweepCapi()).toMatchObject({ sent: 0 });
    // converted: one more event; Meta down → failed, then sent on the next sweep
    await db.update(schema.crmLeads).set({ stage: "converted", stageChangedAt: new Date() }).where(eq(schema.crmLeads.id, a.id));
    metaAnswer = () => ({ ok: false, status: 400, j: { error: { message: "Invalid token" } } });
    expect(await capi.sweepCapi()).toMatchObject({ failed: 1 });
    metaAnswer = () => ({ ok: true, status: 200, j: { events_received: 1 } });
    expect(await capi.sweepCapi()).toMatchObject({ sent: 1 });
    const st = await capi.capiStatus();
    expect(st.counts.filter((x) => x.status === "sent").map((x) => x.event).sort()).toEqual(["converted", "qualified"]);
    services.meta_capi = null;
  });
});

describe("reports", () => {
  it("campaign spend synced per day; cost per lead with GST; executives see their own leads only", async () => {
    expect(await capi.syncCampaignSpend(now)).toBeNull(); // not connected
    services.meta_ads = { adAccountId: "123456", accessToken: "EAA", gstCredit: "no" };
    expect(await capi.syncCampaignSpend(now)).toBe(3);
    const rows = await db.select().from(schema.metaCampaignSpend);
    expect(rows.map((r) => r.spendPaise).sort((x, y) => x - y)).toEqual([50_000, 100_050]); // zero spend skipped
    await capi.syncCampaignSpend(now); // replaced, never doubled
    expect((await db.select().from(schema.metaCampaignSpend)).length).toBe(2);
    await db.update(schema.crmLeads).set({ campaign: "D2C Shipping", metaCampaignId: "c1", createdAt: new Date("2026-12-05T10:00:00+05:30") });
    const r = await rep.report(owner, "2026-12-01", "2026-12-10");
    const d2c = r.byCampaign.find((c) => c.key === "D2C Shipping")!;
    expect(d2c.leads).toBe(3);
    expect(d2c.costPaise).toBe(177_059); // ₹1,500.50 + 18% GST
    expect(d2c.perLead).toBe(59_020);
    expect(r.total).toMatchObject({ leads: 3, qualified: 3, converted: 1 });
    expect(r.byDay).toMatchObject([{ day: "2026-12-05", leads: 3, converted: 1, campaigns: [{ name: "D2C Shipping", n: 3 }] }]);
    // 00:30 IST on the 6th is still the 5th in UTC: the report counts it on the 6th
    await db.update(schema.crmLeads).set({ createdAt: new Date("2026-12-06T00:30:00+05:30") }).where(eq(schema.crmLeads.assignedTo, "u_ravi"));
    expect((await rep.report(owner, "2026-12-01", "2026-12-10")).byDay.map((d) => [d.day, d.leads])).toEqual([["2026-12-06", 1], ["2026-12-05", 2]]);
    expect((await rep.report(ravi, "2026-12-01", "2026-12-10")).total.leads).toBe(1);
    expect((await rep.report(fin, "2026-12-01", "2026-12-10")).byOwner).toEqual([]);
    services.meta_ads = { ...services.meta_ads, gstCredit: "yes" };
    expect((await rep.report(owner, "2026-12-01", "2026-12-10")).byCampaign[0].costPaise).toBe(150_050);
    expect(rep.range("2026-12-09", "2026-12-01").to).not.toBe("2026-12-01"); // to before from → today
  });
});

describe("retention + conversion checklist", () => {
  it("buckets from shipments and wallet; tasks once on the owner's calendar; checklist from records", async () => {
    expect(ret.bucketOf({ lastShipAt: null, shipped30: 0, walletPaise: 0 }, now)).toBe("new");
    expect(ret.bucketOf({ lastShipAt: new Date(now.getTime() - 2 * 86400_000), shipped30: 4, walletPaise: 10_000 }, now)).toBe("recharge");
    expect(ret.bucketOf({ lastShipAt: new Date(now.getTime() - 2 * 86400_000), shipped30: 4, walletPaise: 90_000 }, now)).toBe("active");
    expect(ret.bucketOf({ lastShipAt: new Date(now.getTime() - 20 * 86400_000), shipped30: 1, walletPaise: 0 }, now)).toBe("inactive");
    expect(ret.bucketOf({ lastShipAt: new Date(now.getTime() - 60 * 86400_000), shipped30: 0, walletPaise: 0 }, now)).toBe("dormant");

    await db.insert(schema.orgs).values([
      { id: "org_a", name: "Asha", businessName: "Asha Prints", salesUserId: "u_ravi", kycStatus: "approved" },
      { id: "org_b", name: "Bina", businessName: "Bina Bags", salesUserId: "u_owner" },
    ]);
    await db.insert(schema.wallets).values({ id: "w_a", orgId: "org_a", postedPaise: 20_000 });
    await db.insert(schema.recharges).values({ id: "r_a", orgId: "org_a", amountPaise: 100_000, status: "credited", method: "razorpay", paidAt: new Date(Date.now() - 30 * 86400_000) });
    await client.exec(`INSERT INTO orders (id, org_id) VALUES ('o1', 'org_a') ON CONFLICT DO NOTHING`).catch(() => null);
    const mine = await ret.customers(ravi);
    expect(mine.map((c) => c.name)).toEqual(["Asha Prints"]);
    expect((await ret.customers(owner)).length).toBe(2);
    await expect(ret.customers(fin)).rejects.toMatchObject({ code: "forbidden" });
    expect(await ret.retentionTask(ravi, "org_a")).toEqual({ created: true });
    expect(await ret.retentionTask(ravi, "org_a")).toEqual({ created: false });
    await expect(ret.retentionTask(ravi, "org_b")).rejects.toMatchObject({ code: "not_found" });
    const ev = await db.select().from(schema.crmEvents).where(eq(schema.crmEvents.userId, "u_ravi"));
    expect(ev.at(-1)).toMatchObject({ kind: "call", title: "First shipment help — Asha Prints" });
    await expect(ret.retentionBulk(ravi, "new")).rejects.toMatchObject({ code: "forbidden" });
    expect(await ret.retentionBulk(owner, "new")).toBe(1); // Bina; Asha already has one

    const l = await leads.createLead({ name: "Asha", mobile: "9876500071", assignedTo: "u_ravi" }, "u_owner");
    await s360.setStage(ravi, l.id, "potential");
    const m = await conv.milestones({ id: l.id, orgId: "org_a", stage: "potential" });
    expect(Object.fromEntries(m.map((x) => [x.key, x.done]))).toEqual({ qualified: true, invite: true, registered: true, kyc_submitted: true, kyc_approved: true, recharge: true, shipment: false });
    const none = await conv.milestones({ id: "nope", orgId: null, stage: "new" });
    expect(none.every((x) => !x.done)).toBe(true);
  });
});
