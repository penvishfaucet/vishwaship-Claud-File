import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Sales360 phase 3: inbox (scoping, sending, STOP) and automation (rules, sweep, once-only, pause on reply). Real SQL.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const CFG = { phoneNumberId: "555000111", wabaId: "999000", accessToken: "EAAtest", appSecret: "s", verifyToken: "v".repeat(16) };
let connected = true;
vi.mock("@/server/integrations/services", () => ({ activeService: async (a: string) => (connected && a === "crm_whatsapp" ? CFG : null) }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => undefined }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ status: "sent" }) }));
const sent: Array<{ url: string; body: Record<string, unknown> | null }> = [];
let failSends = false;
const TEMPLATES = { data: [
  { name: "vs_followup", status: "APPROVED", language: "hi", category: "MARKETING", components: [{ type: "BODY", text: "Namaste {{1}} ji, koi sawal?" }] },
  { name: "vs_ratecard", status: "APPROVED", language: "hi", category: "MARKETING", components: [{ type: "BODY", text: "{{1}} ji, ye rahe rates" }] },
  { name: "vs_pending", status: "PENDING", language: "hi", category: "MARKETING", components: [{ type: "BODY", text: "x" }] },
] };
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: { method?: string; body?: string }) => {
    if (url.includes("/message_templates")) return { ok: true, status: 200, json: async () => TEMPLATES };
    sent.push({ url, body: init.body ? JSON.parse(init.body) : null });
    if (failSends) return { ok: false, status: 500, json: async () => ({ error: { message: "Meta down" } }) };
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.${sent.length}` }] }) };
  },
}));

const lib = await import("@/lib/sales360-auto");
const auto = await import("./automation");
const inbox = await import("./inbox");
const W = await import("@/server/crm/whatsapp");
const leads = await import("@/server/crm/leads");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const finance = { userId: "u_fin", role: "finance" as const, s360: "finance" as const };
const get = async (id: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id)))[0];
const set = (id: string, v: Partial<typeof schema.crmLeads.$inferInsert>) => db.update(schema.crmLeads).set(v).where(eq(schema.crmLeads.id, id));
// 11:00 IST on a fixed day
const at = (hoursAfter = 0) => new Date(Date.UTC(2026, 11, 14, 5, 30) + hoursAfter * 3600_000);
const hook = (from: string, text: string, id: string) => ({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: CFG.phoneNumberId }, contacts: [{ wa_id: from, profile: { name: "X" } }], messages: [{ from, id, type: "text", text: { body: text } }] } }] }] });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([
    { id: "u_owner", kind: "staff", name: "Owner", email: "o@example.test", staffRole: "owner" },
    { id: "u_ravi", kind: "staff", name: "Ravi", email: "r@example.test", staffRole: "sales" },
    { id: "u_fin", kind: "staff", name: "Fin", email: "f@example.test", staffRole: "finance" },
  ]);
});

describe("automation rules (pure)", () => {
  const s: import("@/lib/sales360-auto").AutoSettings = { enabled: true, rules: [
    { id: "fu1", kind: "followup", name: "F1", template: "a", delayHours: 24, active: true },
    { id: "st_q", kind: "stage", name: "Rate", template: "b", delayHours: 0, stage: "qualified", active: true },
    { id: "fu2", kind: "followup", name: "F2", template: "c", delayHours: 48, active: true },
  ] };
  const base = { mobile: "9876500001", stage: "contacted", quality: "warm", waOptOutAt: null, firstMessagedAt: at(0), lastWaInAt: null, stageChangedAt: null };
  it("follow-ups in order after the previous message; a reply, STOP, junk or won stops everything", () => {
    expect(lib.dueRule(base, s, [], at(23))).toBeNull();
    expect(lib.dueRule(base, s, [], at(24))?.id).toBe("fu1");
    const r1 = [{ ruleId: "fu1", status: "sent", attempts: 1, createdAt: at(24), updatedAt: at(24) }];
    expect(lib.dueRule(base, s, r1, at(71))).toBeNull();
    expect(lib.dueRule(base, s, r1, at(72))?.id).toBe("fu2");
    expect(lib.dueRule({ ...base, lastWaInAt: at(30) }, s, r1, at(80))).toBeNull();
    expect(lib.dueRule({ ...base, waOptOutAt: at(1) }, s, [], at(30))).toBeNull();
    expect(lib.dueRule({ ...base, quality: "junk" }, s, [], at(30))).toBeNull();
    expect(lib.dueRule({ ...base, stage: "converted" }, s, [], at(30))).toBeNull();
    expect(lib.dueRule(base, { ...s, enabled: false }, [], at(30))).toBeNull();
  });
  it("stage message once (even after a reply), failed sends retried 3 times then the sequence stops", () => {
    const q = { ...base, stage: "qualified", lastWaInAt: at(1), stageChangedAt: at(2) };
    expect(lib.dueRule(q, s, [], at(2))?.id).toBe("st_q");
    expect(lib.dueRule(q, s, [{ ruleId: "st_q", status: "sent", attempts: 1, createdAt: at(2), updatedAt: at(2) }], at(3))).toBeNull();
    const f = (n: number) => [{ ruleId: "fu1", status: "failed", attempts: n, createdAt: at(24), updatedAt: at(24) }];
    expect(lib.dueRule(base, s, f(1), at(24.2))).toBeNull(); // waits 30 min between tries
    expect(lib.dueRule(base, s, f(1), at(25))?.id).toBe("fu1");
    expect(lib.dueRule(base, s, f(3), at(30))).toBeNull();
    expect(lib.sendingHours(at(0))).toBe(true);
    expect(lib.sendingHours(at(12))).toBe(false); // 11 PM IST
  });
  it("settings are cleaned: bad ids dropped, delays capped, stage limited to open stages", () => {
    const c = lib.cleanAuto({ enabled: 1, rules: [{ id: "Bad Id", kind: "followup" }, { id: "x1", kind: "stage", stage: "converted", delayHours: 99999, template: " t " }, { id: "x1" }] });
    expect(c).toEqual({ enabled: true, rules: [{ id: "x1", kind: "stage", name: "Message", template: "t", delayHours: 720, active: false, stage: "qualified" }] });
    expect(lib.ruleProblems({ id: "a", kind: "followup", name: "A", template: "zz", delayHours: 5, active: true }, ["vs_followup"])).toMatch(/not approved/);
  });
});

describe("automation sweep (real SQL, WhatsApp mocked at the HTTP edge)", () => {
  it("saving refuses unapproved templates and non-managers", async () => {
    await expect(auto.saveAutomation(ravi, { enabled: true, rules: [] })).rejects.toMatchObject({ code: "forbidden" });
    await expect(auto.saveAutomation(owner, { enabled: true, rules: [{ id: "fu1", kind: "followup", name: "F", template: "vs_pending", delayHours: 24, active: true }] })).rejects.toThrow(/not approved/);
    await auto.saveAutomation(owner, { enabled: true, rules: [
      { id: "fu1", kind: "followup", name: "F1", template: "vs_followup", delayHours: 24, active: true },
      { id: "st_q", kind: "stage", name: "Rate card", template: "vs_ratecard", delayHours: 0, stage: "qualified", active: true },
    ] }, { enabled: false, template: "", b2bTemplate: "" });
    expect((await auto.autoSettings()).rules).toHaveLength(2);
  });

  it("sends each rule once, never at night, never after a reply or STOP; failures are logged and retried", async () => {
    const a = await leads.createLead({ name: "Asha", mobile: "9876500011", assignedTo: "u_ravi" }, "u_owner");
    const b = await leads.createLead({ name: "Bina", mobile: "9876500012" }, "u_owner");
    const c = await leads.createLead({ name: "Chetan", mobile: "9876500013" }, "u_owner");
    for (const id of [a.id, b.id, c.id]) await set(id, { firstMessagedAt: at(0), stage: "contacted" });
    await set(b.id, { lastWaInAt: at(2) }); // replied → a person takes over
    await W.handleCrmWebhook(hook("919876500013", "STOP", "wamid.in.c1"), CFG.phoneNumberId);
    expect((await get(c.id)).waOptOutAt).not.toBeNull();

    expect((await auto.sweepAutomation(at(13))).reason).toMatch(/outside/); // midnight IST
    const n0 = sent.length;
    expect(await auto.sweepAutomation(at(24))).toMatchObject({ sent: 1, failed: 0 });
    expect(sent.length).toBe(n0 + 1);
    expect((sent.at(-1)!.body as { to: string; template: { name: string } })).toMatchObject({ to: "919876500011", template: { name: "vs_followup" } });
    expect(await auto.sweepAutomation(at(25))).toMatchObject({ sent: 0 }); // once only
    const out = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.leadId, a.id));
    expect(out.find((x) => x.kind === "wa_out")?.meta).toMatchObject({ automation: "fu1", template: "vs_followup" });

    // stage rule; Meta down → failed, then retried after 30 minutes
    await set(a.id, { stage: "qualified", stageChangedAt: at(26) });
    failSends = true;
    expect(await auto.sweepAutomation(at(26))).toMatchObject({ failed: 1 });
    failSends = false;
    expect(await auto.sweepAutomation(at(26.2))).toMatchObject({ sent: 0, failed: 0 });
    expect(await auto.sweepAutomation(at(27))).toMatchObject({ sent: 1 });
    const runs = await db.select().from(schema.crmAutomationRuns).where(eq(schema.crmAutomationRuns.leadId, a.id));
    expect(runs.map((r) => [r.ruleId, r.status, r.attempts]).sort()).toEqual([["fu1", "sent", 1], ["st_q", "sent", 2]]);

    connected = false;
    expect((await auto.sweepAutomation(at(28))).reason).toMatch(/not connected/);
    connected = true;
  });

  it("STOP blocks manual templates too; START allows them again", async () => {
    const c = (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.name, "Chetan")))[0];
    expect(await W.sendTemplate(c.id, "vs_followup", "u_owner")).toMatchObject({ ok: false, message: expect.stringMatching(/STOP/) });
    await W.handleCrmWebhook(hook("919876500013", "start", "wamid.in.c2"), CFG.phoneNumberId);
    expect((await get(c.id)).waOptOutAt).toBeNull();
    expect((await W.sendTemplate(c.id, "vs_followup", "u_owner")).ok).toBe(true);
  });
});

describe("inbox", () => {
  it("executives see and message only their own leads' chats; finance cannot message", async () => {
    const mine = await leads.createLead({ name: "Mine", mobile: "9876500021", assignedTo: "u_ravi" }, "u_owner");
    const other = await leads.createLead({ name: "Other", mobile: "9876500022" }, "u_owner");
    await W.handleCrmWebhook(hook("919876500021", "rate card bhejo", "wamid.in.m1"), CFG.phoneNumberId);
    await W.handleCrmWebhook(hook("919876500022", "hello", "wamid.in.o1"), CFG.phoneNumberId);
    const rv = await inbox.listInbox(ravi, "reply");
    expect(rv.map((r) => r.name)).toContain("Mine");
    expect(rv.map((r) => r.name)).not.toContain("Other");
    expect(rv.find((r) => r.name === "Mine")).toMatchObject({ needsReply: true, preview: "rate card bhejo" });
    expect((await inbox.listInbox(owner, "unread")).map((r) => r.name)).toEqual(expect.arrayContaining(["Mine", "Other"]));
    await expect(inbox.chatFor(ravi, other.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(inbox.sendFromInbox(ravi, other.id, { text: "hi" })).rejects.toMatchObject({ code: "not_found" });
    await expect(inbox.sendFromInbox(finance, mine.id, { text: "hi" })).rejects.toMatchObject({ code: "forbidden" });
    const ch = await inbox.chatFor(ravi, mine.id);
    expect(ch).toMatchObject({ connected: true, windowOpen: true });
    expect(ch.templates.map((t) => t.name)).toEqual(["vs_followup", "vs_ratecard"]);
    expect((await get(mine.id)).waUnread).toBe(0); // opened = seen
    expect(await inbox.sendFromInbox(ravi, mine.id, { text: "Ji, abhi bhejta hoon" })).toMatchObject({ ok: true });
    expect((await inbox.listInbox(ravi, "reply")).map((r) => r.name)).not.toContain("Mine");
  });
});
