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
const { callPromise, nextReminder, owesCustomer, teamPromise } = await import("@/lib/owner-call");
const { WANTS_PERSON } = await import("@/lib/support-boxes");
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

describe("the Urgent call box", () => {
  const CALL = "Our team will call you shortly.";
  beforeEach(async () => { P.forgetCalls(); await db.delete(schema.crmNotifications); });
  const calls = async () => { P.forgetCalls(); return (await P.openCalls()).map((c) => c.ticketId); };
  it.each([CALL, "Our team will be in touch with you as promised.", "The delay is Shadowfax's, and we will call you as soon as it is delivered.", "The call our team promised you is still pending, and I've flagged it to them again.", "Hamari team aapko jald call karegi.", "Hum aapse phone par baat karenge.", "हमारी टीम आपसे बात करेगी", "हम आपको कॉल करेंगे"])("a call is owed: %s", (x) => expect(callPromise(x)).toBe(true));
  it.each(["The courier will call you before delivery.", "Please call us on 079-6586-5868.", "Our team is in touch with Delhivery.", "Delivery boy aapko call karega.", "कूरियर आपको कॉल करेगा", "Your parcel was delivered today."])("no call is owed: %s", (x) => expect(callPromise(x)).toBe(false));

  // the first real list (31 Dec): work with the courier is no word to the customer
  it.each(["Our team is asking Blue Dart to start the Return to Origin (RTO) for this parcel and will update this ticket once they confirm.\n\nVishwaship Support Team", "Since you confirm the parcel was handed over, our team is taking this up with DTDC. Please also share the invoice and the signed manifest copy that our team asked for in the support chat.", "Hamari team yeh case Xpressbees ke saath escalate kar rahi hai."])("not owed to the customer: %s", (x) => expect(owesCustomer(x)).toBe(false));
  it.each([SAYS, CALL, "I've told our team, and they'll reply to you here.", "Humari team ko bata diya hai, woh yahin aapko reply karenge. Blue Dart ke saath follow-up jaari hai.", "Account pe 'RTO nahi' wala lock lag sakta hai ya nahi, ye team se check karwa rahe hain.", "Regarding your earlier request for portal training, our team will get back to you on this ticket.", "Our team is checking whether a larger logo can be enabled for your account."])("owed to the customer: %s", (x) => expect(owesCustomer(x)).toBe(true));

  it("holds the ticket until a person answers, it is solved, or Call done; the longest wait first", async () => {
    const a = await ticket(), b = await ticket(), c = await ticket();
    await say(a, CALL); await say(b, SAYS); await say(c, "Your parcel is at the Jaipur hub.");
    expect(await calls()).toEqual([a, b]);
    await say(b, "Maine check kar liya, refund ho gaya.", "u_staff"); expect(await calls()).toEqual([a]);
    expect(await P.stopPromise(a, { userId: "u_staff" })).toBeTruthy(); expect(await calls()).toEqual([]);
    await say(a, CALL); expect(await calls()).toEqual([a]); // promised again
    await db.update(schema.tickets).set({ status: "resolved" }).where(eq(schema.tickets.id, a)); expect(await calls()).toEqual([]);
  });
  it("a customer who asked for a person is in it, another reason for the team is not", async () => {
    const a = await ticket(), b = await ticket(), at = new Date().toISOString();
    await db.update(schema.tickets).set({ care: { at, on: "team", why: WANTS_PERSON, next: "x", nudges: 0 } }).where(eq(schema.tickets.id, a));
    await db.update(schema.tickets).set({ care: { at, on: "team", why: "The courier mail is not sent yet", next: "x", nudges: 0 } }).where(eq(schema.tickets.id, b));
    expect(await calls()).toEqual([a]);
    await P.stopPromise(a, { userId: "u_staff" }); expect(await calls()).toEqual([]);
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, a)))[0].care).toBeNull();
  });
  it("rings the chosen team once per reminder, everybody who answers tickets when nobody is chosen, and nobody at night", async () => {
    await db.insert(schema.users).values([{ id: "st_own", kind: "staff", name: "Own", staffRole: "owner" }, { id: "st_sales", kind: "staff", name: "Ravi", staffRole: "sales" }]).onConflictDoNothing();
    const id = await ticket(); await say(id, CALL);
    const [j] = await jobs(), noon = new Date("2027-01-05T12:00:00+05:30"), rung = async () => (await db.select().from(schema.crmNotifications)).map((r) => r.userId);
    await P.promiseStep(j.p, new Date("2027-01-05T02:00:00+05:30")); expect(await rung()).toEqual([]);
    await P.promiseStep(j.p, noon); await P.promiseStep(j.p, noon); expect(await rung()).toEqual(["st_own"]);
    const { saveBoxPeople } = await import("@/server/support/boxes");
    await saveBoxPeople("call", ["st_sales"], "st_own");
    await P.promiseStep({ ...j.p, step: 1 }, noon); expect(await rung()).toEqual(["st_own", "st_sales"]);
    const [n] = await db.select().from(schema.crmNotifications); expect(n).toMatchObject({ category: "escalation", href: `/admin/support-chat/?b=call&c=${id}` }); expect(n.title).toContain("Shree Traders");
  });
});
