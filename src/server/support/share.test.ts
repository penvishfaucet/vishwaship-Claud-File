import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { shareMessage, shareSubject } from "@/lib/support-share";
import type { OutMail } from "@/server/support-agent/mailbox";
import type { SupportActor } from "./boxes";

// "Send to partner" on real Postgres semantics; only the mail server is faked.
const db = drizzle(new PGlite(), { schema });
let broken = false;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ status: "sent" }) }));
const A = await import("@/server/support-agent/agent");
const MB = await import("@/server/support-agent/mailbox");
const { handleDigestReply } = await import("@/server/support-agent/digest");
const X = await import("./share");
const sent: OutMail[] = [];
MB.__setMailFactory({ transport: () => ({ verify: async () => undefined, send: async (m) => { if (broken) throw new Error("limit reached"); sent.push(m); } }), inbox: () => null });
const S = schema.shipments, T = schema.tickets, M = schema.supportAgentMessages, E = schema.partnerEscalations, J = schema.jobs;
const NOW = new Date("2026-12-31T19:00:00+05:30"), old = new Date("2026-12-28T09:00:00+05:30");
const own: SupportActor = { userId: "own", name: "Owner", role: "owner", canWrite: true, canAssign: true, only: null };
const sales: SupportActor = { ...own, userId: "s1", canAssign: false, only: ["pickup"] };
let n = 0;
async function ticket(box: string | null, s: Partial<typeof S.$inferInsert> | null, t: Partial<typeof T.$inferInsert> = {}) {
  const i = ++n;
  if (s) {
    await db.insert(schema.orders).values({ id: `o${i}`, orgId: "org", orderNumber: `VS-${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 1000, consignee: { name: "Ravi", mobile: "9876543210", city: "Jaipur", pincode: "302001" }, pickupSnapshot: { city: "Haridwar", pincode: "249403" }, status: "booked" });
    await db.insert(S).values({ id: `s${i}`, orgId: "org", orderId: `o${i}`, providerAccountId: "p", provider: "velocity", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB700${i}`, bookingStatus: "confirmed", status: "pickup_pending", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500, createdAt: old, ...s });
  }
  await db.insert(T).values({ id: `t${i}`, orgId: "org", number: `VT${i}`, category: "pickup", subject: "x", box, shipmentId: s ? `s${i}` : null, createdAt: old, ...t });
  return `AWB700${i}`;
}
const mail = (awbs: string[], o = {}) => ({ cid: `cid-${++n}-xxxx`, box: "pickup" as const, provider: "velocity", awbs, to: "care@velocity.in", cc: "", subject: "Pickup issues", body: "Dear Team, please collect.", ...o });

beforeAll(async () => {
  await import("exceljs"); // slow the first time it is loaded
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "Shree", businessName: "Shree Traders" });
  await MB.saveMailbox(null, { label: "G", email: "owner@gmail.com", displayName: "V", kind: "gmail", password: "abcd efgh ijkl mnop" }, "own");
  await A.saveContact({ provider: "velocity", to: "care@velocity.in", cc: "boss@velocity.in" }, "own");
  await A.saveAgentSettings({ enabled: true, mode: "auto", copyEmails: ["me@vishwaship.in"], accountEmails: { velocity: "acc@x.in" } }, "own");
});
beforeEach(async () => { sent.length = 0; broken = false; for (const t of [M, E, schema.ticketMessages, T, J, schema.staffAlerts]) await db.delete(t); await db.delete(S); await db.delete(schema.orders); });

