import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import type { OutMail } from "@/server/support-agent/mailbox";

// The customer presses a button on a failed delivery: the courier partner is mailed by itself. Mail server and email service are faked.
const db = drizzle(new PGlite(), { schema });
const emails: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/tracking/service", () => ({ refreshFromCarrier: async () => ({ ok: true }) }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
vi.mock("@/server/email/service", () => ({ sendEmail: async (a: { event: string }) => { emails.push(a.event); return { status: "sent" }; } }));
vi.mock("@/server/auth/session", () => ({ apiCustomer: async () => ({ orgId: "org", userId: "u1" }) }));
const A = await import("@/server/support-agent/agent");
const { POST } = await import("@/app/api/portal/ndr/[id]/route");
const MB = await import("@/server/support-agent/mailbox");
const { sendTicketNotice } = await import("@/server/support/notify");
const { canAskAgain, openNdrCase, requestNdrAction } = await import("./service");
const { mailNdrRequest } = await import("./courier-mail");
const sent: OutMail[] = [];
let down = false;
MB.__setMailFactory({ transport: () => ({ verify: async () => undefined, send: async (m) => { if (down) throw new Error("Daily limit reached"); sent.push(m); } }), inbox: () => ({ open: async () => ({ uidValidity: "1", uidNext: 1 }), fetchSince: async () => [], close: async () => undefined }) });

const S = schema.shipments, C = schema.ndrCases, E = schema.partnerEscalations;
type P = { requestedAt: string; mailId?: string; mailNote?: string; pushedAt?: string; manual?: boolean };
let n = 0;
async function failed(provider: string) {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: "org", orderNumber: `VS-${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 1000, consignee: { name: "Ravi", mobile: "9876500000", city: "Jaipur", pincode: "302001" }, status: "booked" });
  await db.insert(S).values({ id: `s${i}`, orgId: "org", orderId: `o${i}`, providerAccountId: `pa_${provider}`, provider, carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${7000 + i}`, bookingStatus: "confirmed", status: "ndr", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
  return { sid: `s${i}`, id: (await openNdrCase(`s${i}`))! };
}
const caseOf = async (id: string) => (await db.select().from(C).where(eq(C.id, id)))[0];
const pl = async (id: string) => (await caseOf(id)).requestPayload as P;
const job = async (id: string) => mailNdrRequest(id, (await pl(id)).requestedAt);
const press = (id: string, kind: "reattempt" | "update_address" | "rto" = "reattempt", payload = {}) => requestNdrAction({ caseId: id, orgId: "org", kind, payload, source: "client", actorUserId: "u1" });
const alerts = async (id: string) => (await db.select().from(schema.staffAlerts)).filter((a) => a.id.startsWith(`ndrp_${id}`));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "Shree", businessName: "Shree Traders" });
  await db.insert(schema.users).values({ id: "u1", orgId: "org", kind: "customer", name: "Ramesh", email: "ramesh@shree.in" });
  await db.insert(schema.providerAccounts).values(["shipmozo", "delhivery_b2b", "demo", "blitzshipz"].map((k) => ({ id: `pa_${k}`, adapter: k, category: "shipping" as const, label: k, status: "enabled" as const })));
  await MB.saveMailbox(null, { label: "G", email: "owner@gmail.com", displayName: "V", kind: "gmail", password: "abcd efgh ijkl mnop" }, "own");
  await A.saveContact({ provider: "shipmozo", to: "help@shipmozo.com", cc: "" }, "own");
  await A.saveContact({ provider: "delhivery_b2b", to: "help@delhivery.test", cc: "" }, "own");
  await A.saveAgentSettings({ enabled: true, partnerMails: "each", mode: "auto", copyEmails: ["me@owner.test"] }, "own");
});
beforeEach(() => { sent.length = 0; emails.length = 0; down = false; });

