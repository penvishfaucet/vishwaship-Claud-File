import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { metaRegisterNumber, metaPhoneStatus, metaCreateTemplate, metaSendTemplate } = await import("./meta");

type Call = { url: string; init?: { method?: string; body?: string; headers?: Record<string, string> } };
const ctxWith = (status: number, body: unknown, calls: Call[] = []) => ({
  secrets: { phoneNumberId: "1478299788696019", accessToken: "tok" }, config: {},
  fetch: async (url: string, init?: Call["init"]) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); },
}) as never;

describe("Meta number registration", () => {
  it("posts the PIN to /register with the saved token", async () => {
    const calls: Call[] = [];
    const r = await metaRegisterNumber(ctxWith(200, { success: true }, calls), "482913");
    expect(r.ok).toBe(true);
    expect(calls[0].url).toMatch(/\/1478299788696019\/register$/);
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(calls[0].init!.body!)).toEqual({ messaging_product: "whatsapp", pin: "482913" });
    expect(calls[0].init?.headers?.authorization).toBe("Bearer tok");
  });

  it("refuses a PIN that is not 6 digits without calling Meta", async () => {
    const calls: Call[] = [];
    for (const p of ["12345", "1234567", "12a456", ""]) expect((await metaRegisterNumber(ctxWith(200, {}, calls), p)).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("explains a PIN mismatch and never echoes the PIN", async () => {
    const r = await metaRegisterNumber(ctxWith(400, { error: { code: 133005, message: "Two step verification PIN Mismatch" } }), "482913");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Two-step verification/);
    expect(r.message).not.toContain("482913");
  });

  it("reads the number status", async () => {
    const r = await metaPhoneStatus(ctxWith(200, { status: "CONNECTED", display_phone_number: "+91 99974 04427" }));
    expect(r).toMatchObject({ ok: true, status: "CONNECTED" });
  });
});

describe("photo header templates", () => {

  it("uploads the photo and submits it as an IMAGE header", async () => {
    const calls: Call[] = [];
    const replies = [{ id: "app1" }, { id: "upload:abc" }, { h: "HANDLE" }, { id: "tpl1", status: "PENDING" }];
    const ctx = { secrets: { accessToken: "tok", wabaId: "w1" }, config: {}, fetch: async (url: string, init?: Call["init"]) => { calls.push({ url, init }); return new Response(JSON.stringify(replies.shift()), { status: 200 }); } } as never;
    const r = await metaCreateTemplate(ctx, { name: "vs_delivered_v2_en", language: "en", body: "Hi {{buyer_name}}, done!", examples: { buyer_name: "Ravi" }, buttons: [], headerImage: { bytes: new Uint8Array([1, 2, 3]), fileName: "delivered.jpg" } });
    expect(r.ok).toBe(true);
    expect(calls[1].url).toMatch(/\/app1\/uploads\?file_name=delivered\.jpg&file_length=3&file_type=image\/jpeg$/);
    const sent = JSON.parse(calls[3].init!.body!);
    expect(sent.components[0]).toEqual({ type: "HEADER", format: "IMAGE", example: { header_handle: ["HANDLE"] } });
    expect(sent.components[1].type).toBe("BODY");
  });
  it("sends the photo link in the header when the template has one", async () => {
    const calls: Call[] = [];
    const ctx = ctxWith(200, { messages: [{ id: "m1" }] }, calls);
    await metaSendTemplate(ctx, { toE164: "+919876543210", templateName: "t", language: "en", body: "Hi {{buyer_name}}!", params: { buyer_name: "Ravi" }, headerImageUrl: "https://vishwaship.com/wa/delivered.jpg" });
    const sent = JSON.parse(calls[0].init!.body!);
    expect(sent.template.components[0]).toEqual({ type: "header", parameters: [{ type: "image", image: { link: "https://vishwaship.com/wa/delivered.jpg" } }] });
    await metaSendTemplate(ctx, { toE164: "+919876543210", templateName: "t", language: "en", body: "Hi {{buyer_name}}!", params: { buyer_name: "Ravi" } });
    expect(JSON.parse(calls[1].init!.body!).template.components[0].type).toBe("body");
  });
});
