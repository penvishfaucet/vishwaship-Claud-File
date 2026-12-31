import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import type { InMail, OutMail } from "./mailbox";

// AI support agent on real Postgres semantics (PGlite + project migrations). Claude and the mail servers are faked:
// nothing leaves the machine.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
const files = new Map<string, Buffer>();
vi.mock("@/server/storage", () => ({ putPrivate: async (k: string, b: Buffer) => { files.set(k, b); }, getPrivate: async (k: string) => { const b = files.get(k); if (!b) throw new Error("missing"); return b; }, newKey: (p: string, ext: string) => `${p}/${files.size + 1}.${ext}` }));
vi.mock("@/server/tracking/service", () => ({ refreshFromCarrier: async () => ({ ok: true }) }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));

const A = await import("./agent");
const AI = await import("./ai");
const MB = await import("./mailbox");
const { createTicket, addMessage } = await import("@/server/support/tickets");

// ---- fake Claude: answers by which prompt it gets, records every request
type Req = { model: string; system: string; messages: Array<{ content: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  output_config: { effort: string; format: { type: string } }; fallbacks?: unknown };
const requests: Req[] = [];
let ticketAnswer: Record<string, unknown> = {};
let replyAnswer: Record<string, unknown> = {};
let formalAnswer: Record<string, unknown> = {};
let weightAnswer: Record<string, unknown> = { decision: "none", quote: "" };
let refuse = false;
let duringAi: null | (() => Promise<void>) = null;
const fakeAi = {
  beta: { messages: { create: async (p: Req) => {
    requests.push(p);
    if (duringAi) { const f = duringAi; duringAi = null; await f(); }
    if (refuse) return { stop_reason: "refusal", content: [] };
    const text = p.system.includes("SPOKE") ? formalAnswer
      : p.system.includes("raised a support ticket") ? ticketAnswer
      : p.system.includes("courier partner replied") ? replyAnswer
      : p.system.includes("weight dispute: we asked") ? weightAnswer
      : { subject: "Delivery delayed — AWB AWB1001", body: "Dear Team,\n\nAWB AWB1001 is past its delivery date. Please deliver within 24 hours." };
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(text) }] };
  } } },
} as never;
AI.__setAgentClient(fakeAi);

// ---- fake mail servers
const sent: OutMail[] = [];
let inbox: InMail[] = [];
let failSend = false;
MB.__setMailFactory({
  transport: () => ({ verify: async () => undefined, send: async (m) => { if (failSend) throw new Error("550 mailbox unavailable"); sent.push(m); } }),
  inbox: () => ({ open: async () => ({ uidValidity: "7", uidNext: 101 + inbox.length }), fetchSince: async (uid) => inbox.filter((m) => m.uid > uid), close: async () => undefined }),
});

const ORG = "org_s", OWNER = "usr_owner";
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Shree", businessName: "Shree Traders", kycStatus: "approved" });
  await db.insert(schema.users).values({ id: "u1", orgId: ORG, kind: "customer", name: "Ramesh Kumar", email: "ramesh@shree.in" });
  for (const [n, carrier, status] of [["1001", "delhivery", "in_transit"], ["1002", "bluedart", "in_transit"], ["1003", "delhivery", "in_transit"]] as const) {
    await db.insert(schema.orders).values({ id: `ord${n}`, orgId: ORG, orderNumber: `VS-${n}`, mode: "B2C", paymentType: "cod", codAmountPaise: 129900, declaredValuePaise: 129900,
      consignee: { name: "Ravi", mobile: "9876543210", line1: "12 MG Road", city: "Jaipur", state: "RJ", pincode: "302001" }, pickupSnapshot: { city: "Haridwar", pincode: "249403" }, status: "booked" });
    await db.insert(schema.shipments).values({ id: `shp${n}`, orgId: ORG, orderId: `ord${n}`, providerAccountId: "pa_sm", provider: "shipmozo", carrierCode: carrier, carrierName: carrier === "delhivery" ? "Delhivery" : "Blue Dart",
      serviceName: "Surface", awb: `AWB${n}`, bookingStatus: "confirmed", status, quoteId: "q", sellPaise: 9000, costPaise: 7000, chargeableWeightGrams: 500,
      etaDate: new Date(Date.now() - 2 * 86_400_000), lastEventAt: new Date(Date.now() - 4 * 86_400_000), lastLocation: "Jaipur Hub" });
    await db.insert(schema.shipmentEvents).values({ id: `ev${n}`, shipmentId: `shp${n}`, dedupeKey: `ev${n}`, status: "in_transit", rawStatus: "Reached destination hub", location: "Jaipur Hub", occurredAt: new Date(Date.now() - 4 * 86_400_000), source: "poll" });
  }
  const r = await MB.saveMailbox(null, { label: "Owner Gmail", email: "Owner@Gmail.com", displayName: "Vishwaship Escalations", kind: "gmail", password: "abcd efgh ijkl mnop" }, OWNER);
  expect(r.ok).toBe(true);
  expect((await A.getAgentSettings()).partnerMails).toBe("hold"); // paused until the owner chooses (mail-pause.test.ts); here: one mail per issue
  await A.saveAgentSettings({ partnerMails: "each" }, OWNER);
});
beforeEach(() => { sent.length = 0; failSend = false; });

describe("settings, mailbox and recipients", () => {
  it("agent starts OFF in approve mode; mailbox password is encrypted and never returned", async () => {
    expect(await A.getAgentSettings()).toMatchObject({ enabled: false, mode: "approve", followUpHours: 24, maxFollowUps: 3 });
    const [m] = await MB.listMailboxes();
    expect(m).toMatchObject({ email: "owner@gmail.com", isDefault: true, kind: "gmail" });
    expect(m.secretsEnc).toBeTruthy();
    expect(m.secretsEnc).not.toContain("abcd");
    const pub = MB.publicMailbox(m) as Record<string, unknown>;
    expect(pub.secretsEnc).toBeUndefined();
    expect(pub).toMatchObject({ hasPassword: true, servers: { smtpHost: "smtp.gmail.com", smtpPort: 465, imapHost: "imap.gmail.com" } });
    expect(await MB.testMailbox(m.id, OWNER)).toMatchObject({ ok: true });
  });
  it("custom SMTP refuses internal hosts and odd ports", async () => {
    expect(MB.okHost("smtp.hostinger.com")).toBe(true);
    for (const h of ["localhost", "127.0.0.1", "mail.internal", "10.0.0.5"]) expect(MB.okHost(h)).toBe(false);
    expect(await MB.saveMailbox(null, { label: "x", email: "a@b.in", displayName: "x", kind: "smtp", smtpHost: "localhost", password: "p" }, OWNER)).toMatchObject({ ok: false });
    expect(await MB.saveMailbox(null, { label: "x", email: "a@b.in", displayName: "x", kind: "smtp", smtpHost: "smtp.b.in", smtpPort: 8080, password: "p" }, OWNER)).toMatchObject({ ok: false });
  });
  it("courier row wins over the partner's all-couriers row; CCs of both are kept", async () => {
    expect(await A.saveContact({ provider: "shipmozo", to: "escalation@shipmozo.com", cc: "kam@shipmozo.com, bad-address" }, OWNER)).toEqual({ ok: true });
    expect(await A.saveContact({ provider: "shipmozo", carrierCode: "Delhivery", to: "dl-esc@shipmozo.com", cc: "ops@shipmozo.com" }, OWNER)).toEqual({ ok: true });
    expect(await A.saveContact({ provider: "shipmozo", to: "nobody" , cc: "" }, OWNER)).toMatchObject({ ok: false });
    expect(await A.recipientsFor("shipmozo", "delhivery")).toEqual({ to: ["dl-esc@shipmozo.com"], cc: ["ops@shipmozo.com", "kam@shipmozo.com"] });
    expect(await A.recipientsFor("shipmozo", "bluedart")).toEqual({ to: ["escalation@shipmozo.com"], cc: ["kam@shipmozo.com"] });
    expect(await A.recipientsFor("velocity", "delhivery")).toEqual({ to: [], cc: [] });
  });
});

