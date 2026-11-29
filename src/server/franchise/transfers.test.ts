import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on PGlite: customer moves keep old shipments with the old owner; alerts once; branding gated; Meta spend sync.
const client = new PGlite();
const db = drizzle(client, { schema });
const sent: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ revokeAllSessions: async () => {} }));
vi.mock("@/server/email/service", () => ({ sendEmail: async (a: { to: string; vars: { title: string } }) => { sent.push(`${a.to}|${a.vars.title}`); return { status: "sent" }; } }));
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string) => {
    const body = url.includes("/insights")
      ? { data: [{ campaign_name: "Diwali Ads", spend: "250.50", date_start: "2026-11-20" }, { campaign_name: "Other", spend: "100", date_start: "2026-11-21" }] }
      : url.includes("act_") ? { name: "My ads", currency: "INR" } : { name: "Page", access_token: "PAGE_TOKEN" };
    return new Response(JSON.stringify(body), { status: 200 });
  },
}));

const tr = await import("./transfers");
const team = await import("./team");
const alerts = await import("./alerts");
const brand = await import("./branding");
const mkt = await import("./marketing");
const pnl = await import("./pnl");
const { encrypt } = await import("@/server/security/crypto");
const ADMIN = "u_admin";

async function ship(id: string, org: string, at: Date) {
  await db.insert(schema.quotes).values({ id: `q_${id}`, orgId: org, provider: "x", carrierCode: "dl", serviceName: "S", mode: "B2C", request: {}, priced: { eligibleCostPreTax: 10_000, passThroughPreTax: 0, costPreTax: 10_000, sellingSubtotal: 15_000, markup: { bps: 5000 } }, totalPaise: 1, expiresAt: at });
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: org, orderNumber: id, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, consignee: {} });
  await db.insert(schema.shipments).values({ id, orgId: org, orderId: `o_${id}`, providerAccountId: "pa", provider: "x", carrierCode: "dl", carrierName: "D", serviceName: "S", bookingStatus: "confirmed", status: "delivered", quoteId: `q_${id}`, sellPaise: 17_700, costPaise: 10_000, chargeableWeightGrams: 500, deliveredAt: at, createdAt: at });
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, code, user] of [["fr_a", "VSF-0001", "u_a"], ["fr_b", "VSF-0002", "u_b"]]) {
    await db.insert(schema.users).values({ id: user, kind: "franchise", name: code, email: `${user}@example.test` });
    await db.insert(schema.franchises).values({ id, code, businessName: `${code} Co`, ownerName: "O", mobile: "9876500000", email: `${user}@example.test`, status: "active", userId: user, baseMarkupBps: 2000 });
  }
  await db.insert(schema.orgs).values({ id: "org_c", name: "c", businessName: "Asha Sarees", franchiseId: "fr_a", franchiseLinkedAt: new Date("2026-01-01T00:00:00Z") });
  await db.insert(schema.users).values({ id: "u_c", kind: "customer", orgId: "org_c", name: "Asha", email: "asha@example.test", mobile: "9811111111" });
  await db.insert(schema.franchiseOrgLinks).values({ id: "fol_c", orgId: "org_c", franchiseId: "fr_a", fromAt: new Date("2026-01-01T00:00:00Z"), source: "referral" });
});

