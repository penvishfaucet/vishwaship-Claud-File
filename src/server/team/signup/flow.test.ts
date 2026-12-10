import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, desc, eq, sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";

/**
 * Staff sign-up by link, end to end through the real services on an in-memory database with every migration applied:
 * link → mobile OTP → details → documents → signed agreement → submit → owner approves with salary and timing.
 * Everyone and everything here is synthetic.
 */
vi.setConfig({ testTimeout: 90_000 });
const client = new PGlite();
const db = drizzle(client, { schema });
const store = new Map<string, Buffer>();
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/storage", async (orig) => ({
  ...(await orig<typeof import("@/server/storage")>()),
  storageDriver: () => "disk",
  putBlob: async (k: string, d: Buffer) => { store.set(k, d); },
  putPrivate: async (k: string, d: Buffer) => { store.set(k, d); },
  getBlob: async (k: string) => { const d = store.get(k); if (!d) throw new Error("No such file in storage"); return d; },
  deleteBlob: async (k: string) => { store.delete(k); },
}));

const { loadTeamContext, recordStepUp, StepUpRequired, Forbidden } = await import("@/server/team/authz");
const ORG = await import("@/server/team/org");
const S = await import("./service");
const { decryptJson } = await import("@/server/security/crypto");
type Ctx = NonNullable<Awaited<ReturnType<typeof loadTeamContext>>>;

const U = { admin: "u_admin", hrm: "u_hrm", s1: "u_s1" };
const dep: Record<string, string> = {};
const ctx = async (userId: string): Promise<Ctx> => {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  const c = await loadTeamContext({ userId, sessionId: `s-${userId}`, name: u.name, email: u.email, role: u.staffRole });
  if (!c) throw new Error(`no context for ${userId}`);
  return c;
};
const tokenOf = (link: string) => link.split("/join/")[1].replace(/\/$/, "");
const pdf = (name: string) => new File([Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n")], name, { type: "application/pdf" });
const lastCode = async (mobile: string) => (await S.startMobileCheck(TOKEN, mobile, "10.0.0.1")).devCode!;
let TOKEN = "", ID = "";

const FORM = {
  basic: { fullName: "Kiran Synthetic Patel", email: "kiran.join@example.test", dob: "1998-04-12", gender: "female", altMobile: "" },
  personal: { parentName: "Mahesh Synthetic Patel", maritalStatus: "single", bloodGroup: "B+", nationality: "Indian", emergencyName: "Mahesh Synthetic Patel", emergencyRelation: "father", emergencyMobile: "9000000002" },
  address: { line1: "12 Test Society", line2: "", city: "Surat", state: "Gujarat", pincode: "395007", sameAsPresent: "yes" },
  ids: { pan: "abcde1234f", aadhaarLast4: "4321", ageProofType: "marksheet_10", uan: "" },
  education: { highest: "B.Com", institution: "Synthetic University", year: "2019", other: "", skills: "Excel", languages: "Gujarati, Hindi" },
  experience: { fresher: "yes" },
  bank: { holder: "Kiran Synthetic Patel", account: "123456789012", ifsc: "sbin0001234", bankName: "Synthetic Bank" },
} as const;
const TERMS = { monthlyRupees: "18,500", startDay: "2027-01-04", daysPerMonth: "26", weeklyOff: "Sunday", timeFrom: "10:00", timeTo: "19:00", jobTitle: "Sales Executive", departmentId: "", managerUserId: "", note: "Bring your original documents on the first day." };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [k, id] of Object.entries(U)) await db.insert(schema.users).values({ id, kind: "staff", name: `Test ${k}`, email: `${k}@example.test`, staffRole: null });
  for (const d of await db.select().from(schema.departments)) dep[d.key] = d.id;
  const roles = await db.select().from(schema.teamRoles);
  await db.insert(schema.teamUserRoles).values({ id: "tur_admin", userId: U.admin, roleId: roles.find((r) => r.key === "super_admin")!.id });
  const admin = await ctx(U.admin);
  await recordStepUp(admin, "totp");
  await ORG.assignRole(admin, { userId: U.hrm, roleKey: "hr_manager", departmentId: dep.hr, reason: "test" });
  await ORG.assignRole(admin, { userId: U.s1, roleKey: "department_staff", departmentId: dep.sales, reason: "test" });
  await db.delete(schema.teamStepUps);
});