describe("Admin AWB complaint: AI drafts, owner sends from own mailbox", () => {
  it("drafts the English mail with a [VSE-…] reference, the recipients and the signature", async () => {
    const r = await A.createComplaint({ awb: "awb1001", issueType: "delivery_delayed", note: "customer bahut gussa hai", by: OWNER });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const req = requests.at(-1)!;
    expect(req).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", output_config: { effort: "medium", format: { type: "json_schema" } } });
    expect(req.messages[0].content).toContain("AWB: AWB1001");
    expect(req.messages[0].content).toContain("<owner_note>\ncustomer bahut gussa hai\n</owner_note>");
    expect(req.messages[0].content).not.toContain("9876543210"); // receiver's mobile never goes to Claude or the partner
    const [m] = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, r.messageId));
    expect(m).toMatchObject({ kind: "partner_email", status: "draft", aiGenerated: true, toEmails: ["dl-esc@shipmozo.com"], ccEmails: ["ops@shipmozo.com", "kam@shipmozo.com"], fromEmail: "owner@gmail.com" });
    expect(m.subject).toBe(`Delivery delayed — AWB AWB1001 [${r.ref}]`);
    expect(m.body).toMatch(/^Dear Team,[\s\S]*Regards,\nEscalations Team\nVishwaship$/);
    expect(sent).toHaveLength(0); // nothing is sent before the owner approves
  });
  it("Approve & send: one mail from the owner's address with the owner's edits; a second click does not send again", async () => {
    const [d] = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.kind, "partner_email"), eq(schema.supportAgentMessages.status, "draft")));
    const r = await A.sendDraft(d.id, { cc: "ops@shipmozo.com", subject: "URGENT: Delivery delayed AWB1001", body: d.body.replace("24 hours", "12 hours") }, OWNER);
    expect(r).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, d.escalationId!));
    expect(sent[0]).toMatchObject({ from: '"Vishwaship Escalations" <owner@gmail.com>', to: ["dl-esc@shipmozo.com"], cc: ["ops@shipmozo.com"], subject: `URGENT: Delivery delayed AWB1001 [${esc.ref}]` });
    expect(sent[0].text).toContain("12 hours");
    expect(sent[0].messageId).toMatch(new RegExp(`^<${esc.ref.toLowerCase()}\\.[0-9a-f]{12}@gmail\\.com>$`));
    expect(esc).toMatchObject({ status: "awaiting_reply", followUps: 0 });
    expect(esc.nextFollowUpAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect(await A.sendDraft(d.id, {}, OWNER)).toEqual({ ok: false, message: "Already sent" });
    // raised by our team with no customer ticket: one is opened on the customer's account so the courier's news reaches them
    expect(esc.ticketId).toBeTruthy();
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, esc.ticketId!)))[0]).toMatchObject({ orgId: ORG, awb: "AWB1001", status: "open" });
    expect(sent).toHaveLength(1);
  });
  it("a failed send is kept as failed with the reason and can be sent again", async () => {
    const r = await A.createComplaint({ awb: "AWB1002", issueType: "pickup_delayed", by: OWNER, useAi: false });
    if (!r.ok) throw new Error(r.message);
    const [m] = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, r.messageId));
    expect(m.aiGenerated).toBe(false);
    expect(m.body).toContain("Please arrange the pickup today");
    failSend = true;
    expect(await A.sendDraft(r.messageId, {}, OWNER)).toMatchObject({ ok: false, message: expect.stringContaining("550") });
    expect((await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, r.messageId)))[0]).toMatchObject({ status: "failed" });
    failSend = false;
    // the owner's copies are in CC of the mail (never the sending address itself), but not saved as the partner's people
    await A.saveAgentSettings({ copyEmails: ["Contact@Vishwaship.in", "me@example.com", "owner@gmail.com", "bad"] }, OWNER);
    expect(await A.sendDraft(r.messageId, {}, OWNER)).toEqual({ ok: true });
    expect(sent.at(-1)!.cc).toEqual(["kam@shipmozo.com", "contact@vishwaship.in", "me@example.com"]);
    expect((await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, r.messageId)))[0].ccEmails).toEqual(["kam@shipmozo.com"]);
    await A.saveAgentSettings({ copyEmails: [] }, OWNER);
  });
  it("unknown AWB and missing recipients are explained", async () => {
    expect(await A.createComplaint({ awb: "NOPE9999", issueType: "lost", by: OWNER })).toMatchObject({ ok: false, message: expect.stringContaining("not found") });
    await db.delete(schema.escalationContacts);
    const r = await A.createComplaint({ awb: "AWB1003", issueType: "lost", by: OWNER, useAi: false });
    if (!r.ok) throw new Error(r.message);
    expect((await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, r.messageId)))[0].aiNote).toContain("No escalation email set for Shipmozo");
    const lostMail = (await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, r.messageId)))[0].body;
    expect(lostMail).toContain("deliver it to the consignee");
    expect(lostMail).not.toMatch(/lost-shipment claim|as lost/);
    expect(await A.sendDraft(r.messageId, {}, OWNER)).toMatchObject({ ok: false, message: expect.stringContaining("escalation email") });
    expect(await A.discardDraft(r.messageId, OWNER)).toBe(true);
    const [m] = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, r.messageId));
    expect((await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, m.escalationId!)))[0].status).toBe("closed");
    await A.saveContact({ provider: "shipmozo", to: "escalation@shipmozo.com", cc: "kam@shipmozo.com" }, OWNER);
  });
});

