import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { staffPasswordProblem } from "@/lib/staff-password";

// Staff mobile OTP step + staff password rules (owner 2026-12-24) on real Postgres (PGlite + project migrations).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("react", async (o) => ({ ...(await o<typeof import("react")>()), cache: (f: unknown) => f }));
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n)! } : undefined), set: (n: string, v: string) => { jar.set(n, v); }, delete: (n: string) => { jar.delete(n); } }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));
const token = { mobile: "9812345678" };
vi.mock("@/server/auth/firebase-phone", async (o) => ({ ...(await o<object>()), firebasePhoneConfig: async () => ({ projectId: "p" }), verifyFirebasePhoneToken: async () => ({ mobile: token.mobile, uid: "u" }) }));

const S = await import("./session");
const M = await import("./staff-mfa");
const P = await import("./staff-password");
const A = await import("./actions");
const { POST } = await import("@/app/api/auth/firebase-phone/route");
const { hashPassword, sha256 } = await import("@/server/security/crypto");

const post = (body: object) => POST(new Request("http://localhost/api/auth/firebase-phone/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const user = async (id: string) => (await db.select().from(schema.users).where(eq(schema.users.id, id)))[0];
const force = (on: boolean) => db.insert(schema.pricingSettings).values({ key: M.STAFF_MFA_KEY, value: { on } }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: { on } } });
const ID = "x".repeat(30);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.delete(schema.users).where(eq(schema.users.kind, "staff"));
  await db.insert(schema.users).values([
    { id: "own", kind: "staff", name: "Asha Rana", email: "asha@x.test", mobile: "9812345678", staffRole: "owner" },
    { id: "sal", kind: "staff", name: "Ravi", email: "ravi@x.test", mobile: null, staffRole: "sales" },
  ]);
}, 120_000);
beforeEach(async () => { jar.clear(); token.mobile = "9812345678"; await force(false); });

describe("staff OTP step", () => {
  it("changes nothing while OFF", async () => {
    await S.createSession("own", "staff", {});
    expect((await S.readSession("staff"))?.userId).toBe("own");
  });
  it("ON: a password / Google session is not signed in anywhere until the OTP is right", async () => {
    await force(true);
    await S.createSession("own", "staff", {});
    expect(await S.readSession("staff")).toBeNull();
    expect(await S.apiStaff()).toBeNull();
    await expect(S.requireStaff()).rejects.toThrow("REDIRECT /admin/login/");
    expect((await S.readPendingStaff())?.userId).toBe("own");
    token.mobile = "9899999999";
    expect((await post({ op: "staff_mfa", idToken: ID })).status).toBe(403);
    expect(await S.readSession("staff")).toBeNull();
    token.mobile = "9812345678";
    const r = await post({ op: "staff_mfa", idToken: ID, next: "/admin/orders/" });
    expect((await r.json()).redirect).toBe("/admin/orders/");
    expect((await S.requireStaff()).userId).toBe("own");
  });
  it("ON: the OTP alone, without Google or password, does not sign in", async () => {
    await force(true);
    expect((await post({ op: "staff_verify", idToken: ID })).status).toBe(403);
    expect((await post({ op: "staff_mfa", idToken: ID })).status).toBe(401);
    expect(jar.size).toBe(0);
  });
  it("never touches customers", async () => {
    await force(true);
    await db.insert(schema.orgs).values({ id: "o1", name: "O", businessName: "O" });
    await db.insert(schema.users).values({ id: "c1", kind: "customer", orgId: "o1", name: "C", email: "c@x.test" });
    await S.createSession("c1", "customer", {});
    expect((await S.readSession("customer"))?.userId).toBe("c1");
  });
  it("cannot be switched ON while someone would be locked out", async () => {
    const own = { role: "owner", mfaPassed: true };
    expect(await M.setStaffMfa(true, { role: "admin", mfaPassed: true }, true)).toEqual({ ok: false, reason: "owner" });
    expect(await M.setStaffMfa(true, own, false)).toEqual({ ok: false, reason: "sms" });
    expect(await M.setStaffMfa(true, own, true)).toEqual({ ok: false, reason: "mobiles" });
    await db.update(schema.users).set({ mobile: "9811111111" }).where(eq(schema.users.id, "sal"));
    expect(await M.setStaffMfa(true, { ...own, mfaPassed: false }, true)).toEqual({ ok: false, reason: "self" });
    expect(await M.setStaffMfa(true, own, true)).toEqual({ ok: true });
    expect(await M.staffMfaOn()).toBe(true);
    expect(await M.setStaffMfa(false, own, false)).toEqual({ ok: true });
  });
  it("only sends people back to staff pages", () => {
    for (const n of ["https://evil.test/", "//evil.test/", "/portal/", "/admin/mfa/", "/admin/login/", "/admin/\\evil"]) expect(M.safeStaffNext(n)).toBe("");
    expect(M.safeStaffNext("/crm/leads/?a=1")).toBe("/crm/leads/?a=1");
  });
});

describe("staff passwords", () => {
  it("rules", () => {
    const who = { name: "Asha Rana", email: "asha.r@x.test" };
    expect(staffPasswordProblem("Short#1a", who)).toMatch(/12/);
    expect(staffPasswordProblem("alllowercase#12", who)).toMatch(/capital/);
    expect(staffPasswordProblem("NoSpecial12345", who)).toMatch(/special/);
    expect(staffPasswordProblem("Blue#asha#River9", who)).toMatch(/name/);
    expect(staffPasswordProblem("Blue#Tiger#River9", who)).toBeNull();
  });
  it("refuses the last passwords and a second voluntary change in a day", async () => {
    expect(await P.setStaffPassword("own", "Blue#Tiger#River1")).toEqual({ ok: true });
    expect(await P.setStaffPassword("own", "Blue#Tiger#River2")).toEqual({ ok: true });
    expect((await P.setStaffPassword("own", "Blue#Tiger#River1")).ok).toBe(false);
    expect((await P.setStaffPassword("own", "Blue#Tiger#River3", { voluntary: true })).ok).toBe(false);
    expect(((await user("own")).passwordHistory as string[]).length).toBe(1);
  });
  it("an old password opens no session: it leads to the change page, once OTP login is ON", async () => {
    await db.update(schema.users).set({ passwordHash: await hashPassword("Old#Password#99"), passwordChangedAt: null }).where(eq(schema.users.id, "sal"));
    const login = () => { const f = new FormData(); f.set("email", "ravi@x.test"); f.set("password", "Old#Password#99"); return A.staffLogin({}, f); };
    await expect(login()).rejects.toThrow("REDIRECT /admin/");
    jar.clear();
    await force(true);
    let url = "";
    await login().catch((e: Error) => { url = e.message; });
    expect(url).toMatch(/^REDIRECT \/admin\/setup-password\/\?token=/);
    expect(jar.size).toBe(0);
    const [t] = await db.select().from(schema.oneTimeTokens).where(eq(schema.oneTimeTokens.id, sha256(url.split("token=")[1])));
    expect(t.userId).toBe("sal");
  });
});
