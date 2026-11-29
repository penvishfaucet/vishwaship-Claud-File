import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on PGlite: campaigns, leads (dedupe, ownership), signup matching and the funnel — each franchise sees only its own.
const client = new PGlite();
const db = drizzle(client, { schema });
let cookieJar: Record<string, string> = {};
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ revokeAllSessions: async () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (cookieJar[k] ? { value: cookieJar[k] } : undefined) }), headers: async () => new Headers() }));

const mkt = await import("./marketing");
const team = await import("./team");
const ref = await import("./referral");
const pnl = await import("./pnl");
const NOV = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-12-31T23:59:59Z") };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, code, user] of [["fr_a", "VSF-0001", "u_a"], ["fr_b", "VSF-0002", "u_b"]]) {
    await db.insert(schema.users).values({ id: user, kind: "franchise", name: code, email: `${user}@example.test` });
    await db.insert(schema.franchises).values({ id, code, businessName: code, ownerName: "O", mobile: "9876500000", email: `${user}@example.test`, status: "active", userId: user });
  }
  // an existing direct customer and a customer of franchise B
  const cust = async (org: string, user: string, mobile: string, franchiseId: string | null) => {
    await db.insert(schema.orgs).values({ id: org, name: org, businessName: org, franchiseId });
    await db.insert(schema.users).values({ id: user, kind: "customer", orgId: org, name: org, email: `${user}@example.test`, mobile });
  };
  await cust("org_direct", "u_direct", "9111111111", null);
  await cust("org_b", "u_cb", "9222222222", "fr_b");
});

describe("campaigns", () => {
  it("slugs are unique per franchise; links carry the campaign; another franchise's slug is not found", async () => {
    const a = (await team.franchiseContext("u_a"))!;
    const c1 = await mkt.createCampaign(a, { name: "Diwali Poster!", channel: "offline" });
    const c2 = await mkt.createCampaign(a, { name: "Diwali poster", channel: "meta" });
    expect(c1.slug).toBe("diwali-poster");
    expect(c2.slug).toBe("diwali-poster-2");
    expect(mkt.campaignLink("https://x.in", "VSF-0001", { slug: c1.slug, channel: "offline" })).toBe("https://x.in/r/VSF-0001/?c=diwali-poster&utm_source=offline&utm_medium=franchise&utm_campaign=diwali-poster");
    expect(await mkt.campaignBySlug("fr_a", "diwali-poster")).toMatchObject({ id: c1.id });
    expect(await mkt.campaignBySlug("fr_b", "diwali-poster")).toBeNull();
    expect(await mkt.campaignBySlug("fr_a", "../x")).toBeNull();
  });
});

describe("leads", () => {
  it("one lead per mobile; existing customers keep their owner; leads stay with their franchise", async () => {
    const r1 = await mkt.addLead("fr_a", { name: "Ravi", mobile: "+91 98000 11111", notes: "Called" }, "manual", "u_a");
    const r2 = await mkt.addLead("fr_a", { name: "Ravi K", mobile: "9800011111", notes: "Wants COD" }, "manual", "u_a");
    expect(r2).toEqual({ id: r1.id, duplicate: true });
    const [l] = await db.select().from(schema.franchiseLeads).where(eq(schema.franchiseLeads.id, r1.id));
    expect(l.notes).toBe("Called\nWants COD");
    // franchise B may have the same person as its own lead
    expect((await mkt.addLead("fr_b", { name: "Ravi", mobile: "9800011111" }, "manual", "u_b")).duplicate).toBe(false);
    // a direct Vishwaship customer: noted, not linked, not moved
    const d = await mkt.addLead("fr_a", { name: "Direct", mobile: "9111111111" }, "manual", "u_a");
    const [dl] = await db.select().from(schema.franchiseLeads).where(eq(schema.franchiseLeads.id, d.id));
    expect(dl).toMatchObject({ status: "new", orgId: null });
    expect(dl.notes).toMatch(/ownership stays/);
    expect((await db.select().from(schema.orgs).where(eq(schema.orgs.id, "org_direct")))[0].franchiseId).toBeNull();
    // B's customer as A's lead: still B's
    await mkt.addLead("fr_a", { name: "B cust", mobile: "9222222222" }, "manual", "u_a");
    expect((await db.select().from(schema.orgs).where(eq(schema.orgs.id, "org_b")))[0].franchiseId).toBe("fr_b");
    expect((await mkt.leadsOf("fr_b")).map((x) => x.l.mobile)).toEqual(["9800011111"]);
    await expect(mkt.addLead("fr_a", { name: "No contact" }, "manual", "u_a")).rejects.toThrow();
    await expect(mkt.addLead("fr_a", { name: "Bad", mobile: "12345" }, "manual", "u_a")).rejects.toThrow(/10-digit/);
  });

  it("another franchise cannot update the lead; Signed up is never set by hand", async () => {
    const [l] = await db.select().from(schema.franchiseLeads).where(eq(schema.franchiseLeads.franchiseId, "fr_a")).limit(1);
    const b = (await team.franchiseContext("u_b"))!;
    await expect(mkt.updateLead(b, l.id, { status: "contacted" })).rejects.toThrow(/not found/);
    const a = (await team.franchiseContext("u_a"))!;
    await mkt.updateLead(a, l.id, { status: "signed_up", notes: "x", followUpOn: "2026-12-01" });
    expect((await db.select().from(schema.franchiseLeads).where(eq(schema.franchiseLeads.id, l.id)))[0].status).toBe("new");
  });
});

