import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import type { OutMail } from "./mailbox";

// One mail a day per partner: real Postgres semantics; the mail server, the courier and Claude are faked.
const db = drizzle(new PGlite(), { schema });
let onRefresh: null | ((id: string) => Promise<unknown>) = null, broken = false;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async (a: { action: string; targetId?: string; targetType?: string; actorKind: string }) => { await db.insert(schema.auditLog).values({ id: `a${Math.random()}`, action: a.action, targetId: a.targetId ?? null, targetType: a.targetType ?? null, actorKind: a.actorKind } as never); } }));
vi.mock("@/server/tracking/service", () => ({ refreshFromCarrier: async (id: string) => { await onRefresh?.(id); return { ok: true }; } }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ status: "sent" }) }));
const A = await import("./agent");
const MB = await import("./mailbox");
const D = await import("./digest");
const { cancelMail, mailCancel } = await import("./cancel-mail");
const { shipmentFacts } = await import("./context");
const sent: OutMail[] = [];
MB.__setMailFactory({ transport: () => ({ verify: async () => undefined, send: async (m) => { if (broken) throw new Error("limit reached"); sent.push(m); } }), inbox: () => null });

const S = schema.shipments, E = schema.partnerEscalations, M = schema.supportAgentMessages, T = schema.tickets, J = schema.jobs;
const ist = (s: string) => new Date(`${s}:00+05:30`);
const TODAY = "2026-12-30", NOW = ist(`${TODAY}T09:30`);
let n = 0;
async function book(o: Partial<typeof S.$inferInsert> = {}) {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: "org", orderNumber: `VS-900${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 1000, consignee: { name: "Ravi", city: "Jaipur", pincode: "302001" }, pickupSnapshot: { city: "Haridwar", pincode: "249403" }, status: "booked" });
  await db.insert(S).values({ id: `s${i}`, orgId: "org", orderId: `o${i}`, providerAccountId: "p", provider: "velocity", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${7000 + i}`, bookingStatus: "confirmed", status: "ndr", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500, createdAt: ist("2026-12-26T10:00"), ...o });
  return `s${i}`;
}
const raise = async (id: string, issueType: Parameters<typeof A.mailPartner>[0]["issueType"], body = "Dear Team,") => A.mailPartner({ f: (await shipmentFacts(id))!, issueType, mail: { subject: "x", body } });
const esc = async (id: string) => (await db.select().from(E).where(eq(E.shipmentId, id)))[0];
const jobs = (q: string) => db.select().from(J).where(eq(J.queue, q));
/** What the job runner does on the day. */
async function send(now = NOW) {
  const day = now.toISOString().slice(0, 10), out: string[] = [];
  for (const d of await D.collectDigests(now)) out.push(await D.sendDigest(d.key, day, now));
  return out;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "Shree", businessName: "Shree Traders" });
  await MB.saveMailbox(null, { label: "G", email: "owner@gmail.com", displayName: "V", kind: "gmail", password: "abcd efgh ijkl mnop" }, "own");
  await A.saveContact({ provider: "velocity", to: "care@velocity.in", cc: "boss@velocity.in" }, "own");
  await A.saveContact({ provider: "shipmozo", to: "help@shipmozo.com", cc: "" }, "own");
  await A.saveContact({ provider: "shipmozo_plus", to: "help@shipmozo.com", cc: "" }, "own");
  await A.saveAgentSettings({ enabled: true, mode: "auto", partnerMails: "digest", copyEmails: ["me@vishwaship.in"], accountEmails: { velocity: "acc@x.in" } }, "own");
});
beforeEach(async () => {
  sent.length = 0; onRefresh = null; broken = false;
  for (const t of [M, E, schema.ticketMessages, T, J, schema.staffAlerts, schema.weightDisputes, schema.ndrCases, schema.shipmentEvents]) await db.delete(t);
  await db.delete(S); await db.delete(schema.orders); await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, "partner_refund_check"));
});

