import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { BOXES, type BoxKey, boxFromText, boxOf } from "@/lib/simple-crm";

// Simple CRM (owner 2026-12-18): ten boxes, moves, Excel round trip, accounts without a lead, the fresh start.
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
    for (const lastCall of ["no_answer", "busy", "switched_off"]) expect(f({ assigned: true, stage: "follow_up", lastCall })).toBe("not_connected");
    expect(f({ assigned: true, stage: "follow_up", lastCall: "callback" })).toBe("need_call");
    expect(boxFromText("Called - not connected")).toBe("not_connected");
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
      [await lead({ assignedTo: "u_ravi", stage: "follow_up", lastCallOutcome: "callback", callAttempts: 1 })]: "need_call",
      [await lead({ assignedTo: "u_ravi", stage: "follow_up", lastCallOutcome: "busy", callAttempts: 1 })]: "not_connected",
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

describe("calls and messages from the boxes (owner 2026-12-25)", () => {
  const row = async (box: BoxKey, id: string) => (await simple.boxList(owner, box)).rows.find((r) => r.id === id);
  it("1st, 2nd and 3rd call are counted and the lead leaves First call pending", async () => {
    const id = await lead({ assignedTo: "u_ravi" });
    expect(await simple.saveCall(ravi, id, "no_answer")).toMatchObject({ calls: 1, box: "not_connected" });
    expect((await row("not_connected", id))!).toMatchObject({ callAttempts: 1, lastCallOutcome: "no_answer" });
    expect((await get(id)).nextFollowUpAt).not.toBeNull();
    expect(await simple.saveCall(ravi, id, "call_again", { note: "Busy in shop" })).toMatchObject({ calls: 2, box: "need_call" });
    expect(await simple.saveCall(ravi, id, "potential")).toMatchObject({ calls: 3, box: "potential" });
    expect(await simple.saveCall(ravi, id, "no_answer")).toMatchObject({ calls: 4, box: "potential" }); // not picked up: still Potential
    expect(await simple.saveCall(ravi, id, "not_interested")).toMatchObject({ calls: 5, box: "not_interested" });
    expect(await simple.saveCall(ravi, id, "no_answer")).toMatchObject({ calls: 6, box: "not_connected" }); // called again after closing
    expect(await simple.saveCall(ravi, id, "wrong_number")).toMatchObject({ calls: 7, box: "junk" });
    const acts = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.leadId, id));
    expect(acts.filter((x) => x.kind === "call")).toHaveLength(7);
    expect(acts.some((x) => x.body?.includes("Busy in shop"))).toBe(true);
  });
  it("an Interested lead is not moved back; bad results and past times are refused without counting", async () => {
    const id = await lead({ assignedTo: "u_ravi", stage: "interested" });
    await simple.saveCall(ravi, id, "potential");
    expect((await get(id)).stage).toBe("interested");
    await expect(simple.saveCall(ravi, id, "nonsense")).rejects.toThrow(/Pick what happened/);
    await expect(simple.saveCall(ravi, id, "talked")).rejects.toThrow(/does not fit/);
    await expect(simple.saveCall(ravi, id, "call_again", { at: new Date(Date.now() - 3600_000) })).rejects.toThrow(/has passed/);
    expect((await get(id)).callAttempts).toBe(1);
    await expect(simple.saveCall(ravi, await lead(), "no_answer")).rejects.toThrow(/not found/); // not his lead
  });
  it("the owner calling a lead from Ready to Assign takes it", async () => {
    const id = await lead();
    expect(await simple.saveCall(owner, id, "no_answer")).toMatchObject({ calls: 1, box: "not_connected" });
    expect((await get(id)).assignedTo).toBe("u_owner");
  });
  it("a customer with an account: the call counts, the box stays", async () => {
    await org("org_call", "pending");
    const id = await lead({ orgId: "org_call", stage: "interested", assignedTo: "u_ravi" });
    expect(await simple.saveCall(ravi, id, "talked", { note: "Will send PAN" })).toMatchObject({ calls: 1, box: "kyc_pending" });
    await expect(simple.saveCall(ravi, id, "junk")).rejects.toThrow(/does not fit/);
  });
  it("messages are counted; a double tap is one message", async () => {
    const id = await lead({ assignedTo: "u_ravi" });
    expect(await simple.saveMessage(ravi, id)).toEqual({ msgs: 1, saved: true });
    expect(await simple.saveMessage(ravi, id)).toEqual({ msgs: 1, saved: false });
    await db.update(schema.crmActivities).set({ createdAt: new Date(Date.now() - 3600_000) }).where(eq(schema.crmActivities.leadId, id));
    expect(await simple.saveMessage(ravi, id)).toEqual({ msgs: 2, saved: true });
    const r = (await row("first_call", id))!;
    expect(Number(r.msgs)).toBe(2);
    expect(r.lastMsgAt).not.toBeNull();
    expect((await get(id)).waSteps).toBe(2);
  });
  it("the migration moves leads whose unanswered call left them in First call pending", async () => {
    const day = (d: number) => new Date(Date.now() - d * 86400_000);
    const called = await lead({ assignedTo: "u_ravi", callAttempts: 1, lastCallAt: day(1), stageChangedAt: day(3) });
    const reset = await lead({ assignedTo: "u_ravi", callAttempts: 2, lastCallAt: day(9), stageChangedAt: day(3) }); // called before the fresh start
    const fresh = await lead({ assignedTo: "u_ravi" });
    await client.exec(readFileSync("./migrations/0137_ads_only_leads.sql", "utf8").split("--> statement-breakpoint")[2]);
    expect([(await get(called)).stage, (await get(reset)).stage, (await get(fresh)).stage]).toEqual(["follow_up", "new", "new"]);
  });
});

