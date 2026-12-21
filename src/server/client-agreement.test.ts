import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import * as schema from "@/server/db/schema";
import { AGREEMENT_SECTIONS, AGREEMENT_VERSION, agreementText, checkParty, DECLARATIONS, type Party } from "@/lib/client-agreement";

// Client Services Agreement (owner 2026-12-22) on real Postgres (PGlite + project migrations).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const who = { org: "a", imp: null as string | null, kind: null as string | null, staff: true };
vi.mock("next/navigation", () => ({ usePathname: () => "/portal/", useRouter: () => ({ refresh() {} }), redirect: (u: string) => { throw new Error(`redirect ${u}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
const session = () => ({ orgId: who.org, userId: `u_${who.org}`, name: "Asha Verma", email: "a@example.com", impersonatorId: who.imp, impersonatorKind: who.kind });
vi.mock("@/server/auth/session", () => ({ apiCustomer: async () => (who.org ? session() : null), apiStaff: async () => (who.staff ? { userId: "s", role: "owner" } : null), requireStaff: async () => ({ userId: "s", role: "owner" }),
  franchiseActing: (s: { impersonatorKind?: string | null }) => s?.impersonatorKind === "franchise", FRANCHISE_BLOCKED: "blocked" }));
vi.mock("@/server/portal/context", () => ({ portalContext: async () => ({ session: session(), org: (await db.select().from(schema.orgs).where(eq(schema.orgs.id, who.org)))[0] }) }));
vi.mock("@/server/portal/avatar", () => ({ readAvatar: async () => null }));
vi.mock("@/components/portal/ProfileAvatar", () => ({ EditableAvatar: () => null }));
vi.mock("@/server/plans", () => ({ accountPlanBadge: async () => null }));
const C = await import("./client-agreement");
const { agreementPdf, SAMPLE_PARTY } = await import("./client-agreement-pdf");

const party: Party = { legalName: "Asha Traders", tradeName: "", businessType: "Proprietorship", gstin: "", address: "12 Main Road, Haridwar - 249401", signatoryName: "Asha Verma", designation: "Owner", mobile: "9812345678", email: "asha@example.com", goods: "Clothes" };
const good = { version: AGREEMENT_VERSION, party: { ...party, noGst: true }, accepted: DECLARATIONS.map(() => true), readToEnd: true, signature: "asha  verma", readSeconds: 90 };
const by = (org: string, imp: string | null = null) => ({ orgId: org, userId: `u_${org}`, impersonatorId: imp, ip: "203.0.113.9", userAgent: "Test Phone" });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values(["a", "b", "old"].map((id) => ({ id, name: id, businessName: `Shop ${id}`, createdAt: id === "old" ? new Date("2026-01-01") : new Date(Date.now() + 60_000) })));
  await db.insert(schema.users).values(["a", "b", "old"].map((id) => ({ id: `u_${id}`, kind: "customer", orgId: id, name: id, email: `${id}@example.com` })));
}, 90_000);

describe("details", () => {
  it("needs a valid GSTIN or 'not registered', English letters and a mobile", () => {
    expect(checkParty({ ...party, noGst: true })).toMatchObject({ ok: true });
    expect(checkParty(party)).toMatchObject({ ok: false, field: "gstin" });
    expect(checkParty({ ...party, gstin: "05CZSPP7978K3Z4" })).toMatchObject({ ok: false, field: "gstin" });
    expect(checkParty({ ...party, gstin: "05CZSPP7978K3Z3" })).toMatchObject({ ok: true });
    expect(checkParty({ ...party, noGst: true, legalName: "आशा ट्रेडर्स" })).toMatchObject({ ok: false, field: "legalName" });
    expect(checkParty({ ...party, noGst: true, mobile: "12345" })).toMatchObject({ ok: false, field: "mobile" });
  });
  it("the agreement text can be printed by the PDF fonts", () => {
    expect(agreementText(party)).toMatch(/^[\x20-\x7E\n]*$/);
    expect(AGREEMENT_SECTIONS.map((s) => Number(s.h.split(".")[0])).filter(Boolean)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
  });
});

describe("signing", () => {
  it("is closed while the setting is off, and nothing is asked or blocked", async () => {
    expect(await C.signAgreement(good, by("a"))).toMatchObject({ ok: false, code: "forbidden" });
    expect(await C.agreementState({ id: "a", createdAt: new Date() })).toMatchObject({ ask: false, must: false });
    expect(await C.agreementBookingBlock("a")).toBeNull();
  });
  it("'new' stops bookings only for customers who joined after it was switched on", async () => {
    await C.saveAgreementMode("new", "staff");
    expect(await C.agreementBookingBlock("a")).toMatch(/sign/);
    expect(await C.agreementBookingBlock("old")).toBeNull();
    await C.saveAgreementMode("all", "staff");
    expect(await C.agreementBookingBlock("old")).toMatch(/sign/);
  });
  it("refuses staff views, unread text, missing ticks, another version and a wrong signature", async () => {
    expect(await C.signAgreement(good, by("a", "staff"))).toMatchObject({ ok: false, code: "forbidden" });
    expect(await C.signAgreement({ ...good, readToEnd: false }, by("a"))).toMatchObject({ ok: false });
    expect(await C.signAgreement({ ...good, accepted: [true, true, false] }, by("a"))).toMatchObject({ ok: false });
    expect(await C.signAgreement({ ...good, version: "2020-01-01" }, by("a"))).toMatchObject({ ok: false, code: "conflict" });
    expect(await C.signAgreement({ ...good, signature: "Someone Else" }, by("a"))).toMatchObject({ ok: false, field: "signature" });
    expect(await db.select().from(schema.clientAgreements)).toHaveLength(0);
  });
  it("stores text, PDF and record once, opens booking, and keeps the file to its own customer", async () => {
    const r = await C.signAgreement(good, by("a"));
    expect(r).toMatchObject({ ok: true, number: expect.stringMatching(/^VS-AGR-\d{4}-\d{4}$/) });
    expect(await C.signAgreement(good, by("a"))).toEqual(r);
    const rows = await db.select().from(schema.clientAgreements).where(eq(schema.clientAgreements.orgId, "a"));
    expect(rows).toHaveLength(1);
    const a = rows[0];
    expect(a.textSha256).toBe(createHash("sha256").update(a.agreementText).digest("hex"));
    expect(a.agreementText).toContain("Asha Traders");
    expect(a).toMatchObject({ ip: "203.0.113.9", userAgent: "Test Phone", signedName: "Asha Verma" });
    expect(await C.agreementBookingBlock("a")).toBeNull();
    expect((await C.agreementFile(a.id, "a"))!.pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(await C.agreementFile(a.id, "b")).toBeNull();
    await db.update(schema.clientAgreements).set({ pdfBase64: Buffer.from("changed").toString("base64") }).where(eq(schema.clientAgreements.id, a.id));
    await expect(C.agreementFile(a.id)).rejects.toThrow(/hash/);
  });
  it("two presses at once make one agreement", async () => {
    const [x, y] = await Promise.all([C.signAgreement(good, by("b")), C.signAgreement(good, by("b"))]);
    expect(x).toEqual(y);
    expect((await C.agreementRows()).filter((r) => r.agreement).map((r) => r.id).sort()).toEqual(["a", "b"]);
  });
});

describe("pages and links", () => {
  it("customer signs and downloads through the API; profile and admin show the copy; others cannot open it", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    vi.stubGlobal("React", await import("react"));
    const page = async () => renderToStaticMarkup(await (await import("@/app/portal/agreement/page")).default());
    const profile = async () => renderToStaticMarkup(await (await import("@/app/portal/profile/page")).default());
    const api = await import("@/app/api/portal/agreement/route"), file = await import("@/app/api/portal/agreement/[id]/route"), adminFile = await import("@/app/api/admin/agreements/[id]/route");
    const post = (b: unknown) => api.POST(new Request("http://x/api/portal/agreement/", { method: "POST", body: JSON.stringify(b), headers: { "x-real-ip": "198.51.100.7", "user-agent": "UA" } }));
    const get = (m: { GET: typeof file.GET }, id: string) => m.GET(new Request("http://x/?download=1"), { params: Promise.resolve({ id }) });
    who.org = "old";
    expect(await page()).toContain("Accept &amp; Sign");
    expect(await profile()).toContain("Read &amp; Sign");
    who.imp = "staff"; who.kind = "staff";
    expect(await page()).not.toContain("Accept and sign");
    expect((await post(good)).status).toBe(403);
    who.kind = "franchise";
    await expect(page()).rejects.toThrow(/blocked/);
    who.imp = who.kind = null;
    expect((await post({ ...good, party: { ...good.party, mobile: "1" } })).status).toBe(422);
    const signedBy = await post(good), told = await signedBy.json();
    expect(signedBy.status).toBe(200);
    const [row] = await C.agreementsOf("old");
    expect(told).toEqual({ ok: true, id: row.id, number: row.number }); // the popup links the PDF with it
    expect(row.ip).toBe("198.51.100.7");
    expect(await page()).toContain(row.number);
    expect(await profile()).toContain("Download PDF");
    const r = await get(file, row.id);
    expect([r.status, r.headers.get("content-type"), r.headers.get("content-disposition")]).toEqual([200, "application/pdf", `attachment; filename="${row.number}.pdf"`]);
    expect((await get(adminFile, row.id)).status).toBe(200);
    who.org = "b"; expect((await get(file, row.id)).status).toBe(404);
    who.org = ""; expect((await get(file, row.id)).status).toBe(401);
    who.staff = false; for (const x of ["sample", "all"]) expect((await get(adminFile, x)).status).toBe(403); who.staff = true;
    const all = await get(adminFile, "all"), bytes = Buffer.from(await all.arrayBuffer());
    expect([all.status, all.headers.get("content-type"), bytes.subarray(0, 2).toString()]).toEqual([200, "application/zip", "PK"]);
    expect(bytes.readUInt16LE(bytes.length - 12)).toBe(3); // one file per signed customer
    expect(bytes.includes("NOT INCLUDED.txt")).toBe(true); // the copy damaged by the test above
    expect(bytes.includes(`${row.number} `)).toBe(true);
    expect((await get(adminFile, "sample")).status).toBe(200);
    const admin = renderToStaticMarkup(await (await import("@/app/admin/(console)/client-agreements/page")).default({ searchParams: Promise.resolve({ show: "signed" }) }));
    expect(admin).toContain(row.number); expect(admin).toContain("3 of 3 customers have signed"); expect(admin).toContain("Download all signed (ZIP)");
  });
});

it("the sample PDF opens and long words do not break it", async () => {
  const pdf = await agreementPdf({ ...SAMPLE_PARTY, address: "x".repeat(400) }, null);
  expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(5);
});