describe("sending the link", () => {
  it("the HR Manager and the Super Admin can send one; other staff cannot; the link itself is never stored", async () => {
    await expect(S.createSignupLink(await ctx(U.s1), { name: "Someone" })).rejects.toBeInstanceOf(Forbidden);
    await expect(S.createSignupLink(await ctx(U.hrm), { name: "K", email: "x" })).rejects.toThrow(/name|email/);
    const r = await S.createSignupLink(await ctx(U.hrm), { name: "Kiran Synthetic", email: "kiran.join@example.test", mobile: "9000000001", jobTitle: "Sales Executive", departmentId: dep.sales });
    TOKEN = tokenOf(r.link); ID = r.id;
    expect(r.ref).toMatch(/^VS-JOIN-\d{4}$/);
    const [row] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, ID));
    expect(row.status).toBe("invited");
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect(await S.signupByToken(TOKEN)).toMatchObject({ id: ID });
    expect(await S.signupByToken("x".repeat(40))).toBeNull();
    const mails = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.templateKey, "staff_join_invite"));
    expect(mails).toHaveLength(1);
    expect(mails[0].mode).toBe("mock"); // practice mode: stored, nothing leaves
    expect(mails[0].body).toContain(r.link);
  });
});

describe("the person fills in the form", () => {
  it("nothing can be saved before the mobile number is confirmed by OTP", async () => {
    await expect(S.saveSection(TOKEN, "basic", { ...FORM.basic })).rejects.toThrow(/confirm your mobile/i);
    await expect(S.uploadSignupDoc(TOKEN, "pan", pdf("pan.pdf"))).rejects.toThrow(/confirm your mobile/i);
    await expect(S.startMobileCheck(TOKEN, "12345", "10.0.0.1")).rejects.toThrow(/10-digit/);
    const code = await lastCode("9000000001");
    expect(code).toMatch(/^\d{6}$/);
    await expect(S.finishMobileCheck(TOKEN, { code: code === "000000" ? "111111" : "000000" })).rejects.toThrow(/Incorrect/);
    await S.finishMobileCheck(TOKEN, { code });
    const [row] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, ID));
    expect(row.mobileVerifiedAt).toBeTruthy();
    expect(row.status).toBe("draft");
  });

  it("checks each part: 18 or older, only the last 4 Aadhaar digits, a real PAN, IFSC and PIN code", async () => {
    await expect(S.saveSection(TOKEN, "basic", { ...FORM.basic, dob: `${new Date().getFullYear() - 16}-01-01` })).rejects.toThrow(/18/);
    await expect(S.saveSection(TOKEN, "basic", { ...FORM.basic, email: "admin@example.test" })).rejects.toThrow(/already exists/);
    await expect(S.saveSection(TOKEN, "ids", { ...FORM.ids, aadhaarLast4: "123412341234" })).rejects.toThrow(/LAST 4/);
    await expect(S.saveSection(TOKEN, "ids", { ...FORM.ids, pan: "12345" })).rejects.toThrow(/PAN/);
    await expect(S.saveSection(TOKEN, "address", { ...FORM.address, pincode: "12" })).rejects.toThrow(/PIN/);
    await expect(S.saveSection(TOKEN, "address", { ...FORM.address, sameAsPresent: "" })).rejects.toThrow(/permanent address/);
    await expect(S.saveSection(TOKEN, "experience", { fresher: "" })).rejects.toThrow(/first job/);
    await expect(S.saveSection(TOKEN, "bank", { ...FORM.bank, ifsc: "BAD" })).rejects.toThrow(/IFSC/);
    await expect(S.saveSection(TOKEN, "nonsense", {})).rejects.toThrow(/Unknown/);
    for (const s of S.SECTIONS) await S.saveSection(TOKEN, s, { ...(FORM[s] as Record<string, string>) });
    const [row] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, ID));
    expect(row.name).toBe("Kiran Synthetic Patel");
    // stored encrypted: none of the typed numbers is readable in the row
    for (const secret of ["ABCDE1234F", "123456789012", "Mahesh"]) expect(JSON.stringify(row)).not.toContain(secret);
    expect(decryptJson<{ ids: { pan: string } }>(row.dataEnc!).ids.pan).toBe("ABCDE1234F");
    // what the form shows back hides the PAN and the account number
    const v = S.signupView(row);
    expect(v.data.ids).toMatchObject({ pan: "", panMasked: "••••••234F" });
    expect(v.data.bank).toMatchObject({ account: "", accountMasked: "••••••••9012" });
  });

  it("needs every required document, accepts only PDF or images, and keeps one current file per document", async () => {
    const [row] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, ID));
    expect((await S.signupGaps(row)).filter((g) => g.startsWith("Upload"))).toHaveLength(S.DOCS.filter((d) => d.required).length);
    await expect(S.signAgreement(TOKEN, { typedName: "Kiran Synthetic Patel", agree: true, truth: true, ip: "10.0.0.1", ua: "test" })).rejects.toThrow(/finish/);
    await expect(S.uploadSignupDoc(TOKEN, "pan", new File([Buffer.from("MZ this is a program")], "pan.exe"))).rejects.toThrow(/PDF, JPG or PNG/);
    await expect(S.uploadSignupDoc(TOKEN, "passport_of_someone", pdf("x.pdf"))).rejects.toThrow(/Unknown/);
    for (const d of S.DOCS.filter((x) => x.required)) await S.uploadSignupDoc(TOKEN, d.key, pdf(`${d.key}.pdf`));
    await S.uploadSignupDoc(TOKEN, "pan", pdf("pan-better.pdf"));
    const docs = await S.signupDocs(ID);
    expect(docs.filter((d) => d.kind === "join_pan")).toHaveLength(1);
    expect(docs.find((d) => d.kind === "join_pan")!.fileName).toBe("pan-better.pdf");
    expect(await S.signupGaps(row)).toEqual([]);
  });

  it("signs the agreement by typing the full name, keeps a PDF with the proof, and a change of details needs a new signature", async () => {
    const who = { ip: "10.0.0.1", ua: "test-browser" };
    await expect(S.signAgreement(TOKEN, { typedName: "Kiran Synthetic Patel", agree: false, truth: true, ...who })).rejects.toThrow(/both boxes/);
    await expect(S.signAgreement(TOKEN, { typedName: "Someone Else", agree: true, truth: true, ...who })).rejects.toThrow(/exactly/);
    await expect(S.submitSignup(TOKEN)).rejects.toThrow(/Sign the staff agreement/);
    await S.signAgreement(TOKEN, { typedName: "  kiran synthetic  PATEL ", agree: true, truth: true, ...who });
    let [row] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, ID));
    expect(row).toMatchObject({ signedName: "Kiran Synthetic Patel", signedIp: "10.0.0.1", agreementVersion: 1 });
    const ag = await S.agreementFor(row);
    expect(ag.sha256).toBe(row.agreementSha256);
    expect(ag.text).toContain("Kiran Synthetic Patel");
    expect(ag.text).toContain("Mahesh Synthetic Patel");
    expect(ag.text).toContain("Sales Executive (Sales)");
    for (const law of ["Information Technology Act, 2000", "Digital Personal Data Protection Act, 2023", "Shops and Establishments Act", "Sexual Harassment of Women at Workplace", "minimum wage"]) expect(ag.text).toContain(law);
    expect(ag.text).not.toMatch(/₹|salary of Rs/); // the salary is in the Appointment Terms, never in the general text
    const [file] = await db.select().from(schema.teamFiles).where(eq(schema.teamFiles.id, row.agreementFileId!));
    expect(file.mime).toBe("application/pdf");
    expect(store.get(file.storageKey)!.subarray(0, 4).toString()).toBe("%PDF");
    // changing a detail after signing clears the signature
    await S.saveSection(TOKEN, "personal", { ...FORM.personal, bloodGroup: "O+" });
    [row] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, ID));
    expect(row.signedAt).toBeNull();
    await expect(S.submitSignup(TOKEN)).rejects.toThrow(/Sign the staff agreement/);
    await S.signAgreement(TOKEN, { typedName: "Kiran Synthetic Patel", agree: true, truth: true, ...who });
  });

  it("submits once, emails the person that it went for approval, and tells the owner", async () => {
    expect(await S.submitSignup(TOKEN)).toMatchObject({ ref: expect.stringMatching(/^VS-JOIN-/) });
    await expect(S.submitSignup(TOKEN)).rejects.toThrow(/already been submitted/);
    await expect(S.saveSection(TOKEN, "basic", { ...FORM.basic })).rejects.toThrow(/already been submitted/);
    const [mail] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.templateKey, "staff_join_submitted"));
    expect(mail.channel).toBe("email");
    expect(mail.body).toMatch(/sent for approval/);
    expect(mail.recipientAddress).toBe("kiran.join@example.test");
    const told = await db.select().from(schema.teamNotifications).where(and(eq(schema.teamNotifications.recipientUserId, U.admin), eq(schema.teamNotifications.recordId, ID)));
    expect(told.length).toBeGreaterThan(0);
  });
});

