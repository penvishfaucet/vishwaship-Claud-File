import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on in-memory PGlite: Meta accepts a message, then reports it failed (status webhook with errors[]).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { handleMetaWebhook } = await import("./service");
const { parseMetaWebhook, metaFailureText, metaSendTemplate } = await import("./meta");
const { headerMediaId } = await import("./media");

const ORG = "org_wafail";
const msg = async (id: string) => (await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.id, id)))[0];
const conf = async (id: string) => (await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.id, id)))[0];
const balance = async () => (await db.select().from(schema.creditBalances).where(eq(schema.creditBalances.orgId, ORG)))[0].credits;

const failedHook = (wamid: string, errors?: unknown[]) => ({ entry: [{ changes: [{ value: {
  statuses: [{ id: wamid, status: "failed", recipient_id: "919876543210", ...(errors ? { errors } : {}) }],
} }] }] });

async function sentCod(i: number, credits = 1, key = `wa:cod:o${i}`) {
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: ORG, orderNumber: `VS-F${i}`, mode: "B2C", paymentType: "cod", codAmountPaise: 49900, declaredValuePaise: 49900,
    consignee: { name: "Ravi Kumar", mobile: "9876543210", line1: "1 MG Road", city: "Bengaluru", state: "KA", pincode: "560001" }, status: "cod_hold" });
  await db.insert(schema.codConfirmations).values({ id: `c${i}`, orgId: ORG, orderId: `o${i}`, status: "pending", sentAt: new Date() });
  await db.insert(schema.whatsappMessages).values({ id: `m${i}`, orgId: ORG, orderId: `o${i}`, event: "cod_confirmation", recipientMasked: "+91••••3210", dedupeKey: key, status: "sent", providerMessageId: `wamid.f${i}`, creditsCharged: credits });
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "WA Fail Test", businessName: "WA Fail Store" });
  await db.insert(schema.creditBalances).values({ orgId: ORG, credits: 10 });
});

