import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// AI salesman, automatic mode: webhook → job → Claude (mocked) → WhatsApp (mocked). Real SQL.
process.env.ANTHROPIC_API_KEY = "sk-ant-test";
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const CFG = { phoneNumberId: "555000111", wabaId: "999000", accessToken: "EAAtest", appSecret: "s", verifyToken: "v".repeat(16) };
vi.mock("@/server/integrations/services", () => ({ activeService: async (a: string) => (a === "crm_whatsapp" ? CFG : null) }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ status: "sent" }) }));
const sent: string[] = [];
let metaDown = false;
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (_u: string, init: { body?: string }) => {
    const b = init.body ? JSON.parse(init.body) : null;
    if (metaDown) return { ok: false, status: 500, json: async () => ({ error: { message: "down" } }) };
    if (b?.type === "text") sent.push(b.text.body);
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.o${Math.random()}` }] }) };
  },
}));
const brain = await import("./brain");
const agent = await import("./agent");
const auto = await import("./auto");
const W = await import("@/server/crm/whatsapp");
const inbox = await import("@/server/sales360/inbox");

let answer: Record<string, unknown> = {}, calls = 0;
let during: null | (() => Promise<void>) = null;
brain.__setSalesAiClient({ beta: { messages: { create: async () => { calls++; if (during) { const f = during; during = null; await f(); } return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 1, output_tokens: 1 } }; } } } } as never);

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
let k = 0;
const say = (m: string, text: string, type = "text") => W.handleCrmWebhook({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: CFG.phoneNumberId }, contacts: [{ wa_id: `91${m}`, profile: { name: "Suresh Patil" } }], messages: [{ from: `91${m}`, id: `wamid.i${++k}`, type, ...(type === "text" ? { text: { body: text } } : {}) }] } }] }] }, CFG.phoneNumberId);
const lead = async (m: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, m)))[0];
const later = () => new Date(Date.now() + 40_000);
const run = async (m: string) => auto.workLead((await lead(m)).id, later());
const good = { reply: "Namaste Suresh ji 🙏 Aap kya bechte hain?", language: "Hinglish", stage: "potential", closeReason: "", quality: "warm", segment: "b2c", codNeed: "some", monthlyShipments: 400, city: "Pune", company: "Patil Sarees", handToOwner: false, summaryHi: "साड़ी विक्रेता", followUpHours: 24, sendNow: true };
const alerts = (kind: string) => db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, kind));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([{ id: "u_owner", kind: "staff", name: "Owner", email: "o@example.test", staffRole: "owner" }]);
  await agent.saveSalesAiSettings({ mode: "draft" }, "u_owner");
  await say("9810000001", "purani lead, rates?"); // came in before the switch
  await agent.saveSalesAiSettings({ mode: "auto" }, "u_owner");
});
beforeEach(() => { answer = { ...good }; sent.length = 0; calls = 0; during = null; metaDown = false; });

describe("AI salesman — automatic mode", () => {
  it("answers a new lead by itself once, fills the CRM, and leaves out the courtesy auto reply", async () => {
    await say("9810000002", "Hi, courier rates chahiye");
    expect(sent).toEqual([]); // no "we have received your message"
    expect(await auto.workLead((await lead("9810000002")).id)).toEqual({ result: "waiting" }); // just written: may type more
    expect((await run("9810000002")).result).toBe("sent");
    expect(sent).toEqual([good.reply]);
    expect(await run("9810000002")).toEqual({ result: "skipped", why: "Already drafted" });
    expect(sent).toHaveLength(1);
    const l = await lead("9810000002");
    expect(l).toMatchObject({ stage: "potential", quality: "warm", city: "Pune", company: "Patil Sarees", monthlyShipments: 400 });
    expect((await agent.latestDraft(l.id))!.meta.status).toBe("sent");
    expect((await inbox.chatFor(owner, l.id)).chat.at(-1)).toMatchObject({ dir: "out", by: "AI" });
    // the talk goes on
    await say("9810000002", "Sarees bechta hu, 400 parcel"); answer.reply = "Badhiya! COD chahiye?";
    expect((await run("9810000002")).result).toBe("sent");
    expect(sent.at(-1)).toBe("Badhiya! COD chahiye?");
  });
  it("older leads, customers and buyers get only a suggestion, and the courtesy reply as before", async () => {
    await say("9810000001", "hello?");
    expect(await run("9810000001")).toEqual({ result: "draft", why: "older lead" });
    await db.insert(schema.users).values({ id: "u_c", kind: "customer", name: "C", mobile: "9810000003" } as never);
    await say("9810000003", "wallet recharge nahi hua");
    expect((await run("9810000003")).why).toBe("customer or staff number");
    await db.insert(schema.orgs).values({ id: "org_a", name: "A", businessName: "A" });
    await db.insert(schema.orders).values({ id: "o_a", orgId: "org_a", orderNumber: "A1", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 100, status: "booked", consignee: { name: "B", mobile: "+91 98100 00004" } });
    await say("9810000004", "where is my parcel");
    expect((await run("9810000004")).why).toBe("buyer of a recent parcel");
    expect(sent.filter((t) => t.includes("Vishwaship")).length).toBe(2); // the courtesy reply, as before (the older lead had it already: once in 12 hours)
    expect(sent).not.toContain(good.reply);
  });
  it("Claude leaves it for a person: nothing is sent, one bell a day", async () => {
    answer.sendNow = false; answer.summaryHi = "पार्सल पूछ रहे हैं";
    await say("9810000005", "mera parcel kahan hai"); expect((await run("9810000005")).result).toBe("draft");
    await say("9810000005", "batao na jaldi"); await run("9810000005");
    expect(sent).toEqual([]);
    expect((await alerts("sales_ai_person")).filter((a) => a.title.includes("पार्सल"))).toHaveLength(1);
    delete answer.sendNow; await say("9810000006", "hello"); expect((await run("9810000006")).result).toBe("draft"); // field missing = not sent
  });
  it("a staff message silences the AI in that chat; a new message or STOP while Claude thinks stops the send", async () => {
    await say("9810000007", "rates?"); await run("9810000007"); expect(sent).toHaveLength(1);
    const l = await lead("9810000007");
    await inbox.sendFromInbox(owner, l.id, { text: "Main call karta hu" });
    await say("9810000007", "ok sir");
    expect((await run("9810000007")).why).toBe("staff are talking");
    await say("9810000008", "rates?");
    during = async () => { await say("9810000008", "aur COD bhi?"); };
    expect((await run("9810000008")).why).toBe("they wrote again");
    expect((await run("9810000008")).result).toBe("sent"); // the second message's own job
    await say("9810000009", "rates?");
    during = async () => { await db.update(schema.crmLeads).set({ waOptOutAt: new Date() }).where(eq(schema.crmLeads.mobile, "9810000009")); };
    const n = sent.length;
    expect((await run("9810000009")).why).toBe("replied STOP");
    expect(sent).toHaveLength(n);
  });
  it("two jobs at the same time send one message", async () => {
    await say("9810000010", "hello ji");
    const r = await Promise.all([run("9810000010"), run("9810000010")]);
    expect(r.filter((x) => x.result === "sent")).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
  it("machines: the same long text again, unreadable messages and the caps stop it", async () => {
    const away = "Thank you for contacting Matte And Gloss! Please let us know how we can help you.";
    await say("9810000011", away); await run("9810000011");
    await say("9810000011", away); expect((await run("9810000011")).why).toMatch(/looks automatic/);
    await say("9810000012", "", "unsupported"); expect((await run("9810000012")).why).toBe("message cannot be read");
    await say("9810000013", "hi"); const l = await lead("9810000013");
    await db.insert(schema.crmActivities).values(Array.from({ length: auto.CAPS.leadDay }, (_, i) => ({ id: `cap${i}`, leadId: l.id, kind: "wa_out", body: "x", meta: { aiAuto: true }, byUserId: agent.SALES_AI_USER, createdAt: new Date(Date.now() - 3600_000) })));
    expect((await run("9810000013")).why).toMatch(/today's message limit/);
  });
  it("a ready lead rings the owner once a day; junk is closed; a failed send stays for staff", async () => {
    answer.handToOwner = true; answer.quality = "hot";
    await say("9810000014", "account banana hai"); await run("9810000014");
    await say("9810000014", "recharge kaise"); await run("9810000014");
    expect((await alerts("sales_ai_hot"))).toHaveLength(1);
    answer = { ...good, stage: "closed", closeReason: "junk", quality: "cold", followUpHours: 0 };
    await say("9810000015", "job chahiye"); expect((await run("9810000015")).result).toBe("sent");
    expect(await lead("9810000015")).toMatchObject({ stage: "closed", lostReason: "junk" });
    answer = { ...good }; metaDown = true;
    await say("9810000016", "rate batao"); expect((await run("9810000016")).result).toBe("failed");
    const l = await lead("9810000016");
    expect((await agent.latestDraft(l.id))!.meta.status).toBe("pending");
    expect((await db.select().from(schema.staffAlerts).where(and(eq(schema.staffAlerts.kind, "sales_ai_person"), sql`href like ${"%" + l.id}`)))).toHaveLength(1);
  });
  it("saving again keeps the start time; switching off clears it", async () => {
    const a = (await agent.salesAiSettings()).autoSince; expect(a).toBeTruthy();
    await agent.saveSalesAiSettings({ mode: "auto", persona: "Rahul" }, "u_owner");
    expect((await agent.salesAiSettings()).autoSince).toBe(a);
    await agent.saveSalesAiSettings({ mode: "draft" }, "u_owner");
    expect((await agent.salesAiSettings()).autoSince).toBeNull();
    await say("9810000017", "hi"); expect((await run("9810000017")).result).toBe("draft");
  });
});