describe("the owner reviews and approves", () => {
  it("the HR Manager can read the form with the numbers masked, but cannot open documents, approve or decline", async () => {
    const hrm = await ctx(U.hrm);
    const x = (await S.signupDetail(hrm, ID))!;
    expect(x.data.ids!.pan).toBe("••••••234F");
    expect(x.data.bank!.account).toBe("••••••••9012");
    expect(x.gaps).toEqual([]);
    const pan = x.docs.find((d) => d.kind === "pan")!;
    await expect(S.signupDocLink(hrm, ID, pan.id)).rejects.toThrow(/Only the Super Admin/);
    await expect(S.approveSignup(hrm, ID, { ...TERMS, departmentId: dep.sales })).rejects.toBeInstanceOf(Forbidden);
    await expect(S.rejectSignup(hrm, ID, "Not suitable for this role")).rejects.toBeInstanceOf(Forbidden);
    await expect(S.signupDetail(await ctx(U.s1), ID)).rejects.toBeInstanceOf(Forbidden);
    await expect(S.listSignups(await ctx(U.s1))).rejects.toBeInstanceOf(Forbidden);
  });

  it("opening a document and approving both need the second confirmation", async () => {
    const admin = await ctx(U.admin);
    const x = (await S.signupDetail(admin, ID))!;
    expect(x.data.ids!.pan).toBe("ABCDE1234F"); // the owner sees it, and the view is recorded
    expect((await db.select().from(schema.teamSensitiveViews).where(eq(schema.teamSensitiveViews.recordId, ID))).length).toBeGreaterThan(0);
    await expect(S.signupDocLink(admin, ID, x.docs[0].id)).rejects.toBeInstanceOf(StepUpRequired);
    await expect(S.approveSignup(admin, ID, { ...TERMS, departmentId: dep.sales })).rejects.toBeInstanceOf(StepUpRequired);
    await recordStepUp(admin, "totp");
    expect(await S.signupDocLink(admin, ID, x.docs[0].id)).toMatch(/^\/api\/team\/files\//);
    await expect(S.signupDocLink(admin, "ssu_other", x.docs[0].id)).rejects.toThrow(/no longer available/);
  });

  it("approval checks salary, days and timing, then creates the login, the employee, the role and the salary together", async () => {
    const admin = await ctx(U.admin);
    const base = { ...TERMS, departmentId: dep.sales };
    const before = (await db.select().from(schema.employees)).length;
    await expect(S.approveSignup(admin, ID, { ...base, monthlyRupees: "abc" })).rejects.toThrow(/monthly salary/);
    await expect(S.approveSignup(admin, ID, { ...base, daysPerMonth: "40" })).rejects.toThrow(/working days/);
    await expect(S.approveSignup(admin, ID, { ...base, timeFrom: "06:00", timeTo: "22:00" })).rejects.toThrow(/longer than 12 hours/);
    await expect(S.approveSignup(admin, ID, { ...base, weeklyOff: "Never" })).rejects.toThrow(/weekly day off/);
    await expect(S.approveSignup(admin, ID, { ...base, startDay: "soon" })).rejects.toThrow(/start date/);
    expect(await db.select().from(schema.employees)).toHaveLength(before); // nothing was created by the refused tries

    const out = await S.approveSignup(admin, ID, base);
    expect(out.employeeCode).toMatch(/^VS-\d{4}$/);
    expect(out.setupLink).toMatch(/\/admin\/setup-password\/\?token=/);
    const [row] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, ID));
    expect(row.status).toBe("approved");
    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, row.userId!));
    expect(user).toMatchObject({ kind: "staff", email: "kiran.join@example.test", mobile: "9000000001", staffRole: null, mustResetPassword: true });
    expect(user.passwordHash ?? null).toBeNull(); // the person sets their own password from the emailed link
    const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, row.employeeId!));
    expect(emp).toMatchObject({ status: "active", userId: user.id, departmentId: dep.sales, jobTitle: "Sales Executive", source: "staff_signup", employeeCode: out.employeeCode });
    const c = await ctx(user.id);
    expect(c.roles).toEqual([{ key: "department_staff", departmentId: dep.sales }]);
    const [comp] = await db.select().from(schema.employeeCompensation).where(eq(schema.employeeCompensation.employeeId, emp.id));
    expect(decryptJson<number>(comp.annualCtcPaiseEnc)).toBe(18_500 * 12 * 100);
    expect(comp.annualCtcPaiseEnc).not.toContain("18500");
    const [bank] = await db.select().from(schema.employeeBankDetails).where(eq(schema.employeeBankDetails.employeeId, emp.id));
    expect(bank.accountMasked).toBe("••••9012");
    // the approval email carries the terms; the audit log never carries the salary
    const [mail] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.templateKey, "staff_join_approved"));
    for (const part of ["₹18,500", "26 days in a month", "Weekly off: Sunday", "10:00 am to 7:00 pm", out.employeeCode, "Sales Executive", "setup-password", "Bring your original documents"]) expect(mail.body).toContain(part);
    const audit = await db.select().from(schema.auditLog).where(sql`${schema.auditLog.action} like 'staff_signup.%'`);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["staff_signup.link_created", "staff_signup.mobile_verified", "staff_signup.agreement_signed", "staff_signup.submitted", "staff_signup.approved"]));
    expect(JSON.stringify(audit)).not.toMatch(/18500|18,500|ABCDE1234F|123456789012/);
    // once only
    await expect(S.approveSignup(admin, ID, base)).rejects.toThrow(/already approved/);
    expect(await db.select().from(schema.employees)).toHaveLength(before + 1);
    expect((await S.signupDetail(admin, ID))!.terms).toMatchObject({ monthlyRupees: 18500, daysPerMonth: 26, timeFrom: "10:00", timeTo: "19:00" });
    expect((await S.signupDetail(await ctx(U.hrm), ID))!.terms).toBeNull(); // salary stays with the owner
  });
});

