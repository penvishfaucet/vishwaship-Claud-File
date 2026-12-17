import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const CFG = { phoneNumberId: "555000111", wabaId: "999000", accessToken: "EAAtest", appSecret: "s", verifyToken: "v".repeat(16) };
vi.mock("@/server/integrations/services", () => ({ activeService: async (a: string) => (a === "crm_whatsapp" ? CFG : null) }));

const sent: Array<{ url: string; body: Record<string, unknown> | null }> = [];
const TEMPLATES = { data: [
  { name: "vs_intro_seller", status: "APPROVED", language: "hi", category: "MARKETING", components: [
    { type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Namaste {{1}} ji 🙏 Vishwaship me swagat hai!" }, { type: "BUTTONS", buttons: [{ text: "Haan, batao" }] }] },
  { name: "draft_one", status: "PENDING", language: "en", category: "MARKETING", components: [{ type: "BODY", text: "x" }] },
] };
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: { method?: string; body?: string }) => {
    sent.push({ url, body: init.body ? JSON.parse(init.body) : null });
    const j = url.includes("/message_templates") ? TEMPLATES : { messages: [{ id: `wamid.${sent.length}` }] };
    return { ok: true, status: 200, json: async () => j };
  },
}));

const W = await import("./whatsapp");
const { createLead, getLead } = await import("./leads");

beforeAll(async () => { await migrate(db, { migrationsFolder: "./migrations" }); });

const hook = (from: string, msg: Record<string, unknown>, name = "Ramesh") => ({
  entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: CFG.phoneNumberId }, contacts: [{ wa_id: from, profile: { name } }], messages: [{ from, ...msg }] } }] }],
});