describe("NDR button → courier partner", () => {
  it("Shipmozo: mailed once with what the customer typed, the owner in CC; stays in the panel queue; ticket without an email", async () => {
    const { sid, id } = await failed("shipmozo");
    expect((await press(id, "reattempt", { mobile: "9811122233", date: "2026-12-24", comments: "Call after 5 PM" })).ok).toBe(true);
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ndr.courier_mail"))).some((j) => (j.payload as { caseId: string }).caseId === id)).toBe(true);
    expect(await job(id)).toBe("sent");
    expect(await job(id)).toBe("skip");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ["help@shipmozo.com"] });
    expect(sent[0].cc).toContain("me@owner.test");
    expect(sent[0].subject).toContain("URGENT: Please re-attempt delivery");
    expect(sent[0].text).toMatch(/no RTO[\s\S]*9811122233[\s\S]*2026-12-24[\s\S]*Call after 5 PM/);
    expect(sent[0].text).not.toContain("API");
    expect(await caseOf(id)).toMatchObject({ status: "action_requested", requestPayload: { manual: true, mailNote: "" } });
    expect(await alerts(id)).toHaveLength(1);
    const [e] = await db.select().from(E).where(eq(E.shipmentId, sid));
    expect(e).toMatchObject({ status: "awaiting_reply", issueType: "reattempt" });
    const msgs = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, e.ticketId!));
    for (const m of msgs) await sendTicketNotice({ ticketId: e.ticketId!, messageId: m.id } as never);
    expect(emails).toHaveLength(0);
  });

  it("a complaint already running gets the request on its own thread; no second complaint", async () => {
    const { sid, id } = await failed("shipmozo");
    const c = await A.createComplaint({ shipmentId: sid, issueType: "delivery_delayed", by: "own", draft: { subject: "Late", body: "Dear Team, late." }, useAi: false });
    await A.sendDraft((c as { messageId: string }).messageId, {}, "own");
    sent.length = 0;
    await press(id); await job(id);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toMatch(/^Re: Late/);
    expect(await db.select().from(E).where(eq(E.shipmentId, sid))).toHaveLength(1);
  });

  it("a partner without panel steps: the mail completes it, no staff alert; if it cannot leave, staff are told", async () => {
    const a = await failed("delhivery_b2b"), b = await failed("delhivery_b2b"), c = await failed("blitzshipz");
    await press(a.id); expect(await job(a.id)).toBe("sent");
    expect((await caseOf(a.id)).status).toBe("acknowledged");
    expect(await alerts(a.id)).toHaveLength(0);
    down = true;
    await press(b.id); expect(await job(b.id)).toBe("waiting");
    expect((await caseOf(b.id)).status).toBe("action_requested");
    expect((await pl(b.id)).mailNote).toContain("Daily limit");
    expect(await alerts(b.id)).toHaveLength(1);
    down = false;
    await press(c.id); expect(await job(c.id)).toBe("waiting"); // no email saved for this partner
    expect(await alerts(c.id)).toHaveLength(1);
  });

  it("a partner with an API takes it there; without a saved email nothing is left waiting", async () => {
    const { sid, id } = await failed("demo");
    expect((await press(id)).status).toBe("acknowledged");
    expect(await job(id)).toBe("waiting");
    expect(await db.select().from(E).where(eq(E.shipmentId, sid))).toHaveLength(0);
    expect(await alerts(id)).toHaveLength(0);
  });

  it("return: mailed as a return request", async () => {
    const { id } = await failed("shipmozo");
    await press(id, "rto"); expect(await job(id)).toBe("sent");
    expect(sent[0].text).toContain("initiate the RTO");
    expect(sent[0].text).not.toContain("no RTO");
  });

  it("asking again: only after 12 hours, on the newest failed attempt, and it is mailed and alerted again", async () => {
    const { sid, id } = await failed("shipmozo");
    await press(id, "update_address", { line1: "12 New Road" }); await job(id);
    expect((await press(id)).ok).toBe(false);
    const old = new Date(Date.now() - 13 * 3600_000).toISOString();
    await db.update(C).set({ requestPayload: { ...(await pl(id)), requestedAt: old, mailFor: old } }).where(eq(C.id, id));
    expect(canAskAgain(await caseOf(id), "ndr")).toBe(true);
    expect(canAskAgain(await caseOf(id), "out_for_delivery")).toBe(false);
    sent.length = 0;
    const both = await Promise.all([press(id), press(id)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1); // a double click asks once
    expect(await job(id)).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("12 New Road");
    expect(await alerts(id)).toHaveLength(2);
    // a newer failed attempt takes over
    await db.update(C).set({ requestPayload: { ...(await pl(id)), requestedAt: old }, createdAt: new Date(Date.now() - 86_400_000) }).where(eq(C.id, id));
    expect(await openNdrCase(sid)).not.toBe(id);
    expect((await press(id)).ok).toBe(false);
  });

  it("nothing for a parcel delivered or coming back, nor for another customer's", async () => {
    const { sid, id } = await failed("shipmozo");
    expect((await requestNdrAction({ caseId: id, orgId: "other", kind: "reattempt", source: "client" })).ok).toBe(false);
    await press(id);
    await db.update(S).set({ status: "delivered" }).where(and(eq(S.id, sid)));
    expect(await job(id)).toBe("skip");
    const b = await failed("shipmozo");
    await db.update(S).set({ status: "rto_initiated" }).where(eq(S.id, b.sid));
    expect((await press(b.id)).ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("the button's form: empty boxes are left out, a wrong number or date is refused", async () => {
    const { id } = await failed("shipmozo");
    const send = (body: object) => POST(new Request("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    expect((await send({ action: "reattempt", mobile: "12345", date: "", comments: "" })).status).toBe(422);
    expect((await send({ action: "reattempt", mobile: "", date: "2020-01-01", comments: "" })).status).toBe(422);
    expect((await caseOf(id)).status).toBe("open");
    expect((await send({ action: "reattempt", mobile: "+91 98111 22233", date: "", comments: "" })).status).toBe(200);
    const p = (await caseOf(id)).requestPayload as Record<string, unknown>;
    expect(p.mobile).toBe("9811122233");
    expect(p).not.toHaveProperty("date"); expect(p).not.toHaveProperty("comments");
  });

  it("approve mode: the mail waits for the owner", async () => {
    await A.saveAgentSettings({ mode: "approve" }, "own");
    const { id } = await failed("shipmozo");
    await press(id); expect(await job(id)).toBe("waiting");
    expect(sent).toHaveLength(0);
    await A.saveAgentSettings({ mode: "auto" }, "own");
  });
});