describe("sending back, declining, cancelling and expiry", () => {
  const quick = async (n: number, mobile: string) => {
    const r = await S.createSignupLink(await ctx(U.admin), { name: `Second Synthetic ${n}`, departmentId: dep.sales });
    const token = tokenOf(r.link);
    const { devCode } = await S.startMobileCheck(token, mobile, `10.0.1.${n}`);
    await S.finishMobileCheck(token, { code: devCode! });
    for (const s of S.SECTIONS) await S.saveSection(token, s, { ...(FORM[s] as Record<string, string>), ...(s === "basic" ? { fullName: `Second Synthetic ${n}`, email: `second${n}@example.test` } : {}) });
    for (const d of S.DOCS.filter((x) => x.required)) await S.uploadSignupDoc(token, d.key, pdf(`${d.key}.pdf`));
    await S.signAgreement(token, { typedName: `Second Synthetic ${n}`, agree: true, truth: true, ip: "10.0.1.1", ua: "t" });
    await S.submitSignup(token);
    return { id: r.id, token };
  };

  it("a mobile number already on a submitted form cannot be used on another", async () => {
    const r = await S.createSignupLink(await ctx(U.admin), { name: "Copy Synthetic" });
    await expect(S.startMobileCheck(tokenOf(r.link), "9000000001", "10.0.2.1")).rejects.toThrow(/already submitted/);
    await S.cancelSignup(await ctx(U.hrm), r.id, "Sent by mistake");
    await expect(S.startMobileCheck(tokenOf(r.link), "9000000009", "10.0.2.1")).rejects.toThrow(/already been submitted|cannot be changed/);
  });

  it("sent back: the person gets the reason with the same link (earlier emails keep working), and must sign again", async () => {
    const admin = await ctx(U.admin);
    const a = await quick(2, "9000000012");
    await expect(S.askSignupChanges(admin, a.id, "short")).rejects.toThrow(/at least 10/);
    const link = await S.askSignupChanges(admin, a.id, "The PAN photo is not readable. Please upload a clear one.");
    expect(link).toContain(a.token); // same link as before
    const t2 = tokenOf(link);
    const row = (await S.signupByToken(t2))!;
    expect(row).toMatchObject({ status: "needs_changes", signedAt: null });
    const [mail] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.templateKey, "staff_join_changes"));
    expect(mail.body).toContain("PAN photo is not readable");
    expect(mail.body).toContain(link);
    await S.uploadSignupDoc(t2, "pan", pdf("pan-clear.pdf"));
    await expect(S.submitSignup(t2)).rejects.toThrow(/Sign the staff agreement/);
    await S.signAgreement(t2, { typedName: "Second Synthetic 2", agree: true, truth: true, ip: "10.0.1.2", ua: "t" });
    await S.submitSignup(t2);
    expect((await S.signupByToken(t2))!.status).toBe("submitted");
  });

  it("declined: a reason is kept, the person is told without the reason, and no staff record is made", async () => {
    const admin = await ctx(U.admin);
    const a = await quick(3, "9000000013");
    await expect(S.rejectSignup(admin, a.id, "no")).rejects.toThrow(/at least 10/);
    await S.rejectSignup(admin, a.id, "Documents do not match the details given.");
    const [row] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, a.id));
    expect(row).toMatchObject({ status: "rejected", employeeId: null, userId: null });
    const [mail] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.templateKey, "staff_join_rejected")).orderBy(desc(schema.teamNotifications.createdAt));
    expect(mail.body).not.toContain("do not match");
    await expect(S.approveSignup(admin, a.id, { ...TERMS, departmentId: dep.sales })).rejects.toThrow(/Only a submitted form/);
  });

  it("an expired link cannot be used until the sender makes a new one", async () => {
    const r = await S.createSignupLink(await ctx(U.hrm), { name: "Late Synthetic" });
    await db.update(schema.staffSignups).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.staffSignups.id, r.id));
    await expect(S.startMobileCheck(tokenOf(r.link), "9000000014", "10.0.3.1")).rejects.toThrow(/expired/);
    const fresh = await S.renewSignupLink(await ctx(U.hrm), r.id);
    expect(await S.signupByToken(tokenOf(r.link))).toBeNull();
    expect((await S.startMobileCheck(tokenOf(fresh), "9000000014", "10.0.3.1")).mode).toBe("code");
  });
});