describe("only the Simple CRM (owner 2026-12-26)", () => {
  it("the card shows what was discussed, newest first, only for the leads asked for", async () => {
    const id = await lead({ assignedTo: "u_ravi" }), other = await lead({ assignedTo: "u_ravi" });
    await simple.saveCall(ravi, id, "call_again", { note: "Wants API guide" });
    await db.update(schema.crmActivities).set({ createdAt: new Date(Date.now() - 3600_000) }).where(eq(schema.crmActivities.leadId, id));
    await s360.addNote(ravi, id, "Ships 1000 orders");
    await s360.addNote(ravi, other, "Other lead");
    const t = await simple.boxTalks([id]);
    expect([...t.keys()]).toEqual([id]);
    expect(t.get(id)!.map((x) => x.kind)).toEqual(["note", "call"]);
    expect(t.get(id)![0]).toMatchObject({ text: "Ships 1000 orders", by: "Ravi Kumar" });
    expect(t.get(id)![1].text).toContain("Wants API guide");
    expect((await simple.boxTalks([id], 1)).get(id)).toHaveLength(1);
    expect((await simple.boxTalks([])).size).toBe(0);
  });
  it("the search counts every box and keeps to the salesman's own leads", async () => {
    const mine = await lead({ name: "Zebra Traders", assignedTo: "u_ravi", stage: "potential" });
    await lead({ name: "Zebra Exports" });
    expect(await simple.boxCounts(owner, { q: "zebra" })).toMatchObject({ ready: 1, potential: 1, first_call: 0 });
    expect(await simple.boxCounts(ravi, { q: "zebra" })).toMatchObject({ ready: 0, potential: 1 });
    expect(await simple.boxCounts(owner, { q: "zebra", owner: "u_ravi" })).toMatchObject({ ready: 0, potential: 1 });
    const no = (await get(mine)).leadNo;
    expect((await simple.boxList(owner, "potential", { q: `#VS-${no}` })).rows.map((r) => r.id)).toEqual([mine]);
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

  it("Called – not connected by hand: the 1st call is saved once, a later move corrects the last result without a new call", async () => {
    const id = await lead({ assignedTo: "u_ravi" });
    expect(await simple.moveToBox(ravi, id, "not_connected")).toBe("not_connected");
    let l = await get(id);
    expect(l).toMatchObject({ stage: "follow_up", callAttempts: 1, lastCallOutcome: "no_answer" });
    expect(l.nextFollowUpAt).not.toBeNull();
    expect(await simple.moveToBox(ravi, id, "need_call")).toBe("need_call");
    expect(await get(id)).toMatchObject({ callAttempts: 1, lastCallOutcome: "callback", naStreak: 0 });
    expect(await simple.moveToBox(ravi, id, "not_connected")).toBe("not_connected");
    expect((await get(id)).callAttempts).toBe(1);
    // from Junk and from Potential too
    await simple.moveToBox(ravi, id, "junk");
    expect(await simple.moveToBox(ravi, id, "not_connected")).toBe("not_connected");
    l = await get(id);
    expect(l.nextFollowUpAt).not.toBeNull();
    const p = await lead({ assignedTo: "u_ravi", stage: "potential" });
    expect(await simple.moveToBox(ravi, p, "not_connected")).toBe("not_connected");
    const j = await lead({ assignedTo: "u_ravi", stage: "closed", lostReason: "junk" });
    expect(await simple.moveToBox(ravi, j, "not_connected")).toBe("not_connected");
    expect((await get(j)).nextFollowUpAt).not.toBeNull();
    await expect(simple.moveToBox(ravi, await lead(), "not_connected")).rejects.toThrow(/not found/); // not his lead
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