describe("signup through a campaign link", () => {
  it("links the customer, the campaign and the lead; the funnel counts them; another franchise's cookie is ignored", async () => {
    const [c] = await mkt.campaignsOf("fr_a");
    await db.insert(schema.orgs).values({ id: "org_new", name: "n", businessName: "New Co" });
    await db.insert(schema.users).values({ id: "u_new", kind: "customer", orgId: "org_new", name: "Ravi", email: "ravi@example.test", mobile: "9800011111" });
    cookieJar = { [mkt.CAMPAIGN_COOKIE]: `VSF-0001:${c.slug}` };
    expect(await ref.attributeReferral("org_new", "VSF-0001")).toBe("fr_a");
    const [o] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, "org_new"));
    expect(o).toMatchObject({ franchiseId: "fr_a", franchiseCampaignId: c.id });
    const lead = (await mkt.leadsOf("fr_a")).find((x) => x.l.mobile === "9800011111")!;
    expect(lead.l).toMatchObject({ status: "signed_up", orgId: "org_new" });
    // a campaign cookie for another franchise's code does not attach a campaign
    await db.insert(schema.orgs).values({ id: "org_new2", name: "n2", businessName: "New 2" });
    await db.insert(schema.users).values({ id: "u_new2", kind: "customer", orgId: "org_new2", name: "Asha", email: "asha@example.test", mobile: "9800022222" });
    cookieJar = { [mkt.CAMPAIGN_COOKIE]: `VSF-0002:${c.slug}` };
    await ref.attributeReferral("org_new2", "VSF-0001");
    expect((await db.select().from(schema.orgs).where(eq(schema.orgs.id, "org_new2")))[0].franchiseCampaignId).toBeNull();
    // spend on the campaign → cost per signup
    await pnl.addExpense("u_a", "fr_a", { category: "ads", spentOn: "2026-11-20", amountRupees: 600, campaignId: c.id });
    await expect(pnl.addExpense("u_b", "fr_b", { category: "ads", spentOn: "2026-11-20", amountRupees: 1, campaignId: c.id })).rejects.toThrow(/Campaign not found/);
    await db.update(schema.orgs).set({ franchiseLinkedAt: new Date("2026-11-21T00:00:00Z") }).where(eq(schema.orgs.franchiseId, "fr_a"));
    const fn = await mkt.funnel("fr_a", NOV);
    const row = fn.rows.find((x) => x.key === c.id)!;
    expect(row).toMatchObject({ signups: 1, spendPaise: 60_000, firstShipment: 0 });
    expect(fn.none.signups).toBe(1); // org_new2: no campaign
    expect(fn.all.signups).toBe(2);
    expect(mkt.costPer(row.spendPaise, row.signups)).toBe(60_000);
    expect(mkt.costPer(100, 0)).toBeNull();
  });
});
