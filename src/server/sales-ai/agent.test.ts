import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// AI salesman phase 1 (training mode): webhook → queued draft → Claude (mocked) → draft on the timeline → apply / send. Real SQL.
process.env.ANTHROPIC_API_KEY = "sk-ant-test"; // aiReady(): drafts are queued only when a Claude key exists
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const CFG = { phoneNumberId: "555000111", wabaId: "999000", accessToken: "EAAtest", appSecret: "s", verifyToken: "v".repeat(16) };
vi.mock("@/server/integrations/services", () => ({ activeService: async (a: string) => (a === "crm_whatsapp" ? CFG : null) }));
const queued: Array<{ queue: string; payload: Record<string, unknown>; runAt?: Date }> = [];
vi.mock("@/server/jobs/runner", () => ({ enqueue: async (queue: string, payload: Record<string, unknown>, o: { runAt?: Date } = {}) => { queued.push({ queue, payload, runAt: o.runAt }); } }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ status: "sent" }) }));
const sent: Array<Record<string, unknown> | null> = [];
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (_url: string, init: { body?: string }) => {
    sent.push(init.body ? JSON.parse(init.body) : null);
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.out${sent.length}` }] }) };
  },
}));

const brain = await import("./brain");
const agent = await import("./agent");
const { applyDraft } = await import("./apply");
const W = await import("@/server/crm/whatsapp");
const inbox = await import("@/server/sales360/inbox");

const calls: Array<{ system: unknown; user: string }> = [];
let answer: Record<string, unknown> = {};
brain.__setSalesAiClient({
  beta: { messages: { create: async (req: { system: unknown; messages: Array<{ content: string }> }) => {
    calls.push({ system: req.system, user: req.messages[0].content });
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000 } };
  } } },
} as never);

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const hook = (from: string, text: string, id: string) => ({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: CFG.phoneNumberId }, contacts: [{ wa_id: from, profile: { name: "Suresh Patil" } }], messages: [{ from, id, type: "text", text: { body: text } }] } }] }] });
const leadByMobile = async (m: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, m)))[0];
const base = { reply: "", language: "Marathi", stage: "potential", closeReason: "", quality: "warm", segment: "b2c", codNeed: "mostly", monthlyShipments: 400, city: "Pune", company: "Patil Sarees", handToOwner: false, summaryHi: "पुणे के साड़ी विक्रेता, 400 पार्सल/महीना, COD चाहिए", followUpHours: 24 };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([{ id: "u_owner", kind: "staff", name: "Owner", email: "o@example.test", staffRole: "owner" }]);
});

describe("AI salesman — training mode", () => {
  it("queues a draft ~30 s after a lead writes, and drafts in the lead's language without sending anything", async () => {
    await W.handleCrmWebhook(hook("919812345678", "Namaskar, mala courier rates pahije. Mahinyala 400 parcel astat", "wamid.in1"), CFG.phoneNumberId);
    const q = queued.find((x) => x.queue === "sales.ai_draft");
    expect(q).toBeTruthy();
    expect(q!.runAt!.getTime()).toBeGreaterThan(Date.now() + 20_000);
    const l = await leadByMobile("9812345678");
    expect(q!.payload.leadId).toBe(l.id);

    const sentBefore = sent.length;
    answer = { ...base, reply: "Namaskar Suresh ji 🙏 Mi Rahul, Vishwaship madhun. 400 parcel mhanje chhan volume! COD lagel ka?" };
    const r = await agent.draftForLead(l.id);
    expect(r.ok).toBe(true);
    expect(sent.length).toBe(sentBefore); // training mode: nothing goes out by itself
    // playbook is the cached system prompt; the chat goes in as data
    const sys = calls.at(-1)!.system as Array<{ text: string; cache_control?: unknown }>;
    expect(sys[0].cache_control).toEqual({ type: "ephemeral" });
    expect(sys[0].text).toContain("never deny it and never claim to be human");
    expect(calls.at(-1)!.user).toContain("Customer: Namaskar, mala courier rates pahije");
    const d = await agent.latestDraft(l.id);
    expect(d!.meta.status).toBe("pending");
    expect(d!.meta.inputTokens).toBe(2100);
    // the draft does not count as activity with the lead
    expect((await leadByMobile("9812345678")).lastWaOutAt).toBeNull();
  });

  it("does not draft twice for the same message, nor after staff already answered", async () => {
    const l = await leadByMobile("9812345678");
    const n = calls.length;
    expect(await agent.draftForLead(l.id)).toEqual({ ok: false, skipped: "Already drafted" });
    expect(calls.length).toBe(n);
  });

  it("Apply moves the step forward, sets the tag, fills empty details and the follow-up", async () => {
    const l = await leadByMobile("9812345678");
    const d = (await agent.latestDraft(l.id))!;
    const done = await applyDraft(owner, l.id, d.id);
    expect(done.join(" ")).toMatch(/Potential/);
    const after = await leadByMobile("9812345678");
    expect(after.stage).toBe("potential");
    expect(after.quality).toBe("warm");
    expect(after.city).toBe("Pune");
    expect(after.monthlyShipments).toBe(400);
    expect(after.codNeed).toBe("mostly");
    expect(after.nextFollowUpAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect((await agent.latestDraft(l.id))!.meta.status).toBe("applied");
  });

  it("staff send the (edited) suggestion on WhatsApp inside the 24-hour window", async () => {
    await W.handleCrmWebhook(hook("919812345678", "Ho, COD pahije", "wamid.in2"), CFG.phoneNumberId);
    const l = await leadByMobile("9812345678");
    answer = { ...base, reply: "Chhan! COD aathavdyatun don vela — budhvar ani shanivar 👍", handToOwner: true, quality: "hot", summaryHi: "तैयार है, मालिक बात करें" };
    const r = await agent.draftForLead(l.id);
    expect(r.ok).toBe(true);
    const d = (await agent.latestDraft(l.id))!;
    const out = await inbox.sendFromInbox(owner, l.id, { text: d.meta.reply + " — Rahul" });
    expect(out.ok).toBe(true);
    expect(JSON.stringify(sent.at(-1))).toContain("budhvar ani shanivar");
    await agent.setDraftStatus(l.id, d.id, "sent", { edited: true });
    // hot → the admin bell rings when applied
    const d2 = await agent.draftForLead(l.id, { force: true });
    expect(d2.ok).toBe(true);
    const latest = (await agent.latestDraft(l.id))!;
    await applyDraft(owner, l.id, latest.id);
    const alerts = await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "sales_ai_hot"));
    expect(alerts.length).toBe(1);
    expect((await leadByMobile("9812345678")).quality).toBe("hot");
  });

  it("junk leads are closed with the reason; STOP and Off mean no draft", async () => {
    await W.handleCrmWebhook(hook("919700000001", "Sir job chahiye delivery boy ki", "wamid.j1"), CFG.phoneNumberId);
    const j = await leadByMobile("9700000001");
    answer = { ...base, reply: "Ji, abhi delivery boy ki vacancy nahi hai. Dhanyavaad 🙏", stage: "closed", closeReason: "junk", quality: "cold", segment: "", codNeed: "", monthlyShipments: 0, city: "", company: "", followUpHours: 0, summaryHi: "नौकरी मांग रहे हैं — जंक" };
    await agent.draftForLead(j.id);
    await applyDraft(owner, j.id, (await agent.latestDraft(j.id))!.id);
    const jl = await leadByMobile("9700000001");
    expect(jl.stage).toBe("closed");
    expect(jl.lostReason).toBe("junk");

    await W.handleCrmWebhook(hook("919700000002", "STOP", "wamid.s1"), CFG.phoneNumberId);
    const s = await leadByMobile("9700000002");
    expect(await agent.draftForLead(s.id)).toEqual({ ok: false, skipped: "The lead replied STOP" });

    await agent.saveSalesAiSettings({ mode: "off" }, "u_owner");
    const before = queued.length;
    await W.handleCrmWebhook(hook("919700000003", "rates?", "wamid.o1"), CFG.phoneNumberId);
    expect(queued.filter((x) => x.queue === "sales.ai_draft").length).toBe(queued.slice(0, before).filter((x) => x.queue === "sales.ai_draft").length);
    const o = await leadByMobile("9700000003");
    expect(await agent.draftForLead(o.id)).toEqual({ ok: false, skipped: "AI salesman is off" });
    const acts = await db.select().from(schema.crmActivities).where(and(eq(schema.crmActivities.leadId, o.id), eq(schema.crmActivities.kind, "ai_draft")));
    expect(acts.length).toBe(0);
  });

  it("an invalid Claude answer is an error, not a half-saved draft", async () => {
    await agent.saveSalesAiSettings({ mode: "draft" }, "u_owner");
    await W.handleCrmWebhook(hook("919700000004", "hello", "wamid.x1"), CFG.phoneNumberId);
    const x = await leadByMobile("9700000004");
    answer = { reply: "hi" };
    await expect(agent.draftForLead(x.id)).rejects.toThrow(/incomplete/);
    expect(await agent.latestDraft(x.id)).toBeNull();
  });
});
