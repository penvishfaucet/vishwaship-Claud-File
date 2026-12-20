import { beforeAll, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Sales360 phase 2: Meta Lead Ads ingestion, attribution, mapping, log, retry, SLA escalation. Real SQL (PGlite).
const client = new PGlite();
const db = drizzle(client, { schema });
const queued: Array<{ kind: string; payload: unknown; key?: string }> = [];
const emails: Array<{ to: string; vars: Record<string, string> }> = [];
let service: Record<string, string> | null = null;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async (kind: string, payload: unknown, o?: { dedupeKey?: string }) => { queued.push({ kind, payload, key: o?.dedupeKey }); } }));
vi.mock("@/server/email/service", () => ({ sendEmail: async (e: { to: string; vars: Record<string, string> }) => { emails.push(e); return { status: "sent" }; } }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => service, serviceRow: async () => ({ id: "pa_meta", configPublic: {}, lastSuccessAt: null }) }));
vi.mock("@/server/security/rate-limit", () => ({ rateLimit: async () => ({ ok: true }), clientIp: () => "1.1.1.1" }));

const ML = await import("@/server/marketing/meta-leads");
const leads = await import("@/server/crm/leads");
const s360 = await import("./core");
const meta = await import("./meta");
const lib = await import("@/lib/sales360-meta");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const lead = (id: string, phone: string, extra: Record<string, unknown> = {}) => ({
  id, created_time: "2026-12-10T05:00:00+0000", campaign_id: "2385001", campaign_name: "D2C Shipping", adset_id: "2385002", adset_name: "Jaipur 25-45", ad_id: "2385003", ad_name: "Reel 1",
  form_id: "9001", form_name: "D2C Shipping Inquiry", platform: "ig", is_organic: false,
  field_data: [
    { name: "full_name", values: ["Rahul Sharma"] }, { name: "phone_number", values: [phone] }, { name: "brand_name", values: ["XYZ Fashion Hub"] },
    { name: "monthly_shipping_volume", values: ["1,001–3,000 orders"] }, { name: "where_do_you_sell?", values: ["Shopify / Instagram"] },
    { name: "shipping_requirement", values: ["B2C shipping"] }, { name: "q7_extra", values: ["Needs COD"] },
  ], ...extra,
});
const get = async (id: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id)))[0];
const ev = async (mid: string) => (await db.select().from(schema.metaLeadEvents).where(eq(schema.metaLeadEvents.metaLeadId, mid)))[0];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([
    { id: "u_owner", kind: "staff", name: "Owner", email: "owner@example.test", staffRole: "owner" },
    { id: "u_ravi", kind: "staff", name: "Ravi", email: "ravi@example.test", staffRole: "sales" },
    { id: "u_sonu", kind: "staff", name: "Sonu", email: "sonu@example.test", staffRole: "sales" },
  ]);
});

describe("Meta field mapping (pure)", () => {
  it("saved mapping wins, else the built-in guess; segment is read, never guessed", () => {
    expect(lib.fieldFor("phone_number", null)).toBe("mobile");
    expect(lib.fieldFor("q7_extra", null)).toBe("ignore");
    expect(lib.fieldFor("q7_extra", { q7_extra: "interest" })).toBe("interest");
    expect(lib.segmentFrom("B2C shipping")).toBe("b2c");
    expect(lib.segmentFrom("Both B2B cargo and B2C parcels")).toBe("both");
    expect(lib.segmentFrom("not sure")).toBeNull();
  });
});

