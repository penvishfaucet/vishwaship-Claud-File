import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { BOXES, type BoxKey, boxFromText, boxOf } from "@/lib/simple-crm";

// Simple CRM (owner 2026-12-18): nine boxes, moves, Excel round trip, accounts without a lead, the fresh start.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));

const s360 = await import("./core");
const simple = await import("./simple");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const staff = (id: string, name: string, role: "sales" | "owner") => db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });
const get = async (id: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id)))[0];
let n = 0;
const lead = async (v: Partial<typeof schema.crmLeads.$inferInsert> = {}) => {
  const id = `lead_t${++n}`;
  await db.insert(schema.crmLeads).values({ id, name: `Lead ${n}`, mobile: `98100${String(10000 + n)}`, source: "meta_form", ...v });
  return id;
};
const org = async (id: string, kyc: "not_started" | "pending" | "approved", mobile?: string) => {
  await db.insert(schema.orgs).values({ id, name: id, businessName: `Biz ${id}`, kycStatus: kyc });
  await db.insert(schema.users).values({ id: `u_${id}`, kind: "customer", name: `Owner ${id}`, orgId: id, email: `${id}@example.test`, mobile: mobile ?? null });
};
async function boxAll(): Promise<Record<string, BoxKey>> {
  const out: Record<string, BoxKey> = {};
  for (const b of BOXES) for (const r of (await simple.boxList(owner, b.key, { page: 1 })).rows) out[r.id] = b.key;
  return out;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await staff("u_owner", "Owner", "owner"); await staff("u_ravi", "Ravi Kumar", "sales");
});

describe("box rules", () => {
  it("boxOf: account facts first, then step and salesman", () => {
    const f = (x: Partial<Parameters<typeof boxOf>[0]>) => boxOf({ stage: "new", assigned: false, lostReason: null, account: null, ...x });
    expect(f({})).toBe("ready");
    expect(f({ stage: "follow_up" })).toBe("ready");
    expect(f({ assigned: true })).toBe("first_call");
    expect(f({ assigned: true, stage: "follow_up" })).toBe("need_call");
    expect(f({ assigned: true, stage: "interested" })).toBe("potential");
    expect(f({ stage: "closed", lostReason: "not_interested" })).toBe("not_interested");
    expect(f({ stage: "closed", lostReason: "invalid" })).toBe("junk");
    expect(f({ stage: "closed", account: { kycApproved: false, recharged: false, booked: false } })).toBe("kyc_pending");
    expect(f({ account: { kycApproved: true, recharged: true, booked: false } })).toBe("kyc_done");
    expect(f({ account: { kycApproved: true, recharged: true, booked: true } })).toBe("converted");
    expect(boxFromText(" need ANOTHER call ")).toBe("need_call");
    expect(boxFromText("Ready to Assign")).toBe("ready");
    expect(boxFromText("nonsense")).toBeNull();
  });

  it("the SQL puts every lead in exactly the box boxOf says, and counts match", async () => {
    await org("org_kp", "pending"); await org("org_kd", "approved"); await org("org_cv", "approved");
    await db.insert(schema.recharges).values({ id: "rc_cv", orgId: "org_cv", amountPaise: 50000, status: "credited", method: "upi" });
    await client.exec(`set session_replication_role = replica;
      insert into shipments (id, org_id, order_id, provider_account_id, provider, carrier_code, carrier_name, service_name, booking_status, quote_id, sell_paise, cost_paise, chargeable_weight_grams, status)
      values ('sh_cv', 'org_cv', 'ord_x', 'pa', 'p', 'c', 'C', 'S', 'confirmed', 'q', 100, 90, 500, 'booked');
      set session_replication_role = origin;`);
    const want: Record<string, BoxKey> = {
      [await lead()]: "ready",
      [await lead({ assignedTo: "u_ravi" })]: "first_call",
      [await lead({ assignedTo: "u_ravi", stage: "follow_up" })]: "need_call",
      [await lead({ assignedTo: "u_ravi", stage: "potential" })]: "potential",
      [await lead({ stage: "closed", lostReason: "not_interested" })]: "not_interested",
      [await lead({ stage: "closed", lostReason: "junk" })]: "junk",
      [await lead({ orgId: "org_kp", stage: "interested" })]: "kyc_pending",
      [await lead({ orgId: "org_kd", stage: "recharge_pending" })]: "kyc_done",
      [await lead({ orgId: "org_cv", stage: "converted" })]: "converted",
    };
    const got = await boxAll();
    for (const [id, b] of Object.entries(want)) expect([id, got[id]]).toEqual([id, b]);
    const counts = await simple.boxCounts(owner);
    for (const b of BOXES) expect(counts[b.key]).toBe(Object.values(got).filter((x) => x === b.key).length);
    expect(got[Object.keys(want)[0]]).toBe("ready");
  });
});

