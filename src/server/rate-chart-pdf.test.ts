import { beforeAll, describe, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { PDFDocument } from "pdf-lib";
import * as schema from "@/server/db/schema";

// Real Postgres (PGlite) and the demo courier: the Rate Chart PDFs a customer, Admin and a franchise link download.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { customerRateChartPdf, franchiseRateChartPdf } = await import("./rate-chart-pdf-models");
const { setMarkup } = await import("@/server/pricing/rules");
const { priceList } = await import("./price-list");

const ORG = "org_pdf";
// set RATE_PDF_OUT to a folder to keep the PDFs for a visual check
const keep = (name: string, bytes: Uint8Array) => { if (process.env.RATE_PDF_OUT) writeFileSync(join(process.env.RATE_PDF_OUT, name), bytes); };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Maa Ganga Super Collection", businessName: "Maa Ganga Super Collection" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
  await db.insert(schema.warehouses).values({ id: "wh_pdf", orgId: ORG, label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "400001", city: "Mumbai", state: "Maharashtra", code: "W3001", isDefault: true });
});

describe("Rate Chart PDF", () => {
  it("is a valid multi-page PDF with the customer's own prices, and follows their margin", async () => {
    await setMarkup("*", ORG, 1500, "usr_staff"); // 15%
    const pdf = await customerRateChartPdf(ORG, "Maa Ganga Super Collection");
    expect("error" in pdf).toBe(false);
    const bytes = pdf as Uint8Array;
    keep("customer-15pct.pdf", bytes);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(2);
    expect(doc.getTitle()).toContain("Maa Ganga");
    // 20% gives a different (higher) chart
    const fifteen = (await priceList(ORG, false, "B2C")) as Exclude<Awaited<ReturnType<typeof priceList>>, { error: string }>;
    await setMarkup("*", ORG, 2000, "usr_staff");
    await priceList(ORG, true, "B2C");
    const twenty = (await priceList(ORG, false, "B2C")) as typeof fifteen;
    expect(twenty.rows[0].zones.A[500].fwd).toBeGreaterThan(fifteen.rows[0].zones.A[500].fwd);
    keep("customer-20pct.pdf", (await customerRateChartPdf(ORG, "Maa Ganga Super Collection")) as Uint8Array);
  });

  it("franchise page and a personal link download as PDFs", async () => {
    const std = await franchiseRateChartPdf(null);
    keep("franchise.pdf", std);
    expect((await PDFDocument.load(std)).getPageCount()).toBeGreaterThanOrEqual(1);
    const link = await franchiseRateChartPdf({ id: "maa-ganga-1a2b3c4d", firm: "Maa Ganga Super Collection", shipora: false, createdAt: new Date().toISOString(), marginBps: 1500 });
    keep("franchise-link-15pct.pdf", link);
    expect((await PDFDocument.load(link)).getTitle()).toContain("Maa Ganga");
  });
});
