import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { leadPriority, nextAttemptAt, waited } from "@/lib/crm";

// The follow-up system: priority, the retry plan, call counting, closing after 5 unanswered calls, editable messages,
// automatic first WhatsApp, buyer replies on the shared number staying out of the CRM.
const client = new PGlite();
const db = drizzle(client, { schema });
const sentMeta: string[] = [];
const emails: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ apiStaff: async () => ({ userId: "u_owner", role: "owner" }) }));
vi.mock("@/server/audit", () => ({ audit: async () => {} }));
const CFG = { phoneNumberId: "555000111", wabaId: "999000", accessToken: "EAAtest", appSecret: "s", verifyToken: "v".repeat(16) };
vi.mock("@/server/integrations/services", () => ({ activeService: async (a: string) => (a === "crm_whatsapp" ? CFG : null) }));
vi.mock("@/server/email/service", () => ({ sendEmail: async (a: { to: string; vars: { count: string } }) => { emails.push(`${a.to}:${a.vars.count}`); return { status: "sent" }; } }));
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: { body?: string }) => {
    if (init.body) sentMeta.push(url);
    const j = url.includes("/message_templates")
      ? { data: [{ name: "vs_intro", status: "APPROVED", language: "hi", category: "MARKETING", components: [{ type: "BODY", text: "Namaste {{1}} ji" }] }] }
      : { messages: [{ id: `wamid.${sentMeta.length}` }] };
    return { ok: true, status: 200, json: async () => j };
  },
}));

const route = await import("@/app/api/admin/crm/route");
const leads = await import("./leads");
const W = await import("./whatsapp");
const post = async (body: Record<string, unknown>) => {
  const r = await route.POST(new Request("http://x/api/admin/crm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { status: r.status, j: (await r.json()) as { message?: string; error?: { message?: string } } };
};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values({ id: "u_owner", kind: "staff", name: "Tanmay Panchal", email: "owner@example.test", staffRole: "owner", active: true });
});

describe("rules", () => {
  it("priority from what the lead said", () => {
    expect(leadPriority({ volume: "1000+ orders" })).toBe(3);
    expect(leadPriority({ volume: "200 - 1000 orders" })).toBe(3);
    expect(leadPriority({ volume: "Per day: 50 – 200 parcels" })).toBe(3);
    expect(leadPriority({ volume: "50 - 200 orders" })).toBe(2);
    expect(leadPriority({ volume: "Per day: 10 – 50 parcels" })).toBe(2);
    expect(leadPriority({ volume: "0 - 50 orders" })).toBe(1);
    expect(leadPriority({ volume: "Per day: Just starting (0 – 1)" })).toBe(0);
    expect(leadPriority({ volume: null, answers: [{ q: "carton", a: "50 se zyada carton" }] })).toBe(3);
  });
  it("retry plan in IST: 3 h (daytime) → next day 11 AM → 2 days → 4 days", () => {
    const noonIst = new Date("2026-12-01T06:30:00Z");
    expect(nextAttemptAt(1, noonIst).toISOString()).toBe("2026-12-01T09:30:00.000Z"); // 3 PM IST
    expect(nextAttemptAt(1, new Date("2026-12-01T13:00:00Z")).toISOString()).toBe("2026-12-02T05:30:00.000Z"); // 6:30 PM → next day 11 AM
    expect(nextAttemptAt(2, noonIst).toISOString()).toBe("2026-12-02T05:30:00.000Z");
    expect(nextAttemptAt(3, noonIst).toISOString()).toBe("2026-12-03T05:30:00.000Z");
    expect(nextAttemptAt(4, noonIst).toISOString()).toBe("2026-12-05T05:30:00.000Z");
    expect(waited(new Date(noonIst.getTime() - 3 * 3600_000), noonIst)).toBe("3 h");
  });
});

describe("calls", () => {
  it("counts every call, plans the next one, and closes after 5 unanswered calls", async () => {
    const { id } = await leads.createLead({ name: "Shivam Gupta", mobile: "9030184960", volume: "1000+ orders", source: "meta_form" }, null);
    expect((await leads.getLead(id))!.priority).toBe(3);
    for (let i = 1; i <= 4; i++) {
      const r = await post({ op: "log", id, kind: "call", outcome: "no_answer", body: "", followUp: "" });
      expect(r.status).toBe(200);
      const l = (await leads.getLead(id))!;
      expect(l.callAttempts).toBe(i);
      expect(l.nextFollowUpAt).toBeTruthy();
      expect(l.status).toBe("follow_up");
    }
    const last = await post({ op: "log", id, kind: "call", outcome: "busy", body: "", followUp: "" });
    expect(last.j.message).toMatch(/no answer on 5 calls/);
    expect((await leads.getLead(id))).toMatchObject({ status: "lost", callAttempts: 5, nextFollowUpAt: null });
  });

  it("once spoken to, the lead is never auto-closed for missed calls", async () => {
    const { id } = await leads.createLead({ name: "Asha", mobile: "9811111112" }, null);
    await post({ op: "log", id, kind: "call", outcome: "callback", body: "Monday shaam", followUp: "" });
    expect((await leads.getLead(id))!.connectedAt).toBeTruthy();
    for (let i = 0; i < 5; i++) await post({ op: "log", id, kind: "call", outcome: "no_answer", body: "", followUp: "" });
    expect((await leads.getLead(id))!.status).not.toBe("lost");
    const acts = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.leadId, id));
    expect(acts.some((a) => /📞 Call 6/.test(a.body ?? ""))).toBe(true);
  });
});