describe("joining emails on the live site", () => {
  it("are really sent even in practice mode, and a renewed link is emailed too; other portal messages stay simulated", async () => {
    const N = await import("@/server/team/notifications");
    const sent: string[] = [];
    N.setTeamProviders({ email: { send: async (m) => { sent.push(`${m.to}|${m.body}`); return { ok: true, providerId: "p1", simulated: false }; } } });
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64")); // synthetic test key
    try {
      const r = await S.createSignupLink(await ctx(U.hrm), { name: "Live Synthetic", email: "live.join@example.test" });
      const [row] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.recordId, r.id));
      expect(row).toMatchObject({ mode: "live", status: "sent", templateKey: "staff_join_invite" });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("live.join@example.test|");
      expect(sent[0]).toContain(r.link);
      const fresh = await S.renewSignupLink(await ctx(U.hrm), r.id);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toContain(fresh);
      // "Send email" on a link made without an address: saves it, makes a fresh link and reports that it went out
      const noMail = await S.createSignupLink(await ctx(U.hrm), { name: "Later Synthetic" });
      await expect(S.emailSignupLink(await ctx(U.s1), noMail.id, "later@example.test")).rejects.toBeInstanceOf(Forbidden);
      await expect(S.emailSignupLink(await ctx(U.hrm), noMail.id, "not-an-email")).rejects.toThrow(/valid email/);
      const out = await S.emailSignupLink(await ctx(U.hrm), noMail.id, " Later@Example.test ");
      expect(out).toMatchObject({ email: "later@example.test", delivered: "sent" });
      expect(sent[2]).toContain("later@example.test|");
      expect(sent[2]).toContain(out.link);
      // sending again sends the same link, so the earlier email still works
      expect(out).toMatchObject({ link: noMail.link, sameLink: true });
      expect(await S.signupByToken(tokenOf(noMail.link))).toMatchObject({ id: noMail.id });
      const again = await S.emailSignupLink(await ctx(U.hrm), noMail.id, "later@example.test");
      expect(again.link).toBe(noMail.link);
      expect(sent[3]).toContain(noMail.link);
      // a link made before links were kept is replaced once, and kept from then on
      await db.update(schema.staffSignups).set({ tokenEnc: null }).where(eq(schema.staffSignups.id, noMail.id));
      const replaced = await S.emailSignupLink(await ctx(U.hrm), noMail.id, "later@example.test");
      expect(replaced).toMatchObject({ sameLink: false }); // told: only this newest link works
      expect(replaced.link).not.toBe(noMail.link);
      expect(await S.signupByToken(tokenOf(noMail.link))).toBeNull();
      expect((await S.emailSignupLink(await ctx(U.hrm), noMail.id, "later@example.test")).link).toBe(replaced.link);
      expect((await S.signupEmails(await ctx(U.hrm), noMail.id)).map((m) => m.status)).toEqual(["sent", "sent", "sent", "sent"]);
      N.setTeamProviders({ email: { send: async () => ({ ok: false, error: "mailbox unavailable", retryable: false }) } });
      expect(await S.emailSignupLink(await ctx(U.hrm), noMail.id, "later@example.test")).toMatchObject({ delivered: "failed", error: "mailbox unavailable" });
      // anything not marked as a direct message still follows practice mode
      const [other] = await N.notify({ eventKey: "test.other:1", templateKey: "staff_join_invite", channels: ["email"], to: { name: "X", email: "other@example.test" }, vars: { portal_link: "x", due_date: "x" } });
      const [o] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.id, other));
      expect(o.mode).toBe("mock");
    } finally { vi.unstubAllEnvs(); N.setTeamProviders(null); }
  });
});