describe("Meta delivery failure", () => {
  it("reads the reason from the status webhook", () => {
    const [ev] = parseMetaWebhook(failedHook("wamid.x", [{ code: 131026, title: "Message undeliverable", error_data: { details: "Message Undeliverable." } }]));
    expect(ev).toMatchObject({ deliveryStatus: "failed", msgId: "wamid.x" });
    expect(ev.deliveryError).toMatch(/^Meta: \(#131026\) Message undeliverable — Message Undeliverable\. — the number is not on WhatsApp/);
    expect(parseMetaWebhook(failedHook("wamid.y"))[0].deliveryError).toBe("Meta: delivery failed (no reason given)");
    expect(metaFailureText({ code: 1, title: "x" })).toBe("Meta: (#1) x");
    // other statuses carry no error
    expect(parseMetaWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: "a", status: "read" }] } }] }] })[0].deliveryError).toBeUndefined();
  });

  it("keeps the reason, gives the credit back and moves the COD confirmation to Send failed with an alert", async () => {
    await sentCod(1);
    await db.update(schema.creditBalances).set({ credits: 9 }).where(eq(schema.creditBalances.orgId, ORG));
    // 131026 (number not on WhatsApp) is not retried automatically
    const r = await handleMetaWebhook(failedHook("wamid.f1", [{ code: 131026, title: "Message undeliverable" }]));
    expect(r.result).toBe("ok:status:failed");
    const m = await msg("m1");
    expect(m.status).toBe("failed");
    expect(m.error).toMatch(/#131026/);
    expect(m.creditsCharged).toBe(0);
    expect(await balance()).toBe(10);
    expect((await conf("c1")).status).toBe("send_failed");
    const alerts = await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, ORG));
    expect(alerts.some((a) => /COD confirmation not sent: Meta: \(#131026\)/.test(a.title))).toBe(true);
    // the same webhook again changes nothing (no second refund)
    expect((await handleMetaWebhook(failedHook("wamid.f1", [{ code: 131026, title: "Message undeliverable" }]))).result).toBe("duplicate");
    expect(await balance()).toBe(10);
  });

  it("leaves the confirmation alone when an older (retired) message fails", async () => {
    await sentCod(2, 0, "wa:cod:o2:retired:abc");
    await handleMetaWebhook(failedHook("wamid.f2", [{ code: 131049, title: "Not delivered" }]));
    expect((await msg("m2")).status).toBe("failed");
    expect((await conf("c2")).status).toBe("pending");
  });

  it("sends the COD message again automatically after a photo fetch error (#131053), at most twice", async () => {
    await sentCod(3);
    const hook = (w: string) => failedHook(w, [{ code: 131053, title: "Media upload error", error_data: { details: "Your server hosting media content did not respond back in time." } }]);
    await handleMetaWebhook(hook("wamid.f3"));
    // re-armed and queued again; the failed message is kept under a retired key
    expect((await conf("c3")).status).toBe("pending");
    const jobs1 = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, "cod.send:o3:resend:%"));
    expect(jobs1).toHaveLength(1);
    // second failure → one more automatic resend
    await db.insert(schema.whatsappMessages).values({ id: "m3b", orgId: ORG, orderId: "o3", event: "cod_confirmation", recipientMasked: "x", dedupeKey: "wa:cod:o3", status: "sent", providerMessageId: "wamid.f3b" });
    await db.update(schema.codConfirmations).set({ sentAt: new Date() }).where(eq(schema.codConfirmations.id, "c3"));
    await new Promise((r) => setTimeout(r, 5));
    await handleMetaWebhook(hook("wamid.f3b"));
    expect((await conf("c3")).status).toBe("pending");
    // third failure → stays Send failed for the seller to act on
    await db.insert(schema.whatsappMessages).values({ id: "m3c", orgId: ORG, orderId: "o3", event: "cod_confirmation", recipientMasked: "x", dedupeKey: "wa:cod:o3", status: "sent", providerMessageId: "wamid.f3c" });
    await db.update(schema.codConfirmations).set({ sentAt: new Date() }).where(eq(schema.codConfirmations.id, "c3"));
    await handleMetaWebhook(hook("wamid.f3c"));
    expect((await conf("c3")).status).toBe("send_failed");
  });
});

describe("header photo by Meta media ID", () => {
  it("uploads the photo once per number, reuses the ID and sends it instead of a link", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const ctx = { secrets: { phoneNumberId: "1444995378706060", accessToken: "EAAtoken" }, fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, body: init.body });
      return new Response(JSON.stringify(url.endsWith("/media") ? { id: "media_123" } : { messages: [{ id: "wamid.ok" }] }), { status: 200 });
    } } as never;
    const t0 = Date.parse("2026-12-08T10:00:00Z");
    expect(await headerMediaId(ctx, "/wa/cod_confirmation.jpg", t0)).toBe("media_123");
    expect(await headerMediaId(ctx, "/wa/cod_confirmation.jpg", t0 + 86_400_000)).toBe("media_123");
    expect(calls.filter((c) => c.url.endsWith("/media"))).toHaveLength(1);
    expect(calls[0].url).toBe("https://graph.facebook.com/v21.0/1444995378706060/media");
    expect((calls[0].body as FormData).get("messaging_product")).toBe("whatsapp");
    // older than 25 days → uploaded again
    await headerMediaId(ctx, "/wa/cod_confirmation.jpg", t0 + 26 * 86_400_000);
    expect(calls.filter((c) => c.url.endsWith("/media"))).toHaveLength(2);

    await metaSendTemplate(ctx, { toE164: "+919876543210", templateName: "vs_cod_confirm_v2_en", language: "en", body: "Hi {{buyer_name}}", params: { buyer_name: "Asha" }, headerImageId: "media_123", headerImageUrl: "https://x/wa.jpg" });
    const sent = JSON.parse(String(calls.at(-1)!.body));
    expect(sent.template.components[0]).toEqual({ type: "header", parameters: [{ type: "image", image: { id: "media_123" } }] });
  });
});
