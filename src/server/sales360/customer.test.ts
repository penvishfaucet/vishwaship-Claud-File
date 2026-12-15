import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { NO_GRANT, cleanGrant } from "@/lib/sales360-access";

// Customer profile in Sales360 (owner 2026-12-15) on real SQL: who may do what, wallet, margins, rate plans, KYC.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));
const approvedMail = vi.fn(async () => ({ email: { ok: true, message: "sent" } }));
vi.mock("@/server/kyc-approval", () => ({ onKycApproved: approvedMail, approveKycManually: vi.fn(async () => ({ ok: true, message: "KYC approved." })) }));

const s360 = await import("./core");
const access = await import("./access");
const cust = await import("./customer");
const leads = await import("@/server/crm/leads");
const lists = await import("@/server/pricing/price-lists");
const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const sana = { userId: "u_sana", role: "sales" as const, s360: "executive" as const };
const O = "org_a", B = "org_b";
let leadId = "", n = 0;
const key = () => `test-key-${n++}`;
const wallet = async (id = O) => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, id)))[0].postedPaise;
const give = (g: object, who = "u_ravi") => access.setAccess(owner, who, { ...NO_GRANT, ...g });
const own = async (provider: string) => (await db.select().from(schema.markupRules).where(and(eq(schema.markupRules.orgId, O), eq(schema.markupRules.provider, provider), isNull(schema.markupRules.clearedAt))))[0]?.bps ?? null;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, name, role] of [["u_owner", "Owner", "owner"], ["u_ravi", "Ravi", "sales"], ["u_sana", "Sana", "sales"]] as const)
    await db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });
  for (const id of [O, B]) {
    await db.insert(schema.orgs).values({ id, name: id, businessName: `Shop ${id}` });
    await db.insert(schema.wallets).values({ id: `w_${id}`, orgId: id });
  }
  leadId = (await leads.createLead({ name: "Lead A", mobile: "9000000101", source: "website" }, null)).id;
  await db.update(schema.crmLeads).set({ orgId: O }).where(eq(schema.crmLeads.id, leadId));
  await s360.assignLead(owner, leadId, "u_ravi");
});

describe("authority", () => {
  it("everything is off for a salesman until the owner gives it, and only the owner can give it", async () => {
    await expect(cust.customerProfile(ravi, O)).rejects.toThrow(/authority/);
    await expect(access.setAccess(ravi, "u_ravi", { wallet: true })).rejects.toThrow(/Only the owner/);
    await expect(access.setAccess({ ...ravi, s360: "manager" as never }, "u_ravi", { wallet: true })).rejects.toThrow(/Only the owner/);
    await expect(access.accessTable(ravi)).rejects.toThrow(/Only the owner/);
    expect((await cust.customerProfile(owner, O)).org.id).toBe(O);
    expect(cleanGrant({ wallet: true }).profile).toBe(true);
  });
  it("each switch opens only its own part, only for the salesman's own customer", async () => {
    await give({ profile: true });
    expect((await cust.customerProfile(ravi, O)).leads[0].id).toBe(leadId);
    for (const f of [cust.customerPricing, cust.customerWallet, cust.customerKyc]) await expect(f(ravi, O)).rejects.toThrow(/authority/);
    await expect(cust.customerProfile(ravi, B)).rejects.toThrow(/not found/);
    await give({ kyc: true }, "u_sana");
    await expect(cust.customerKyc(sana, O)).rejects.toThrow(/not found/);
    expect(await access.staffHasGrant({ userId: "u_ravi", role: "sales" }, O, "kyc")).toBe(false);
    expect(await access.staffHasGrant({ userId: "u_sana", role: "sales" }, O, "kyc")).toBe(false);
    await give({ kyc: true });
    expect(await access.staffHasGrant({ userId: "u_ravi", role: "sales" }, O, "kyc")).toBe(true);
    expect(await access.staffHasGrant({ userId: "u_ravi", role: "sales" }, B, "kyc")).toBe(false);
  });
  it("after the lead is transferred the old salesman loses the customer, also when he keeps the commission", async () => {
    await db.update(schema.orgs).set({ salesUserId: "u_ravi" }).where(eq(schema.orgs.id, O));
    await s360.assignLead(owner, leadId, "u_sana");
    await expect(cust.customerProfile(ravi, O)).rejects.toThrow(/not found/);
    expect((await cust.customerProfile(sana, O)).org.id).toBe(O);
    await s360.assignLead(owner, leadId, "u_ravi");
  });
});