describe("moves", () => {
  it("salesman: after the first call he picks one of four boxes; Need another call sets a follow-up", async () => {
    const id = await lead({ assignedTo: "u_ravi" });
    expect(await simple.moveToBox(ravi, id, "need_call")).toBe("need_call");
    const l = await get(id);
    expect(l.stage).toBe("follow_up");
    expect(l.nextFollowUpAt).not.toBeNull();
    expect(await simple.moveToBox(ravi, id, "potential")).toBe("potential");
    expect(await simple.moveToBox(ravi, id, "not_interested", { note: "uses Delhivery" })).toBe("not_interested");
    expect((await get(id)).status).toBe("not_interested");
    expect(await simple.moveToBox(ravi, id, "junk")).toBe("junk");
    // history kept on the timeline
    const acts = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.leadId, id));
    expect(acts.filter((x) => x.kind === "status").length).toBeGreaterThanOrEqual(4);
  });

  it("only owner / manager sends back to Ready to Assign; nobody sets an account box; salesman cannot touch others' leads", async () => {
    const id = await lead({ assignedTo: "u_ravi", stage: "follow_up" });
    await expect(simple.moveToBox(ravi, id, "ready")).rejects.toThrow(/owner or a sales manager/);
    expect(await simple.moveToBox(owner, id, "ready")).toBe("ready");
    const l = await get(id);
    expect([l.assignedTo, l.stage]).toEqual([null, "new"]);
    await expect(simple.moveToBox(owner, id, "converted")).rejects.toThrow(/customer's account/);
    await expect(simple.moveToBox(ravi, id, "potential")).rejects.toThrow();
    await org("org_m", "pending");
    const acc = await lead({ orgId: "org_m", stage: "interested" });
    await expect(simple.moveToBox(owner, acc, "junk")).rejects.toThrow(/has an account/);
    // a salesman sees only his own leads in the boxes
    const c = await simple.boxCounts(ravi);
    expect(c.ready).toBe(0);
  });
});

describe("Excel", () => {
  it("download → choose box / salesman → upload applies only changed rows, with errors per row", async () => {
    const a = await lead({ name: "Excel Assign" });
    const b = await lead({ name: "Excel Junk", assignedTo: "u_ravi" });
    const { buf, count } = await simple.excelDownload(owner);
    expect(count).toBeGreaterThan(5);
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.getWorksheet("Leads")!;
    const col: Record<string, number> = {};
    ws.getRow(1).eachCell((c, i) => { col[String(c.value)] = i; });
    expect(ws.getRow(2).getCell(col["Move to box"]).dataValidation?.type).toBe("list");
    let bad = 0;
    ws.eachRow((r, i) => {
      if (i === 1) return;
      const key = r.getCell(col["Key (do not change)"]).text;
      if (key === a) r.getCell(col["Assign to salesman"]).value = "Ravi Kumar";
      if (key === b) { r.getCell(col["Move to box"]).value = "Junk lead"; r.getCell(col["Note"]).value = "wrong number"; }
      if (!bad && key !== a && key !== b && r.getCell(col["Box now"]).text === "Converted") { r.getCell(col["Move to box"]).value = "Converted"; bad = i; }
    });
    expect(bad).toBeGreaterThan(0);
    const res = await simple.excelUpload(owner, (await wb.xlsx.writeBuffer()) as ArrayBuffer);
    expect([res.assigned, res.moved, res.errors.length]).toEqual([1, 1, 1]);
    expect(res.errors[0].row).toBe(bad);
    expect((await get(a)).assignedTo).toBe("u_ravi");
    expect([(await get(b)).stage, (await get(b)).lostReason]).toEqual(["closed", "junk"]);
    await expect(simple.excelDownload(ravi)).rejects.toThrow(/owner or a sales manager/);
    await expect(simple.excelUpload(owner, new TextEncoder().encode("not excel").buffer as ArrayBuffer)).rejects.toThrow(/Excel/);
  });
});

describe("accounts and fresh start", () => {
  it("an account without a lead gets one; an open lead with the same mobile is linked instead", async () => {
    await org("org_nolead", "not_started", "+91 99999 11111");
    const open = await lead({ mobile: "9888822222", stage: "potential", assignedTo: "u_ravi" });
    await org("org_samemob", "pending", "9888822222");
    const r = await simple.linkAccounts();
    expect(r.linked).toBe(1);
    expect((await get(open)).orgId).toBe("org_samemob");
    const made = (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.orgId, "org_nolead")))[0];
    expect(made.mobile).toBe("9999911111");
    expect((await simple.linkAccounts()).added).toBe(0);
  });

  it("migration 0122: open leads without an account go back to Ready to Assign, history kept, others untouched", async () => {
    const open = await lead({ assignedTo: "u_ravi", stage: "follow_up", nextFollowUpAt: new Date(Date.now() + 86400_000), callAttempts: 2 });
    const closed = await lead({ assignedTo: "u_ravi", stage: "closed", lostReason: "not_interested" });
    await org("org_fs", "pending");
    const withAcc = await lead({ assignedTo: "u_ravi", stage: "interested", orgId: "org_fs" });
    const sqlText = readFileSync("./migrations/0122_crm_fresh_start.sql", "utf8");
    for (const st of sqlText.split("--> statement-breakpoint")) await client.exec(st);
    const o = await get(open);
    expect([o.stage, o.status, o.assignedTo, o.nextFollowUpAt, o.callAttempts]).toEqual(["new", "new", null, null, 2]);
    expect((await get(closed)).stage).toBe("closed");
    expect((await get(withAcc)).assignedTo).toBe("u_ravi");
    const act = (await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.id, `act_fresh_${open}`)))[0];
    expect(act.body).toContain("Follow-up, Ravi Kumar");
    // rollback gives the old step and salesman back
    for (const st of readFileSync("./migrations/rollback/0122_crm_fresh_start.down.sql", "utf8").split(";").filter((x) => x.trim())) await client.exec(st);
    const back = await get(open);
    expect([back.stage, back.assignedTo]).toEqual(["follow_up", "u_ravi"]);
    expect(back.nextFollowUpAt).not.toBeNull();
  });
});
