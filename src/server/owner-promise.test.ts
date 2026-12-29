import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Owner rule 2026-12-28: "our team will tell you" always reaches the owner, with reminders until somebody has answered.
const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const sent: Array<{ subject: string; html: string }> = [];
let down = false;
vi.mock("@/server/email/transport", () => ({
  deliver: async (m: { subject: string; html: string }) => { if (down) return { ok: false, error: "down", retryable: true }; sent.push(m); return { ok: true, providerId: "x" }; },
  senderVerification: async () => ({ status: "verified", detail: "" }),
}));
const P = await import("./owner-promise");
const { nextReminder, teamPromise } = await import("@/lib/owner-call");
const { saveAgentSettings } = await import("@/server/support-agent/agent");
const { addMessage } = await import("@/server/support/tickets");
const { GET, POST } = await import("@/app/api/public/owner-done/route");

const AI = "system:support-agent", SAYS = "Hamari team ise check karke aapko batayegi.";
let n = 0;
async function ticket(a: { category?: string; status?: string; min?: number } = {}) {
  const id = `tkt_${++n}`, at = new Date(Date.now() - (a.min ?? 5) * 60_000);
  await db.insert(schema.tickets).values({ id, orgId: "o1", number: `VST-${n}`, category: a.category ?? "chat", subject: "x", status: a.status ?? "open", createdAt: at, updatedAt: at });
  await db.insert(schema.ticketMessages).values({ id: `m_${n}`, ticketId: id, authorUserId: "u1", authorKind: "customer", body: "Galat charge laga hai", createdAt: at });
  return id;
}
let c = 0;
const say = (ticketId: string, body: string, userId = AI, clientId = `sam_${++c}`) => addMessage({ ticketId, userId, authorKind: "staff", body, clientId });
const jobs = async () => (await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "owner.promise"))).map((j) => ({ ...j, p: j.payload as never as import("./owner-promise").PromiseJob }));
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "o1", name: "Shree", businessName: "Shree Traders" });
  await db.insert(schema.users).values({ id: "u1", orgId: "o1", kind: "customer", name: "Ramesh", email: "r@x.in", mobile: "9811100001" });
  await saveAgentSettings({ ownerCallEmails: ["owner@example.com"] }, "s1");
});
beforeEach(async () => { sent.length = 0; down = false; await db.delete(schema.jobs); await db.delete(schema.ticketMessages); await db.delete(schema.tickets); });

describe("which answers are a promise", () => {
  it.each([
    SAYS, "Our team is checking this and will update you here.", "हमारी टीम इसे देख रही है, आगे की जानकारी यहीं देंगे।", "हमारी टीम चेक करके आपको बताएगी",
    "Maine team ko bata diya hai, wo aapko reply karenge.", "Aapka voice message mil gaya, hamari team sunkar jawab degi.", "Hum check karke aapko batate hain.",
    "We will look into this and get back to you.", "The courier has answered about AWB 1.\n\nOur team is looking at it and will update you here.",
  ])("yes: %s", (x) => expect(teamPromise(x)).toBe(true));
  it.each([
    "Your parcel was delivered on 26 Dec.\n\nWarm regards,\nVishwaship Support Team", "Aapka parcel Jaipur hub par hai, kal tak deliver hoga.",
    "Courier ki team kal delivery ki koshish karegi.", "The Delhivery team will attempt delivery tomorrow.", "Pickup kal din mein hoga, parcel ready rakhiye.",
  ])("no: %s", (x) => expect(teamPromise(x)).toBe(false));
});

