import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import * as schema from "@/server/db/schema";
import { TERMS_DEFAULT } from "@/lib/staff-joining";
import { can, hasRole, joinRoles, permissionsOf, ROLE_PERMISSIONS } from "@/server/auth/rbac";

// Selfie attendance and salary (owner 2026-12-26) on real Postgres (PGlite + project migrations).
delete process.env.RESEND_API_KEY;
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("react", async (o) => ({ ...(await o<typeof import("react")>()), cache: (f: unknown) => f }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));

const A = await import("./staff-attendance");
const { encryptJson } = await import("@/server/security/crypto");
const { ROLE_COL } = await import("@/server/auth/role-column");
const { payslipPdf } = await import("./staff-payslip-pdf");
const { checkIn } = await import("@/server/team/work/attendance");
const { devOutbox } = await import("@/server/email/transport");
const { manageRoles } = { manageRoles: (await import("./staff-joining")).cleanRoles };

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const at = (day: string, t: string) => new Date(`${day}T${t}:00+05:30`);
const row = async (day: string, u = "ravi") => (await db.select().from(schema.attendanceDays).where(and(eq(schema.attendanceDays.userId, u), eq(schema.attendanceDays.day, day))))[0];
const own = { userId: "own", role: "owner" }, mgr = { userId: "mgr", role: "manager" };
const s = (userId: string, role = "sales") => ({ userId, role, impersonatorId: null });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([
    { id: "own", kind: "staff", name: "Asha", email: "asha@x.test", staffRole: "owner" },
    { id: "ravi", kind: "staff", name: "Ravi Kumar", email: "ravi@x.test", staffRole: "sales", extraRoles: ["finance"] },
    { id: "mgr", kind: "staff", name: "Mina", email: "mina@x.test", staffRole: "manager" },
  ]);
  const termsEnc = encryptJson({ ...TERMS_DEFAULT, jobTitle: "Sales Executive", startDay: "2027-04-01", salary: 15000 });
  await db.insert(schema.staffJoinings).values([{ userId: "ravi", termsEnc, termsSha256: "x", mustSign: false, attendanceFrom: "2027-04-01" }, { userId: "mgr", termsEnc, termsSha256: "x", mustSign: false }]);
}, 120_000);

describe("roles", () => {
  it("one person has the rights of all their roles, and the database gives the same string", async () => {
    const [r] = await db.select({ role: ROLE_COL }).from(schema.users).where(eq(schema.users.id, "ravi"));
    expect(r.role).toBe("sales+finance");
    expect(joinRoles("sales", ["finance"])).toBe(r.role);
    expect((await db.select({ role: ROLE_COL }).from(schema.users).where(eq(schema.users.id, "own")))[0].role).toBe("owner");
    expect([can(r.role, "crm.read"), can(r.role, "finance.read"), can(r.role, "staff.manage"), hasRole(r.role, "finance"), hasRole(r.role, "owner")]).toEqual([true, true, false, true, false]);
    expect(new Set(permissionsOf(r.role))).toEqual(new Set([...ROLE_PERMISSIONS.sales, ...ROLE_PERMISSIONS.finance]));
  });
  it("owner can never be slipped in as an extra role, and unknown roles give nothing", () => {
    expect(manageRoles("sales", ["owner"])).toBeNull();
    expect(manageRoles("boss", [])).toBeNull();
    expect(manageRoles("sales", ["finance", "finance", "sales"])).toEqual({ main: "sales", extra: ["finance"] });
    expect(joinRoles("sales", ["owner", "x"])).toBe("sales");
    for (const bad of [null, "", "boss", "constructor", "toString"]) expect(can(bad as never, "crm.read")).toBe(false);
  });
  it("manager, marketing and hr never see salaries or money settings", () => {
    for (const r of ["manager", "marketing", "hr"] as const) for (const p of ["staff.manage", "finance.write", "pricing.write"] as const) if ((ROLE_PERMISSIONS.owner as string[]).includes(p)) expect(can(r, p)).toBe(false);
  });
});

