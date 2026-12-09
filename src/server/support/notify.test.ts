import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import type { TicketNotice } from "./notify";

// Ticket emails, rating and the 9 AM pending list on real Postgres semantics (PGlite + project migrations).
// Mail goes to the development outbox: nothing leaves the machine.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/storage", () => ({ putPrivate: async () => undefined, newKey: () => "k" }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
delete process.env.RESEND_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

const N = await import("./notify");
const { createTicket, addMessage, rateTicket } = await import("./tickets");
const A = await import("@/server/support-agent/agent");
const { devOutbox } = await import("@/server/email/transport");

const ORG = "org_n";
/** Mails to one address, oldest first (the outbox keeps the newest first). */
const mailsTo = (to: string) => devOutbox.filter((m) => m.to === to).reverse();
let ticketId = "";

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Asha", businessName: "Asha Traders", kycStatus: "approved" });
  await db.insert(schema.users).values([
    { id: "c1", orgId: ORG, kind: "customer", name: "Asha Verma", email: "asha@traders.in" },
    { id: "s1", kind: "staff", name: "Support One", email: "support1@vishwaship.in", staffRole: "support" },
    { id: "s2", kind: "staff", name: "Sales", email: "sales@vishwaship.in", staffRole: "sales" }, // cannot answer tickets
  ]);
});

describe("ticket emails", () => {
  it("new ticket: the team is mailed at once, the customer's 'received' mail waits 2 minutes", async () => {
    const t = await createTicket({ orgId: ORG, userId: "c1", category: "billing", comment: "When is my COD paid?", idemKey: "idem-n-0001" });
    ticketId = t.id;
    const jobs = (await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ticket.notify")));
    const received = jobs.find((j) => (j.payload as { kind: string }).kind === "received")!;
    expect(received.runAt.getTime()).toBeGreaterThan(Date.now() + 100_000);
    const team = jobs.find((j) => (j.payload as { kind: string }).kind === "team")!;
    expect(await N.sendTicketNotice(team.payload as never)).toEqual(["team:support1@vishwaship.in:sent"]); // not the sales user
    const [m] = mailsTo("support1@vishwaship.in");
    expect(m.subject).toMatch(/^New ticket VT\d+ from Asha Traders$/);
    expect(m.text).toContain("When is my COD paid?");
    expect(m.text).toContain("/admin/tickets/?open=");
  });
  it("the first answer inside 2 minutes goes in the 'received' mail, not as a mail of its own", async () => {
    // the AI is off: the formal acknowledgement is posted, then a team member answers within the 2 minutes
    expect(await A.handleTicket(ticketId)).toEqual({ status: "ack" });
    const r = await addMessage({ ticketId, userId: "s1", authorKind: "staff", body: "Dear Asha,\n\nYour COD is paid on Tuesday via Shipmozo.\n\nWarm regards,\nVishwaship Support Team", clientId: "cid-n-staff-01" });
    expect(await N.sendTicketNotice({ kind: "reply", ticketId, messageId: r.id! })).toEqual(["in received mail"]);
    const [ack] = (await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, ticketId))).filter((x) => x.clientId?.startsWith("ack_"));
    expect(await N.sendTicketNotice({ kind: "reply", ticketId, messageId: ack.id })).toEqual(["skip"]); // the acknowledgement is never mailed
    expect(await N.sendTicketNotice({ kind: "received", ticketId })).toEqual(["received:sent"]);
    const [m] = mailsTo("asha@traders.in");
    expect(m.subject).toMatch(/^We have received your request — Ticket VT\d+$/);
    expect(m.text).toMatch(/^Dear Asha,/);
    expect(m.text).toContain("Our response:");
    expect(m.text).toContain("Your COD is paid on Tuesday");
    expect(m.text).not.toMatch(/shipmozo/i); // booking partner never reaches the customer
    expect(m.html).toContain("View ticket");
    expect(await N.sendTicketNotice({ kind: "received", ticketId })).toEqual(["received:duplicate"]);
  });
  it("a later reply is mailed; closing sends one 'thank you, rate us' mail with the closing note", async () => {
    await db.update(schema.tickets).set({ createdAt: new Date(Date.now() - 3600_000) }).where(eq(schema.tickets.id, ticketId));
    const r = await addMessage({ ticketId, userId: "s1", authorKind: "staff", body: "Your payout of Rs 4,200 is scheduled for Friday.", clientId: "cid-n-staff-02" });
    expect(await N.sendTicketNotice({ kind: "reply", ticketId, messageId: r.id! })).toEqual(["reply:sent"]);
    expect(mailsTo("asha@traders.in").at(-1)!.text).toContain("Rs 4,200 is scheduled for Friday");
    const before = (await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ticket.notify"))).length;
    const c = await addMessage({ ticketId, userId: "s1", authorKind: "staff", body: "Glad we could help.", clientId: "cid-n-staff-03", status: "resolved" });
    const jobs = (await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ticket.notify"))).slice(before).map((j) => j.payload as TicketNotice);
    expect(jobs).toEqual([expect.objectContaining({ kind: "status", status: "resolved", messageId: c.id })]); // no separate reply mail
    expect(await N.sendTicketNotice(jobs[0])).toEqual(["status:sent"]);
    const m = mailsTo("asha@traders.in").at(-1)!;
    expect(m.subject).toMatch(/^Your ticket VT\d+ has been resolved — thank you$/);
    expect(m.text).toContain("Glad we could help.");
    expect(m.text).toContain("rate our support");
    expect(m.html).toContain("#rate");
    expect(m.html).toContain("Rate our support");
  });
  it("a new customer message mails the team", async () => {
    const r = await addMessage({ ticketId, userId: "c1", authorKind: "customer", body: "Thanks, one more question", clientId: "cid-n-cust-02" });
    expect(await N.sendTicketNotice({ kind: "team", ticketId, messageId: r.id!, first: false })).toEqual(["team:support1@vishwaship.in:sent"]);
    expect(mailsTo("support1@vishwaship.in").at(-1)!.subject).toMatch(/Asha Traders wrote again on ticket VT\d+/);
  });
  it("Support Agent → Settings team emails replace the staff list", async () => {
    await A.saveAgentSettings({ teamEmails: ["Owner@Gmail.com", "bad-address"] }, "s1");
    expect(await N.ticketTeamEmails()).toEqual(["owner@gmail.com"]);
    await A.saveAgentSettings({ teamEmails: [] }, "s1");
  });
});

describe("rating", () => {
  it("only a resolved / closed ticket can be rated; a low rating alerts the team", async () => {
    const t2 = await createTicket({ orgId: ORG, userId: "c1", category: "tech", comment: "Label issue", idemKey: "idem-n-0002" });
    expect(await rateTicket({ ticketId: t2.id, orgId: ORG, userId: "c1", rating: 5, feedback: "" })).toMatchObject({ ok: false, status: 409 });
    expect(await rateTicket({ ticketId, orgId: "org_other", userId: "c1", rating: 5, feedback: "" })).toMatchObject({ ok: false, status: 404 });
    // ticketId was re-opened by the customer's message above: resolve it again
    await addMessage({ ticketId, userId: "s1", authorKind: "staff", body: "", clientId: "cid-n-staff-04", status: "resolved" });
    expect(await rateTicket({ ticketId, orgId: ORG, userId: "c1", rating: 2, feedback: "Took too long" })).toEqual({ ok: true });
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId));
    expect(t).toMatchObject({ rating: 2, feedback: "Took too long" });
    const alerts = await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "ticket_rating"));
    expect(alerts[0].title).toMatch(/rated 2\/5: “Took too long”/);
  });
});

