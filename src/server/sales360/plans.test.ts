import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { NO_GRANT, cleanGrant } from "@/lib/sales360-access";

// Customers & plan links (owner 2026-12-26) on real SQL: links, who sees which account, sign-up from a link, KYC sending.
const client = new PGlite();
const db = drizzle(client, { schema });
let cookie: string | undefined;
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "vs_plan_link" && cookie ? { value: cookie } : undefined) }), headers: async () => new Headers() }));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));
vi.mock("@/server/crm/onboarding-wa", () => ({ sendSignupWelcome: async () => {} }));

const s360 = await import("./core");
const access = await import("./access");
const cust = await import("./customer");
const plans = await import("./plans");
const lists = await import("@/server/pricing/price-lists");
const { createCustomerAccount } = await import("@/server/auth/accounts");
const { createCustomerRateLink, listCustomerRateLinks } = await import("@/server/customer-rate-links");
const { linkAccounts } = await import("./simple");
const { createLead } = await import("@/server/crm/leads");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const mgr = { userId: "u_mgr", role: "sales" as const, s360: "manager" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const sana = { userId: "u_sana", role: "sales" as const, s360: "executive" as const };
const give = (g: object, who = "u_ravi") => access.setAccess(owner, who, { ...NO_GRANT, ...g });
let n = 0;
/** A new customer signs up; returns the account id. */
async function signUp(link?: string, mobile = `90000002${String(n).padStart(2, "0")}`) {
  cookie = link; n++;
  const userId = await createCustomerAccount({ name: `Shop ${n}`, email: `shop${n}@example.test`, via: "email_otp", mobile, mobileVerified: false, businessName: `Shop ${n}`, dailyParcels: "1-10" });
  cookie = undefined;
  return (await db.select().from(schema.users).where(eq(schema.users.id, userId!)))[0].orgId!;
}
const leadOf = async (org: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.orgId, org)))[0];
const idsOf = async (a: Parameters<typeof plans.accounts>[0], f = {}) => (await plans.accounts(a, f)).rows.map((r) => r.id);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, name, role] of [["u_owner", "Owner", "owner"], ["u_mgr", "Meena", "sales"], ["u_ravi", "Ravi", "sales"], ["u_sana", "Sana", "sales"]] as const)
    await db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });
  await db.insert(schema.salesReps).values({ userId: "u_mgr", isManager: true });
  const mk = (id: string, name: string, bps: number, kind = "zone") => db.insert(schema.priceLists).values({ id, name, kind, margins: Object.fromEntries(lists.LIST_KEYS.map((k) => [k.key, bps])), isDefault: false, createdBy: "u_owner" });
  await lists.priceLists();
  await mk("plus", "Gold Plus", 1200); await mk("saver", "Smart Saver", 100); await mk("flat", "Flat Gold", 1500, "flat");
}, 120_000);
beforeEach(async () => { await give({}); await give({}, "u_sana"); await give({}, "u_mgr"); });

describe("plan links", () => {
  it("stop with the owner's switch, use a plan exactly as it is, and stay with their salesman", async () => {
    const v = { brand: "Sharma Traders", origin: "249401", listId: "saver" };
    await give({ link: false, plan: true });
    await expect(plans.createPlanLink(ravi, v)).rejects.toThrow(/authority/);
    await give({});
    const l = await plans.createPlanLink(ravi, v);
    expect(l).toMatchObject({ by: "u_ravi", listId: "saver", plan: "zone", adjBps: 0 });
    await plans.createPlanLink(sana, { ...v, brand: "Sana Shop", listId: "plus" });
    for (const bad of [{ listId: "flat" }, { listId: "nope" }, { origin: "12" }, { brand: "x" }]) await expect(plans.createPlanLink(ravi, { ...v, ...bad })).rejects.toThrow();
    expect((await plans.planLinks(ravi)).map((x) => [x.brand, x.plan])).toEqual([["Sharma Traders", "Smart Saver"]]);
    expect(await plans.planLinks(ravi, "u_sana")).toHaveLength(1); // a salesman cannot ask for someone else's
    expect(await plans.planLinks(mgr)).toHaveLength(2);
    expect((await plans.planLinks(mgr, "u_sana")).map((x) => x.brand)).toEqual(["Sana Shop"]);
  });
  it("links made at the same moment are all kept", async () => {
    const before = (await listCustomerRateLinks()).length;
    await Promise.all([1, 2, 3, 4].map((i) => createCustomerRateLink({ brand: `Same time ${i}`, origin: "249401", plan: "zone", adjBps: 0 }, "u_owner")));
    expect(await listCustomerRateLinks()).toHaveLength(before + 4);
  });
  it("every salesman may make links from the first day, without any other right, until the owner switches it off", async () => {
    await db.insert(schema.users).values({ id: "u_new", kind: "staff", name: "New", email: "u_new@example.test", staffRole: "sales" });
    const fresh = { userId: "u_new", role: "sales" as const, s360: "executive" as const };
    const m = await access.myAccess(fresh);
    expect(m).toMatchObject({ link: true, profile: false, plan: false, pricing: false, wallet: false, kyc: false });
    expect(await plans.createPlanLink(fresh, { brand: "First day", origin: "249401", listId: "plus" })).toMatchObject({ by: "u_new" });
    // switches saved before the link switch existed
    expect(cleanGrant({ profile: true, plan: false })).toMatchObject({ link: true, plan: false });
    await expect(plans.createPlanLink({ ...fresh, s360: "finance" }, { brand: "Fin", origin: "249401", listId: "plus" })).rejects.toThrow(/reports only/);
    await db.delete(schema.users).where(eq(schema.users.id, "u_new"));
  });
  it("the calculator's plans are the zone-wise lists, without any margin", async () => {
    const p = await plans.salesPlans();
    expect(p.map((x) => x.name)).toEqual(["Current default", "Gold Plus", "Smart Saver"]);
    expect(JSON.stringify(p)).not.toMatch(/margin|bps/i);
  });
});

