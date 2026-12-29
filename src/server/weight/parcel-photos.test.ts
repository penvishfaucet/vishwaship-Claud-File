import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
const files = new Map<string, Buffer>();
let session: { orgId: string; userId: string } | null = { orgId: "org_p", userId: "u1" };
let staff = false;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ apiCustomer: async () => session, apiStaff: async () => (staff ? { userId: "s" } : null) }));
vi.mock("@/server/security/rate-limit", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/server/storage", async (o) => ({ ...(await o<object>()),
  putPrivate: async (k: string, b: Buffer) => { files.set(k, b); }, getPrivate: async (k: string) => { const b = files.get(k); if (!b) throw new Error("gone"); return b; }, deleteForever: async (k: string) => { files.delete(k); } }));

const mails: Array<{ to: string; attachments?: Array<{ filename: string }>; vars: Record<string, string> }> = [];
vi.mock("@/server/email/service", () => ({ sendEmail: async (m: (typeof mails)[number]) => { mails.push(m); return { status: "sent" }; } }));

const AI = await import("@/server/support-agent/ai");
const svc = await import("./service");
const pp = await import("./parcel-photos");
const { versionsOf } = await import("@/server/storage");
const { listOrderRows, parseOrderFilters } = await import("@/server/orders/view");
const route = await import("@/app/api/portal/orders/[id]/photos/route");
const dispute = await import("@/app/api/portal/disputes/[id]/route");

