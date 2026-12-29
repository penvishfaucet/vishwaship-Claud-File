import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";

vi.mock("server-only", () => ({}));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
let session: { orgId: string } | null = { orgId: "o1" };
let allowed = true;
vi.mock("@/server/auth/session", () => ({ apiCustomer: async () => session }));
vi.mock("@/server/security/rate-limit", () => ({ rateLimit: async () => ({ ok: allowed, retryAfter: 1 }) }));
vi.mock("@/server/db/client", () => ({ schema: { orgs: {} }, getDb: async () => ({ select: () => ({ from: () => ({ where: async () => [{ name: "Asha", businessName: "Asha Traders" }] }) }) }) }));
vi.mock("drizzle-orm", async (o) => ({ ...(await o<object>()), eq: () => ({}) }));

const AI = await import("@/server/support-agent/ai");
const { POST } = await import("@/app/api/portal/orders/scan-invoice/route");

const answer = {
  isInvoice: true, consignee: { name: "Ravi", mobile: "9876543210", altMobile: "", email: "", line1: "12 MG Road", line2: "", city: "Jaipur", state: "Rajasthan", pincode: "302001" },
  products: [{ name: "Tap", hsn: "", qty: 1, unitPrice: 100, discount: 0, taxPct: 0 }], priceIncludesTax: false, invoiceNumber: "1", invoiceDate: "", orderReference: "", ewayBill: "", invoiceTotal: 100, cashOnDelivery: false, boxCount: 0, totalWeightKg: 0, unclear: [],
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sent: any[] = [];
const fake = (a: object | Error) => AI.__setAgentClient({ beta: { messages: { create: async (p: unknown) => { sent.push(p); if (a instanceof Error) throw a; return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(a) }] }; } } } } as never);
const post = (bytes: Uint8Array) => { const fd = new FormData(); fd.set("file", new File([bytes as BlobPart], "bill")); return POST(new Request("http://x/", { method: "POST", body: fd })); };
const pdf = async (pages: number) => { const d = await PDFDocument.create(); for (let i = 0; i < pages; i++) d.addPage(); return d.save(); };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0]);
afterEach(() => { sent.length = 0; session = { orgId: "o1" }; allowed = true; AI.__setAgentClient(null); });

describe("POST /api/portal/orders/scan-invoice", () => {
  it("sends a PDF as a document and a photo as an image, with the seller's name", async () => {
    fake(answer);
    const r = await post(await pdf(1));
    expect(r.status).toBe(200);
    expect((await r.json()).scan.consignee.name).toBe("Ravi");
    expect(sent[0].messages[0].content[0]).toMatchObject({ type: "document", source: { media_type: "application/pdf" } });
    expect(sent[0].messages[0].content[1].text).toContain("Asha Traders");
    await post(png);
    expect(sent[1].messages[0].content[0]).toMatchObject({ type: "image", source: { media_type: "image/png" } });
  });
  it("never calls Claude for strangers, wrong files, long PDFs or over the limit", async () => {
    fake(answer);
    session = null; expect((await post(png)).status).toBe(401); session = { orgId: "o1" };
    expect((await post(new TextEncoder().encode("hello world"))).status).toBe(422);
    expect((await post(await pdf(6))).status).toBe(422);
    allowed = false; expect((await post(png)).status).toBe(429);
    expect(sent).toHaveLength(0);
  });
  it("gives a plain message for a non-invoice or a Claude failure", async () => {
    fake({ ...answer, isInvoice: false }); expect((await (await post(png)).json()).error.message).toMatch(/not look like an invoice/);
    fake(new Error("secret detail")); const r = await post(png);
    expect(r.status).toBe(502); expect(JSON.stringify(await r.json())).not.toContain("secret");
  });
});