describe("Meta Lead Ads → Sales360", () => {
  it("a lead keeps full attribution exactly as Meta sent it, and the log says New lead", async () => {
    await ML.queueLead("100001", lead("100001", "+91 98765 00024") as never, "poll");
    expect(queued.at(-1)).toMatchObject({ kind: "metaleads.lead", key: "metalead:100001" });
    const r = await ML.deliverLead({ leadId: "100001", lead: lead("100001", "+91 98765 00024") as never });
    const l = await get(r.id);
    expect(l).toMatchObject({ source: "meta_form", metaLeadId: "100001", campaign: "D2C Shipping", metaCampaignId: "2385001", metaAdsetId: "2385002", metaAdsetName: "Jaipur 25-45",
      metaAdId: "2385003", adName: "Reel 1", metaFormId: "9001", metaFormName: "D2C Shipping Inquiry", metaPlatform: "ig", metaIsOrganic: false,
      company: "XYZ Fashion Hub", salesChannel: "Shopify / Instagram", segment: "b2c", monthlyShipments: 1001, mobile: "9876500024" });
    expect(l.metaCreatedAt!.toISOString()).toBe("2026-12-10T05:00:00.000Z");
    expect((l.answers as Array<{ q: string }>).map((a) => a.q)).toContain("q7 extra"); // unmapped answers are kept
    const e = await ev("100001");
    expect(e).toMatchObject({ status: "created", leadId: r.id, via: "poll", attempts: 1 });
    expect(e.fieldNames).toContain("brand_name");
  });

  it("the same lead ID again is counted, never a second lead; the same mobile from another form merges", async () => {
    const before = (await db.select().from(schema.crmLeads)).length;
    await ML.queueLead("100001", undefined, "webhook");
    expect((await ev("100001")).seenCount).toBe(2);
    expect((await ev("100001")).status).toBe("created");
    await ML.deliverLead({ leadId: "100001", lead: lead("100001", "9876500024") as never });
    expect((await ev("100001")).status).toBe("duplicate");
    const m = await ML.deliverLead({ leadId: "100002", lead: lead("100002", "9876500024", { form_id: "9002" }) as never });
    expect(m.merged).toBe(true);
    expect((await ev("100002")).status).toBe("merged");
    expect((await db.select().from(schema.crmLeads)).length).toBe(before);
  });

  it("failures are logged, marked dead after the retries, and Retry failed queues them again", async () => {
    service = null;
    await ML.queueLead("100003", undefined, "webhook");
    await expect(ML.deliverLead({ leadId: "100003" })).rejects.toThrow(/OFF/);
    expect(await ev("100003")).toMatchObject({ status: "failed", attempts: 1 });
    await ML.markLeadDead("100003", "Meta: token expired");
    expect((await ev("100003")).status).toBe("dead");
    await expect(meta.retryFailedLeads(ravi)).rejects.toMatchObject({ code: "forbidden" });
    expect(await meta.retryFailedLeads(owner)).toBe(1);
    expect(queued.at(-1)!.key).toMatch(/^metalead:100003:retry:/);
    expect(await ev("100003")).toMatchObject({ status: "queued", via: "retry" });
  });

  it("field mapping: managers only, stored as differences, used for the next lead", async () => {
    await expect(meta.saveMapping(ravi, { q7_extra: "interest" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(meta.saveMapping(owner, { q7_extra: "salary" })).rejects.toThrow(/Unknown CRM field/);
    expect(await meta.saveMapping(owner, { q7_extra: "interest", phone_number: "mobile" })).toBe(1);
    const r = await ML.deliverLead({ leadId: "100004", lead: lead("100004", "9876500099") as never });
    expect((await get(r.id)).interest).toContain("Needs COD");
    const rows = await meta.mappingRows();
    expect(rows.rows.find((x) => x.key === "q7_extra")).toMatchObject({ saved: "interest", guess: "ignore" });
    const camp = await meta.metaBreakdown("campaign");
    expect(camp[0]).toMatchObject({ name: "D2C Shipping", id: "2385001", leads: 2 });
  });

  it("webhook: wrong signature refused, other Pages ignored, our Page queued", async () => {
    const { POST } = await import("@/app/api/webhooks/meta-leads/route");
    service = { pageId: "555000", appSecret: "app-secret-for-test", verifyToken: "x".repeat(16), accessToken: "t" };
    const body = JSON.stringify({ entry: [{ id: "555000", changes: [{ field: "leadgen", value: { leadgen_id: "100010", page_id: "555000" } }, { field: "leadgen", value: { leadgen_id: "100011", page_id: "999" } }] }] });
    const sign = (b: string) => `sha256=${createHmac("sha256", "app-secret-for-test").update(b).digest("hex")}`;
    const bad = await POST(new Request("http://x/api/webhooks/meta-leads", { method: "POST", body, headers: { "x-hub-signature-256": "sha256=00" } }));
    expect(bad.status).toBe(401);
    const ok = await POST(new Request("http://x/api/webhooks/meta-leads", { method: "POST", body, headers: { "x-hub-signature-256": sign(body) } }));
    expect(await ok.json()).toEqual({ ok: true, queued: 1 });
    expect(await ev("100010")).toMatchObject({ status: "queued", via: "webhook" });
    expect(await ev("100011")).toBeUndefined();
    service = null;
  });
});

describe("SLA escalation", () => {
  it("escalates once, sends no email, and reassigns only when switched on", async () => {
    await s360.saveS360Settings(owner, { assignMode: "round_robin", slaMinutes: 30, slaReassign: true });
    const { id } = await leads.createLead({ name: "Waiting", mobile: "9000001111", assignedTo: "u_ravi" }, "u_owner");
    const now = new Date(Date.now() + 31 * 60_000);
    const r1 = await s360.sweepSla(now);
    expect(r1.escalated).toBeGreaterThanOrEqual(1);
    const l = await get(id);
    expect(l.slaEscalatedAt).not.toBeNull();
    expect(l.assignedTo).toBe("u_sonu"); // the next person, never the one who missed it
    expect(emails.some((e) => e.vars.lead_list?.includes("Waiting"))).toBe(false); // owner 2026-12-20: no mails about waiting leads
    const r2 = await s360.sweepSla(now);
    expect(r2.escalated).toBe(0); // only once
    const hist = await db.select().from(schema.crmLeadAssignments).where(eq(schema.crmLeadAssignments.leadId, id));
    expect(hist.find((h) => h.reason === "first response time missed")).toMatchObject({ fromUserId: "u_ravi", toUserId: "u_sonu", byUserId: null });
    // a lead that was called in time is never escalated
    const b = await leads.createLead({ name: "Called", mobile: "9000001112", assignedTo: "u_ravi" }, "u_owner");
    await s360.logCall(ravi, b.id, "no_answer", null, null);
    await s360.sweepSla(new Date(Date.now() + 40 * 60_000));
    expect((await get(b.id)).slaEscalatedAt).toBeNull();
  });
});