describe("pending tickets: nav badge, popup, 9 AM list", () => {
  it("counts open tickets and which still wait for a human reply", async () => {
    const s = await N.pendingSummary();
    expect(s.count).toBe(1); // the Label issue ticket; the COD ticket is resolved
    expect(s.waiting).toBe(1);
    expect(s.oldest?.number).toMatch(/^VT/);
  });
  it("9 AM: one bell alert and one mail to the team per day", async () => {
    const at = new Date("2026-12-05T03:45:00Z"); // 9:15 AM IST
    expect(await N.sendDailyDigest(at)).toEqual({ count: 1, sent: 1 });
    const m = mailsTo("support1@vishwaship.in").at(-1)!;
    expect(m.subject).toBe("1 support ticket(s) pending — 05 Dec 2026");
    expect(m.text).toContain("Asha Traders · Tech Related Issue");
    expect(m.text).toContain("waiting for our reply");
    expect(await N.sendDailyDigest(at)).toEqual({ count: 1, sent: 0 }); // the same day is never mailed twice
    const bell = await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "tickets_pending"));
    expect(bell[0].title).toBe("1 ticket(s) pending today — reply to each of them");
  });
  it("can be switched off", async () => {
    await A.saveAgentSettings({ dailyDigest: false }, "s1");
    expect(await N.sendDailyDigest()).toMatchObject({ off: true });
  });
});
