import { createHash } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, sql } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import * as schema from "@/server/db/schema";
import { agreementText } from "@/lib/team/staff-agreement";
import { agreementParts, commissionWords, joiningAgreement, parseTerms, termRows } from "@/lib/staff-joining";
import { EMBEDDED_MIGRATIONS } from "@/server/db/migrations.generated";

// Staff joining (owner 2026-12-25) on real Postgres (PGlite + project migrations). Mails go to the development outbox only.
delete process.env.RESEND_API_KEY;
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("react", async (o) => ({ ...(await o<typeof import("react")>()), cache: (f: unknown) => f }));
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n)! } : undefined), set: (n: string, v: string) => { jar.set(n, v); }, delete: (n: string) => { jar.delete(n); } }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));

const J = await import("./staff-joining");
const K = await import("./staff-kyc");
const S = await import("@/server/auth/session");
const M = await import("@/server/auth/staff-mfa");
const { setStaffPassword } = await import("@/server/auth/staff-password");
const { devOutbox } = await import("@/server/email/transport");
const { retryEmail } = await import("@/server/email/service");
const { GET, POST } = await import("@/app/api/admin/joining/[id]/route");

const TERMS = { jobTitle: "Sales Executive", employmentType: "permanent", startDay: "2027-01-01", salary: "15,000", commission: "0.5% of freight", payDay: "7", weeklyOff: "Sunday", timeFrom: "10:00", timeTo: "19:00", workPlace: "Vishwaship office, Haridwar", probationMonths: "3", probationNoticeDays: "7", noticeDays: "30", other: "" };
const user = async (id: string) => (await db.select().from(schema.users).where(eq(schema.users.id, id)))[0];
const joining = async (id: string) => (await db.select().from(schema.staffJoinings).where(eq(schema.staffJoinings.userId, id)))[0];
const tokenIn = (text: string) => /setup-password\/\?token=([\w-]+)/.exec(text)?.[1] ?? "";
const resetMailLimit = () => db.execute(sql`delete from rate_limits`);
const mfa = (on: boolean) => db.insert(schema.pricingSettings).values({ key: M.STAFF_MFA_KEY, value: { on } }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: { on } } });
const meta = { ip: "203.0.113.9", ua: "Test Phone" };
const signInput = async (id: string, over: object = {}) => ({ typedName: "ravi  KUMAR", parentName: "Mohan Kumar", address: "12 Main Road, Haridwar 249401", agree: true, readToEnd: true, version: (await J.draftAgreement(id))!.version, termsSha256: (await joining(id)).termsSha256, ...over });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const KYC = { dob: "1998-05-10", parentName: "Mohan Kumar", address: "12 Main Road, Haridwar 249401", emergencyName: "Sita Devi", emergencyMobile: "+91 98222 22222", idType: "aadhaar", aadhaarLast4: "1234", pan: "ABCDE1234F", accountName: "Ravi Kumar", account: "123456789012", ifsc: "SBIN0001234", upi: "", qualification: "BA" };
const add = (over: object = {}) => J.addStaff("own", { name: "Ravi Kumar", email: "Ravi@x.test", mobile: "+91 98111 11111", role: "sales", terms: TERMS, ...over });
let ravi = "";

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([
    { id: "own", kind: "staff", name: "Asha Rana", email: "asha@x.test", mobile: "9812345678", staffRole: "owner", createdAt: new Date("2026-01-01") },
    { id: "old", kind: "staff", name: "Meena", email: "meena@x.test", staffRole: "support", createdAt: new Date("2026-02-01") },
    { id: "gone", kind: "staff", name: "Left", email: "left@x.test", staffRole: "sales", active: false, createdAt: new Date("2026-03-01") },
  ]);
  // what the migration does to staff who are already there: run its employee statements again on this data
  for (const q of EMBEDDED_MIGRATIONS.find((m) => m.tag === "0139_staff_joining")!.sql) await db.execute(sql.raw(q));
}, 120_000);
beforeEach(async () => { jar.clear(); await mfa(false); await resetMailLimit(); });