describe("customer ticket → AI reply in the customer's language + courier complaint", () => {
  const hindi = { language: "Hindi", understood: "Customer asks why parcel is late; escalated.", issueType: "delivery_delayed", escalate: true,
    customerReply: "नमस्ते, आपका पार्सल (Delhivery) जयपुर हब पर है। हमने Shipmozo कूरियर टीम को शिकायत भेज दी है।",
    partnerSubject: "Delivery delayed — AWB AWB1003", partnerBody: "Dear Team,\n\nAWB AWB1003 has had no movement for 4 days. Please deliver within 24 hours." };

  it("agent off: the customer still gets a formal 'we received your ticket' reply at once, in Hindi, only once", async () => {
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "shipment", ref: "AWB1003", comment: "मेरा पार्सल अभी तक नहीं आया", idemKey: "idem-hindi-0001" });
    const jobs = await db.select().from(schema.jobs);
    expect(jobs.filter((j) => j.queue === "support.ticket").map((j) => j.payload)).toContainEqual({ ticketId: t.id }); // answered within seconds
    expect(jobs.filter((j) => j.queue === "ticket.notify" && (j.payload as { ticketId: string }).ticketId === t.id).map((j) => (j.payload as { kind: string }).kind).sort()).toEqual(["received", "team"]);
    expect(await A.handleTicket(t.id)).toEqual({ status: "ack" });
    const tm = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id));
    expect(tm.at(-1)).toMatchObject({ authorKind: "staff", authorUserId: "system:support-agent", clientId: `ack_${t.id}` });
    expect(tm.at(-1)!.body).toMatch(/^नमस्ते Ramesh जी,/);
    const [row] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, t.id));
    expect(tm.at(-1)!.body).toContain(row.number);
    expect(tm.at(-1)!.body).toContain("Vishwaship Support Team");
    expect(await A.handleTicket(t.id)).toEqual({ status: "off" }); // never twice
    expect(requests.filter((r) => r.system.includes("raised a support ticket"))).toHaveLength(0); // no AI while the agent is off
  });
  it("English customer → English acknowledgement", () => {
    expect(A.ackText("Asha", "VT10099", "Where is my parcel?")).toMatch(/^Dear Asha,\n\nThank you for contacting Vishwaship Support\. We have received your ticket VT10099/);
  });
  it("approve mode: reply draft in Hindi (booking partner name removed) and an English complaint draft; runs once per message", async () => {
    expect(await A.getAgentSettings()).toMatchObject({ customerAutoReply: true, instantAck: true, dailyDigest: true });
    await A.saveAgentSettings({ enabled: true, customerAutoReply: false }, OWNER);
    ticketAnswer = hindi;
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.idemKey, "idem-hindi-0001"));
    expect(await A.handleTicket(t.id)).toEqual({ status: "drafted" });
    const req = requests.at(-1)!;
    expect(req.system).toContain("SAME LANGUAGE AND SCRIPT");
    expect(req.messages[0].content).toContain("<customer_messages>\nCustomer: मेरा पार्सल अभी तक नहीं आया\n</customer_messages>");
    expect(req.messages[0].content).toContain("Booking partner (never tell the customer): Shipmozo");
    expect(req.messages[0].content).toContain("Customer's name: Ramesh");
    expect(req.messages[0].content).toContain("KYC status: approved");
    expect(req.messages[0].content).toContain("Wednesday and Saturday"); // the Vishwaship knowledge
    expect(req.system).toContain("Vishwaship Support Team");
    expect(req.system).toContain("DELIVERY FIRST"); // owner: ask for delivery, never "confirm as lost"
    const msgs = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.ticketId, t.id));
    const reply = msgs.find((m) => m.kind === "customer_reply")!, mail = msgs.find((m) => m.kind === "partner_email")!;
    expect(reply).toMatchObject({ status: "draft", language: "Hindi", aiGenerated: true });
    expect(reply.body).toContain("Delhivery");
    expect(reply.body).not.toMatch(/shipmozo/i);
    expect(mail).toMatchObject({ status: "draft", toEmails: ["escalation@shipmozo.com"] });
    expect(mail.body).toContain("no movement for 4 days");
    expect(await A.handleTicket(t.id)).toEqual({ status: "duplicate" });
    expect(sent).toHaveLength(0);
    const [alert] = await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "support_agent"));
    expect(alert.title).toContain(`ticket ${t.number}`);
  });
  it("owner approves the reply: it appears on the ticket as a Vishwaship Support message", async () => {
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.idemKey, "idem-hindi-0001"));
    const [reply] = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.ticketId, t.id), eq(schema.supportAgentMessages.kind, "customer_reply")));
    expect(await A.sendDraft(reply.id, {}, OWNER)).toEqual({ ok: true });
    const tm = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id));
    expect(tm.at(-1)).toMatchObject({ authorKind: "staff", authorUserId: OWNER });
    expect(tm.at(-1)!.body).not.toMatch(/shipmozo/i);
    expect(await A.handleTicket(t.id)).toEqual({ status: "answered" }); // last message is ours: nothing to do
  });
  it("auto mode: a ticket on a shipment with an open complaint goes out on the same thread, with the customer's photo, and no second complaint", async () => {
    await A.saveAgentSettings({ mode: "auto" }, OWNER);
    ticketAnswer = { ...hindi, language: "English", customerReply: "Your parcel is at Jaipur Hub; we have raised it with Delhivery.", partnerSubject: "Stuck — AWB AWB1001", partnerBody: "Dear Team,\n\nPlease move AWB1001.", courierPictures: [1] };
    const photo = new File([new Uint8Array(await (await import("sharp")).default({ create: { width: 30, height: 30, channels: 3, background: "#a52" } }).jpeg().toBuffer())], "box.jpg");
    // the ticket our team's complaint opened was closed meanwhile; the customer raises a new one on the same AWB
    await db.update(schema.tickets).set({ status: "closed" }).where(eq(schema.tickets.awb, "AWB1001"));
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "shipment", ref: "AWB1001", comment: "Where is my parcel?", file: photo, idemKey: "idem-auto-0001" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    const escs = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB1001"));
    expect(escs).toHaveLength(1);
    const [esc] = escs;
    expect(requests.at(-1)!.messages[0].content[1].text).toContain("Open complaint with the booking partner");
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toMatch(new RegExp(`^Re: .*\\[${esc.ref}\\]$`));
    expect(sent[0].inReplyTo).toBeTruthy();
    expect(sent[0].attachments!.map((x) => x.filename)).toEqual(["box.jpg"]);
    expect(esc.followUps).toBe(0); // news is not a reminder
    expect(esc.ticketId).toBe(t.id); // linked so partner news reaches this ticket
    expect((await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id))).at(-1)).toMatchObject({ authorKind: "staff", authorUserId: "system:support-agent" });
  });
  it("auto mode without a partner address: nothing is sent, both wait for the owner", async () => {
    ticketAnswer = { ...hindi, partnerSubject: "Stuck — AWB AWB1002", partnerBody: "Dear Team,\n\nPlease move AWB1002." };
    await db.update(schema.partnerEscalations).set({ status: "resolved" }).where(eq(schema.partnerEscalations.awb, "AWB1002"));
    await db.delete(schema.escalationContacts);
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "shipment", ref: "AWB1002", comment: "Bluedart parcel stuck", idemKey: "idem-auto-0002" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" }); // the customer is answered ("our team is taking it up")
    expect(sent).toHaveLength(0);
    const msgs = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.ticketId, t.id));
    expect(msgs.map((m) => [m.kind, m.status]).sort()).toEqual([["customer_reply", "sent"], ["partner_email", "draft"]]);
    const alerts = await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "support_agent"));
    expect(alerts.map((a) => a.title)).toContainEqual(expect.stringContaining("courier complaint could not be sent automatically"));
    await A.saveContact({ provider: "shipmozo", to: "escalation@shipmozo.com", cc: "" }, OWNER);
    await A.saveAgentSettings({ mode: "approve" }, OWNER);
  });
  it("a later customer message replaces the unsent draft", async () => {
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.idemKey, "idem-auto-0002"));
    await addMessage({ ticketId: t.id, userId: "u1", authorKind: "customer", body: "Any update?", clientId: "cid-update-0001" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "drafted" });
    await addMessage({ ticketId: t.id, userId: "u1", authorKind: "customer", body: "Hello??", clientId: "cid-update-0002" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "drafted" });
    const replies = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.ticketId, t.id), eq(schema.supportAgentMessages.kind, "customer_reply")));
    expect(replies.map((r) => r.status).sort()).toEqual(["discarded", "draft", "sent"]);
  });
  it("customerAutoReply (default ON): the AI answer is on the ticket at once even in approve mode", async () => {
    await A.saveAgentSettings({ customerAutoReply: true }, OWNER);
    ticketAnswer = { language: "English", understood: "Asks when COD is paid.", issueType: "cod_remittance", escalate: false,
      customerReply: "Dear Ramesh,\n\nCOD is paid every Wednesday and Saturday after the courier remits it.\n\nWarm regards,\nVishwaship Support Team", partnerSubject: "", partnerBody: "" };
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "billing", comment: "When will I get my COD?", idemKey: "idem-cod-0001" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    const tm = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id));
    expect(tm.map((m) => [m.authorKind, m.authorUserId])).toEqual([["customer", "u1"], ["staff", "system:support-agent"]]); // no acknowledgement needed
    expect(tm.at(-1)!.body).toContain("Wednesday and Saturday");
    const notes = (await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ticket.notify"))).map((j) => j.payload as { kind: string; messageId?: string });
    expect(notes).toContainEqual(expect.objectContaining({ kind: "reply", messageId: tm.at(-1)!.id }));
  });
  it("typing… shows while an answer that goes out by itself is written; never for a draft, and it is off afterwards", async () => {
    const { typingState } = await import("@/server/support/typing");
    const now = async (id: string) => (await typingState(ORG, id))?.typing;
    const make = (n: number) => createTicket({ orgId: ORG, userId: "u1", category: "billing", comment: "Invoice kahan milega?", idemKey: `typing-tick-${n}` });
    const before = await A.getAgentSettings();
    await A.saveAgentSettings({ enabled: true, mode: "approve", customerAutoReply: true }, OWNER);
    const a = await make(1);
    let during: boolean | undefined;
    duringAi = async () => { during = await now(a.id); };
    expect(await now(a.id)).toBe(false);
    expect(await A.handleTicket(a.id)).toEqual({ status: "sent" });
    expect(during).toBe(true);
    expect(await now(a.id)).toBe(false);
    // Claude fails: off again
    const b = await make(2);
    refuse = true;
    await A.handleTicket(b.id).catch(() => undefined);
    refuse = false;
    expect(await now(b.id)).toBe(false);
    // the answer waits for approval: the customer sees nothing
    await A.saveAgentSettings({ customerAutoReply: false }, OWNER);
    const c = await make(3);
    duringAi = async () => { during = await now(c.id); };
    expect(await A.handleTicket(c.id)).toEqual({ status: "drafted" });
    expect(during).toBe(false);
    await A.saveAgentSettings(before, OWNER);
  });
  it("several messages in a row: one answer, and runs at the same time never throw it away", async () => {
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "billing", comment: "COD query", idemKey: "idem-burst-0001" });
    const say = (n: number) => addMessage({ ticketId: t.id, userId: "u1", authorKind: "customer", body: `line ${n}`, clientId: `cid-burst-000${n}` });
    await say(1); await say(2);
    expect(await A.handleTicket(t.id, { settle: true })).toEqual({ status: "waiting" }); // the newest message's own job comes later
    const runs = await Promise.all([1, 2, 3].map(() => A.handleTicket(t.id)));
    expect(runs.map((x) => x.status).sort()).toEqual(["duplicate", "duplicate", "sent"]);
    const replies = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.ticketId, t.id), eq(schema.supportAgentMessages.kind, "customer_reply")));
    expect(replies.map((x) => x.status)).toEqual(["sent"]);
    // written while Claude is thinking: left to the newer message's job, which answers it
    await say(3);
    duringAi = async () => { await say(4); };
    expect(await A.handleTicket(t.id)).toEqual({ status: "superseded" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    const jobs = (await db.select().from(schema.jobs)).filter((j) => (j.payload as { ticketId?: string }).ticketId === t.id && j.queue === "support.ticket");
    expect(jobs.filter((j) => (j.payload as { settle?: boolean }).settle)).toHaveLength(4);
  });
  it("Claude fails: the customer gets the acknowledgement now and the AI answer is retried later", async () => {
    refuse = true;
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "tech", comment: "Label not printing", idemKey: "idem-fail-0001" });
    await expect(A.handleTicket(t.id)).rejects.toThrow(AI.AgentAiError);
    refuse = false;
    let tm = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id));
    expect(tm.at(-1)!.clientId).toBe(`ack_${t.id}`);
    ticketAnswer = { ...ticketAnswer, customerReply: "Dear Ramesh,\n\nPlease use Chrome and allow pop-ups.\n\nWarm regards,\nVishwaship Support Team" };
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" }); // the retry still answers (the acknowledgement is not an answer)
    tm = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id));
    expect(tm).toHaveLength(3);
    expect(requests.at(-1)!.messages[0].content).not.toContain("we have received your ticket");
  });
  it("staff note (typed or spoken) → formal reply in the customer's language, facts kept", async () => {
    formalAnswer = { reply: "नमस्ते रमेश जी,\n\nआपका पार्सल कल डिलीवर हो जाएगा।\n\nसादर,\nVishwaship Support Team", language: "Hindi" };
    const r = await AI.formalizeReply({ note: "bhai kal deliver ho jayega bata do", customerName: "Ramesh", category: "Shipment Related Issue", messages: [{ who: "customer", text: "मेरा पार्सल कब आएगा?" }] });
    expect(r).toEqual(formalAnswer);
    const req = requests.at(-1)!;
    expect(req.system).toContain("add nothing new");
    expect(req.messages[0].content).toContain("<staff_note>\nbhai kal deliver ho jayega bata do\n</staff_note>");
  });
});