describe("selfie in and out", () => {
  const day = "2027-04-05"; // Monday
  it("asks for the selfie only on a working day around the working hours, never the owner", async () => {
    expect(await A.needsCheckIn(s("ravi"), at(day, "09:30"))).toBe(true);
    expect(await A.needsCheckIn(s("ravi"), at(day, "05:00"))).toBe(false);
    expect(await A.needsCheckIn(s("ravi"), at(day, "20:00"))).toBe(false);
    expect(await A.needsCheckIn(s("ravi"), at("2027-04-04", "11:00"))).toBe(false); // Sunday
    expect(await A.needsCheckIn(s("mgr"), at(day, "11:00"))).toBe(false); // not started
    expect(await A.needsCheckIn({ userId: "ravi", role: "owner" }, at(day, "11:00"))).toBe(false);
  });
  it("needs a picture or a reason, saves the server time, and only once", async () => {
    await expect(A.punch("ravi", { side: "out", photo: PNG, via: "live" }, at(day, "11:00"))).rejects.toThrow(/Start your work/);
    await expect(A.punch("ravi", { side: "in", photo: null, via: "live" }, at(day, "11:00"))).rejects.toThrow(/Take a selfie/);
    await expect(A.punch("ravi", { side: "in", photo: Buffer.from("%PDF-1.4 x"), via: "live" }, at(day, "11:00"))).rejects.toThrow(/could not be read/);
    const both = await Promise.allSettled([1, 2].map(() => A.punch("ravi", { side: "in", photo: PNG, via: "live" }, at(day, "11:00"))));
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const r = await row(day);
    expect(r).toMatchObject({ inVia: "live", status: "present" });
    expect(+r.checkInAt!).toBe(+at(day, "11:00"));
    expect(await A.photoKey(r.id, "in")).toMatchObject({ userId: "ravi" });
    expect(await A.needsCheckIn(s("ravi"), at(day, "11:05"))).toBe(false);
    const [live] = (await A.liveDay(day, at(day, "12:00"))).filter((x) => x.person.userId === "ravi");
    expect(live).toMatchObject({ state: "working", lateMin: 60, workedMin: 60 });
  });
  it("leaving without a camera needs a reason and tells the manager", async () => {
    const r = await A.punch("ravi", { side: "out", photo: null, via: "live", note: "Camera broken" }, at(day, "18:00"));
    expect(r.message).toMatch(/1 h early/);
    expect(await row(day)).toMatchObject({ outVia: "none", outNote: "Camera broken" });
    expect((await db.select().from(schema.staffAlerts)).at(-1)).toMatchObject({ perm: "staff.attendance" });
    await expect(A.punch("ravi", { side: "out", photo: PNG, via: "live" }, at(day, "19:00"))).rejects.toThrow(/already left/);
  });
  it("the team portal button cannot be used to skip the selfie", async () => {
    await expect(checkIn({ userId: "ravi", isSuperAdmin: true, preview: null, roles: [], grants: [{ role: "x", departmentId: null, resource: "attendance", action: "create", scope: "self" }] } as never, at("2027-04-06", "10:00"))).rejects.toThrow(/selfie/);
  });
  it("leave can be told, cancelled, and not on a day off", async () => {
    const now = at("2027-04-06", "09:00");
    await expect(A.tellLeave("ravi", "2027-04-11", "Family", now)).rejects.toThrow(/already off/);
    await expect(A.tellLeave("ravi", "2027-04-05", "Family", now)).rejects.toThrow(/today or a later/);
    await A.tellLeave("ravi", "2027-04-07", "Family", now);
    await A.tellLeave("ravi", "2027-04-08", "Family", now);
    await A.cancelLeave("ravi", "2027-04-08", now);
    expect((await A.myLeaves("ravi", now)).map((l) => l.day)).toEqual(["2027-04-07"]);
    expect(await A.needsCheckIn(s("ravi"), at("2027-04-07", "11:00"))).toBe(false);
  });
});

