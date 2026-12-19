import { beforeEach, describe, expect, it, vi } from "vitest";

// the B2B ad page: the lead is saved with its ad before WhatsApp opens on the owner's number
const created: Array<Record<string, unknown>> = [];
const capi: Array<Record<string, unknown>> = [];
let existing = false, fail = false;
vi.mock("server-only", () => ({}));
vi.mock("@/server/security/rate-limit", () => ({ clientIp: () => "local", rateLimit: async () => ({ ok: true }) }));
vi.mock("@/server/crm/leads", () => ({
  createLead: async (x: Record<string, unknown>) => { if (fail) throw new Error("db down"); created.push(x); return { id: "lead_1", existing }; },
  addActivity: async () => undefined,
}));
vi.mock("@/server/marketing/meta-capi", () => ({ sendCapiLead: async (x: Record<string, unknown>) => { capi.push(x); return { sent: true }; } }));
const { POST } = await import("@/app/api/start/lead/route");
const { b2bWhatsAppLink } = await import("@/lib/b2b-whatsapp");
const form = { business: "manufacturer", weight: "over10", channel: "manual", volume: "50-200", page: "b2b-whatsapp" };
const post = (b: object) => POST(new Request("https://x.test/api/start/lead/", { method: "POST", body: JSON.stringify({ ...form, ...b }) }));

beforeEach(() => { created.length = 0; capi.length = 0; existing = false; fail = false; });

describe("B2B WhatsApp page", () => {
  it("saves a B2B lead with the campaign and ad name, and tells Meta once", async () => {
    const r = await post({ name: "Asha Sharma", mobile: "+91 98765 43210", utmSource: "ig", utmCampaign: "B2B Cargo", utmContent: "Reel 1", eventId: "b2bwa-abc12345" });
    expect(r.status).toBe(200);
    expect(created[0]).toMatchObject({ name: "Asha Sharma", source: "website", campaign: "B2B Cargo", adName: "Reel 1", segment: "b2b" });
    expect(capi).toHaveLength(1);
    expect(capi[0]).toMatchObject({ event: "CompleteRegistration", custom: { content_name: "B2B WhatsApp" } });
    existing = true;
    await post({ name: "Asha Sharma", mobile: "9876543210", eventId: "b2bwa-abc12346" });
    expect(capi).toHaveLength(1);
  });
  it("the same form on /start/ still reports a Lead", async () => {
    await post({ page: undefined, name: "Asha Sharma", mobile: "9876543210", eventId: "lead-abc12347" });
    expect(capi[0]).toMatchObject({ event: "Lead", url: expect.stringMatching(/\/start\/$/) });
    expect(created[0]).toMatchObject({ campaign: "Lead form (/start)" });
  });
  it("refuses a bad number, and says so when the save fails", async () => {
    expect((await post({ name: "Asha", mobile: "12345" })).status).toBe(422);
    expect(created).toHaveLength(0);
    fail = true;
    expect((await post({ name: "Asha", mobile: "9876543210" })).status).toBe(503);
  });
  it("opens WhatsApp on 99974 04427 with every answer typed", () => {
    const u = new URL(b2bWhatsAppLink({ ...form, name: " Asha & Sons ", mobile: "9876543210" }));
    expect(u.origin + u.pathname).toBe("https://wa.me/919997404427");
    const t = u.searchParams.get("text")!;
    for (const x of ["Asha & Sons", "Mobile: 9876543210", "Manufacturer", "More than 10 kg", "Manual shipping", "50 - 200"]) expect(t).toContain(x);
  });
});