describe("customers", () => {
  it("a sign-up from a link belongs to its salesman; others see it only as a manager", async () => {
    await give({ plan: true });
    const link = await plans.createPlanLink(ravi, { brand: "Link shop", origin: "249401", listId: "saver" });
    const org = await signUp(link.id), other = await signUp();
    expect((await leadOf(org)).assignedTo).toBe("u_ravi");
    expect((await leadOf(other)).assignedTo).toBeNull();
    expect(await idsOf(ravi)).toEqual([org]);
    expect(await idsOf(ravi, { owner: "u_sana" })).toEqual([org]);
    expect(await idsOf(sana)).toEqual([]);
    expect(await idsOf(mgr)).toEqual(expect.arrayContaining([org, other]));
    expect(await idsOf(owner, { owner: "none" })).toContain(other);
    expect((await plans.accounts(ravi)).rows[0]).toMatchObject({ linkPlan: "Smart Saver", ownerName: "Ravi", canOpen: true });
    // the link's plan is not switched on by itself
    expect((await db.select().from(schema.markupRules).where(eq(schema.markupRules.orgId, org)))).toHaveLength(0);
    const team = await plans.salesTeam(mgr);
    expect(team.find((t) => t.id === "u_ravi")).toMatchObject({ accounts: 1, fromLinks: 1, kyc: 0, shipping: 0 });
    await expect(plans.salesTeam(ravi)).rejects.toThrow(/Only/);
  });
  it("a lead another salesman already works on stays with that salesman; a waiting lead goes to the link's salesman", async () => {
    await give({ plan: true });
    const link = await plans.createPlanLink(ravi, { brand: "Two", origin: "249401", listId: "plus" });
    const a = await createLead({ name: "Taken", mobile: "9000000901", source: "website" }, null);
    await s360.assignLead(owner, a.id, "u_sana");
    await createLead({ name: "Waiting", mobile: "9000000902", source: "website" }, null);
    expect((await leadOf(await signUp(link.id, "9000000901"))).assignedTo).toBe("u_sana");
    expect((await leadOf(await signUp(link.id, "9000000902"))).assignedTo).toBe("u_ravi");
  });
  it("a sign-up without a mobile still reaches the salesman through the 5-minute check", async () => {
    await give({ plan: true });
    cookie = (await plans.createPlanLink(ravi, { brand: "Google", origin: "249401", listId: "plus" })).id;
    await createCustomerAccount({ name: "Google Shop", email: "g@example.test", via: "google" });
    cookie = undefined;
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, "g@example.test"));
    await linkAccounts();
    expect((await leadOf(u.orgId!)).assignedTo).toBe("u_ravi");
  });
});

describe("activating a plan", () => {
  it("the plan switch activates every zone plan on an own customer, and shows or changes no %", async () => {
    await give({ plan: true });
    const org = (await idsOf(ravi))[0];
    await cust.activateRatePlan(ravi, org, "saver");
    const p = await cust.customerPricing(ravi, org);
    expect(p.lists.map((l) => [l.name, l.active])).toEqual([["Current default", false], ["Gold Plus", false], ["Smart Saver", true]]);
    expect(p.margins).toEqual([]);
    await expect(cust.activateRatePlan(ravi, org, "flat")).rejects.toThrow(/Only the owner/);
    await expect(cust.saveMargins(ravi, org, { velocity: 100 })).rejects.toThrow(/authority/);
    await give({ plan: true }, "u_sana");
    await expect(cust.activateRatePlan(sana, org, "plus")).rejects.toThrow(/not found/);
  });
});

describe("KYC sending", () => {
  it("goes to the Admin or a manager who may approve, only with a document waiting, only for an own customer", async () => {
    await give({ plan: true });
    const link = await plans.createPlanLink(ravi, { brand: "Kyc", origin: "249401", listId: "plus" });
    const org = await signUp(link.id);
    await expect(plans.sendKyc(ravi, org, "admin")).rejects.toThrow(/No KYC document/);
    await db.insert(schema.kycDocuments).values({ id: "kd1", orgId: org, docType: "pan", storageKey: `kyc/${org}/a.jpg`, mime: "image/jpeg", sizeBytes: 10, status: "pending" });
    await expect(plans.sendKyc(sana, org, "admin")).rejects.toThrow(/not found/);
    await expect(plans.sendKyc(ravi, org, "u_mgr")).rejects.toThrow(/Choose/);
    await expect(plans.sendKyc(ravi, org, "u_sana")).rejects.toThrow(/Choose/);
    await plans.sendKyc(ravi, org, "admin");
    expect((await plans.kycWaitingFor(owner)).map((w) => [w.id, w.by, w.to])).toEqual([[org, "Ravi", "Admin"]]);
    expect(await plans.kycWaitingFor(mgr)).toEqual([]);
    await give({ kyc: true }, "u_mgr");
    expect(await plans.kycManagers(ravi)).toEqual([{ id: "u_mgr", name: "Meena" }]);
    await plans.sendKyc(ravi, org, "u_mgr");
    expect((await plans.kycWaitingFor(mgr)).map((w) => w.id)).toEqual([org]);
    expect(await plans.kycWaitingFor(ravi)).toEqual([]);
    await expect(cust.reviewKyc(ravi, org, "kd1", "approved", "")).rejects.toThrow(/authority/);
    await cust.reviewKyc(mgr, org, "kd1", "approved", "");
    expect(await plans.kycWaitingFor(mgr)).toEqual([]); // nothing waits any more
  });
});
