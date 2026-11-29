import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { canSee, effectivePerms } from "@/lib/franchise-perms";

// Real SQL on PGlite: franchise staff get only what the owner gives, never more than Admin allows; no cross-franchise changes.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ revokeAllSessions: async () => {} }));

const team = await import("./team");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, code, user, status] of [["fr_a", "VSF-0001", "u_own_a", "active"], ["fr_b", "VSF-0002", "u_own_b", "active"], ["fr_t", "VSF-0003", "u_own_t", "terminated"]]) {
    await db.insert(schema.users).values({ id: user, kind: "franchise", name: `Owner ${code}`, email: `${user}@example.test` });
    await db.insert(schema.franchises).values({ id, code, businessName: code, ownerName: "O", mobile: "9876500000", email: `${user}@example.test`, status, userId: user });
  }
});

describe("permission rules", () => {
  it("owner gets what Admin allows; staff the overlap; pages follow", () => {
    expect([...effectivePerms(null, { owner: true })]).toContain("pricing.edit");
    expect([...effectivePerms(["customers.view"], { owner: true })]).toEqual(["customers.view"]);
    expect([...effectivePerms(["customers.view"], { owner: false, perms: ["customers.view", "pricing.edit", "bogus"] })]).toEqual(["customers.view"]);
    const p = new Set(["customers.view"]);
    expect(canSee("/franchise/customers/", p, false)).toBe(true);
    expect(canSee("/franchise/pricing/", p, false)).toBe(false);
    expect(canSee("/franchise/team/", p, false)).toBe(false);
    expect(canSee("/franchise/team/", p, true)).toBe(true);
  });
});

describe("team", () => {
  it("the owner adds staff with a role; the staff login sees only that role's pages", async () => {
    const owner = (await team.franchiseContext("u_own_a"))!;
    expect(owner.owner).toBe(true);
    const r = await team.addStaff(owner, { name: "Ravi Ops", email: "RAVI@example.test", role: "operations" });
    expect(r.email).toBe("ravi@example.test");
    expect(r.token.length).toBeGreaterThan(20);
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, "ravi@example.test"));
    const staff = (await team.franchiseContext(u.id))!;
    expect(staff).toMatchObject({ owner: false, role: "operations" });
    expect(staff.franchise.id).toBe("fr_a");
    expect([...staff.perms].sort()).toEqual(["customers.act", "customers.view", "referral.share"]);
    await expect(team.addStaff(staff, { name: "X", email: "x@example.test", role: "accounts" })).rejects.toThrow(/Only the franchise owner/);
    await expect(team.addStaff(owner, { name: "Dup", email: "ravi@example.test", role: "support" })).rejects.toThrow(/already has a franchise login/);
  });

  it("Admin limits shrink staff at once; custom boxes beyond the franchise are dropped", async () => {
    await team.saveFranchisePermissions("u_admin", "fr_a", ["customers.view", "earnings.view"]);
    const owner = (await team.franchiseContext("u_own_a"))!;
    expect([...owner.perms].sort()).toEqual(["customers.view", "earnings.view"]);
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, "ravi@example.test"));
    expect([...(await team.franchiseContext(u.id))!.perms]).toEqual(["customers.view"]);
    await team.addStaff(owner, { name: "Acc", email: "acc@example.test", role: "custom", perms: ["earnings.view", "pricing.edit"] });
    const [m] = await db.select().from(schema.franchiseMembers).innerJoin(schema.users, eq(schema.users.id, schema.franchiseMembers.userId)).where(eq(schema.users.email, "acc@example.test"));
    expect(m.franchise_members.permissions).toEqual(["earnings.view"]);
    // all ticked = no limit stored
    await team.saveFranchisePermissions("u_admin", "fr_a", ["customers.view", "customers.finance", "customers.act", "pricing.edit", "earnings.view", "expenses.edit", "referral.share", "marketing.manage", "billing.manage", "branding.edit"]);
    expect((await db.select().from(schema.franchises).where(eq(schema.franchises.id, "fr_a")))[0].permissions).toBeNull();
  });

  it("another franchise cannot change or switch off this franchise's staff", async () => {
    const [m] = await db.select().from(schema.franchiseMembers).where(eq(schema.franchiseMembers.franchiseId, "fr_a")).limit(1);
    const ownerB = (await team.franchiseContext("u_own_b"))!;
    await expect(team.updateStaff(ownerB, m.id, "accounts", [])).rejects.toThrow(/not found/);
    await expect(team.setStaffActive(ownerB, m.id, false)).rejects.toThrow(/not found/);
  });

  it("a turned-off staff login and any login of a terminated franchise get no access", async () => {
    const ownerA = (await team.franchiseContext("u_own_a"))!;
    const [m] = await db.select().from(schema.franchiseMembers).where(eq(schema.franchiseMembers.franchiseId, "fr_a")).limit(1);
    expect(await team.setStaffActive(ownerA, m.id, false)).toBeNull();
    expect(await team.franchiseContext(m.userId)).toBeNull();
    expect(typeof (await team.setStaffActive(ownerA, m.id, true))).toBe("string"); // back on with a new link
    expect(await team.franchiseContext(m.userId)).not.toBeNull();
    expect(await team.franchiseContext("u_own_t")).toBeNull();
  });
});