describe("customer moves", () => {
  it("the booking stamps the owner; a franchise can only ask; Admin approval moves only future bookings", async () => {
    await ship("s_old", "org_c", new Date("2026-11-10T06:00:00Z"));
    expect((await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s_old")))[0].franchiseId).toBe("fr_a");
    const b = (await team.franchiseContext("u_b"))!;
    await expect(tr.requestTransfer(b, "asha@example.test", "short")).rejects.toThrow(/at least 10/);
    await tr.requestTransfer(b, "9811111111", "Customer asked for local pickup support");
    await expect(tr.requestTransfer(b, "9811111111", "Customer asked for local pickup support")).rejects.toThrow(/already waiting/);
    expect((await db.select().from(schema.orgs).where(eq(schema.orgs.id, "org_c")))[0].franchiseId).toBe("fr_a"); // nothing moved yet
    const [req] = await tr.transfersList({ status: "pending" });
    await tr.decideTransfer(ADMIN, req.t.id, true, "OK");
    expect((await db.select().from(schema.orgs).where(eq(schema.orgs.id, "org_c")))[0]).toMatchObject({ franchiseId: "fr_b", franchiseLinkSource: "transfer" });
    await ship("s_new", "org_c", new Date("2026-11-20T06:00:00Z"));
    // P&L: old shipment stays with A, new one is B's
    const range = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-11-30T23:59:59Z") };
    expect((await pnl.franchisePnl("fr_a", range)).ships.map((s) => s.shipmentId)).toEqual(["s_old"]);
    expect((await pnl.franchisePnl("fr_b", range)).ships.map((s) => s.shipmentId)).toEqual(["s_new"]);
    // history closed and reopened
    const hist = await tr.ownershipHistory("org_c");
    expect(hist.map((h) => [h.code, h.l.toAt ? "closed" : "open"])).toEqual([["VSF-0002", "open"], ["VSF-0001", "closed"]]);
    // both franchises were told
    expect((await alerts.alertsOf("fr_b")).some((a) => /now yours/.test(a.title))).toBe(true);
    expect((await alerts.alertsOf("fr_a")).some((a) => /moved away/.test(a.title))).toBe(true);
  });

  it("a stale request cannot be approved; Admin can move straight to Vishwaship direct", async () => {
    const a = (await team.franchiseContext("u_a"))!;
    await tr.requestTransfer(a, "asha@example.test", "Customer wants to come back to us");
    const [req] = await tr.transfersList({ status: "pending" });
    await tr.adminMove(ADMIN, "asha@example.test", "direct", "Customer asked to be direct");
    expect((await db.select().from(schema.franchiseTransfers).where(eq(schema.franchiseTransfers.id, req.t.id)))[0].status).toBe("cancelled");
    expect((await db.select().from(schema.orgs).where(eq(schema.orgs.id, "org_c")))[0].franchiseId).toBeNull();
    expect(await db.select().from(schema.franchiseOrgLinks).where(and(eq(schema.franchiseOrgLinks.orgId, "org_c"), isNull(schema.franchiseOrgLinks.toAt)))).toHaveLength(0);
    await expect(tr.adminMove(ADMIN, "asha@example.test", "VSF-9999", "Wrong code")).rejects.toThrow(/No active franchise/);
  });
});

describe("alerts", () => {
  it("sweep sends each event once, in-app and by email", async () => {
    await db.insert(schema.orgs).values({ id: "org_n", name: "n", businessName: "New Co", franchiseId: "fr_a", franchiseLinkedAt: new Date(), franchiseLinkSource: "referral" });
    sent.length = 0;
    await alerts.sweepFranchiseAlerts();
    await alerts.sweepFranchiseAlerts();
    const a = (await alerts.alertsOf("fr_a")).filter((x) => x.title === "New customer: New Co");
    expect(a).toHaveLength(1);
    expect(sent.filter((s) => s.endsWith("New customer: New Co"))).toEqual(["u_a@example.test|New customer: New Co"]);
    await alerts.markAlertsRead("fr_a");
    expect((await alerts.alertsOf("fr_a")).every((x) => x.readAt)).toBe(true);
  });
});

describe("branding", () => {
  it("only the owner, only when Admin allows it; customers of that franchise see it", async () => {
    const a = (await team.franchiseContext("u_a"))!;
    await brand.saveBranding(a, { name: "Asha Logistics Nagpur", phone: "9876500000", whatsapp: "9876500000", email: "", logo: "", show: true });
    expect(await brand.partnerFor("org_n")).toMatchObject({ name: "Asha Logistics Nagpur", code: "VSF-0001" });
    await team.saveFranchisePermissions(ADMIN, "fr_a", ["customers.view"]);
    expect(await brand.partnerFor("org_n")).toBeNull();
    await expect(brand.saveBranding((await team.franchiseContext("u_a"))!, { name: "X Co" })).rejects.toThrow(/owner/);
    await expect(brand.saveBranding(a, { name: "Bad", logo: "data:image/gif;base64,AAAA" })).rejects.toThrow(/PNG/);
  });
});

describe("Meta Ads spend", () => {
  it("daily spend per campaign lands as ad spend, matched by name; a re-sync replaces, never doubles; no hand entry on top", async () => {
    await db.update(schema.franchises).set({ metaPageId: "12345", metaTokenEnc: encrypt("TOKEN_abcdefghijklmnopqrstuvwxyz"), metaAdAccountId: "999888777" }).where(eq(schema.franchises.id, "fr_b"));
    const b = (await team.franchiseContext("u_b"))!;
    const c = await mkt.createCampaign(b, { name: "Diwali Ads", channel: "meta" });
    const now = new Date("2026-11-22T06:00:00Z");
    expect(await mkt.syncMetaAdSpend(now)).toBe(2);
    expect(await mkt.syncMetaAdSpend(now)).toBe(2);
    const rows = await db.select().from(schema.franchiseExpenses).where(and(eq(schema.franchiseExpenses.franchiseId, "fr_b"), eq(schema.franchiseExpenses.source, "meta")));
    expect(rows.map((r) => [r.campaignId, r.amountPaise]).sort()).toEqual([[c.id, 25_050], [null, 10_000]].sort());
    await expect(pnl.addExpense("u_b", "fr_b", { category: "ads", spentOn: "2026-11-20", amountRupees: 100, campaignId: c.id })).rejects.toThrow(/Meta Ads/);
    expect(await pnl.deleteExpense("u_b", "fr_b", rows[0].id)).toBe(false); // synced rows are not deleted by hand
  });
});
