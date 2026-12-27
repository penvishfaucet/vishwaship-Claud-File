import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { ownerAlertRings } from "@/lib/owner-alert";

const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
const pushed: Array<{ to: string; tag: string; url: string; title: string }> = [];
let answer: "sent" | "gone" | "failed" = "sent";
vi.mock("@/server/push/web-push", () => ({ sendWebPush: async (s: { endpoint: string }, m: { tag: string; url: string; title: string }) => { pushed.push({ to: s.endpoint, ...m }); return answer; } }));
vi.mock("@/server/email/transport", () => ({ deliver: async () => ({ ok: false, error: "down", retryable: true }), senderVerification: async () => ({ status: "verified", detail: "" }) }));
const A = await import("./owner-alert");
const O = await import("./owner-call");
const dev = (n: string, userId = "own") => A.addDevice({ endpoint: `https://fcm.googleapis.com/${n}`, p256dh: "k", auth: "a", userId, userAgent: "Android" });
const msg = { title: "t", body: "b", url: "/admin/", id: "x" };
const day = new Date("2026-12-28T06:30:00Z"), night = new Date("2026-12-28T20:30:00Z"); // 12 noon, 2 am

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "o1", name: "Shree", businessName: "Shree Traders" });
  await db.insert(schema.users).values([
    { id: "own", kind: "staff", staffRole: "owner", name: "Owner", email: "o@x.in" }, { id: "sales", kind: "staff", staffRole: "sales", name: "S", email: "s@x.in" },
    { id: "u1", orgId: "o1", kind: "customer", name: "Ramesh", email: "r@x.in", mobile: "9811100001" },
  ]);
}, 60_000);
beforeEach(async () => { pushed.length = 0; answer = "sent"; await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, "owner_alert_devices")); });

describe("owner's ringing alert", () => {
  it("rings by day, an ordinary notification at night", async () => {
    expect(ownerAlertRings(new Date("2026-12-28T02:30:00Z"))).toBe(true); // 8:00
    expect(ownerAlertRings(new Date("2026-12-28T16:30:00Z"))).toBe(false); // 22:00
    await dev("a");
    expect(await A.sendOwnerAlert(msg, { now: day })).toBe(1); expect(await A.sendOwnerAlert(msg, { now: night })).toBe(1);
    expect(pushed.map((p) => p.tag)).toEqual(["owner:alert:x", "owner:quiet:x"]);
  });
  it("connected once per phone, two at the same time both stay, only the owner / admin gets it, never without a login check", async () => {
    await Promise.all([dev("a"), dev("b")]); await dev("a"); await dev("c", "sales");
    expect(await A.listDevices()).toHaveLength(3);
    expect(await A.sendOwnerAlert(msg, { now: day })).toBe(2);
    expect(pushed.map((p) => p.to).join()).not.toContain("/c");
    const [first] = await A.listDevices();
    await A.removeDevice(first.id); expect(await A.listDevices()).toHaveLength(2);
    expect(JSON.stringify(await A.listDevices())).not.toContain("fcm.googleapis"); // the page never sees the address
  });
  it("an uninstalled app is dropped; an unreachable push service is tried again", async () => {
    await dev("a"); answer = "failed"; await expect(A.sendOwnerAlert(msg, { now: day })).rejects.toThrow();
    answer = "gone"; expect(await A.sendOwnerAlert(msg, { now: day })).toBe(0); expect(await A.listDevices()).toHaveLength(0);
  });
  it("an upset customer queues one alert that opens the chat, also while the mail is failing and retried", async () => {
    await db.insert(schema.tickets).values({ id: "t1", orgId: "o1", number: "VST-1", category: "chat", subject: "x", status: "open" });
    await db.insert(schema.ticketMessages).values({ id: "m1", ticketId: "t1", authorUserId: "u1", authorKind: "customer", body: "Teen din se pareshan hun" });
    for (let i = 0; i < 2; i++) await expect(O.sendOwnerCall({ reason: "upset", ticketId: "t1" })).rejects.toThrow("down");
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "owner.alert"));
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({ url: "/admin/tickets/?open=t1", body: "Teen din se pareshan hun" });
    expect((jobs[0].payload as { title: string }).title).toContain("Shree Traders");
  });
});
