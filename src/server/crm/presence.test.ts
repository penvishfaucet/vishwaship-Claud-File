import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

// Team Live: online / idle / offline, worked minutes from heartbeats, and the day's calls per salesman.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const P = await import("./presence");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([
    { id: "u_owner", kind: "staff", name: "Tanmay Panchal", email: "o@x.test", staffRole: "owner", active: true },
    { id: "u_ravi", kind: "staff", name: "Ravi Sharma", email: "r@x.test", mobile: "9811111111", staffRole: "sales", active: true },
    { id: "u_fin", kind: "staff", name: "Accounts", email: "f@x.test", staffRole: "finance", active: true },
  ]);
});

describe("presence", () => {
  const now = new Date("2026-12-06T06:30:00Z"); // 12 PM IST
  const min = (m: number) => new Date(now.getTime() - m * 60_000);
  it("online / call pe / idle / offline", () => {
    expect(P.presenceOf({ lastSeenAt: min(1), lastActiveAt: min(1) }, now)).toBe("online");
    expect(P.presenceOf({ lastSeenAt: min(1), lastActiveAt: min(20) }, now)).toBe("idle");
    expect(P.presenceOf({ lastSeenAt: min(30), lastActiveAt: min(30), lastCallAt: min(5) }, now)).toBe("on_call");
    expect(P.presenceOf({ lastSeenAt: min(30), lastActiveAt: min(30) }, now)).toBe("offline");
    expect(P.presenceOf({ lastSeenAt: null, lastActiveAt: null }, now)).toBe("offline");
  });
  it("IST day boundaries", () => {
    expect(P.istDay(new Date("2026-12-05T19:00:00Z"))).toBe("2026-12-06"); // 00:30 IST
    expect(P.dayBounds("2026-12-06").start.toISOString()).toBe("2026-12-05T18:30:00.000Z");
  });
  it("heartbeats count worked minutes once, even with two tabs", async () => {
    const t0 = new Date("2026-12-06T04:00:00Z");
    await P.recordHeartbeat("u_ravi", { path: "/admin/crm/today/", active: true }, t0);
    await P.recordHeartbeat("u_ravi", { path: "/admin/crm/", active: true }, new Date(t0.getTime() + 5_000)); // 2nd tab
    await P.recordHeartbeat("u_ravi", { path: "/admin/crm/", active: true }, new Date(t0.getTime() + 60_000));
    await P.recordHeartbeat("u_ravi", { path: "/admin/crm/", active: false }, new Date(t0.getTime() + 120_000)); // screen open, no work
    const [r] = await db.select().from(schema.staffPresence);
    expect(r).toMatchObject({ day: "2026-12-06", activeMinutes: 2, lastPath: "/admin/crm/" });
    expect(r.firstSeenAt.toISOString()).toBe(t0.toISOString());
  });
});

describe("team day", () => {
  it("only CRM staff, with the day's calls, WhatsApp and the conversation timeline", async () => {
    await db.insert(schema.crmLeads).values([
      { id: "lead_a", name: "Shivam Gupta", mobile: "9030184960", source: "meta_form", status: "follow_up", assignedTo: "u_ravi", nextFollowUpAt: new Date("2026-12-06T05:00:00Z") },
      { id: "lead_b", name: "Asha", mobile: "9811111112", source: "website", status: "new", assignedTo: "u_ravi" },
    ]);
    await db.insert(schema.crmActivities).values([
      { id: "a1", leadId: "lead_a", kind: "call", body: "150 orders/month, Monday call", meta: { outcome: "interested" }, byUserId: "u_ravi", createdAt: new Date("2026-12-06T05:10:00Z") },
      { id: "a2", leadId: "lead_a", kind: "call", body: "", meta: { outcome: "no_answer" }, byUserId: "u_ravi", createdAt: new Date("2026-12-06T04:10:00Z") },
      { id: "a3", leadId: "lead_b", kind: "whatsapp", body: "Hi Asha", meta: {}, byUserId: "u_ravi", createdAt: new Date("2026-12-06T04:20:00Z") },
      { id: "a4", leadId: "lead_b", kind: "call", body: "yesterday", meta: { outcome: "busy" }, byUserId: "u_ravi", createdAt: new Date("2026-12-05T10:00:00Z") },
    ]);
    const team = await P.teamDay("2026-12-06", new Date("2026-12-06T06:30:00Z"));
    expect(team.map((t) => t.name).sort()).toEqual(["Ravi Sharma", "Tanmay Panchal"]); // finance has no CRM
    const ravi = team.find((t) => t.id === "u_ravi")!;
    expect(ravi).toMatchObject({ calls: 2, connected: 1, interested: 1, whatsapp: 1, leadsTouched: 2, openLeads: 2, overdue: 1, untouched: 1, activeMinutes: 2, presence: "offline" });
    expect(ravi.timeline[0]).toMatchObject({ lead: "Shivam Gupta", what: "📞 Baat hui — interested", body: "150 orders/month, Monday call" });
  });
});