describe("when", () => {
  it("from the set time for four hours, never on the day it is switched on after that time", () => {
    const s = { digestAt: "09:30", digestSince: null };
    expect([ist(`${TODAY}T09:29`), ist(`${TODAY}T09:30`), ist(`${TODAY}T13:29`), ist(`${TODAY}T13:30`)].map((t) => D.digestDue(s, t))).toEqual([false, true, true, false]);
    expect(D.digestDue({ ...s, digestSince: ist(`${TODAY}T11:00`).toISOString() }, ist(`${TODAY}T11:05`))).toBe(false);
  });
  it("nothing leaves while mails are paused", async () => {
    await raise(await book(), "reattempt");
    const [d] = await D.collectDigests(NOW);
    await A.saveAgentSettings({ partnerMails: "hold" }, "own");
    expect(await D.sendDigest(d.key, TODAY, NOW)).toBe("off"); expect(await D.startDigests(NOW)).toBe(0);
    expect(sent).toHaveLength(0);
    await A.saveAgentSettings({ partnerMails: "digest" }, "own");
  });
});

describe("one mail", () => {
  it("one per category and partner address, one row per AWB; the second try of the day sends nothing", async () => {
    const a = await book(), b = await book({ status: "in_transit" }), c = await book({ provider: "shipmozo" }), d = await book({ provider: "shipmozo_plus" });
    await raise(a, "reattempt", "Dear Team,\n\nAlternate phone number: 9876543210"); await raise(a, "weight_dispute", "Shipper's remarks: box is 2 kg"); await raise(b, "delivery_delayed"); await raise(c, "reattempt"); await raise(d, "reattempt");
    expect(sent).toHaveLength(0);
    const preview = await D.dailyPreview(NOW);
    expect(preview.map((p) => [p.name, p.rows, p.mails.map((m) => `${m.category} ${m.rows}`)])).toEqual([["Velocity", 2, ["delivery 2", "other 1"]], ["Shipmozo + Shipmozo Plus", 2, ["delivery 2"]]]);
    expect((await db.select().from(M).where(eq(M.status, "held"))).length).toBe(5); // the preview changed nothing
    expect(await send()).toEqual(["sent", "sent"]);
    expect(await send()).toEqual([]); // nothing is due any more
    expect(sent).toHaveLength(3);
    const [v, w] = sent.filter((m) => m.to[0] === "care@velocity.in");
    expect(w.subject).toMatch(/^Vishwaship Other issues: 1 shipment,/); expect(w.text).toContain("box is 2 kg"); expect(w.text).not.toContain("9876543210"); expect(v.text).not.toContain("box is 2 kg");
    expect(v.cc).toEqual(["boss@velocity.in", "me@vishwaship.in"]);
    expect(v.subject).toMatch(/^Vishwaship Delivery issues: 2 shipments, 30 Dec 2026 \[VSD-[A-Z0-9]{6}\]$/);
    expect(v.text.match(/^AWB AWB7/gm)).toHaveLength(2);
    expect(v.text).toContain("9876543210"); expect(v.text).toContain("acc@x.in"); expect(v.html).toContain("<table");
    const e = await esc(a);
    expect(e).toMatchObject({ status: "awaiting_reply", followUps: 0 }); expect(e.lastSentAt).toEqual(NOW);
    expect(await db.select().from(M).where(eq(M.status, "held"))).toHaveLength(0);
    // the customers are told now, by a job each
    expect(await db.select().from(T)).toHaveLength(0);
    expect(await jobs("support.raised_notice")).toHaveLength(4);
    await D.raisedNotice(e.id);
    expect(await db.select().from(T)).toHaveLength(1);
  });

  it("not answered: again the next day as one row, in the same mail as new ones; after the last reminder staff are told to call", async () => {
    const a = await book();
    await raise(a, "reattempt");
    await send();
    expect(await D.collectDigests(new Date(NOW.getTime() + 6 * 3600_000))).toHaveLength(0);
    for (let i = 1; i <= 3; i++) { sent.length = 0; expect(await send(new Date(NOW.getTime() + i * 86_400_000))).toEqual(["sent"]); expect(sent[0].text.match(/^AWB /gm)).toHaveLength(1); }
    expect((await esc(a)).followUps).toBe(3);
    expect((await db.select().from(schema.staffAlerts)).map((x) => x.title).filter((t) => /please call them/.test(t))).toHaveLength(1);
  });

  it("the live status is checked just before: delivered is dropped and closed, out for delivery waits, collected is closed", async () => {
    const a = await book(), b = await book(), c = await book(), p = await book({ status: "pickup_pending" });
    for (const x of [a, b, c]) await raise(x, "reattempt");
    await raise(p, "pickup_delayed");
    onRefresh = async (id) => { const st = { [a]: "delivered", [b]: "out_for_delivery", [p]: "in_transit" }[id]; if (st) await db.update(S).set({ status: st, ...(st === "delivered" ? { deliveredAt: NOW } : {}) }).where(eq(S.id, id)); };
    expect(await send()).toEqual(["sent"]);
    expect(sent[0].subject).toContain("1 shipment,");
    expect(sent[0].text).toContain((await esc(c)).awb);
    expect((await esc(a)).status).toBe("closed"); expect((await esc(p)).status).toBe("closed");
    expect((await esc(b)).status).toBe("draft");
    expect((await db.select().from(M).where(eq(M.status, "held"))).map((m) => m.escalationId)).toEqual([(await esc(b)).id]);
  });

  it("everything solved: no mail at all", async () => {
    const a = await book(); await raise(a, "reattempt");
    await db.update(S).set({ status: "delivered", deliveredAt: NOW }).where(eq(S.id, a));
    expect(await send()).toEqual(["nothing"]); expect(sent).toHaveLength(0); expect((await esc(a)).status).toBe("closed");
  });

  it("a pickup that is not due yet is not complained about; the newest wish counts", async () => {
    const p = await book({ status: "pickup_pending", createdAt: ist("2026-12-29T19:00") });
    await raise(p, "pickup_delayed");
    expect((await D.collectDigests(NOW))[0]).toMatchObject({ entries: [], later: [expect.any(String)] });
    const r = await book(); await raise(r, "reattempt"); await raise(r, "rto_request");
    const [d] = await D.collectDigests(NOW);
    expect(d.entries.map((x) => x.row.lines.map((l) => l.issue))).toEqual([["rto_request"]]);
  });

  it("a cancellation comes first; the customer's solved ticket ends a complaint", async () => {
    const a = await book(), c = await book({ status: "pickup_pending" });
    await db.insert(T).values({ id: "t1", orgId: "org", number: "VT1", category: "shipment", subject: "x", status: "open", shipmentId: a });
    await raise(a, "reattempt"); expect(await mailCancel(c)).toBe("waits");
    const [d] = await D.collectDigests(NOW);
    expect(d.entries.map((x) => x.row.lines[0].issue)).toEqual(["cancel_request", "reattempt"]);
    expect(cancelMail((await shipmentFacts(c))!).body).toContain("cancel");
    await db.update(T).set({ status: "resolved" }).where(eq(T.id, "t1"));
    expect((await D.collectDigests(NOW))[0].entries).toHaveLength(1);
  });

  it("weight dispute and refund: recorded as sent, the refund is asked again only after three days", async () => {
    const w = await book({ status: "delivered" });
    await db.insert(schema.weightDisputes).values({ id: "w1", orgId: "org", shipmentId: w, declaredGrams: 2000, carrierGrams: 5000, revisedChargeableGrams: 5000, chargePaise: 100, deadlineAt: NOW, status: "disputed", evidence: [{ by: "seller" }] });
    await raise(w, "weight_dispute");
    const r = await book({ bookingStatus: "cancelled", status: "cancelled" });
    await db.insert(schema.pricingSettings).values({ key: "partner_refund_check", value: { last: { at: NOW.toISOString(), sources: [], due: [{ shipmentId: r, orderId: r.replace("s", "o"), orgId: "org", provider: "velocity", awb: "X", orderNumber: "Y", paise: 5900 }] } } });
    expect(await send()).toEqual(["sent"]);
    expect(sent).toHaveLength(1); expect(sent[0].text).toContain("You billed 5.00 kg, the booked weight is 2.00 kg"); expect(sent[0].text).toMatch(/shipping charge of ₹59/);
    const [d] = await db.select().from(schema.weightDisputes);
    expect((d.evidence as Array<{ by: string }>).map((e) => e.by)).toEqual(["seller", "vishwaship"]);
    expect((await D.collectDigests(new Date(NOW.getTime() + 3600_000))).flatMap((x) => x.entries)).toHaveLength(0);
  });

  it("the mailbox refuses: nothing is marked as sent, the same mail is tried again", async () => {
    const a = await book(); await raise(a, "reattempt"); broken = true;
    expect(await send()).toEqual(["retry"]); expect((await esc(a)).lastSentAt).toBeNull();
    broken = false;
    expect(await send()).toEqual(["sent"]); expect(sent).toHaveLength(1);
    // a new problem of the same category waits for tomorrow, another category still goes today
    await raise(await book(), "reattempt"); await raise(await book(), "rto_request");
    expect(await send()).toEqual(["sent"]); expect(sent.map((m) => /Vishwaship (\w+)/.exec(m.subject)![1])).toEqual(["Delivery", "RTO"]);
    await db.delete(M).where(like(M.dedupeKey, "%:rto"));
    expect(await db.select().from(M).where(eq(M.kind, "partner_digest"))).toHaveLength(1);
  });
});