describe("migration 0089", () => {
  it("the public actions are tied to the link and rate-limited, and the rollback removes only what was added", async () => {
    const src = readFileSync("src/server/team/join-actions.ts", "utf8");
    const fns = src.split(/\nexport async function /).slice(1).map((p) => [p.slice(0, p.indexOf("(")), p.split(/\nexport /)[0]] as const);
    expect(fns.length).toBe(6);
    expect(fns.filter(([, body]) => !/await guard\(\)/.test(body)).map(([n]) => n)).toEqual([]);
    expect(src).toMatch(/rateLimit\(/);
    const employees = (await db.select().from(schema.employees)).length;
    for (const stmt of readFileSync("migrations/rollback/0089_staff_signup.down.sql", "utf8").split(";").map((s) => s.replace(/--.*$/gm, "").trim()).filter(Boolean)) await client.exec(stmt);
    const left = await client.query<{ n: number }>("select count(*)::int as n from information_schema.tables where table_name = 'staff_signups'");
    expect(left.rows[0].n).toBe(0);
    expect((await db.select().from(schema.employees)).length).toBe(employees); // approved people stay
    expect((await db.select().from(schema.teamRolePermissions).where(eq(schema.teamRolePermissions.resource, "staff_signup")))).toHaveLength(0);
  });
});