describe("pay terms", () => {
  it("are checked, and Hindi letters are refused because the PDF cannot print them", () => {
    expect(parseTerms(TERMS)).toMatchObject({ ok: true, terms: { salary: 15000, payDay: 7 } });
    expect(parseTerms({ ...TERMS, salary: "", commission: "" })).toMatchObject({ ok: false, message: expect.stringMatching(/how the person is paid/) });
    expect(parseTerms({ ...TERMS, commission: "", salary: "0" }).ok).toBe(false);
    expect(parseTerms({ ...TERMS, salary: "" })).toMatchObject({ ok: true, terms: { salary: 0 } });
    expect(parseTerms({ ...TERMS, salary: "-5" }).ok).toBe(false);
    expect(parseTerms({ ...TERMS, startDay: "2027-02-30" }).ok).toBe(false);
    expect(parseTerms({ ...TERMS, payDay: "31" }).ok).toBe(false);
    expect(parseTerms({ ...TERMS, other: "सेल्स" })).toMatchObject({ ok: false, message: expect.stringMatching(/English/) });
    expect(parseTerms({ ...TERMS, other: "Travel ₹500 – paid" })).toMatchObject({ ok: true, terms: { other: "Travel Rs. 500 - paid" } });
  });
  it("commission words follow the Sales Team rule", () => {
    const r = { freightBps: 50, mgrFreightBps: 100, shareBps: 0, bonusPaise: 0, months: 3, holdDays: 7, minPayoutPaise: 50_000 };
    expect(commissionWords(r)).toMatch(/^0\.5% of the freight .* first 3 months .* 7 days after delivery/);
    expect(commissionWords(r, true)).toMatch(/^1% of the freight/);
    expect(commissionWords({ ...r, freightBps: 0 })).toBe("");
  });
  it("the agreement prints every term; the joining-form agreement is unchanged", () => {
    const t = parseTerms(TERMS); if (!t.ok) throw new Error();
    const text = joiningAgreement({ name: "Ravi Kumar", parentName: "Mohan", address: "Haridwar" }, "VS-0009", t.terms, "25 December 2026");
    expect(text).toMatch(/^[\x20-\x7E\n]*$/);
    expect(text).not.toMatch(/undefined|joining form|NaN/);
    const p = agreementParts(text);
    expect(p.terms).toEqual(termRows(t.terms));
    expect(p.sections).toHaveLength(12);
    expect(p.intro.join(" ")).toContain("VS-0009");
    expect(joiningAgreement({ name: "R", parentName: "", address: "" }, "VS-1", { ...t.terms, probationMonths: 0 }, "x")).toMatch(/no probation period/);
    const old = agreementText({ company: "C", name: "N", parentName: "P", address: "A", jobTitle: "J", department: "D", today: "1 Jan 2026" });
    expect(createHash("sha256").update(old).digest("hex")).toBe("03a69d60eda745d4657f533db7bbe198fe11370347dccd9ab5254f2a01693230");
  });
});

describe("employee ID", () => {
  it("existing staff got one each, oldest first, and running it again changes nothing", async () => {
    const list = await J.staffList();
    expect(list.map((r) => [r.user.id, r.code, r.step])).toEqual([["own", "VS-0001", "none"], ["old", "VS-0002", "none"], ["gone", "VS-0003", "none"]]);
    for (const q of EMBEDDED_MIGRATIONS.find((m) => m.tag === "0139_staff_joining")!.sql) await db.execute(sql.raw(q));
    expect(await db.select().from(schema.employees)).toHaveLength(3);
    const [gone] = await db.select().from(schema.employees).where(eq(schema.employees.userId, "gone"));
    expect(gone.status).toBe("exited");
  });
});