describe("when the reminders come", () => {
  const ist = (s: string) => new Date(`${s}+05:30`);
  it("after 2, 3, 4 hours, then every 2 hours, and never at night", () => {
    const start = ist("2026-12-28T10:00:00");
    for (const [step, at] of [[1, "12"], [2, "13"], [3, "14"], [4, "16"], [5, "18"], [6, "20"]] as const) expect(nextReminder(start, step, new Date(start.getTime() + 60_000))).toEqual(ist(`2026-12-28T${at}:00:00`));
    expect(nextReminder(start, 7, ist("2026-12-28T20:00:00"))).toEqual(ist("2026-12-29T08:00:00"));
    expect(nextReminder(start, 8, ist("2026-12-29T08:00:00"))).toEqual(ist("2026-12-29T08:55:00"));
    expect(nextReminder(ist("2026-12-29T01:00:00"), 1, ist("2026-12-29T01:00:00"))).toEqual(ist("2026-12-29T08:00:00"));
  });
});

describe("the chain", () => {
  it("mails at once, reminds again and again, and stops when a person answers", async () => {
    const id = await ticket(); await say(id, SAYS);
    let [j] = await jobs();
    expect(j.p).toMatchObject({ ticketId: id, step: 0 });
    expect(await P.promiseStep(j.p)).toBe("sent");
    expect(sent[0].subject).toContain("hamari team batayegi"); expect(sent[0].html).toContain("Ho gaya"); expect(sent[0].html).not.toMatch(/\{\{/);
    const two = new Date(Date.now() + 2 * 3600_000);
    expect(await P.promiseStep({ ...j.p, step: 1 }, two)).toBe("sent");
    expect(await P.promiseStep({ ...j.p, step: 2 }, new Date(two.getTime() + 3600_000))).toBe("sent");
    expect(sent.map((m) => m.subject).slice(1)).toEqual([expect.stringContaining("Reminder 1: 2 ghante"), expect.stringContaining("Reminder 2: 3 ghante")]);
    expect((await jobs()).map((x) => x.p.step).sort()).toEqual([0, 1, 2, 3]);
    await say(id, "Abhi bhi hamari team check kar rahi hai."); // the AI again: not an answer
    expect(await P.promiseStep({ ...j.p, step: 3 }, new Date(two.getTime() + 2 * 3600_000))).toBe("sent");
    await say(id, "Charge wapas kar diya hai.", "staff_1", "web_1");
    expect(await P.promiseStep({ ...j.p, step: 4 })).toBe("answered");
    expect(sent).toHaveLength(4);
    [j] = await jobs();
  });
  it("keeps the next reminder although the mail server is down, and retries this mail", async () => {
    const id = await ticket(); await say(id, SAYS); const [j] = await jobs();
    down = true; await expect(P.promiseStep(j.p)).rejects.toThrow();
    expect((await jobs()).map((x) => x.p.step).sort()).toEqual([0, 1]);
    down = false; expect(await P.promiseStep(j.p)).toBe("sent"); expect(sent).toHaveLength(1);
  });
  it("one chain per ticket; none for normal answers, recharges and solved tickets; the customer still gets the reply mail", async () => {
    const id = await ticket(); await say(id, SAYS); await say(id, SAYS);
    await say(await ticket(), "Parcel kal tak deliver hoga."); await say(await ticket({ category: "wallet_recharge" }), SAYS); await say(await ticket({ status: "resolved" }), SAYS);
    expect((await jobs()).map((x) => x.p.ticketId)).toEqual([id]);
    const notices = (await db.select().from(schema.jobs)).filter((x) => (x.payload as { kind?: string }).kind === "reply");
    expect(notices.length).toBeGreaterThanOrEqual(3);
  });
  it("an AI draft that staff approved is still a promise; a voice message is watched by force", async () => {
    const id = await ticket(); await say(id, SAYS, "staff_1"); expect(await jobs()).toHaveLength(1);
    const v = await ticket(); expect(await P.watchPromise(v)).toBe(false); expect(await P.watchPromise(v, { force: true })).toBe(true);
  });
  it("the sweep finds a promise whose job was lost, and an acknowledgement without an answer", async () => {
    const id = await ticket(); await say(id, SAYS); await db.delete(schema.jobs);
    const a = await ticket({ min: 60 });
    await db.insert(schema.ticketMessages).values({ id: "ack1", ticketId: a, authorUserId: AI, authorKind: "staff", body: "Our team is already looking into it", clientId: `ack_${a}`, createdAt: new Date(Date.now() - 50 * 60_000) });
    expect(await P.sweepPromises()).toBe(2); expect(await P.sweepPromises()).toBe(0);
  });
});

describe("a problem that is with the courier partner (owner 2026-12-29)", () => {
  const E = schema.partnerEscalations;
  async function parcel(issueType: string, a: { status?: string; sent?: boolean; held?: boolean } = {}) {
    const id = await ticket(), k = `s_${id}`;
    await db.update(schema.tickets).set({ shipmentId: k }).where(eq(schema.tickets.id, id));
    await db.insert(E).values({ id: `e_${id}`, ref: `VSE-${id}`, shipmentId: k, awb: k, provider: "velocity", issueType, subject: "x", status: a.status ?? "awaiting_reply", lastSentAt: a.sent === false ? null : new Date(), createdBy: AI } as never);
    if (a.held) await db.insert(schema.supportAgentMessages).values({ id: `h_${id}`, kind: "partner_email", escalationId: `e_${id}`, body: "x", status: "held", createdBy: AI } as never);
    return id;
  }
  it.each(["pickup_delayed", "delivery_delayed", "reattempt"])("%s: no mail to the owner, also not from the sweep", async (issue) => {
    const id = await parcel(issue); await say(id, SAYS);
    expect(await jobs()).toHaveLength(0); expect(await P.sweepPromises()).toBe(0);
    expect(await P.watchPromise(id, { force: true })).toBe(true); // it really needs the team
  });
  it("loss, damage, money and a courier that has answered still reach him", async () => {
    for (const x of [await parcel("lost"), await parcel("damaged"), await parcel("cod_remittance"), await parcel("delivery_delayed", { status: "replied" })]) await say(x, SAYS);
    expect(await jobs()).toHaveLength(4);
  });
  it("mails paused: the partner knows nothing, so he is told; with the daily mail he is not", async () => {
    await saveAgentSettings({ partnerMails: "hold" }, "s1");
    await say(await parcel("pickup_delayed", { status: "draft", sent: false, held: true }), SAYS); expect(await jobs()).toHaveLength(1);
    await saveAgentSettings({ partnerMails: "digest" }, "s1");
    await say(await parcel("pickup_delayed", { status: "draft", sent: false, held: true }), SAYS); expect(await jobs()).toHaveLength(1);
    await saveAgentSettings({ partnerMails: "hold" }, "s1");
  });
  it("an upset customer or a bad rating alone queues no mail; a wish to talk does", async () => {
    const { queueOwnerCall } = await import("./owner-call"), id = await ticket();
    for (const reason of ["upset", "rating", "person"] as const) await queueOwnerCall({ reason, ticketId: id });
    const q = await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "owner.call"));
    expect(q.map((j) => (j.payload as { reason: string }).reason)).toEqual(["person"]);
  });
});

describe("Ho gaya button", () => {
  it("only asks when opened, stops on the press, and refuses another ticket's signature", async () => {
    const id = await ticket(); await say(id, SAYS); const [j] = await jobs();
    const url = P.promiseDoneLink("https://x.in", id);
    expect((await GET(new Request(url))).status).toBe(200); expect((await jobs())[0].status).toBe("queued");
    expect((await POST(new Request(url.replace(id, "tkt_other"), { method: "POST" }))).status).toBe(404);
    expect((await POST(new Request(url, { method: "POST" }))).status).toBe(200);
    expect((await jobs())[0].status).toBe("done");
    expect(await P.promiseStep(j.p)).toBe("handled"); expect(await P.sweepPromises()).toBe(0); expect(sent).toHaveLength(0);
    await say(id, SAYS); // promised again later: starts again
    expect((await jobs()).filter((x) => x.status === "queued")).toHaveLength(1);
  });
});