describe("partner replies and follow-ups", () => {
  it("reads only new mail; a reply with our reference updates the complaint and drafts a customer update", async () => {
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB1001"));
    expect(await A.pollInboxes()).toEqual({ read: 0 }); // first read: only remembers where the inbox is
    replyAnswer = { outcome: "action_taken", summary: "Re-attempt scheduled for tomorrow.", partnerTicketId: "SM-55821", customerUpdate: "Delhivery (Shipmozo) will deliver tomorrow." };
    inbox = [
      { uid: 101, messageId: "<x1@shipmozo.com>", inReplyTo: null, references: [], from: "promo@shop.com", subject: "Big sale", text: "Buy now", date: null },
      { uid: 102, messageId: "<x2@shipmozo.com>", inReplyTo: null, references: [], from: "escalation@shipmozo.com", subject: `Re: URGENT: Delivery delayed AWB1001 [${esc.ref}]`,
        text: "Hi, re-attempt is scheduled for tomorrow. Ticket SM-55821.\n\nOn Thu, 4 Dec 2026 at 10:00, Vishwaship wrote:\n> Dear Team,\n> old text", date: null },
    ];
    expect(await A.pollInboxes()).toEqual({ read: 1 });
    const [after] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, esc.id));
    expect(after).toMatchObject({ status: "awaiting_reply", followUps: 0, replySummary: "Re-attempt scheduled for tomorrow. (partner ticket SM-55821)" });
    const [inMsg] = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.direction, "in")));
    expect(inMsg.body).toBe("Hi, re-attempt is scheduled for tomorrow. Ticket SM-55821."); // quoted part cut
    expect(requests.at(-1)!.messages[0].content).toContain("<partner_reply>");
    const [upd] = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.dedupeKey, `update:${inMsg.id}`));
    expect(upd).toMatchObject({ kind: "customer_reply", ticketId: esc.ticketId, status: "sent" }); // customerAutoReply: the customer hears it at once
    expect(upd.body).not.toMatch(/shipmozo/i);
    expect(await A.pollInboxes()).toEqual({ read: 0 }); // the same mail is never read twice
  });
  it("a reply matched only by In-Reply-To also counts; 'resolved' closes the chase", async () => {
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB1001"));
    const [ours] = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.kind, "partner_email")));
    replyAnswer = { outcome: "resolved", summary: "Delivered today.", partnerTicketId: "", customerUpdate: "" };
    expect(await A.handlePartnerMail("mbx", { uid: 103, messageId: "<x3@x>", inReplyTo: ours.messageId, references: [], from: "ops@shipmozo.com", subject: "delivered", text: "Delivered." })).toBe(true);
    expect((await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, esc.id)))[0]).toMatchObject({ status: "resolved", nextFollowUpAt: null });
    expect(await A.handlePartnerMail("mbx", { uid: 104, messageId: "<x4@x>", inReplyTo: "<unknown@x>", references: [], from: "a@b.c", subject: "hello", text: "?" })).toBe(false);
  });
  it("no reply in time: a threaded follow-up draft; after the last one the owner is asked to call", async () => {
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB1002"));
    await db.update(schema.partnerEscalations).set({ status: "awaiting_reply", nextFollowUpAt: new Date(Date.now() - 60_000), followUps: 0 }).where(eq(schema.partnerEscalations.id, esc.id));
    expect(await A.sweepFollowUps()).toEqual({ drafted: 1 });
    expect(await A.sweepFollowUps()).toEqual({ drafted: 0 }); // one draft at a time
    const [f] = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.kind, "partner_followup")));
    expect(f.subject).toMatch(/^Re: .*\[VSE-/);
    expect(f.body).toContain("Reminder 1: we have not received a reply");
    expect(await A.sendDraft(f.id, {}, OWNER)).toEqual({ ok: true });
    const mail = sent.at(-1)!;
    expect(mail.inReplyTo).toBeTruthy(); // threaded under the first mail
    expect(mail.references!.length).toBeGreaterThan(0);
    expect((await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, esc.id)))[0].followUps).toBe(1);
    await db.update(schema.partnerEscalations).set({ followUps: 3, issueType: "delivery_delayed", nextFollowUpAt: new Date(Date.now() - 1000) }).where(eq(schema.partnerEscalations.id, esc.id));
    expect(await A.sweepFollowUps()).toEqual({ drafted: 1 }); // delivery: the courier is reminded up to 10 times (owner 2026-12-29)
    await db.update(schema.partnerEscalations).set({ followUps: 10, nextFollowUpAt: new Date(Date.now() - 1000) }).where(eq(schema.partnerEscalations.id, esc.id));
    expect(await A.sweepFollowUps()).toEqual({ drafted: 0 });
    expect((await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, esc.id)))[0]).toMatchObject({ nextFollowUpAt: null, replySummary: expect.stringContaining("please call the partner") });
  });
  /** Booked four days ago unless said otherwise: its pickup is overdue, so the courier may be written to. */
  const shipment = async (n: string, provider: string, createdAt = new Date(Date.now() - 4 * 86_400_000)) => {
    await db.insert(schema.orders).values({ id: `ord${n}`, orgId: ORG, orderNumber: `VS-${n}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 50000,
      consignee: { name: "Ravi", mobile: "9876543210", city: "Jaipur", pincode: "302001" }, pickupSnapshot: { city: "Haridwar", pincode: "249403" }, status: "booked" });
    await db.insert(schema.shipments).values({ id: `shp${n}`, orgId: ORG, orderId: `ord${n}`, providerAccountId: "pa", provider, carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${n}`,
      bookingStatus: "confirmed", status: "pickup_pending", quoteId: "q", sellPaise: 9000, costPaise: 7000, chargeableWeightGrams: 500, createdAt });
  };
  const ask = { language: "English", understood: "Pickup not done.", issueType: "pickup_delayed", escalate: true, customerReply: "We are taking it up with the courier.", partnerSubject: "Pickup not done — AWB", partnerBody: "Dear Team,\n\nPlease arrange the pickup today." };
  const lastMsg = async (ticketId: string) => (await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, ticketId))).at(-1)!;

  it("our team raised it with no customer ticket: a ticket is opened for the customer, the courier's answer reaches them, done = Solved", async () => {
    await A.saveAgentSettings({ mode: "auto" }, OWNER);
    await shipment("2301", "shipmozo");
    const c = await A.createComplaint({ awb: "AWB2301", issueType: "rto_request", note: "seller ne cancel bola", by: OWNER, useAi: false });
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(await A.sendDraft(c.messageId, {}, OWNER)).toEqual({ ok: true });
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, c.escalationId));
    expect(esc.ticketId).toBeTruthy();
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, esc.ticketId!));
    expect(t).toMatchObject({ orgId: ORG, shipmentId: "shp2301", awb: "AWB2301", category: "return", status: "open" });
    const first = await lastMsg(t.id);
    expect(first).toMatchObject({ authorKind: "staff", clientId: `raised_${esc.id}`.slice(0, 64) });
    expect(first.body).toContain(esc.ref);
    expect(first.body).not.toMatch(/shipmozo/i);
    replyAnswer = { outcome: "resolved", summary: "RTO marked as requested.", partnerTicketId: "", customerUpdate: "Your shipment AWB2301 has been marked for return as requested. It will reach your warehouse soon." };
    expect(await A.pastePartnerReply(esc.id, "RTO marked as per your request", OWNER)).toEqual({ ok: true });
    expect((await lastMsg(t.id)).body).toContain("marked for return");
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, t.id)))[0].status).toBe("resolved");
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.shipmentId, "shp2301")))).toHaveLength(1);
  });
  it("a late courier mail on a complaint already marked done (AWB only in the text) still reaches the customer, without a new chase", async () => {
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2301"));
    expect(esc.status).toBe("resolved");
    replyAnswer = { outcome: "resolved", summary: "RTO confirmed, returning to the warehouse.", partnerTicketId: "", customerUpdate: "The return of AWB2301 is confirmed and it is on its way back to your warehouse." };
    expect(await A.handlePartnerMail("mbx", { uid: 2301, messageId: "<late2301@x>", inReplyTo: null, references: [], from: "escalation@shipmozo.com", subject: "Re: [#128637] Portal issues", text: "Waybill AWB2301 has been marked RTO, it will be delivered back to your warehouse soon." })).toBe(true);
    const msgs = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, esc.ticketId!));
    expect(msgs.map((m) => m.body).join("\n")).toContain("on its way back to your warehouse");
    expect((await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, esc.id)))[0]).toMatchObject({ status: "resolved", nextFollowUpAt: null });
  });
  it("an older complaint without a ticket gets one when the courier answers", async () => {
    await shipment("2302", "shipmozo");
    const c = await A.createComplaint({ awb: "AWB2302", issueType: "delivery_delayed", by: OWNER, useAi: false });
    if (!c.ok) throw new Error("no complaint");
    await db.update(schema.partnerEscalations).set({ status: "awaiting_reply" }).where(eq(schema.partnerEscalations.id, c.escalationId));
    replyAnswer = { outcome: "action_taken", summary: "Re-attempt tomorrow.", partnerTicketId: "", customerUpdate: "Delivery will be attempted again tomorrow." };
    expect(await A.pastePartnerReply(c.escalationId, "Reattempt tomorrow", OWNER)).toEqual({ ok: true });
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, c.escalationId));
    const msgs = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, esc.ticketId!));
    expect(msgs.map((m) => m.body).join("\n")).toContain("attempted again tomorrow");
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, esc.ticketId!)))[0].status).toBe("open");
  });
  it("full circle: ticket → partner by itself → partner asks for something → customer asked → answer goes back with no click", async () => {
    await A.saveAgentSettings({ mode: "auto" }, OWNER);
    await shipment("2001", "shipmozo");
    ticketAnswer = ask;
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: "AWB2001", comment: "pickup nahi ho raha", idemKey: "idem-circle-01" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ["escalation@shipmozo.com"], text: expect.stringContaining("arrange the pickup today") });
    // the partner's helpdesk opens its own thread: matched by AWB and a known sender
    replyAnswer = { outcome: "needs_info", summary: "They need an alternate phone.", partnerTicketId: "SM-99001", customerUpdate: "Please share an alternate phone number on this ticket." };
    const mail = { uid: 201, messageId: "<n1@x>", inReplyTo: null, references: [], subject: "Ticket created - AWB2001", text: "Share alternate number" };
    expect(await A.handlePartnerMail("mbx", { ...mail, from: "stranger@evil.com" })).toBe(false);
    expect(await A.handlePartnerMail("mbx", { ...mail, from: "helpdesk@support.shipmozo.com", attachments: [{ filename: "pod.jpg", content: Buffer.from([0xff, 0xd8, 0xff, 9]) }, { filename: "x.exe", content: Buffer.from("MZ") }] })).toBe(true);
    expect((await lastMsg(t.id)).body).toContain("alternate phone number");
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2001"));
    expect(esc).toMatchObject({ status: "replied", partnerRef: "SM-99001", ticketId: t.id });
    const [inMsg] = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.direction, "in")));
    expect((inMsg.attachments as Array<{ name: string }>).map((x) => x.name)).toEqual(["pod.jpg"]);
    ticketAnswer = { ...ask, partnerBody: "Dear Team,\n\nAlternate number: 9000000001." };
    await addMessage({ ticketId: t.id, userId: "u1", authorKind: "customer", body: "9000000001", clientId: "cid-circle-0001" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain("9000000001");
    // "any update?" brings nothing new: the partner is not mailed again
    ticketAnswer = { ...ask, escalate: false, partnerSubject: "", partnerBody: "" };
    await addMessage({ ticketId: t.id, userId: "u1", authorKind: "customer", body: "any update?", clientId: "cid-circle-0002" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    expect(sent).toHaveLength(2);
  });
  it("our reference from an address we never wrote to: the customer's update waits for approval", async () => {
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2001"));
    const before = (await lastMsg(esc.ticketId!)).id;
    replyAnswer = { outcome: "resolved", summary: "Done.", partnerTicketId: "", customerUpdate: "Your parcel is picked up." };
    expect(await A.handlePartnerMail("mbx", { uid: 202, messageId: "<n2@x>", inReplyTo: null, references: [], from: "someone@gmail.com", subject: `Re: x [${esc.ref}]`, text: "done" })).toBe(true);
    expect((await lastMsg(esc.ticketId!)).id).toBe(before);
    expect((await A.pendingDrafts()).find((d) => d.body === "Your parcel is picked up.")?.aiNote).toContain("someone@gmail.com");
  });
  it("partner with no email: waits for the panel, is marked raised, and the pasted answer reaches the customer once", async () => {
    await shipment("2002", "velocity");
    ticketAnswer = ask;
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: "AWB2002", comment: "no pickup", idemKey: "idem-panel-001" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    expect(sent).toHaveLength(0);
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2002"));
    expect(esc.lastSentAt).toBeNull(); // the customer is not told "informed" before it is true
    const d = (await A.pendingDrafts()).find((x) => x.escalationId === esc.id)!;
    expect(await A.markRaisedInPanel(d.id, "F-777", OWNER)).toEqual({ ok: true });
    expect(await A.markRaisedInPanel(d.id, "F-777", OWNER)).toMatchObject({ ok: false });
    // the customer is told once, with our reference and never the booking partner's name
    const told = (await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id))).filter((x) => x.clientId?.startsWith("raised_"));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ authorKind: "staff" });
    expect(told[0].body).toContain("AWB2002");
    expect(told[0].body).toContain(esc.ref);
    expect(told[0].body).not.toMatch(/velocity|F-777/i);
    replyAnswer = { outcome: "action_taken", summary: "Pickup tomorrow.", partnerTicketId: "", customerUpdate: "Velocity says the pickup is tomorrow." };
    expect(await A.pastePartnerReply(esc.id, "Pickup will be done tomorrow", OWNER)).toEqual({ ok: true });
    expect(await A.pastePartnerReply(esc.id, "Pickup will be done tomorrow", OWNER)).toMatchObject({ ok: false });
    const m = await lastMsg(t.id);
    expect(m.body).toContain("pickup is tomorrow");
    expect(m.body).not.toMatch(/velocity/i);
    await db.update(schema.partnerEscalations).set({ nextFollowUpAt: new Date(Date.now() - 1000) }).where(eq(schema.partnerEscalations.id, esc.id));
    await A.sweepFollowUps();
    expect((await db.select().from(schema.staffAlerts)).map((x) => x.title)).toContainEqual(expect.stringContaining("F-777"));
    expect(sent).toHaveLength(0);
  });
  it("an old unanswered ticket: the AI is told it is late, and staff get drafts to check, nothing is sent", async () => {
    await shipment("2090", "shipmozo");
    ticketAnswer = ask;
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: "AWB2090", comment: "Pickup not done", idemKey: "idem-late-2090" });
    await db.update(schema.ticketMessages).set({ createdAt: new Date(Date.now() - 4 * 86_400_000) }).where(eq(schema.ticketMessages.ticketId, t.id));
    await db.update(schema.shipments).set({ status: "cancelled" }).where(eq(schema.shipments.awb, "AWB2090"));
    const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.awb, "AWB2090"));
    await db.insert(schema.auditLog).values({ id: "aud_c", actorKind: "system", action: "shipment.cancel", targetType: "order", targetId: sh.orderId, details: { reason: "Wallet negative" } });
    sent.length = 0;
    expect(await A.handleTicket(t.id, { draft: true })).toEqual({ status: "drafted" });
    expect(sent).toHaveLength(0);
    const prompt = JSON.stringify(requests.at(-1)!.messages);
    expect(prompt).toContain("LATE ANSWER");
    expect(prompt).toContain("automatically by Vishwaship · reason: Wallet negative");
    const M = schema.supportAgentMessages;
    const drafts = async () => (await db.select().from(M).where(and(eq(M.ticketId, t.id), eq(M.status, "draft")))).map((m) => m.kind).sort();
    expect(await drafts()).toEqual(["customer_reply", "partner_email"]);
    expect(await A.handleTicket(t.id, { draft: true })).toEqual({ status: "duplicate" });
    // thrown away by mistake: it can be written again
    await db.update(M).set({ status: "discarded" }).where(and(eq(M.ticketId, t.id), eq(M.kind, "customer_reply")));
    expect(await A.handleTicket(t.id, { draft: true })).toEqual({ status: "drafted" });
    expect(await drafts()).toEqual(["customer_reply", "partner_email"]);
  });
  it("a support chat about an AWB also reaches the partner, and the chat says so", async () => {
    await shipment("2004", "shipmozo");
    ticketAnswer = ask;
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: "AWB2004", comment: "Pickup not done", idemKey: "idem-chat-0001" });
    await db.update(schema.tickets).set({ category: "chat" }).where(eq(schema.tickets.id, t.id));
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    expect(sent).toHaveLength(1);
    const msgs = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id));
    expect(msgs.filter((x) => x.clientId?.startsWith("raised_"))).toHaveLength(1);
  });
  it("staff raise a complaint by AWB: the customer's open ticket is linked and told", async () => {
    await shipment("2007", "shipmozo");
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: "AWB2007", comment: "Pickup not done", idemKey: "idem-staff-2007" });
    const c = await A.createComplaint({ awb: "AWB2007", issueType: "pickup_delayed", by: OWNER, useAi: false });
    if (!c.ok) throw new Error(c.message);
    expect(await A.sendDraft(c.messageId, {}, OWNER)).toEqual({ ok: true });
    expect((await lastMsg(t.id)).body).toContain(c.ref);
  });
  it("every partner mail names our registered email and customer ID, and leaves from the chosen address once it is connected", async () => {
    await A.saveAgentSettings({ senderEmail: "Partners@Gmail.com", accountEmails: { shipmozo: "Reg@Gmail.com", bad: "nope" }, customerIds: { shipmozo: " ACME  B2B ", velocity: " " } }, OWNER);
    expect(await A.getAgentSettings()).toMatchObject({ senderEmail: "partners@gmail.com", accountEmails: { shipmozo: "reg@gmail.com" }, customerIds: { shipmozo: "ACME B2B" } });
    ticketAnswer = ask;
    const go = async (n: string) => {
      await shipment(n, "shipmozo");
      const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: `AWB${n}`, comment: "Pickup not done", idemKey: `idem-acct-${n}` });
      sent.length = 0;
      expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
      return sent[0];
    };
    const a = await go("2005");
    expect(a.from).toContain("owner@gmail.com");
    expect(a.cc ?? []).not.toContain("reg@gmail.com");
    expect(a.text).toContain("Our account name / customer ID: ACME B2B\nOur registered email ID: reg@gmail.com");
    await MB.saveMailbox(null, { label: "Partners", email: "partners@gmail.com", displayName: "Vishwaship", kind: "gmail", password: "abcd efgh ijkl mnop" }, OWNER);
    const b = await go("2006");
    expect(b.from).toContain("partners@gmail.com");
    expect(b.text).toContain("Our registered email ID: reg@gmail.com");
    // an older complaint that began from the other mailbox continues from the chosen one
    const [old] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2005"));
    await db.update(schema.partnerEscalations).set({ nextFollowUpAt: new Date(Date.now() - 1000) }).where(eq(schema.partnerEscalations.id, old.id));
    sent.length = 0;
    await A.sweepFollowUps();
    const f = sent.find((m) => m.text.includes("AWB2005"))!;
    expect(f.from).toContain("partners@gmail.com");
    expect(f.text).toContain("Our account name / customer ID: ACME B2B");
    // the same reply in two of our mailboxes counts once
    const [m1, m2] = await MB.listMailboxes();
    const reply = { uid: 900, messageId: "<twice@x>", inReplyTo: null, references: [], from: "nobody@else.com", subject: `Re: [${old.ref}]`, text: "We are checking." };
    expect(await A.handlePartnerMail(m1.id, reply)).toBe(true);
    expect(await A.handlePartnerMail(m2.id, reply)).toBe(false);
    // Courier Tickets and weight disputes use the same address
    const { sendEmail } = await import("@/server/email/service");
    sent.length = 0;
    expect(await sendEmail({ event: "courier_ticket", to: "help@partner.com", toKind: "courier", vars: { issue: "Delay", awb_number: "AWB2005" }, ignoreRule: true, attachments: [{ filename: "a.txt", content: Buffer.from("hi").toString("base64") }] })).toMatchObject({ status: "sent" });
    expect(sent[0].from).toContain("partners@gmail.com");
    expect(sent[0].attachments?.[0].content.toString()).toBe("hi");
  });
  it("Shipmozo's panel ticket answered from its helpdesk address is matched by their ticket number", async () => {
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2005"));
    await db.update(schema.partnerEscalations).set({ partnerRef: "PI1160476" }).where(eq(schema.partnerEscalations.id, esc.id));
    replyAnswer = { outcome: "action_taken", summary: "Pickup tomorrow.", partnerTicketId: "", customerUpdate: "The pickup is planned for tomorrow." };
    const mail = { uid: 900, messageId: "<md1@x>", inReplyTo: null, references: [], subject: "[Ticket #PI1160476] Your Support Request", text: "Pickup will be done tomorrow" };
    expect(await A.handlePartnerMail("mbx", { ...mail, from: "other@mb.maildesq.com.evil.com" })).toBe(false);
    expect(await A.handlePartnerMail("mbx", { ...mail, from: "hello@mb.maildesq.com" })).toBe(true);
    expect((await lastMsg(esc.ticketId!)).body).toContain("planned for tomorrow");
  });
  it("a panel ticket answered under its own subject is matched by the one AWB in the text, then by the thread", async () => {
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2005"));
    await db.update(schema.partnerEscalations).set({ status: "awaiting_reply" }).where(eq(schema.partnerEscalations.id, esc.id));
    const from = "hello@mb.maildesq.com", mail = { inReplyTo: null, references: [] as string[], subject: "Re: NDR - Incorrect delivery status" };
    replyAnswer = { outcome: "no_update", summary: "Logged.", partnerTicketId: "", customerUpdate: "" };
    expect(await A.handlePartnerMail("mbx", { ...mail, uid: 910, messageId: "<v0@x>", from: "no-reply@mb.maildesq.com", text: "Reminder for AWB2005" })).toBe(false);
    expect(await A.handlePartnerMail("mbx", { ...mail, uid: 911, messageId: "<v1@x>", from: "someone@evil.com", text: "About AWB2005" })).toBe(false);
    expect(await A.handlePartnerMail("mbx", { ...mail, uid: 912, messageId: "<v2@x>", from, text: "Your request for AWB2005 is logged." })).toBe(true);
    replyAnswer = { outcome: "needs_info", summary: "Proof needed.", partnerTicketId: "", customerUpdate: "Please share the receiver's video confirmation and the payment proof." };
    expect(await A.handlePartnerMail("mbx", { ...mail, uid: 913, messageId: "<v3@x>", from, references: ["<v2@x>"], text: "Please share VOC with payment proof." })).toBe(true);
    expect((await lastMsg(esc.ticketId!)).body).toContain("video confirmation");
  });
  it("the courier says no: the customer hears it at once, the chase stops, and an empty update is never left unsaid", async () => {
    const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2005"));
    const from = "hello@mb.maildesq.com", mail = { inReplyTo: null, references: ["<v2@x>"], subject: "Re: NDR - Incorrect delivery status", from };
    replyAnswer = { outcome: "refused", summary: "RTO cannot be stopped.", partnerTicketId: "", customerUpdate: "The courier says the return cannot be stopped." };
    expect(await A.handlePartnerMail("mbx", { ...mail, uid: 914, messageId: "<v4@x>", text: "RTO cannot be revoked. We treat the matter as resolved." })).toBe(true);
    expect((await lastMsg(esc.ticketId!)).body).toContain("return cannot be stopped");
    expect((await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, esc.id)))[0]).toMatchObject({ status: "replied", nextFollowUpAt: null });
    expect(requests.at(-1)!.system).toContain("When the outcome is refused, customerUpdate must NEVER be empty");
    replyAnswer = { ...replyAnswer, customerUpdate: "" };
    expect(await A.handlePartnerMail("mbx", { ...mail, uid: 915, messageId: "<v5@x>", text: "Not possible." })).toBe(true);
    expect((await lastMsg(esc.ticketId!)).body).toMatch(/declined our request|mana kar diya|मना कर दिया/);
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, esc.ticketId!)))[0].status).not.toBe("resolved");
    // the AI's answer is unusable: the customer still hears that the courier has answered, and staff are told to read it
    replyAnswer = { outcome: "nonsense" } as unknown as typeof replyAnswer;
    expect(await A.handlePartnerMail("mbx", { ...mail, uid: 916, messageId: "<v6@x>", text: "Final answer: no." })).toBe(true);
    const ours = (await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, esc.ticketId!))).map((m) => m.body).filter((b) => /has answered|jawab aa gaya|जवाब आ गया/.test(b));
    expect(ours).toHaveLength(2); // the refusal text, then the neutral one that claims nothing more
    expect(ours.filter((b) => !/declined|mana kar|मना कर/.test(b))).toHaveLength(1);
    expect((await db.select().from(schema.staffAlerts)).some((x) => x.title.includes("AI could not read it"))).toBe(true);
  });
  it("the courier says we never answered, but we did: it gets our answer on its own ticket number, the customer is not asked again", async () => {
    await A.saveAgentSettings({ mode: "auto" }, OWNER);
    await shipment("2401", "shipmozo");
    const c = await A.createComplaint({ awb: "AWB2401", issueType: "other", by: OWNER, useAi: false });
    if (!c.ok) throw new Error("no complaint");
    expect(await A.sendDraft(c.messageId, {}, OWNER)).toEqual({ ok: true });
    sent.length = 0;
    replyAnswer = { outcome: "refused", summary: "Closed, they say no answer came.", partnerTicketId: "", customerUpdate: "The parcel is delivered. We have answered the courier again.", partnerAnswer: "Dear Team,\n\nThe proofs were sent to you on 16 Dec. Please share the POD within 24 hours." };
    const mail = { uid: 2401, messageId: "<c1@x>", inReplyTo: null, references: [], from: "escalation@shipmozo.com", subject: "Re: [#131922] NDR status", text: "Over 72 hours without your response on AWB2401, closing the ticket." };
    expect(await A.handlePartnerMail("mbx", mail)).toBe(true);
    const read = requests.at(-1)!.messages[0].content;
    expect(read).toContain("<tracking_now>");
    expect(read).toContain("<complaint_so_far>");
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toMatch(/^Re: \[#131922\] .*\[VSE-[A-Z0-9]{6}\]$/);
    expect(sent[0].inReplyTo).toBe("<c1@x>");
    expect(sent[0].text).toContain("sent to you on 16 Dec");
    // the same again within 12 hours: a person calls, no second mail
    expect(await A.handlePartnerMail("mbx", { ...mail, uid: 2402, messageId: "<c2@x>" })).toBe(true);
    expect(sent).toHaveLength(1);
    expect((await db.select().from(schema.staffAlerts)).some((x) => x.title.includes("asks again on AWB AWB2401"))).toBe(true);
  });
  it("a mail stopped by Gmail's daily limit goes again by itself; one that was overtaken is dropped; other errors wait for a person", async () => {
    const M = schema.supportAgentMessages;
    const st = async (id: string) => (await db.select().from(M).where(eq(M.id, id)))[0].status;
    await shipment("2402", "shipmozo");
    const c = await A.createComplaint({ awb: "AWB2402", issueType: "pickup_delayed", by: OWNER, useAi: false });
    if (!c.ok) throw new Error("no complaint");
    await db.update(M).set({ status: "discarded" }).where(eq(M.status, "failed"));
    failSend = true;
    expect((await A.sendDraft(c.messageId, {}, OWNER)).ok).toBe(false);
    failSend = false;
    expect(await A.retryFailedMails()).toEqual({ sent: 0, dropped: 0 }); // "mailbox unavailable" is not a passing error
    const limit = "Mail not sent: Data command failed: 550-5.4.5 Daily user sending limit exceeded.";
    await db.update(M).set({ error: limit }).where(eq(M.id, c.messageId));
    expect(await A.retryFailedMails()).toEqual({ sent: 1, dropped: 0 });
    expect(await st(c.messageId)).toBe("sent");
    expect((await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, c.escalationId)))[0].status).toBe("awaiting_reply");
    await db.insert(M).values({ id: "sam_old", kind: "partner_followup", escalationId: c.escalationId, toEmails: ["escalation@shipmozo.com"], subject: "Re: x", body: "Reminder", status: "failed", error: limit, createdAt: new Date(Date.now() - 3600_000) });
    expect(await A.retryFailedMails()).toEqual({ sent: 0, dropped: 1 });
    expect(await st("sam_old")).toBe("discarded");
  });
  it("AWB only typed in a chat: the shipment is linked, the complaint goes out; another customer's AWB is never linked", async () => {
    const { customerSend } = await import("@/server/support/chat");
    await shipment("387254759", "shipmozo");
    await shipment("387254760", "shipmozo");
    const tk = async (id: string) => (await db.select().from(schema.tickets).where(eq(schema.tickets.id, id)))[0];
    const awb = async (id: string) => (await tk(id)).awb;
    const own = (await db.select().from(schema.shipments)).filter((s) => s.id.includes("38725475") || s.id.includes("38725476")).map((s) => s.awb!);
    expect(own).toHaveLength(2);
    ticketAnswer = { language: "Hinglish", understood: "x", issueType: "pickup_delayed", escalate: false, customerReply: "Kripya AWB bhejein.", partnerSubject: "", partnerBody: "" };
    const c = await customerSend({ orgId: ORG, userId: "u1", body: "Ye order kab tak pickup hoga", clientId: "txt-awb-1" });
    await A.handleTicket(c.ticketId);
    expect(await awb(c.ticketId)).toBeNull();
    expect(requests.at(-1)!.messages[0].content).toContain("ask for its AWB / LR number");
    expect(sent).toHaveLength(0);

    ticketAnswer = { ...ticketAnswer, escalate: true, customerReply: "Hum courier se baat kar rahe hain.", partnerSubject: "Pickup not done", partnerBody: "Dear Team,\n\nPlease arrange pickup today." };
    await customerSend({ orgId: ORG, userId: "u1", ticketId: c.ticketId, body: own[0], clientId: "txt-awb-2" });
    await A.handleTicket(c.ticketId);
    expect(await awb(c.ticketId)).toBe(own[0]);
    expect(sent).toHaveLength(1);
    const said = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, c.ticketId));
    expect(said.find((m) => m.clientId?.startsWith("raised_"))!.body).toContain("ki complaint courier team ko bhej di hai");

    // the same chat, next parcel
    await customerSend({ orgId: ORG, userId: "u1", ticketId: c.ticketId, body: `${own[1]} bhi pickup nahi hua`, clientId: "txt-awb-3" });
    await A.handleTicket(c.ticketId);
    expect(await awb(c.ticketId)).toBe(own[1]);
    expect(sent).toHaveLength(2);

    await db.insert(schema.orgs).values({ id: "org_o", name: "Other", businessName: "Other Co", kycStatus: "approved" });
    await db.insert(schema.users).values({ id: "u9", orgId: "org_o", kind: "customer", name: "Other", email: "o@o.in" });
    const o = await customerSend({ orgId: "org_o", userId: "u9", body: `${own[0]} pickup nahi hua`, clientId: "txt-awb-4" });
    await A.handleTicket(o.ticketId);
    expect((await tk(o.ticketId)).shipmentId).toBeNull();
    expect(requests.at(-1)!.messages[0].content).toContain("none is an AWB, LR or order ID");
    expect(sent).toHaveLength(2);
  });
  it("only a screenshot or a description: Claude picks the customer's own parcel, then answers again with its tracking", async () => {
    const { customerSend } = await import("@/server/support/chat");
    const sharp = (await import("sharp")).default;
    await shipment("5001", "shipmozo");
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#fff" } }).png().toBuffer();
    ticketAnswer = { ...ask, shipmentAwb: "AWB5001" };
    const c = await customerSend({ orgId: ORG, userId: "u1", body: "Ye shipment h", clientId: "pic-1", file: new File([new Uint8Array(png)], "shot.png", { type: "image/png" }) });
    const before = requests.length;
    await A.handleTicket(c.ticketId);
    const [first, second] = requests.slice(before).map((r) => r.messages[0].content);
    expect(requests.length - before).toBe(2);
    expect(first[0]).toMatchObject({ type: "image", source: { media_type: "image/jpeg" } });
    expect(first[1].text).toContain("- AWB AWB5001 · order VS-5001 · Delhivery · to Ravi, Jaipur · pickup pending");
    expect(first[1].text).not.toContain("9876543210");
    expect(second[1].text).toContain("Shipment facts:\nAWB: AWB5001");
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, c.ticketId)))[0]).toMatchObject({ awb: "AWB5001", orderNumber: "VS-5001" });
    expect(sent).toHaveLength(1);
    expect(sent[0].attachments ?? []).toHaveLength(0); // a screenshot not cleared for the courier never leaves
    // a wrong or foreign AWB from the model links nothing
    ticketAnswer = { ...ask, escalate: false, shipmentAwb: "NOTTHEIRS99" };
    const o = await customerSend({ orgId: "org_o", userId: "u9", body: "mera parcel kahan hai", clientId: "pic-2" });
    await A.handleTicket(o.ticketId);
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, o.ticketId)))[0].shipmentId).toBeNull();
    expect(sent).toHaveLength(1);
  });
  it("voice message without text: the AI is told it cannot hear it, a person is called to listen, and it never goes to the courier", async () => {
    const { customerSend } = await import("@/server/support/chat");
    await shipment("5002", "shipmozo");
    const voice = (n: string) => new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), "webm A_OPUS"], n, { type: "audio/webm" });
    ticketAnswer = { ...ask, escalate: false, shipmentAwb: "" };
    const c = await customerSend({ orgId: ORG, userId: "u1", shipmentId: "shp5002", body: "", clientId: "voice-0001", file: voice("voice-message-0m05s.webm") });
    const before = requests.length;
    await A.handleTicket(c.ticketId);
    const text = JSON.stringify(requests[before].messages[0].content);
    expect(text).toContain("VOICE MESSAGE that you cannot hear");
    expect(text).toContain("(voice message, its words are not available)");
    expect((await db.select().from(schema.tickets).where(eq(schema.tickets.id, c.ticketId)))[0].care).toMatchObject({ on: "team", next: "Listen to it and reply" });
    expect((await db.select().from(schema.staffAlerts)).filter((x) => x.title.includes("voice message from the customer"))).toHaveLength(1);
    // with the words beside it, it is a normal message; the recording itself stays with us
    ticketAnswer = { ...ask, shipmentAwb: "" };
    await customerSend({ orgId: ORG, userId: "u1", ticketId: c.ticketId, body: "pickup nahi hua", clientId: "voice-0002", file: voice("voice-message-0m07s.webm") });
    const n = requests.length;
    await A.handleTicket(c.ticketId);
    expect(JSON.stringify(requests[n].messages[0].content)).not.toContain("newest message is a VOICE MESSAGE");
    expect(sent.flatMap((m) => m.attachments ?? [])).toHaveLength(0);
  });
  it("the same complaint again in a chat: answered with the running ticket's number, never sent to the courier, off the open list", async () => {
    const { customerSend } = await import("@/server/support/chat");
    await shipment("2600", "shipmozo");
    const T = schema.tickets, row = async (id: string) => (await db.select().from(T).where(eq(T.id, id)))[0];
    const raise = { language: "English", understood: "Pickup not done.", issueType: "pickup_delayed", escalate: true, customerReply: "We are taking it up with the courier.", partnerSubject: "Pickup not done", partnerBody: "Dear Team,\n\nPlease pick up AWB2600.", duplicateOf: "" };
    ticketAnswer = raise;
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: "AWB2600", comment: "Pickup not done", idemKey: "idem-same-2600" });
    await A.handleTicket(t.id);
    const first = await row(t.id), mails = sent.length;
    expect(mails).toBe(1);
    // a general chat: the AWB is only in the text, so the form's check could not see it
    ticketAnswer = { ...raise, customerReply: "This complaint is already registered. Please reply there.", duplicateOf: first.number };
    const c = await customerSend({ orgId: ORG, userId: "u1", body: "AWB2600 ka pickup abhi tak nahi hua", clientId: "same-2600-1" });
    expect(await A.handleTicket(c.ticketId)).toEqual({ status: "sent" });
    expect(JSON.stringify(requests.at(-1)!.messages[0].content)).toContain(`running_ticket number=\\"${first.number}\\"`);
    expect(sent).toHaveLength(mails); // not forwarded, although Claude wrote a mail
    const said = (await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, c.ticketId))).at(-1)!;
    expect(said.body).toContain(first.number); // added when Claude leaves it out
    expect(await row(c.ticketId)).toMatchObject({ status: "resolved", duplicateOf: t.id, awb: "AWB2600" });
    expect((await row(t.id)).status).toBe("open");
    const escs = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2600"));
    expect(escs.map((e) => e.ticketId)).toEqual([t.id]); // the courier's answer reaches the running ticket
    // the customer writes on the running ticket: it is never sent back to the chat
    ticketAnswer = { ...raise, escalate: false, duplicateOf: (await row(c.ticketId)).number };
    await db.update(T).set({ status: "open" }).where(eq(T.id, c.ticketId));
    await addMessage({ ticketId: t.id, userId: "u1", authorKind: "customer", body: "Any update?", clientId: "same-2600-2" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    expect(await row(t.id)).toMatchObject({ status: "open", duplicateOf: null });
    // another problem in that chat: a normal ticket again
    ticketAnswer = { ...raise, escalate: false, issueType: "weight_dispute", customerReply: "We are checking the weight.", duplicateOf: "" };
    await addMessage({ ticketId: c.ticketId, userId: "u1", authorKind: "customer", body: "Weight bhi galat laga hai", clientId: "same-2600-3" });
    await A.handleTicket(c.ticketId);
    expect(await row(c.ticketId)).toMatchObject({ status: "open", duplicateOf: null });
  });
  it("support chat: short chat style, quick texts without a letter; a ticket keeps the email style", async () => {
    const before = await A.getAgentSettings();
    await A.saveAgentSettings({ enabled: true, mode: "approve", customerAutoReply: true }, OWNER);
    const chat = await import("@/server/support/chat");
    const { chatBubbles } = await import("@/lib/support-chat");
    ticketAnswer = { language: "Hinglish", understood: "x", issueType: "other", escalate: false, customerReply: "Dekh liya, parcel Jaipur hub pe hai.\n\nTeam ko bol diya hai, yahin reply karenge.", partnerSubject: "", partnerBody: "", wantsPerson: true };
    const c = await chat.customerSend({ orgId: ORG, userId: "u1", topic: null, body: "kisi insaan se baat karao", clientId: "cid-human-0001" });
    expect(await A.handleTicket(c.ticketId)).toEqual({ status: "sent" });
    expect(requests.at(-1)!.system).toContain("This is a live CHAT");
    expect(requests.at(-1)!.system).toContain("never say or hint that you are a human");
    // the team is really told, once
    const told = async () => (await db.select().from(schema.staffAlerts)).filter((x) => x.title.includes("wants to talk to a person") && x.href?.includes(c.ticketId));
    expect(await told()).toHaveLength(1);
    await chat.customerSend({ orgId: ORG, userId: "u1", ticketId: c.ticketId, body: "koi hai?", clientId: "cid-human-0002" });
    await A.handleTicket(c.ticketId);
    expect(await told()).toHaveLength(1);
    // the owner gets a mail with call buttons; what only the team can settle too, the AI text is only for him
    const mails = async () => (await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "owner.call"))).map((j) => j.payload as { reason: string; ticketId: string; why?: string }).filter((p) => p.ticketId === c.ticketId);
    expect((await mails()).map((p) => p.reason)).toEqual(["person"]);
    ticketAnswer = { ...ticketAnswer, wantsPerson: false, ownerCall: "team", ownerWhy: "ग्राहक तीसरी बार पूछ रहा है।", ownerNext: "कॉल कर लीजिए।" };
    const c3 = await chat.customerSend({ orgId: ORG, userId: "u1", ticketId: c.ticketId, body: "bakwas service hai", clientId: "cid-human-0003" });
    await A.handleTicket(c3.ticketId);
    expect((await mails()).find((p) => p.reason === "team")?.why).toContain("तीसरी बार");
    ticketAnswer = { ...ticketAnswer, wantsPerson: true, ownerCall: "no" };
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "billing", comment: "Invoice?", idemKey: "idem-style-0001" });
    ticketAnswer = { ...ticketAnswer, wantsPerson: false };
    await A.handleTicket(t.id);
    expect(requests.at(-1)!.system).not.toContain("This is a live CHAT");
    expect(A.ackText("Asha", "VT1", "parcel nahi aaya", true)).toBe("Aapka message mil gaya 👍 Dekh kar yahin reply karte hain.");
    expect(A.ackText("Asha", "VT1", "Where is my parcel?", true)).toMatch(/^Got your message/);
    // one saved message, shown as two bubbles; a letter stays whole
    expect(chatBubbles("Ek.\n\nDo.")).toEqual(["Ek.", "Do."]);
    expect(chatBubbles("Dear A,\n\nText.\n\nWarm regards,\nVishwaship Support Team")).toHaveLength(1);
    await A.saveAgentSettings(before, OWNER);
  });
  it("just booked and the customer wants a quick pickup: they are told the pickup day, the courier gets no mail", async () => {
    await shipment("2700", "shipmozo", new Date());
    ticketAnswer = { ...ask, customerReply: "Your pickup will be on the next pickup day." }; // even when Claude asks for a mail
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: "AWB2700", comment: "Urgent, please pick up now", idemKey: "idem-early-2700" });
    expect(await A.handleTicket(t.id)).toEqual({ status: "sent" });
    expect(JSON.stringify(requests.at(-1)!.messages[0].content)).toContain("PICKUP NOT DUE YET: booked on");
    expect(requests.at(-1)!.system).toContain("PICKUP DAY.");
    expect((await lastMsg(t.id)).body).toContain("next pickup day");
    expect(sent).toHaveLength(0);
    expect(await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.awb, "AWB2700"))).toHaveLength(0);
  });
  it("Claude not connected: a pickup ticket still goes to the partner as the ready-made mail; a billing one does not", async () => {
    await shipment("2003", "shipmozo");
    const t = await createTicket({ orgId: ORG, userId: "u1", category: "pickup", ref: "AWB2003", comment: "Nobody came for pickup", idemKey: "idem-noai-0001" });
    const b = await createTicket({ orgId: ORG, userId: "u1", category: "billing", ref: "AWB2003", comment: "Wrong charge", idemKey: "idem-noai-0002" });
    // sorting into a box is the one light job: the cheap model, no fallback list
    let light: Req | null = null;
    AI.__setAgentClient({ beta: { messages: { create: async (p: Req) => { light = p; return { stop_reason: "end_turn", content: [{ type: "text", text: '{"box":"pickup"}' }] }; } } } } as never);
    expect(await AI.chooseBox({ subject: "Pickup", category: "shipment", said: "Pickup nahi hua", status: "booked" })).toBe("pickup");
    expect(light).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "low" } });
    expect(light).not.toHaveProperty("fallbacks"); expect(light).not.toHaveProperty("betas");
    AI.__setAgentClient(null);
    expect(await A.handleTicket(b.id)).toEqual({ status: "ack" });
    expect(sent).toHaveLength(0);
    expect(await A.handleTicket(t.id)).toEqual({ status: "ack" });
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("Nobody came for pickup");
    await A.handleTicket(t.id);
    expect(sent).toHaveLength(1);
  });
  it("refsInText: AWB / order ids, not PIN codes or short numbers", () => {
    expect(A.refsInText("AWB 387254759 hai, pin 249403, order VSMXN616E4.")).toEqual(["387254759", "VSMXN616E4"]);
    expect(A.refsInText("3872 5475 9")).toEqual(["387254759"]);
    expect(A.refsInText("Ye abhi tak pickup hi nhi hua hai, 2 din ho gaye")).toEqual([]);
  });
  it("raisedText: Hindi for Devanagari, English otherwise", () => {
    expect(A.raisedText("A1", "VSE-1", "pickup nahi hua", "Hinglish")).toContain("Complaint number: VSE-1");
    expect(A.raisedText("A1", "VSE-1", "पिकअप नहीं हुआ. Please english", "English")).toContain("Complaint reference: VSE-1");
    expect(A.raisedText("A1", "VSE-1", "पिकअप नहीं हुआ")).toContain("शिकायत नंबर: VSE-1");
    expect(A.raisedText("A1", "VSE-1", "Pickup not done")).toContain("Complaint reference: VSE-1");
  });
  it("stripQuoted keeps only the new text", () => {
    expect(MB.stripQuoted("Done.\r\n\r\n-----Original Message-----\r\nFrom: x@y.com\r\nold")).toBe("Done.");
    expect(MB.stripQuoted("Line 1\n> quoted\nLine 2")).toBe("Line 1\nLine 2");
  });
});