describe("adding a person", () => {
  it("refuses bad details without creating anything", async () => {
    for (const bad of [{ email: "x" }, { name: "रवि" }, { mobile: "123" }, { role: "boss" }, { email: "asha@x.test" }, { mobile: "9812345678" }, { terms: { ...TERMS, salary: "", commission: "" } }]) await expect(add(bad)).rejects.toBeInstanceOf(J.JoiningError);
    await mfa(true);
    await expect(add({ mobile: "" })).rejects.toThrow(/OTP login is ON/);
    expect(await db.select().from(schema.staffJoinings)).toHaveLength(0);
    expect(devOutbox).toHaveLength(0);
  });
  it("gives the next employee ID and mails the details with a one-time link, but no pay and no password", async () => {
    const r = await add();
    ravi = r.id;
    expect(r.mail).toMatchObject({ ok: true });
    const m = devOutbox[0];
    expect(m.to).toBe("ravi@x.test");
    for (const part of ["VS-0004", "Sales Executive", "Login ID", "1 January 2027", "/admin/login/", "vishwaship-logo-on-dark.png"]) expect(m.html).toContain(part);
    expect(m.html + m.text).not.toMatch(/15,?000|0\.5%/);
    const token = tokenIn(m.text);
    expect(token.length).toBeGreaterThan(30);
    const logs = await db.select().from(schema.emailLogs);
    expect(JSON.stringify(logs)).not.toContain(token); // the link is never kept in Email Logs
    expect((await retryEmail(logs[0].id)).ok).toBe(false);
    expect(await J.joiningLink(token)).toMatchObject({ state: "ready", code: "VS-0004", email: "ravi@x.test" });
    expect(JSON.stringify(await joining(ravi))).not.toMatch(/15000/); // pay is stored encrypted
  });
  it("shows a failed mail, and Send again with a corrected address makes the old link useless", async () => {
    const r = await add({ email: "typo+fail@x.test", mobile: "", name: "Typo Person" });
    expect(r.mail.ok).toBe(false);
    expect(await joining(r.id)).toMatchObject({ mailStatus: "failed", mailError: expect.stringMatching(/simulated/) });
    const first = tokenIn(r.mail.link!);
    expect(await J.sendJoiningMail("own", r.id)).toMatchObject({ ok: false, message: expect.stringMatching(/20 seconds/) });
    expect(await J.sendJoiningMail("own", r.id, "ravi@x.test")).toMatchObject({ ok: false, message: expect.stringMatching(/already exists/) });
    expect(await J.sendJoiningMail("own", r.id, "right@x.test")).toMatchObject({ ok: true });
    expect((await user(r.id)).email).toBe("right@x.test");
    expect((await J.joiningLink(first))!.state).toBe("used");
    expect(await joining(r.id)).toMatchObject({ mailStatus: "sent", mailCount: 2, mailError: null });
  });
});

