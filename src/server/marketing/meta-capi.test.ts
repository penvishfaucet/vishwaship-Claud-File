import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const services: Record<string, Record<string, string> | null> = {};
vi.mock("@/server/integrations/services", () => ({ activeService: async (a: string) => services[a] ?? null }));

const capi = await import("./meta-capi");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const calls: Array<{ url: string; body: any }> = [];
let status = 200;
capi.__setCapiFetch((async (url: string, init: RequestInit = {}) => {
  calls.push({ url, body: JSON.parse(String(init.body)) });
  return new Response(JSON.stringify(status === 200 ? { events_received: 1 } : { error: { message: "Invalid OAuth access token" } }), { status });
}) as never);

const lead = { eventId: "lead-abc12345", mobile: "9876543210", name: "Asha Devi Sharma", url: "https://vishwaship.in/start/?utm_source=ig", ip: "49.36.1.2", ua: "UA", fbclid: "CLICK1" };

beforeEach(() => { calls.length = 0; status = 200; for (const k of Object.keys(services)) delete services[k]; });

describe("Meta Conversions API lead", () => {
  it("sends nothing when the pixel or a token is missing", async () => {
    expect(await capi.sendCapiLead(lead)).toEqual({ sent: false, reason: "not_configured" });
    services.meta_pixel = { pixelId: "1173899031884657" };
    expect(await capi.sendCapiLead(lead)).toEqual({ sent: false, reason: "not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("sends one hashed Lead event with the browser's event id", async () => {
    services.meta_pixel = { pixelId: "1173899031884657", capiToken: "EAA_pixel", testEventCode: "TEST1" };
    services.meta_leads = { accessToken: "EAA_leads" };
    expect(await capi.sendCapiLead(lead)).toEqual({ sent: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/1173899031884657/events?access_token=EAA_pixel");
    const e = calls[0].body.data[0];
    expect(calls[0].body.test_event_code).toBe("TEST1");
    expect(e).toMatchObject({ event_name: "Lead", event_id: "lead-abc12345", action_source: "website", event_source_url: lead.url });
    expect(e.user_data.ph).toEqual([sha("919876543210")]);
    expect(e.user_data.fn).toEqual([sha("asha")]);
    expect(e.user_data.ln).toEqual([sha("sharma")]);
    expect(e.user_data.client_ip_address).toBe("49.36.1.2");
    expect(e.user_data.fbc).toMatch(/^fb\.1\.\d+\.CLICK1$/);
    expect(JSON.stringify(calls[0].body)).not.toContain("9876543210");
    expect(JSON.stringify(calls[0].body)).not.toContain("Asha");
  });

  it("a sign-up from an ad is a CompleteRegistration with the account's event id", () => {
    const e = capi.capiLeadBody({ ...lead, event: "CompleteRegistration", eventId: "reg_usr_1" }).data[0];
    expect(e).toMatchObject({ event_name: "CompleteRegistration", event_id: "reg_usr_1", custom_data: { content_name: "Vishwaship seller signup" } });
  });

  it("falls back to the Meta Lead Ads token, then the Meta Ads token", async () => {
    services.meta_pixel = { pixelId: "1173899031884657" };
    services.meta_ads = { accessToken: "EAA_ads" };
    await capi.sendCapiLead(lead);
    expect(calls[0].url).toContain("access_token=EAA_ads");
    services.meta_leads = { accessToken: "EAA_leads" };
    await capi.sendCapiLead(lead);
    expect(calls[1].url).toContain("access_token=EAA_leads");
    expect(calls[1].body.test_event_code).toBeUndefined();
  });

  it("reports a rejected token without throwing", async () => {
    services.meta_pixel = { pixelId: "1173899031884657", capiToken: "bad" };
    status = 400;
    const r = await capi.sendCapiLead(lead);
    expect(r.sent).toBe(false);
    expect(r.reason).toContain("Invalid OAuth access token");
  });
});