it("a parcel in two of the mails is counted as one reminder a day", async () => {
  const a = await book(); await raise(a, "reattempt"); await raise(a, "weight_dispute"); await send();
  sent.length = 0; await send(new Date(NOW.getTime() + 86_400_000));
  expect(sent).toHaveLength(2); expect((await esc(a)).followUps).toBe(1);
});

describe("the answer", () => {
  const mail = (o: Partial<Parameters<typeof A.handlePartnerMail>[1]>) => ({ uid: 1, messageId: "<r1@velocity.in>", inReplyTo: null, references: [], from: "agent@velocity.in", subject: "", text: "", ...o });
  async function two() {
    const a = await book(), b = await book();
    await raise(a, "reattempt"); await raise(b, "reattempt"); await send();
    return { a: await esc(a), b: await esc(b), re: `Re: ${sent[0].subject}`, id: sent[0].messageId };
  }
  const work = async () => { for (const j of await jobs("support.digest_reply")) await D.digestReplyPart(j.payload as never); };

  it("each AWB gets its own words on its own complaint, once, and nobody reads about another customer", async () => {
    const { a, b, re } = await two();
    const m = mail({ subject: re, text: `${a.awb} - out for delivery today\n${b.awb} - consignee refused` });
    expect(await A.handlePartnerMail("mb", m)).toBe(true);
    expect(await A.handlePartnerMail("mb2", { ...m, uid: 9 })).toBe(false); // the copy in our second mailbox
    await work(); await work();
    const got = async (id: string) => (await db.select().from(M).where(eq(M.escalationId, id))).filter((x) => x.kind === "partner_reply").map((x) => x.body);
    expect(await got(a.id)).toEqual([`${a.awb} - out for delivery today`]); expect(await got(b.id)).toEqual([`${b.awb} - consignee refused`]);
    for (const x of await db.select().from(schema.ticketMessages)) expect(x.body.includes(a.awb) && x.body.includes(b.awb)).toBe(false);
  });
  it("found by In-Reply-To or by our reference in the quoted text as well", async () => {
    const { a, re, id } = await two();
    expect(await A.handlePartnerMail("mb", mail({ messageId: "<r2>", subject: "Ticket 5", inReplyTo: id, text: `${a.awb} delivered` }))).toBe(true);
    expect(await A.handlePartnerMail("mb", mail({ messageId: "<r3>", subject: "Ticket 6", text: `${a.awb} delivered\n\nRef ${/VSD-\w+/.exec(re)![0]}\n\nDear Team` }))).toBe(true);
    expect(await jobs("support.digest_reply")).toHaveLength(2);
  });
  it("no AWB in it: staff read it, no customer hears anything", async () => {
    const { re } = await two();
    await db.delete(schema.staffAlerts);
    expect(await A.handlePartnerMail("mb", mail({ subject: re, text: "Noted, checking." }))).toBe(true);
    expect(await jobs("support.digest_reply")).toHaveLength(0);
    expect((await db.select().from(schema.staffAlerts)).map((x) => x.title)).toEqual([expect.stringContaining("without an AWB")]);
    await A.handlePartnerMail("mb", mail({ messageId: "<auto>", subject: re, text: "Your request has been received. Ticket #12 created." }));
    expect(await db.select().from(schema.staffAlerts)).toHaveLength(1);
  });
  it("an unknown sender changes nothing; a [VSE-…] mail goes the old way", async () => {
    const { a, re } = await two();
    await A.handlePartnerMail("mb", mail({ from: "x@evil.com", subject: re, text: `${a.awb} dispute accepted` }));
    expect(await jobs("support.digest_reply")).toHaveLength(0);
    await A.handlePartnerMail("mb", mail({ messageId: "<r5>", subject: `Re: x [${a.ref}]`, text: "Done" }));
    expect((await db.select().from(M).where(like(M.dedupeKey, "in:%"))).map((x) => x.escalationId)).toEqual([a.id]);
  });
});
