import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on in-memory PGlite: the "delivery failed" mail to the customer and Shipmozo's NDR report.
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const client = new PGlite();
const db = drizzle(client, { schema });
const sent: Array<{ to: string; cc?: string[]; subject: string; text: string }> = [];
let failNext = false;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/email/transport", () => ({
  deliver: async (m: { to: string; subject: string; text: string }) => { if (failNext) { failNext = false; return { ok: false, error: "busy", retryable: true }; } sent.push(m); return { ok: true, providerId: "x" }; },
  senderVerification: async () => ({ status: "verified" }),
}));
const { ndrReason, ndrHint, sendNdrMail } = await import("./client-mail");
const { applyReport, isGenuineShipmozo, reportRows, syncShipmozoNdrReport, shipmozoReportStatus } = await import("./shipmozo-report");
const { openNdrCase } = await import("./service");
const { encryptJson } = await import("@/server/security/crypto");

let n = 0;
async function parcel(a: { status?: string; raw?: string; remark?: string; at?: Date; provider?: string } = {}) {
  const i = ++n, id = `s${i}`, awb = `3129331878${1000 + i}`;
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: "org1", orderNumber: `VS-${i}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 50000, consignee: { name: "Lata", mobile: "9876543210", line1: "SECRET STREET", city: "Darjeeling", state: "West Bengal", pincode: "734101" }, status: "booked" });
  await db.insert(schema.shipments).values({ id, orgId: "org1", orderId: `o${i}`, providerAccountId: "pa", provider: a.provider ?? "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "2Kg", awb, bookingStatus: "confirmed", pickupStatus: "picked_up", status: a.status ?? "ndr", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
  if (a.raw !== undefined) await scan(id, "ndr", a.raw, a.at ?? new Date(), a.remark);
  return { id, awb };
}
const scan = (id: string, status: string, rawStatus: string, occurredAt: Date, remark?: string) => db.insert(schema.shipmentEvents).values({ id: `e${++n}`, shipmentId: id, status, rawStatus, remark, occurredAt, dedupeKey: `d${n}`, source: "poll" } as typeof schema.shipmentEvents.$inferInsert);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org1", name: "Asha", businessName: "Asha Traders" });
  await db.insert(schema.users).values({ id: "u1", orgId: "org1", kind: "customer", name: "Asha", email: "asha@example.com", role: "client_owner" } as typeof schema.users.$inferInsert);
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "shipmozo", category: "shipping", label: "Shipmozo", status: "enabled" });
}, 60_000);
beforeEach(() => { sent.length = 0; });

describe("reason in plain words", () => {
  it("reads the reasons of the real report", () => {
    expect(ndrReason("Consignee Unavailable")).toMatchObject({ reason: "Receiver not available", known: true });
    expect(ndrReason("Code Mismatch").reason).toBe("Delivery code (OTP) did not match");
    expect(ndrReason("Maximum attempts reached").reason).toBe("Courier has finished its delivery attempts");
    expect(ndrReason("Undelivered").known).toBe(false);
    expect(ndrReason("").known).toBe(false);
    expect(ndrHint("Address problem — wrong or incomplete")).toMatch(/address/);
  });
});

describe("mail to the customer", () => {
  it("has the AWB and the reason, once per failed attempt, never the street address or the partner's name", async () => {
    const p = await parcel({ raw: "Consignee Unavailable" });
    expect((await sendNdrMail(p.id)).status).toBe("sent");
    expect((await sendNdrMail(p.id)).status).toBe("duplicate");
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("asha@example.com");
    expect(sent[0].subject).toContain(p.awb);
    expect(sent[0].text).toContain("Reason: Receiver not available");
    expect(sent[0].text).toContain("Courier's words: Consignee Unavailable");
    expect(sent[0].text).not.toMatch(/SECRET|shipmozo|\{\{/i);
    await scan(p.id, "ndr", "Refused by consignee", new Date(Date.now() + 86400_000));
    expect((await sendNdrMail(p.id)).status).toBe("sent"); // the next failed attempt
  });
  it("is not sent for a parcel that is delivered by now, or for an old scan read late", async () => {
    expect((await sendNdrMail((await parcel({ status: "delivered", raw: "x" })).id)).status).toBe("skipped");
    expect((await sendNdrMail((await parcel({ raw: "Consignee Unavailable", at: new Date(Date.now() - 10 * 86400_000) })).id)).status).toBe("skipped");
  });
  it("a failed mail is tried again", async () => {
    const p = await parcel({ raw: "Consignee Unavailable" });
    failNext = true;
    expect((await sendNdrMail(p.id)).status).toBe("failed");
    expect((await sendNdrMail(p.id)).status).toBe("sent");
  });
  it("the portal notice carries the reason too", async () => {
    const p = await parcel({ raw: "Consignee Unavailable" });
    await openNdrCase(p.id);
    const a = await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.kind, "ndr"));
    expect(a.some((x) => x.title.includes(p.awb) && x.title.includes("Receiver not available"))).toBe(true);
  });
});

const HEAD = "Order ID,Order Date,User Email,Customer Name,Customer Phone,Customer Address Line 1,Customer Address Line 1,Customer City,Customer State,Customer Pincode,Product Name,Payment Type,Invoice Amount,COD Amount,Courier,AWB Number,Courier Status,Reason";
const HEAD2 = HEAD.replace("Courier,AWB Number", "Courier AWB Number"); // the preview does not show whether these are one column
const csv = (rows: Array<[string, string]>, head = HEAD) => [head, ...rows.map(([awb, why]) => `#1,1 Dec 2026,a@b.c,X,1,"H No 1, Lane 9",,Goa,Goa,403004,CLOTH,Prepaid,5000,,${head === HEAD ? `Delhivery,${awb}` : awb},Undelivered,${why}`)].join("\r\n");

describe("Shipmozo's NDR report", () => {
  it("rows are read by column name", () => {
    for (const h of [HEAD, HEAD2]) expect(reportRows(csv([["31293318787590", "Consignee Unavailable"]], h))).toEqual([{ awb: "31293318787590", status: "Undelivered", reason: "Consignee Unavailable" }]);
    expect(reportRows("a,b\n1,2")).toEqual([]);
  });
  it("only Shipmozo's signed mail counts", () => {
    const ok = "mx.google.com; dkim=pass header.i=@mb.maildesq.com header.s=x header.b=y; dkim=pass header.i=@amazonses.com; spf=pass smtp.mailfrom=1@ap-south-1.amazonses.com";
    expect(isGenuineShipmozo("hello@mb.maildesq.com", [ok])).toBe(true);
    expect(isGenuineShipmozo("hello@mb.maildesq.com", ["mx.google.com; dkim=fail header.i=@mb.maildesq.com", ok])).toBe(false);
    expect(isGenuineShipmozo("hello@evil.com", [ok])).toBe(false);
  });
  it("tells customers not told yet, refreshes parcels we do not show as failed, never mails 'lost'", async () => {
    const old = await parcel({ raw: "Consignee Unavailable", at: new Date(Date.now() - 10 * 86400_000) });
    const bare = await parcel({ raw: "Undelivered" });
    const told = await parcel({ raw: "Refused by consignee" });
    const moving = await parcel({ status: "in_transit" }), lost = await parcel({ raw: "x" }), done = await parcel({ status: "delivered" });
    const other = await parcel({ raw: "Consignee Unavailable", provider: "velocity" });
    await sendNdrMail(bare.id); await sendNdrMail(told.id); sent.length = 0;
    const refreshed: string[] = [];
    const rows = reportRows(csv([[old.awb, "Consignee Unavailable"], [bare.awb, "Code Mismatch"], [told.awb, "Something else"], [moving.awb, "x"], [lost.awb, "lost"], [done.awb, "x"], [other.awb, "x"]]));
    const r = await applyReport(rows, async (id) => { refreshed.push(id); });
    expect(r).toEqual({ mailed: 2, refreshed: 1, lost: 1, unknown: 1 });
    expect(refreshed).toEqual([moving.id]);
    expect(sent.map((m) => m.subject).join()).toContain(old.awb);
    expect(sent.find((m) => m.subject.includes(bare.awb))!.text).toContain("Delivery code (OTP) did not match");
    expect(sent.some((m) => m.subject.includes(lost.awb))).toBe(false);
    // tomorrow's report has the same rows: nobody is mailed twice
    expect((await applyReport(rows, async () => {})).mailed).toBe(0);
  });
  it("says nothing when the customer already decided", async () => {
    const p = await parcel({ raw: "Consignee Unavailable" });
    await openNdrCase(p.id);
    await db.update(schema.ndrCases).set({ status: "action_requested" }).where(eq(schema.ndrCases.shipmentId, p.id));
    expect((await applyReport([{ awb: p.awb, status: "Undelivered", reason: "Consignee Unavailable" }])).mailed).toBe(0);
  });
  it("reads each mail once, and again when a customer mail failed", async () => {
    await db.insert(schema.supportMailboxes).values({ id: "mb1", label: "Owner", email: "o@gmail.com", displayName: "V", kind: "gmail", secretsEnc: encryptJson({ password: "x" }) });
    const p = await parcel({ raw: "Consignee Unavailable" });
    const reader = async (_m: unknown, _p: string, _s: Date, skip: Set<string>) => skip.has("m1") ? [] : [{ key: "m1", from: "hello@mb.maildesq.com", subject: "Report from Shipmozo", auth: ["mx; dkim=pass header.i=@mb.maildesq.com"], date: new Date(), files: [{ filename: "ndrDeliveryReport.csv", content: Buffer.from(csv([[p.awb, "Consignee Unavailable"]])) }] }];
    failNext = true;
    expect((await syncShipmozoNdrReport({ reader })).ok).toBe(false);
    expect(await syncShipmozoNdrReport({ reader })).toMatchObject({ ok: true, reports: 1, mailed: 1 });
    expect((await syncShipmozoNdrReport({ reader })).message).toBe("No new report");
    expect((await shipmozoReportStatus()).lastReportAt).toBeTruthy();
  });
});