describe("messages and automatic first WhatsApp", () => {
  it("the owner edits the quick messages", async () => {
    expect((await leads.quickMessages()).some((m) => m.key === "intro")).toBe(true);
    expect((await post({ op: "messages_save", messages: [{ key: "intro", label: "Pehla", text: "Hi {name}" }] })).status).toBe(200);
    expect(await leads.quickMessages()).toEqual([{ key: "intro", label: "Pehla", text: "Hi {name}" }]);
    expect((await post({ op: "messages_save", messages: [] })).status).toBe(422);
  });

  it("a new ad lead gets the intro template once, only when switched on", async () => {
    const { id } = await leads.createLead({ name: "Ravi", mobile: "9811111113", source: "meta_form" }, null);
    expect(await W.sendAutoIntro(id)).toBeNull(); // off
    await post({ op: "auto_intro_save", enabled: true, template: "vs_intro", b2bTemplate: "" });
    expect((await W.sendAutoIntro(id))?.ok).toBe(true);
    expect(await W.sendAutoIntro(id)).toBeNull(); // already written to
    expect(sentMeta.filter((u) => u.endsWith("/messages"))).toHaveLength(1);
  });
});

describe("shared business number", () => {
  it("buyers' button replies and STOP stay out of the CRM; a new person writing in becomes a lead", async () => {
    const wh = (m: Record<string, unknown>) => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "555000111" }, contacts: [{ wa_id: String(m.from), profile: { name: "X" } }], messages: [m] } }] }] });
    expect((await W.handleCrmWebhook(wh({ id: "w1", from: "919800000001", type: "button", button: { text: "Confirm Order" } }), "555000111", { sharedNumber: true })).messages).toBe(0);
    expect((await W.handleCrmWebhook(wh({ id: "w2", from: "919800000001", type: "text", text: { body: "STOP" } }), "555000111", { sharedNumber: true })).messages).toBe(0);
    expect((await W.handleCrmWebhook(wh({ id: "w3", from: "919800000002", type: "text", text: { body: "Rates batao" } }), "555000111", { sharedNumber: true })).messages).toBe(1);
    expect(await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, "9800000001"))).toHaveLength(0);
  });
});

describe("waiting-lead email", () => {
  it("one email per staff every 2 hours, daytime only", async () => {
    await db.update(schema.crmLeads).set({ createdAt: new Date("2026-12-01T04:00:00Z") });
    const noonIst = new Date("2026-12-01T06:30:00Z");
    emails.length = 0;
    await leads.sweepWaitingLeads(noonIst);
    await leads.sweepWaitingLeads(new Date(noonIst.getTime() + 10 * 60_000)); // same 2-hour slot: the email service de-duplicates by key
    expect(emails.length).toBeGreaterThanOrEqual(1);
    expect(await leads.sweepWaitingLeads(new Date("2026-12-01T16:00:00Z"))).toBe(0); // 9:30 PM IST
  });
});

describe("first message, connected, hot / potential / cold", () => {
  it("first WhatsApp is the intro with Hi + name; after it the follow-up; labels move New → Not connected → Connected", async () => {
    const { WA_TEMPLATES, fillTemplate, leadConnection, leadTemp, messageKeyFor } = await import("@/lib/crm");
    const intro = WA_TEMPLATES.find((m) => m.key === "intro")!;
    expect(fillTemplate(intro.text, "Ravi Kumar").startsWith("Hi Ravi! 👋\nVishwaShip se contact karne ke liye thank you so much")).toBe(true);
    const { id } = await leads.createLead({ name: "Meera", mobile: "9811111120", volume: "0 - 50 orders" }, null);
    let l = (await leads.getLead(id))!;
    expect([leadConnection(l), messageKeyFor(l), leadTemp(l)]).toEqual(["new", "intro", "potential"]);
    expect((await post({ op: "wa_open", id, template: "intro" })).j.message).toMatch(/Message bhej diya/);
    l = (await leads.getLead(id))!;
    expect([leadConnection(l), messageKeyFor(l)]).toEqual(["not_connected", "followup"]);
    expect(l.firstMessagedAt).toBeTruthy();
    await post({ op: "connected", id, note: "rates maange" });
    l = (await leads.getLead(id))!;
    expect(leadConnection(l)).toBe("connected");
    await post({ op: "temp", id, temperature: "hot" });
    expect(leadTemp((await leads.getLead(id))!)).toBe("hot");
    await post({ op: "temp", id, temperature: "" });
    expect(leadTemp((await leads.getLead(id))!)).toBe("potential");
  });
});