const priced = { lines: [{ code: "freight", costPreTax: 10_000, markupEligible: true }], markup: { bps: 2000 }, gstBps: 1800 };
async function parcel(id: string, awb: string, orgId = "org_p") {
  await db.insert(schema.quotes).values({ id: `q_${id}`, orgId, provider: "x", carrierCode: "c", serviceName: "S", mode: "B2C", request: {}, priced, totalPaise: 14_160, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId, orderNumber: `N${id}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, consignee: {}, status: "booked" });
  await db.insert(schema.packages).values({ id: `p_${id}`, orderId: `o_${id}`, count: 1, actualWeightGrams: 1400, lengthMm: 300, breadthMm: 200, heightMm: 100 });
  await db.insert(schema.shipments).values({ id, orgId, orderId: `o_${id}`, providerAccountId: "pa", provider: "x", carrierCode: "c", carrierName: "Courier", serviceName: "S", bookingStatus: "confirmed", status: "booked", awb, quoteId: `q_${id}`, sellPaise: 14_160, costPaise: 10_000, chargeableWeightGrams: 1500, createdAt: new Date(Date.now() - 3600_000) });
}
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0]);
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const add = (id: string, kind: string, bytes = png) => { const fd = new FormData(); fd.set("kind", kind); fd.set("file", new File([bytes], "a.png")); return route.POST(new Request("http://x/", { method: "POST", body: fd }), ctx(`o_${id}`)); };
const reading = (awb: string, kg: number) => ({ labelNumbers: [awb], scales: [{ value: kg, unit: "kg", clear: true }], sizes: [{ length: 30, breadth: 20, height: 10, unit: "cm", clear: true }] });
let calls = 0;
const claude = (a: object | Error) => AI.__setAgentClient({ beta: { messages: { create: async () => { calls++; if (a instanceof Error) throw a; return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(a) }] }; } } } } as never);
const wd = async (id: string) => (await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, id)))[0];
const alerts = async () => (await db.select().from(schema.inAppAlerts)).map((a) => a.title);
const balance = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, "org_p")))[0].postedPaise;
const ev = (d: { evidence: unknown }) => (d.evidence as Array<{ by?: string; auto?: boolean; note?: string; urls?: string[]; claimedGrams?: number }>).find((e) => e.by === "seller");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const o of ["org_p", "org_q"]) { await db.insert(schema.orgs).values({ id: o, name: o, businessName: o }); await db.insert(schema.wallets).values({ id: `w_${o}`, orgId: o }); }
}, 120_000);
beforeEach(() => { session = { orgId: "org_p", userId: "u1" }; staff = false; calls = 0; });

describe("parcel photos", () => {
  it("upload, limits, privacy and the mark on the order", async () => {
    await parcel("s1", "77362698523");
    const row = async (f: Record<string, string> = {}) => (await listOrderRows("org_p", parseOrderFilters(f))).rows.find((r) => r.id === "o_s1");
    expect((await row())?.photos).toEqual({ counts: { weight: 0, size: 0, parcel: 0 }, ask: true });
    expect(await pp.missingPhotoCount("org_p")).toBe(1);
    expect((await add("s1", "weight")).status).toBe(200);
    expect(await row({ photos: "missing" })).toBeTruthy(); // the size photo is still missing
    const r = await (await add("s1", "size")).json();
    expect(r.photos).toHaveLength(2);
    expect(await row({ photos: "missing" })).toBeUndefined();
    expect((await row())?.photos?.counts).toEqual({ weight: 1, size: 1, parcel: 0 });
    expect(await pp.missingPhotoCount("org_p")).toBe(0);
    await add("s1", "parcel"); await add("s1", "parcel");
    expect((await add("s1", "parcel")).status).toBe(409); // two at most
    expect((await add("s1", "other")).status).toBe(422);
    expect((await add("s1", "weight", new TextEncoder().encode("%PDF-1.7 bill")))?.status).toBe(422);
    const url = `http://x/?p=${r.photos[0].id}`;
    expect((await route.GET(new Request(url), ctx("o_s1"))).status).toBe(200);
    session = { orgId: "org_q", userId: "u2" };
    expect((await route.GET(new Request(url), ctx("o_s1"))).status).toBe(404);
    expect((await route.DELETE(new Request(url, { method: "DELETE" }), ctx("o_s1"))).status).toBe(404);
    expect((await add("s1", "weight")).status).toBe(404);
    session = null; expect((await add("s1", "weight")).status).toBe(401);
    staff = true; expect((await route.GET(new Request(url), ctx("o_s1"))).status).toBe(200);
  });

  it("courier charges more, photos prove the booking: disputed for the customer, money moves only when the courier accepts", async () => {
    const before = await balance();
    expect(await svc.raiseWeightDiscrepancy({ shipmentId: "s1", carrierGrams: 3000, source: "api" })).toMatchObject({ status: "created" });
    const d = await wd("s1");
    expect(d.status).toBe("charged");
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "weight.photo_check"))).map((j) => j.payload)).toEqual([{ id: d.id }]);
    claude(reading("77362698523", 1.42));
    expect(await pp.checkPhotosFor(d.id)).toBe("courier_wrong");
    const now = await wd("s1");
    expect(now.status).toBe("disputed");
    expect(ev(now)).toMatchObject({ auto: true, claimedGrams: 1500 });
    expect(ev(now)!.urls).toHaveLength(4);
    expect(ev(now)!.note).toContain("1.42 kg");
    expect((now.calc as { photoCheck: { verdict: string }; walletChargePaise: number })).toMatchObject({ photoCheck: { verdict: "courier_wrong" }, walletChargePaise: d.chargePaise });
    expect(await balance()).toBe(before - d.chargePaise); // still debited until the courier accepts
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "weight.send_dispute")))).toHaveLength(1);
    expect((await alerts()).some((t) => t.startsWith("We raised a weight dispute for you on AWB 77362698523"))).toBe(true);
    expect(await pp.checkPhotosFor(d.id)).toBe("skipped"); // never twice
    expect(calls).toBe(1);
    const [p] = await pp.photosOf("s1");
    expect((await route.DELETE(new Request(`http://x/?p=${p.id}`, { method: "DELETE" }), ctx("o_s1"))).status).toBe(409); // proof stays
  });

  it("photos show more than booked, or cannot be read: no dispute, the customer is told and can still raise it, photos attached", async () => {
    await parcel("s2", "88800011122"); await add("s2", "weight");
    await svc.raiseWeightDiscrepancy({ shipmentId: "s2", carrierGrams: 3000, source: "api" });
    const d = await wd("s2");
    claude(reading("88800011122", 2.95));
    expect(await pp.checkPhotosFor(d.id)).toBe("over_booked");
    expect((await wd("s2")).status).toBe("charged");
    expect((await alerts()).some((t) => t.includes("88800011122") && t.includes("2.95 kg"))).toBe(true);
    const r = await dispute.POST(new Request("http://x/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claimedGrams: 1500, reason: "The courier weight is wrong" }) }), ctx(d.id));
    expect(r.status).toBe(200);
    expect(ev(await wd("s2"))!.urls).toEqual([expect.stringMatching(/^\/api\/portal\/orders\/o_s2\/photos\?p=/)]);
  });

  it("the mail to the courier carries the photos", async () => {
    const cd = await import("./courier-dispute");
    await db.update(schema.shipments).set({ provider: "delhivery_b2b" }).where(eq(schema.shipments.id, "s2"));
    await cd.saveCourierMailSettings({ to: "care@courier.example", cc: "" }, "st");
    mails.length = 0;
    expect(await cd.sendDisputeToCourier((await wd("s2")).id, "st")).toMatchObject({ ok: true });
    expect(mails).toHaveLength(1);
    expect(mails[0].attachments?.map((a) => a.filename)).toEqual(["weight-photo-1.png"]);
    expect(mails[0].vars.photo_links).not.toContain("/api/portal/");
  });

  it("Claude not reachable: tried again, then the customer is asked; without photos nothing is queued", async () => {
    await parcel("s3", "88800011133"); await add("s3", "weight");
    await svc.raiseWeightDiscrepancy({ shipmentId: "s3", carrierGrams: 3000, source: "api" });
    const d = await wd("s3");
    claude(new Error("down"));
    await expect(pp.checkPhotosFor(d.id, 1)).rejects.toThrow();
    expect(await pp.checkPhotosFor(d.id, 4)).toBe("failed");
    expect((await wd("s3")).status).toBe("charged");
    await parcel("s4", "88800011144");
    await svc.raiseWeightDiscrepancy({ shipmentId: "s4", carrierGrams: 3000, source: "api" });
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "weight.photo_check")))).toHaveLength(3);
  });

  it("reminder: one per account and half day, only in the daytime, not when reminders are off", async () => {
    const at = (h: string) => new Date(`${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}T${h}:00+05:30`);
    const all = async (t: Date) => { await db.update(schema.shipments).set({ createdAt: new Date(+t - 3600_000) }); return pp.remindMissingPhotos(t); };
    await parcel("q1", "55500011122", "org_q");
    expect(await all(at("07:00"))).toBe(0);
    expect(await all(at("11:00"))).toBe(2);
    expect(await all(at("11:20"))).toBe(0);
    await db.insert(schema.orgSettings).values({ orgId: "org_q", key: "daily_work", value: { reminders: false } });
    expect(await all(at("15:00"))).toBe(1);
  });

  it("deleted 4 days after delivery; a running dispute keeps them until it is settled", async () => {
    const DAY = 86_400_000, t0 = Date.now();
    await db.update(schema.shipments).set({ status: "delivered", deliveredAt: new Date(t0) });
    await db.update(schema.shipments).set({ status: "in_transit", deliveredAt: null }).where(eq(schema.shipments.id, "s2"));
    await db.delete(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s3"));
    expect(await pp.sweepParcelPhotos(new Date(t0 + 3.9 * DAY))).toBe(0);
    expect(await pp.sweepParcelPhotos(new Date(t0 + 4.1 * DAY))).toBe(1); // s3; s1 is disputed, s2 is on the way
    expect(await pp.photosOf("s1")).toHaveLength(4);
    await db.update(schema.weightDisputes).set({ status: "waived" }).where(eq(schema.weightDisputes.shipmentId, "s1"));
    expect(await pp.sweepParcelPhotos(new Date(t0 + 4.1 * DAY))).toBe(4);
    expect([...files.keys()].every((k) => k.includes("/s2/"))).toBe(true);
    expect(files.size).toBe(1);
    expect(ev(await wd("s1"))).toMatchObject({ urls: [], claimedGrams: 1500 });
  });

  it("finds every stored version of exactly one file", () => {
    const x = "<R><Version><Key>a/b.jpg</Key><VersionId>v1</VersionId></Version><DeleteMarker><Key>a/b.jpg</Key><VersionId>v2</VersionId></DeleteMarker><Version><Key>a/b.jpg2</Key><VersionId>v3</VersionId></Version></R>";
    expect(versionsOf(x, "a/b.jpg")).toEqual(["v1", "v2"]);
  });
});