describe("password, then agreement", () => {
  it("opening the link is recorded only by the real page, and does not use it up", async () => {
    const token = tokenIn(devOutbox.find((m) => m.to === "ravi@x.test")!.text);
    await J.joiningLink(token);
    expect((await joining(ravi)).openedAt).toBeNull();
    await J.markLinkOpened(token);
    expect((await joining(ravi)).openedAt).not.toBeNull();
    expect((await J.joiningLink(token))!.state).toBe("ready");
  });
  it("a new person sees no staff page before signing; the OTP comes first when it is ON", async () => {
    expect(await setStaffPassword(ravi, "Blue#Tiger#River9")).toEqual({ ok: true });
    await S.createSession(ravi, "staff", {});
    expect(await S.readSession("staff")).toBeNull();
    expect(await S.apiStaff("crm.read")).toBeNull();
    expect(await S.pendingStaffStep()).toBe("/admin/joining/");
    expect((await S.joiningStaff())?.userId).toBe(ravi);
    await mfa(true);
    expect(await S.pendingStaffStep()).toBe("/admin/mfa/");
    expect(await S.joiningStaff()).toBeNull();
  });
  it("Send again now mails the agreement link, not a new password link", async () => {
    expect((await J.sendJoiningMail("own", ravi)).link).toBeUndefined();
    expect(devOutbox[0].text).not.toContain("token=");
    expect(devOutbox[0].html).toContain("/admin/joining/");
  });
  it("the KYC form comes before the agreement, is stored encrypted, and is checked by the owner", async () => {
    await expect(J.signStaffAgreement(ravi, await signInput(ravi), meta)).rejects.toThrow(/KYC form first/);
    await expect(K.submitKyc(ravi, KYC)).rejects.toThrow(/Passport-size photo/);
    await expect(K.saveKycFile(ravi, "photo", Buffer.from("not a picture"))).rejects.toThrow(/Upload a photo/);
    await expect(K.saveKycFile(ravi, "constructor", PNG)).rejects.toThrow(/Unknown/);
    await Promise.all([K.saveKycFile(ravi, "photo", PNG), K.saveKycFile(ravi, "id_front", PNG)]);
    for (const bad of [{ dob: "2015-01-01" }, { aadhaarLast4: "123456789012" }, { ifsc: "X" }, { account: "12" }, { address: "Haridwar no pin code" }, { emergencyMobile: "123" }]) await expect(K.submitKyc(ravi, { ...KYC, ...bad })).rejects.toBeInstanceOf(J.JoiningError);
    await K.submitKyc(ravi, KYC);
    const [k] = await db.select().from(schema.staffKyc).where(eq(schema.staffKyc.userId, ravi));
    expect(k.status).toBe("submitted");
    expect(JSON.stringify(k)).not.toMatch(/123456789012|ABCDE1234F/);
    await expect(K.submitKyc(ravi, KYC)).rejects.toThrow(/already sent/);
    expect(await K.reviewKyc("own", ravi, false, "The photo is not clear")).toEqual({ mail: true });
    expect(devOutbox[0].text).toContain("The photo is not clear");
    await K.saveKycFile(ravi, "photo", PNG);
    await K.submitKyc(ravi, KYC);
    await K.reviewKyc("own", ravi, true, "");
    await expect(K.saveKycFile(ravi, "photo", PNG)).rejects.toThrow(/already sent/);
    expect((await J.draftAgreement(ravi))!).toMatchObject({ parentName: "Mohan Kumar" });
  });
  it("refuses an unread, unticked, wrongly named, outdated or changed agreement", async () => {
    for (const bad of [{ readToEnd: false }, { agree: false }, { typedName: "Someone Else" }, { typedName: "" }, { parentName: "" }, { address: "short" }, { address: "हरिद्वार मेन रोड 249401" }, { version: "2020-01-01" }, { termsSha256: "x" }]) await expect(J.signStaffAgreement(ravi, await signInput(ravi, bad), meta)).rejects.toBeInstanceOf(J.JoiningError);
    const seen = await signInput(ravi);
    await J.saveStaffTerms("own", ravi, { ...TERMS, salary: "16000" });
    await expect(J.signStaffAgreement(ravi, seen, meta)).rejects.toThrow(/changed just now/);
    expect(await db.select().from(schema.staffAgreements)).toHaveLength(0);
  });
  it("signs once: number, encrypted copy, PDF by mail, salary on record, and the account opens", async () => {
    await S.createSession(ravi, "staff", {});
    const input = await signInput(ravi);
    const res = await POST(new Request("http://localhost/api/admin/joining/sign/", { method: "POST", headers: { "x-real-ip": meta.ip, "user-agent": meta.ua }, body: JSON.stringify(input) }), { params: Promise.resolve({ id: "sign" }) });
    expect(res.status).toBe(200);
    const a = await res.json() as { id: string; number: string };
    expect(a.number).toMatch(/^VS-STAFF-\d{4}-0001$/);
    expect(await J.signStaffAgreement(ravi, input, meta)).toEqual({ id: a.id, number: a.number });
    const [row] = await db.select().from(schema.staffAgreements);
    expect(row).toMatchObject({ employeeCode: "VS-0004", signedName: "Ravi Kumar", ip: "203.0.113.9", userAgent: "Test Phone" });
    expect(JSON.stringify(row)).not.toMatch(/16,?000/);
    const f = (await J.staffAgreementFile(a.id))!;
    expect((await PDFDocument.load(f.pdf)).getPageCount()).toBeGreaterThan(2);
    const mail = devOutbox[0];
    expect(mail).toMatchObject({ to: "ravi@x.test", attachments: [{ filename: `${a.number}.pdf` }] });
    expect(Buffer.from(mail.attachments![0].content, "base64").equals(f.pdf)).toBe(true);
    expect((await S.readSession("staff"))?.userId).toBe(ravi);
    expect(await db.select().from(schema.employeeCompensation)).toHaveLength(1);
    expect((await db.select().from(schema.staffAlerts)).filter((x) => x.kind === "staff_joining")).toHaveLength(1);
    expect((await J.staffList()).find((r) => r.user.id === ravi)!.step).toBe("signed");
  });
  it("only the person and the owner can open a copy", async () => {
    const [row] = await db.select().from(schema.staffAgreements);
    const get = (id: string, q = "") => GET(new Request(`http://localhost/api/admin/joining/${id}/${q}`), { params: Promise.resolve({ id }) });
    expect((await get(row.id)).status).toBe(401);
    await S.createSession("old", "staff", {});
    expect((await get(row.id)).status).toBe(404);
    expect((await get("draft", `?user=${ravi}`)).status).toBe(404);
    await S.createSession(ravi, "staff", {});
    expect((await get(row.id)).status).toBe(200);
    await S.createSession("own", "staff", {});
    expect((await get(row.id)).status).toBe(200);
  });
  it("new terms ask for a new signature, keep the old copy, and never lock the person out", async () => {
    await S.createSession(ravi, "staff", {});
    expect(await J.saveStaffTerms("own", ravi, { ...TERMS, salary: "16000" })).toBe(false); // nothing changed
    expect(await J.saveStaffTerms("own", ravi, { ...TERMS, salary: "20000" })).toBe(true);
    expect(await joining(ravi)).toMatchObject({ mustSign: false, signedAt: null, mailStatus: "not_sent" });
    expect((await S.readSession("staff"))?.userId).toBe(ravi);
    await J.sendJoiningMail("own", ravi);
    expect(await J.agreementWaiting(ravi)).toBe(true);
    await J.signStaffAgreement(ravi, await signInput(ravi), meta);
    expect(await db.select().from(schema.staffAgreements)).toHaveLength(2);
    expect(await db.select().from(schema.employeeCompensation)).toHaveLength(2);
  });
});