describe("send to partner", () => {
  it("lists the open AWBs of a box per partner, one line per parcel", async () => {
    const a = await ticket("pickup", {}), b = await ticket("pickup", { provider: "shipmozo" }), c = await ticket("pickup", {});
    await ticket("ndr", { status: "ndr" }); await ticket("pickup", {}, { status: "resolved" }); await ticket("pickup", null);
    await db.insert(T).values({ id: "twin", orgId: "org", number: "VTX", category: "pickup", subject: "again", box: "pickup", awb: a });
    const d = await X.shareData(own, "pickup", NOW);
    expect(d.rows.map((r) => r.awb).sort()).toEqual([a, b, c].sort());
    expect(d.partners.map((p) => [p.key, p.label])).toEqual([["velocity", "Velocity"], ["shipmozo", "Shipmozo"]]);
    expect(d.partners[0]).toMatchObject({ to: ["care@velocity.in"], cc: ["boss@velocity.in", "me@vishwaship.in"] });
    expect(d.without).toBe(1);
    expect((await X.shareData(own, "all", NOW)).rows).toHaveLength(4);
  });

  it("does not tick what the tracking says is over, or a pickup that is not due yet", async () => {
    await ticket("pickup", {}); await ticket("pickup", { status: "in_transit" }); await ticket("pickup", { createdAt: new Date("2026-12-31T17:00:00+05:30") }); await ticket("delivery", { status: "delivered" }); await ticket("not_received", { status: "delivered" });
    expect((await X.shareData(own, "all", NOW)).rows.map((r) => r.skip).sort()).toEqual(["Already picked up", "Pickup not due yet", "Shows Delivered now", null, null].sort());
  });

  it("a ticket older than its booking counts the days from the booking", async () => {
    await ticket("pickup", {}, { createdAt: new Date("2026-12-20T09:00:00+05:30") });
    expect((await X.shareData(own, "pickup", NOW)).rows[0].daysOpen).toBe(3);
  });

  it("a person with only some boxes sees only those and cannot mail", async () => {
    const a = await ticket("pickup", {}); await ticket("cod", { status: "delivered" });
    const d = await X.shareData(sales, "all", NOW);
    expect(d.rows.map((r) => r.awb)).toEqual([a]);
    expect(d).toMatchObject({ canMail: false, from: null }); expect(d.partners[0].to).toEqual([]);
    expect(await X.shareMail(sales, mail([a]), NOW)).toMatchObject({ ok: false });
    expect(await X.shareExcel(sales, { box: "cod" }, NOW)).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("the message: WhatsApp bold, mail plain with our account, no customer name or phone", async () => {
    await ticket("pickup", {}); await ticket("ndr", { status: "ndr" });
    const { rows } = await X.shareData(own, "all", NOW);
    const wa = shareMessage(rows, { partner: "Velocity", kind: "wa" }), m = shareMessage(rows, { partner: "Velocity", kind: "mail", account: "Our registered email ID: acc@x.in" });
    expect(wa).toContain("*Pickup issues (1)*"); expect(wa).toContain("*NDR issues (1)*"); expect(m).not.toContain("*"); expect(m).toContain("acc@x.in");
    for (const r of rows) { expect(wa).toContain(r.awb); expect(m).toContain(r.awb); }
    expect(wa + m).not.toMatch(/Shree|9876543210|Ravi/);
    expect(shareSubject(rows.slice(0, 1), NOW)).toBe("Vishwaship Pickup issues: 1 shipment, 31 Dec 2026");
  });

  it("the Excel has one sheet per partner and keeps the AWB as text", async () => {
    const a = await ticket("pickup", { awb: "23953315813651" }); void a; await ticket("pickup", { provider: "shipmozo" });
    const f = await X.shareExcel(own, { box: "pickup" }, NOW);
    expect(f!.name).toBe("vishwaship-pickup-all-partners-2026-12-31.xlsx");
    const wb = new (await import("exceljs")).default.Workbook(); await wb.xlsx.load(f!.data);
    expect(wb.worksheets.map((w) => w.name).sort()).toEqual(["Shipmozo", "Velocity"]);
    expect(wb.getWorksheet("Velocity")!.getRow(2).getCell(1).value).toBe("23953315813651");
    expect(JSON.stringify(wb.worksheets.map((w) => w.getSheetValues()))).not.toMatch(/Shree|9876543210/);
  });

  it("one mail with the chosen AWBs, the Excel and the owner's copy; the same click never sends twice", async () => {
    const a = await ticket("pickup", {}); await ticket("pickup", {});
    const q = mail([a]);
    expect(await X.shareMail(own, q, NOW)).toEqual({ ok: true, count: 1 });
    expect(await X.shareMail(own, q, NOW)).toEqual({ ok: true, count: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ["care@velocity.in"], cc: ["me@vishwaship.in"] });
    expect(sent[0].subject).toMatch(/^Pickup issues \[VSD-[A-Z0-9]{6}\]$/);
    const wb = new (await import("exceljs")).default.Workbook(); await wb.xlsx.load(sent[0].attachments![0].content as never);
    expect(wb.worksheets[0].rowCount).toBe(2);
    expect((await X.shareData(own, "pickup")).partners[0].mailedAt).not.toBeNull();
  });

  it("a mail that did not leave says so, and a new try works", async () => {
    const a = await ticket("pickup", {}); broken = true;
    expect(await X.shareMail(own, mail([a]), NOW)).toMatchObject({ ok: false, error: expect.stringContaining("limit reached") });
    broken = false;
    expect(await X.shareMail(own, mail([a]), NOW)).toMatchObject({ ok: true });
    expect(await X.shareMail(own, mail(["NOPE"]), NOW)).toMatchObject({ ok: false });
    expect(await X.shareMail(own, mail([a], { to: "nobody" }), NOW)).toMatchObject({ ok: false });
    expect(sent).toHaveLength(1);
  });

  it("the partner's answer reaches the running complaint of its AWB", async () => {
    const a = await ticket("pickup", {});
    await db.insert(E).values({ id: "e1", ref: "VSE-AAAAAA", shipmentId: `s${n}`, awb: a, provider: "velocity", ticketId: `t${n}`, issueType: "pickup_delayed", status: "awaiting_reply", subject: "Pickup", createdBy: "x" });
    await X.shareMail(own, mail([a]), NOW);
    const box = (await db.select().from(M).where(like(M.dedupeKey, "share:%")))[0];
    expect(await handleDigestReply(box.mailboxId!, { uid: 1, messageId: "<r1@v>", inReplyTo: box.messageId, references: [], from: "care@velocity.in", subject: `Re: ${box.subject}`, text: `${a} - picked up today, 4 PM\n\n> Ref` })).toBe(true);
    const jobs = await db.select().from(J).where(eq(J.queue, "support.digest_reply"));
    expect(jobs).toHaveLength(1); expect(JSON.stringify(jobs[0].payload)).toContain("picked up today");
  });
});