describe("RTO asked for on a Shipmozo parcel (returns only in their panel)", () => {
  it("the complaint also puts it in the push queue and alerts staff at once, before any mail is sent", async () => {
    await db.insert(schema.shipments).values({ id: "shpRTO", orgId: ORG, orderId: "ord1002", providerAccountId: "pa_sm", provider: "shipmozo", carrierCode: "bluedart", carrierName: "Blue Dart",
      serviceName: "Surface", awb: "AWBRTO1", bookingStatus: "confirmed", status: "ndr", quoteId: "q", sellPaise: 9000, costPaise: 7000, chargeableWeightGrams: 500 });
    const mail = { subject: "RTO request", body: "Dear Team, please return this parcel." };
    expect((await A.createComplaint({ shipmentId: "shpRTO", issueType: "rto_request", by: A.AGENT_USER, draft: mail, useAi: false })).ok).toBe(true);
    const cases = await db.select().from(schema.ndrCases).where(eq(schema.ndrCases.shipmentId, "shpRTO"));
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ status: "action_requested", requestedAction: "rto" });
    expect(await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.id, "rtop_shpRTO"))).toHaveLength(1);
  });
  it("also when another complaint is already running on that parcel; other issues do not alert", async () => {
    await db.insert(schema.shipments).values({ id: "shpRTO2", orgId: ORG, orderId: "ord1002", providerAccountId: "pa_sm", provider: "shipmozo", carrierCode: "bluedart", carrierName: "Blue Dart",
      serviceName: "Surface", awb: "AWBRTO2", bookingStatus: "confirmed", status: "ndr", quoteId: "q", sellPaise: 9000, costPaise: 7000, chargeableWeightGrams: 500 });
    const mail = { subject: "Late", body: "Dear Team, please check." };
    await A.createComplaint({ shipmentId: "shpRTO2", issueType: "delivery_delayed", by: A.AGENT_USER, draft: mail, useAi: false });
    const n = async () => (await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.id, "rtop_shpRTO2"))).length;
    expect(await n()).toBe(0);
    const { shipmentFacts } = await import("./context");
    await A.raiseWithPartner({ f: (await shipmentFacts("shpRTO2"))!, ticketId: "tk_x", issueType: "rto_request", mail });
    expect(await n()).toBe(1);
  });
});