describe("people already working", () => {
  it("are never locked out by an unsigned agreement", async () => {
    await S.createSession("old", "staff", {});
    expect((await S.readSession("staff"))?.userId).toBe("old");
    await J.saveStaffTerms("own", "old", { ...TERMS, jobTitle: "Support Executive" });
    const r = await J.sendJoiningMail("own", "old");
    expect(r).toMatchObject({ ok: true });
    expect((await S.readSession("staff"))?.userId).toBe("old");
    expect(await S.pendingStaffStep()).toBeNull();
  });
  it("the owner is never stopped, and a deactivated person gets no mail", async () => {
    await db.insert(schema.staffJoinings).values({ userId: "own", termsEnc: "x", termsSha256: "x", mustSign: true });
    await S.createSession("own", "staff", {});
    expect((await S.readSession("staff"))?.userId).toBe("own");
    await J.saveStaffTerms("own", "gone", TERMS);
    expect(await J.sendJoiningMail("own", "gone")).toMatchObject({ ok: false, message: expect.stringMatching(/deactivated/) });
  });
  it("the owner can let a new person work before signing", async () => {
    const r = await add({ email: "later@x.test", mobile: "", name: "Later Person" });
    await S.createSession(r.id, "staff", {});
    expect(await S.readSession("staff")).toBeNull();
    await J.waiveSigning("own", r.id);
    expect((await joining(r.id)).attendanceFrom).toBe("2027-01-01");
    expect((await S.readSession("staff"))?.userId).toBe(r.id);
  });
});
