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
const { POST } = await import("@/app/api/b2b-whatsapp/lead/route");
const { b2bWhatsAppLink } = await import("@/lib/b2b-whatsapp");
const { POST: startPOST } = await import("@/app/api/start/lead/route");
const { startWhatsAppLink } = await import("@/lib/lead-start");
const post = (b: unknown) => POST(new Request("https://x.test/api/b2b-whatsapp/lead/", { method: "POST", body: JSON.stringify(b) }));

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
  it("refuses a bad number, and says so when the save fails", async () => {
    expect((await post({ name: "Asha", mobile: "12345" })).status).toBe(422);
    expect(created).toHaveLength(0);
    fail = true;
    expect((await post({ name: "Asha", mobile: "9876543210" })).status).toBe(503);
  });
  it("opens WhatsApp on 99974 04427 with the name typed", () => {
    expect(b2bWhatsAppLink(" Asha & Sons ")).toMatch(/^https:\/\/wa\.me\/919997404427\?text=Hello%20Vishwaship%2C%20I%20am%20Asha%20%26%20Sons\./);
  });
});

describe("/start/ ad page", () => {
  const start = (b: unknown) => startPOST(new Request("https://x.test/api/start/lead/", { method: "POST", body: JSON.stringify(b) }));
  it("saves name + number alone as an ad lead, guesses no answers, and tells Meta Lead once", async () => {
    expect((await start({ name: "Ravi", mobile: "+91 98765 43210", utmSource: "ig", utmCampaign: "3D Reels", utmContent: "Product ready", eventId: "lead-abc12345" })).status).toBe(200);
    expect(created[0]).toMatchObject({ name: "Ravi", fromAd: true, campaign: "3D Reels", adName: "Product ready", interest: "Shipping rates" });
    expect(created[0].segment).toBeUndefined();
    expect(JSON.stringify(created[0].answers)).not.toMatch(/undefined|Business type/);
    expect(capi).toHaveLength(1);
    expect(capi[0].event ?? "Lead").toBe("Lead");
    existing = true;
    await start({ name: "Ravi", mobile: "9876543210", eventId: "lead-abc12346" });
    expect(capi).toHaveLength(1);
  });
  it("opens WhatsApp on 99974 04427 with the name typed", () => {
    expect(startWhatsAppLink("Ravi")).toMatch(/^https:\/\/wa\.me\/919997404427\?text=Hello%20Vishwaship%2C%20I%20am%20Ravi\./);
  });
});