describe("weight dispute, start to end with no click", () => {
  it("goes out with the photo; an unclear, a refusing and an accepting answer settle the wallet the right way", async () => {
    AI.__setAgentClient(fakeAi);
    await A.saveAgentSettings({ enabled: true, mode: "auto" }, OWNER);
    await db.insert(schema.orders).values({ id: "ord7001", orgId: ORG, orderNumber: "VS-7001", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, status: "booked",
      consignee: { name: "Ravi", mobile: "9876543210", line1: "12 MG Road", city: "Jaipur", state: "RJ", pincode: "302001" }, pickupSnapshot: { city: "Haridwar", pincode: "249403" } });
    await db.insert(schema.shipments).values({ id: "shp7001", orgId: ORG, orderId: "ord7001", providerAccountId: "pa_sm", provider: "shipmozo_plus", carrierCode: "bluedart", carrierName: "Blue Dart",
      serviceName: "Surface", awb: "AWB7001", bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 9000, costPaise: 7000, chargeableWeightGrams: 500 });
    const [has] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG));
    if (!has) await db.insert(schema.wallets).values({ id: "w_s", orgId: ORG });
    const bal = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;
    const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.awb, "AWB7001"));
    const b0 = await bal();
    files.set(`dispute-evidence/${ORG}/wd7/abcdef123456.jpg`, Buffer.from("photo"));
    await db.insert(schema.weightDisputes).values({ id: "wd7", orgId: ORG, shipmentId: sh.id, declaredGrams: 500, bookedChargeableGrams: 500, carrierGrams: 1000, revisedChargeableGrams: 1000, chargePaise: 4_000, deadlineAt: new Date(Date.now() + 86_400_000) });
    const { resolveWeightDispute } = await import("@/server/admin/disputes");
    await resolveWeightDispute("wd7", "charge", null);
    await db.update(schema.weightDisputes).set({ status: "disputed", evidence: [{ by: "seller", claimedGrams: 500, note: "Box is 500 g", urls: ["/api/portal/disputes/wd7/evidence?f=abcdef123456.jpg"] }] }).where(eq(schema.weightDisputes.id, "wd7"));
    const { forwardDispute } = await import("@/server/weight/courier-dispute");
    await forwardDispute("wd7");
    const mail = sent.find((m) => /Weight dispute — AWB AWB7001/.test(m.subject))!;
    expect(mail.to).toEqual(["escalation@shipmozo.com"]);
    expect(mail.attachments?.map((x) => x.filename)).toEqual(["photo-1.jpg"]);
    expect(mail.text).toContain("Box is 500 g");
    const d = async () => (await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, "wd7")))[0];
    const thread = (await d()).calc as { disputeEsc?: string };
    expect(thread.disputeEsc).toBeTruthy();
    const answer = async (uid: number, text: string, from = "helpdesk@support.shipmozo.com") => A.handlePartnerMail("mbx", { uid, messageId: `<w${uid}@x>`, inReplyTo: null, references: [], subject: mail.subject, text, from });
    replyAnswer = { outcome: "no_update", summary: "x", partnerTicketId: "", customerUpdate: "" };
    // the AI says accepted, but the words are not in the mail: no money moves
    weightAnswer = { decision: "accepted", quote: "dispute accepted" };
    await answer(701, "Your ticket has been created.");
    expect([(await d()).status, await bal()]).toEqual(["disputed", b0 - 4_000]);
    // a stranger on the same subject moves nothing
    await answer(702, "Dispute accepted, charge reversed", "someone@evil.com");
    expect(await bal()).toBe(b0 - 4_000);
    weightAnswer = { decision: "rejected", quote: "charges are valid" };
    await answer(703, "We checked: the charges are valid.");
    expect([(await d()).status, await bal()]).toEqual(["charged", b0 - 4_000]);
    weightAnswer = { decision: "accepted", quote: "Dispute accepted, extra charge reversed" };
    await answer(704, "Dear team,\nDispute accepted,  extra charge\nreversed.");
    await answer(705, "Dispute accepted, extra charge reversed.");
    expect([(await d()).status, await bal()]).toEqual(["waived", b0]);
    expect((await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, thread.disputeEsc!)))[0].nextFollowUpAt).toBeNull();
  });
});