describe("corrections and salary", () => {
  const may = at("2027-05-01", "09:00");
  it("a correction needs a reason; nobody corrects their own day", async () => {
    const fix = { userId: "ravi", day: "2027-04-06", fix: "times", from: "10:00", to: "19:00", note: "Forgot" };
    await expect(A.fixDay(own, { ...fix, note: "" }, may)).rejects.toThrow(/why/);
    await expect(A.fixDay({ userId: "ravi", role: "sales+manager" }, fix, may)).rejects.toThrow(/your own/);
    await expect(A.fixDay(mgr, { ...fix, to: "09:00" }, may)).rejects.toThrow(/later/);
    await A.fixDay(mgr, fix, may);
    expect(await row("2027-04-06")).toMatchObject({ source: "hr", correctedBy: "mgr" });
  });
  it("closes only a finished month without missing exits, freezes it, and pays it once into the expenses", async () => {
    await db.insert(schema.attendanceDays).values(Array.from({ length: 30 }, (_, i) => `2027-04-${String(i + 1).padStart(2, "0")}`).filter((d) => new Date(d).getUTCDay() !== 0 && !["2027-04-05", "2027-04-06", "2027-04-07", "2027-04-09", "2027-04-12"].includes(d))
      .map((d) => ({ id: `t${d}`, userId: "ravi", day: d, status: "present", source: "self", checkInAt: at(d, "10:00"), checkOutAt: d === "2027-04-30" ? null : at(d, "19:00") })));
    await expect(A.closeMonth("own", "ravi", "2027-04", at("2027-04-30", "20:00"))).rejects.toThrow(/not over/);
    await expect(A.closeMonth("own", "ravi", "2027-04", may)).rejects.toThrow(/no exit/);
    await A.fixDay(own, { userId: "ravi", day: "2027-04-30", fix: "excused", note: "Portal was down" }, may);
    await A.setAdjust("own", "ravi", "2027-04", "-1000", "Advance");
    // 3 absent days (2 free, 1 cut = 500), 5 April: 60 min late + 60 min early = 111
    const m = (await A.payMonth("ravi", "2027-04", may))!;
    expect(m).toMatchObject({ status: "open", totalPaise: 1_500_000 - 50_000 - 11_100 - 100_000, pay: { leaveUsed: 3, leaveCut: 1 } });
    await A.closeMonth("own", "ravi", "2027-04", may);
    await expect(A.fixDay(own, { userId: "ravi", day: "2027-04-09", fix: "excused", note: "Late change" }, may)).rejects.toThrow(/closed/);
    await expect(A.setAdjust("own", "ravi", "2027-04", "5", "More")).rejects.toThrow(/closed/);
    await A.setHoliday("own", "2027-04-09", "New holiday"); // a closed payslip does not change
    expect((await A.payMonth("ravi", "2027-04", may))!.totalPaise).toBe(m.totalPaise);
    const stored = JSON.stringify(await db.select().from(schema.staffPayMonths));
    expect(stored).not.toMatch(/1338900|Advance/); // amounts are encrypted
    await expect(A.markPaid("own", "ravi", "2027-04", { paidOn: "2027-05-09", ref: "UTR1" }, may)).rejects.toThrow(/day you paid/);
    const r = await Promise.allSettled([1, 2].map(() => A.markPaid("own", "ravi", "2027-04", { paidOn: "2027-05-01", ref: "UTR12345" }, may)));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const ex = await db.select().from(schema.businessExpenses);
    expect(ex).toHaveLength(1);
    expect(ex[0]).toMatchObject({ category: "Staff salary", amountPaise: m.totalPaise, dedupeKey: "staff_salary:ravi:2027-04" });
    expect(devOutbox[0]).toMatchObject({ to: "ravi@x.test" });
    expect(devOutbox[0].text).not.toMatch(/13,?389/);
    await expect(A.reopenMonth("own", "ravi", "2027-04")).rejects.toThrow(/not paid/);
    expect((await PDFDocument.load(await payslipPdf((await A.payMonth("ravi", "2027-04", may))!))).getPageCount()).toBe(1);
  });
  it("an adjustment made while closing is never lost: either frozen with it or refused", async () => {
    const june = at("2027-06-01", "09:00");
    await db.insert(schema.staffHolidays).values(Array.from({ length: 31 }, (_, i) => ({ day: `2027-05-${String(i + 1).padStart(2, "0")}`, name: "Closed" })));
    const [c, a] = await Promise.allSettled([A.closeMonth("own", "ravi", "2027-05", june), A.setAdjust("own", "ravi", "2027-05", "700", "Bonus")]);
    const m = (await A.payMonth("ravi", "2027-05", june))!;
    if (c.status === "fulfilled" && a.status === "fulfilled") expect(m.totalPaise).toBe(1_570_000);
    else expect([c, a].filter((x) => x.status === "rejected")).toHaveLength(1);
  });
  it("people without attendance are not on the salary list; old selfies are deleted, times stay", async () => {
    expect((await A.payMonths("2027-04", undefined, may)).map((x) => x.person.userId)).toEqual(["ravi"]);
    expect(await A.sweepPhotos(at("2027-05-01", "09:00"))).toBe(0);
    expect(await A.sweepPhotos(at("2027-12-01", "09:00"))).toBe(1);
    expect(await row("2027-04-05")).toMatchObject({ inPhoto: null, checkInAt: expect.any(Date) });
  });
});