describe("CRM WhatsApp (Cloud API)", () => {
  it("template payload: header photo link + body variables (positional and named)", () => {
    const t = W.parseTemplate(TEMPLATES.data[0]);
    expect(t).toMatchObject({ header: "IMAGE", vars: ["1"], buttons: ["Haan, batao"] });
    const p = W.templatePayload("919876500001", t, W.fillVars(t, { name: "Ramesh Kumar" }), "https://vishwaship.in/wa/intro-seller.png");
    expect(p.template.components).toEqual([
      { type: "header", parameters: [{ type: "image", image: { link: "https://vishwaship.in/wa/intro-seller.png" } }] },
      { type: "body", parameters: [{ type: "text", text: "Ramesh" }] },
    ]);
    const named = W.parseTemplate({ name: "n", status: "APPROVED", language: "en", category: "MARKETING", components: [{ type: "BODY", text: "Hi {{first_name}} from {{city}}" }] });
    expect(W.templatePayload("91", named, W.fillVars(named, { name: "Asha", city: "Jaipur" })).template.components[0])
      .toEqual({ type: "body", parameters: [{ type: "text", text: "Asha", parameter_name: "first_name" }, { type: "text", text: "Jaipur", parameter_name: "city" }] });
  });

  it("sends the approved intro with the saved photo, logs it on the lead and moves New → Contacted; free text needs a reply within 24 h", async () => {
    const { id } = await createLead({ name: "Ramesh Kumar", mobile: "9876500001", source: "meta_form" }, null);
    await db.insert(schema.pricingSettings).values({ key: W.MEDIA_SETTING, value: { vs_intro_seller: { url: "https://vishwaship.in/wa/intro-seller.png" } } });
    expect(await W.sendTemplate(id, "draft_one", "usr_s")).toMatchObject({ ok: false });
    const r = await W.sendTemplate(id, "vs_intro_seller", "usr_s");
    expect(r).toMatchObject({ ok: true });
    const msg = sent.at(-1)!;
    expect(msg.url).toContain(`/${CFG.phoneNumberId}/messages`);
    expect(msg.body).toMatchObject({ to: "919876500001", type: "template" });
    const lead = await getLead(id);
    expect(lead).toMatchObject({ status: "contacted", waUnread: 0 });
    const [a] = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.kind, "wa_out"));
    expect(a.body).toContain("Namaste Ramesh ji");
    expect(a.meta).toMatchObject({ status: "sent", template: "vs_intro_seller", mediaType: "image" });
    expect(await W.sendSession(id, "Kitne orders?", "usr_s")).toMatchObject({ ok: false });
  });

  it("webhook: a reply lands on the lead (unread, 24 h window opens), ticks move forward only, duplicates are ignored", async () => {
    const lead0 = (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, "9876500001")))[0];
    const [out] = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.kind, "wa_out"));
    const wamid = (out.meta as { waMsgId: string }).waMsgId;
    expect(await W.handleCrmWebhook(hook("919876500001", { id: "in1", type: "text", text: { body: "Haan, 200 orders/month" } }), CFG.phoneNumberId)).toEqual({ messages: 1, statuses: 0 });
    expect(await W.handleCrmWebhook(hook("919876500001", { id: "in1", type: "text", text: { body: "dup" } }), CFG.phoneNumberId)).toEqual({ messages: 0, statuses: 0 });
    const lead = await getLead(lead0.id);
    expect(lead?.waUnread).toBe(1);
    expect(W.windowOpen(lead?.lastWaInAt)).toBe(true);
    const st = (s: string) => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: CFG.phoneNumberId }, statuses: [{ id: wamid, status: s }] } }] }] });
    await W.handleCrmWebhook(st("read"), CFG.phoneNumberId);
    await W.handleCrmWebhook(st("delivered"), CFG.phoneNumberId); // late "delivered" never downgrades "read"
    const [after] = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.id, out.id));
    expect((after.meta as { status: string }).status).toBe("read");
    expect(await W.sendSession(lead0.id, "Great — kal call karta hoon", "usr_s")).toMatchObject({ ok: true });
    expect(sent.at(-1)!.body).toMatchObject({ type: "text", text: { body: "Great — kal call karta hoon" } });
    await W.markSeen(lead0.id);
    expect((await getLead(lead0.id))?.waUnread).toBe(0);
  });

  it("a message from an unknown number becomes a new WhatsApp lead; events for another number are ignored", async () => {
    await W.handleCrmWebhook(hook("919811122233", { id: "in9", type: "image", image: { caption: "rate card bhejo" } }, "Sunita"), CFG.phoneNumberId);
    const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, "9811122233"));
    expect(l).toMatchObject({ name: "Sunita", source: "whatsapp", waUnread: 1, lastNote: "💬 🖼️ Photo: rate card bhejo" });
    expect(await W.handleCrmWebhook(hook("919800000000", { id: "inX", type: "text", text: { body: "hi" } }), "other-number")).toEqual({ messages: 0, statuses: 0 });
  });

  it("auto reply: office-hours text by day, after-hours text at night / Sunday, first name filled", () => {
    const s = W.DEFAULT_AUTO_REPLY;
    // 2026-12-07 is a Monday; 11:00 IST = 05:30 UTC
    expect(W.officeOpen(new Date("2026-12-07T05:30:00Z"))).toBe(true);
    expect(W.officeOpen(new Date("2026-12-07T13:45:00Z"))).toBe(false); // 19:15 IST
    expect(W.officeOpen(new Date("2026-12-07T04:00:00Z"))).toBe(false); // 09:30 IST
    expect(W.officeOpen(new Date("2026-12-13T06:00:00Z"))).toBe(false); // Sunday
    expect(W.autoReplyText(s, "Ramesh Kumar", new Date("2026-12-07T05:30:00Z"))).toMatch(/^Hello Ramesh 👋/);
    expect(W.autoReplyText(s, "", new Date("2026-12-13T06:00:00Z"))).toMatch(/^Hello 👋[\s\S]*office is closed/);
    expect(s.openText + s.closedText).not.toMatch(/₹|%|free shipping|discount/i);
  });

  it("auto reply: once per 12 h, never during a live staff chat, never to a reaction", () => {
    const now = Date.now(), h = 3600_000;
    expect(W.wantsAutoReply({ type: "text", lastAutoAt: null, lastStaffAt: null, now })).toBe(true);
    expect(W.wantsAutoReply({ type: "text", lastAutoAt: new Date(now - 3 * h), lastStaffAt: null, now })).toBe(false);
    expect(W.wantsAutoReply({ type: "text", lastAutoAt: new Date(now - 13 * h), lastStaffAt: null, now })).toBe(true);
    expect(W.wantsAutoReply({ type: "text", lastAutoAt: null, lastStaffAt: new Date(now - h), now })).toBe(false);
    expect(W.wantsAutoReply({ type: "reaction", lastAutoAt: null, lastStaffAt: null, now })).toBe(false);
  });

  it("webhook: a new chat gets one auto reply (logged, chat stays unread); the second message does not", async () => {
    const before = sent.length;
    await W.handleCrmWebhook(hook("919822200011", { id: "ar1", type: "text", text: { body: "Rates kya hai?" } }, "Mohan Lal"), CFG.phoneNumberId);
    const replies = sent.slice(before).filter((x) => x.body?.type === "text");
    expect(replies).toHaveLength(1);
    expect(replies[0].body).toMatchObject({ to: "919822200011", type: "text" });
    expect(String((replies[0].body!.text as { body: string }).body)).toContain("Hello Mohan");
    const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, "9822200011"));
    expect(l.waUnread).toBe(1);
    const acts = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.leadId, l.id));
    expect(acts.find((a) => a.kind === "wa_out")?.meta).toMatchObject({ autoReply: true, status: "sent" });
    const mid = sent.length;
    await W.handleCrmWebhook(hook("919822200011", { id: "ar2", type: "text", text: { body: "Hello?" } }, "Mohan Lal"), CFG.phoneNumberId);
    expect(sent.slice(mid).filter((x) => x.body?.type === "text")).toHaveLength(0);
  });

  it("typing…: shown before the automatic reply and before a staff reply, never when no reply goes", async () => {
    const isTyping = (x: (typeof sent)[number]) => !!x.body?.typing_indicator;
    let at = sent.length;
    await W.handleCrmWebhook(hook("919822200055", { id: "ty1", type: "text", text: { body: "Hello" } }, "Kiran"), CFG.phoneNumberId);
    expect(sent.slice(at).map((x) => (isTyping(x) ? "typing" : x.body?.type))).toEqual(["typing", "text"]);
    expect(sent[at].body).toEqual({ messaging_product: "whatsapp", status: "read", message_id: "ty1", typing_indicator: { type: "text" } });
    // no second automatic reply within 12 h: nothing is shown
    at = sent.length;
    await W.handleCrmWebhook(hook("919822200055", { id: "ty2", type: "text", text: { body: "Rate?" } }, "Kiran"), CFG.phoneNumberId);
    expect(sent.slice(at)).toHaveLength(0);
    const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, "9822200055"));
    // staff typing: one signal for the newest message, not repeated, and the send does not show it again
    expect(await W.typingForLead(l)).toEqual({ shown: true, fresh: true });
    expect(await W.typingForLead(l)).toEqual({ shown: true, fresh: false });
    expect(await W.sendSession(l.id, "Ji, batata hoon", "usr_s")).toMatchObject({ ok: true });
    expect(sent.slice(at).map((x) => (isTyping(x) ? x.body!.message_id : x.body?.type))).toEqual(["ty2", "text"]);
    // the next reply shows it again; a closed 24 h window shows nothing
    at = sent.length;
    await W.sendSession(l.id, "Rate card bhej raha hoon", "usr_s");
    expect(sent.slice(at).map(isTyping)).toEqual([true, false]);
    expect(await W.typingForLead({ id: "other", lastWaInAt: new Date(Date.now() - 25 * 3600_000) })).toMatchObject({ shown: false });
  });

  it("auto reply can be switched off", async () => {
    await db.insert(schema.pricingSettings).values({ key: W.AUTO_REPLY_SETTING, value: { enabled: false } });
    const before = sent.length;
    await W.handleCrmWebhook(hook("919833300022", { id: "ar3", type: "text", text: { body: "hi" } }), CFG.phoneNumberId);
    expect(sent.length).toBe(before);
    await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, W.AUTO_REPLY_SETTING));
  });
});