describe("wallet", () => {
  it("owner credits and debits; a double tap posts once; no debit past the balance", async () => {
    const k = key();
    await cust.adjustWallet(owner, O, { dir: "credit", amountPaise: 500_00, reason: "Goodwill", key: k });
    expect(await cust.adjustWallet(owner, O, { dir: "credit", amountPaise: 500_00, reason: "Goodwill", key: k })).toMatch(/Already posted once/);
    expect(await wallet()).toBe(500_00);
    await cust.adjustWallet(owner, O, { dir: "debit", amountPaise: 200_00, reason: "Correction", key: key() });
    expect(await wallet()).toBe(300_00);
    await expect(cust.adjustWallet(owner, O, { dir: "debit", amountPaise: 301_00, reason: "Too much", key: key() })).rejects.toThrow(/enough balance/);
    for (const bad of [{ amountPaise: 0 }, { amountPaise: -5 }, { amountPaise: 1.5 }, { reason: "abc" }, { amountPaise: 1_00_00_100 }])
      await expect(cust.adjustWallet(owner, O, { dir: "credit", amountPaise: 100, reason: "Good reason", key: key(), ...bad })).rejects.toThrow();
    expect(await wallet()).toBe(300_00);
  });
  it("a salesman needs the switch, stays inside the daily limit, and the owner is told", async () => {
    await give({ pricing: true });
    await expect(cust.adjustWallet(ravi, O, { dir: "credit", amountPaise: 100_00, reason: "Offer credit", key: key() })).rejects.toThrow(/authority/);
    await give({ wallet: true, walletDay: 150 });
    await cust.adjustWallet(ravi, O, { dir: "credit", amountPaise: 100_00, reason: "Offer credit", key: key() });
    await expect(cust.adjustWallet(ravi, O, { dir: "credit", amountPaise: 51_00, reason: "Offer credit", key: key() })).rejects.toThrow(/limit left/);
    await cust.adjustWallet(ravi, O, { dir: "credit", amountPaise: 50_00, reason: "Offer credit", key: key() });
    await expect(cust.adjustWallet(ravi, O, { dir: "credit", amountPaise: 1_00, reason: "Offer credit", key: key() })).rejects.toThrow(/used up/);
    expect((await cust.customerWallet(ravi, O)).leftPaise).toBe(0);
    expect(await wallet()).toBe(450_00);
    expect(await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "wallet"))).toHaveLength(2);
  });
});

describe("pricing", () => {
  it("margins: owner any, a salesman never below the minimum, only changed couriers are saved", async () => {
    await cust.saveMargins(owner, O, { velocity: 100 });
    expect(await own("velocity")).toBe(100);
    await give({ pricing: true });
    const p = await cust.customerPricing(ravi, O);
    const low = p.margins.find((x) => x.key === "ekart")!.lowestBps;
    expect(low).toBeGreaterThan(0);
    await expect(cust.saveMargins(ravi, O, { ekart: low - 1 })).rejects.toThrow(/lowest margin/);
    await cust.saveMargins(ravi, O, { velocity: 100, ekart: low }); // the owner's lower Velocity margin is left alone
    expect([await own("velocity"), await own("ekart")]).toEqual([100, low]);
    await cust.saveMargins(ravi, O, { ekart: null });
    expect(await own("ekart")).toBeNull();
  });
  it("rate plans: activates the owner's plan; a plan below the minimum stays with the owner", async () => {
    const def = await lists.defaultPriceList();
    const mk = async (id: string, bps: number) => { await db.insert(schema.priceLists).values({ id, name: id, margins: Object.fromEntries(lists.LIST_KEYS.map((k) => [k.key, bps])), isDefault: false, createdBy: "u_owner" }); };
    await mk("good", 2500); await mk("cheap", 0);
    await cust.activateRatePlan(ravi, O, "good");
    expect((await cust.customerPricing(ravi, O)).lists.find((l) => l.active)?.id).toBe("good");
    expect((await cust.customerPricing(ravi, O)).lists.find((l) => l.id === "cheap")?.ownerOnly).toBe(true);
    await expect(cust.activateRatePlan(ravi, O, "cheap")).rejects.toThrow(/Only the owner/);
    await cust.activateRatePlan(owner, O, "cheap");
    expect(await own("ekart")).toBe(0);
    await cust.activateRatePlan(ravi, O, def.id);
    expect(await own("ekart")).toBeNull();
  });
});

describe("KYC", () => {
  it("reviews only this customer's documents; approval without documents stays with the owner", async () => {
    const doc = (id: string, orgId: string, docType: string) => db.insert(schema.kycDocuments).values({ id, orgId, docType, storageKey: `kyc/${orgId}/${id}.jpg`, mime: "image/jpeg", sizeBytes: 10, status: "pending" });
    await doc("k1", O, "pan"); await doc("k2", O, "aadhaar"); await doc("k3", O, "cancelled_cheque"); await doc("k9", B, "pan");
    await expect(cust.reviewKyc(ravi, O, "k1", "approved", "")).rejects.toThrow(/authority/);
    await give({ kyc: true });
    await expect(cust.reviewKyc(ravi, O, "k9", "approved", "")).rejects.toThrow(/not found/);
    await expect(cust.reviewKyc(ravi, O, "k1", "rejected", "no")).rejects.toThrow(/reason/);
    await expect(cust.approveKycWithoutDocs(ravi, O, "")).rejects.toThrow(/Only the owner/);
    for (const k of ["k1", "k2"]) await cust.reviewKyc(ravi, O, k, "approved", "");
    expect(approvedMail).not.toHaveBeenCalled();
    expect(await cust.reviewKyc(ravi, O, "k3", "approved", "")).toMatch(/complete/);
    expect(approvedMail).toHaveBeenCalledTimes(1);
    expect((await db.select().from(schema.orgs).where(eq(schema.orgs.id, O)))[0].kycStatus).toBe("approved");
  });
});
