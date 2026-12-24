import { beforeAll, describe, expect, it, vi } from "vitest";
import vm from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { STATUS_CHOICES, TABS, colNo, followTime, tabFromText, tabOf } from "@/lib/live-sheet";
import { liveSheetScript } from "@/lib/live-sheet-script";

// Live Sheet (owner 2026-12-24): tabs, key, two-way sync with the real script on a fake Google Sheet, Excel round trip.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));
const live = await import("./live-sheet");
const simple = await import("./simple");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const ravi = { userId: "u_ravi", role: "sales" as const, s360: "executive" as const };
const get = async (id: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id)))[0];
let n = 0;
const lead = async (v: Partial<typeof schema.crmLeads.$inferInsert> = {}) => {
  const id = `lead_l${++n}`;
  await db.insert(schema.crmLeads).values({ id, name: `Lead ${n}`, mobile: `98100${String(10000 + n)}`, source: "meta_form", ...v });
  return id;
};
const org = async (id: string, kyc: "not_started" | "approved") => { await db.insert(schema.orgs).values({ id, name: id, businessName: id, kycStatus: kyc }); };
const recharge = (orgId: string) => db.insert(schema.recharges).values({ id: `rc_${orgId}`, orgId, amountPaise: 50000, status: "credited", method: "upi" });
const book = (orgId: string) => client.exec(`set session_replication_role = replica;
  insert into shipments (id, org_id, order_id, provider_account_id, provider, carrier_code, carrier_name, service_name, booking_status, quote_id, sell_paise, cost_paise, chargeable_weight_grams, status)
  values ('sh_${orgId}', '${orgId}', 'o', 'pa', 'p', 'c', 'C', 'S', 'confirmed', 'q', 100, 90, 500, 'booked'); set session_replication_role = origin;`);

/** Just enough of Google Sheets for the script. Unknown calls fail, so nothing is skipped silently. */
function fakeSheets(key: string) {
  type Cell = string | number | Date;
  const COLS = 30;
  const row = () => Array<Cell>(COLS).fill("");
  class Sheet {
    grid: Cell[][] = Array.from({ length: 1000 }, row);
    prot = false; fmt: Record<string, string> = {};
    constructor(public name: string) {}
    getName() { return this.name; }
    getMaxRows() { return this.grid.length; }
    getMaxColumns() { return COLS; }
    insertColumnsAfter() {}
    getLastRow() { let i = this.grid.length; while (i > 0 && this.grid[i - 1].every((c) => c === "")) i--; return i; }
    insertRowsBefore(at: number, k: number) { this.grid.splice(at - 1, 0, ...Array.from({ length: k }, row)); }
    insertRowsAfter(at: number, k: number) { this.grid.splice(at, 0, ...Array.from({ length: k }, row)); }
    deleteRows(at: number, k: number) { if (at < 2 || at + k - 1 > this.grid.length || this.grid.length - k < 2) throw new Error("bad delete"); this.grid.splice(at - 1, k); }
    clear() { this.grid = this.grid.map(row); }
    setFrozenRows() {} setTabColor() {} setColumnWidth() {} hideColumns() {}
    getProtections() { return []; }
    protect() { this.prot = true; const p = { setDescription: () => p, setUnprotectedRanges() {}, getEditors: () => [], removeEditors() {}, canDomainEdit: () => false }; return p; }
    getRange(r: number, c: number, h = 1, w = 1) {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const sh = this;
      if (r < 1 || h < 1 || r + h - 1 > sh.grid.length || c + w - 1 > COLS) throw new Error(`range outside the sheet ${r},${c},${h},${w}`);
      const self: Record<string, unknown> = {
        getValues: () => sh.grid.slice(r - 1, r - 1 + h).map((x) => x.slice(c - 1, c - 1 + w)),
        setValues: (v: Cell[][]) => {
          if (v.length !== h || v.some((x) => x.length !== w)) throw new Error("wrong size");
          v.forEach((x, i) => x.forEach((y, j) => { // as Google does: ' marks text, a date text becomes a date
            sh.grid[r - 1 + i][c - 1 + j] = typeof y !== "string" ? y : y.startsWith("'") ? y.slice(1) : /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(y) ? new Date(+new Date(`${y.replace(" ", "T")}:00+05:30`) - 1) : y;
          }));
          return self;
        },
        setValue: (v: Cell) => { sh.grid[r - 1][c - 1] = v; return self; }, getSheet: () => sh,
      };
      for (const k of ["setBackground", "setFontColor", "setFontWeight", "setFontSize", "setWrap", "setNumberFormat", "clearDataValidations", "setDataValidation"]) self[k] = () => self;
      return self;
    }
  }
  const sheets: Sheet[] = [new Sheet("Sheet1")];
  const props: Record<string, string> = {};
  const triggers: string[] = [];
  const toasts: string[] = [];
  let calls: Array<{ body: string; sent: string }> = [];
  let reply: { code: number; text: string } = { code: 200, text: "" };
  const rule = () => { const b = { requireValueInList: () => b, requireDate: () => b, setAllowInvalid: () => b, build: () => ({}) }; return b; };
  const ss = {
    getSheetByName: (x: string) => sheets.find((s) => s.name === x) ?? null,
    insertSheet: (x: string, i: number) => { const s = new Sheet(x); sheets.splice(i, 0, s); return s; },
    deleteSheet: (s: Sheet) => { sheets.splice(sheets.indexOf(s), 1); }, setSpreadsheetTimeZone() {}, toast: (m: string) => { toasts.push(m); },
  };
  const trig = (f: string) => { const t = { forSpreadsheet: () => t, onEdit: () => t, timeBased: () => t, everyMinutes: () => t, create: () => { triggers.push(f); } }; return t; };
  // the script is synchronous, the server is not: a missing answer stops the run, is fetched, and the run is repeated from the same state
  class NeedAnswer extends Error {}
  const answers: Array<{ body: string; code: number; text: string }> = [];
  let used = 0;
  const ctx = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, newDataValidation: rule, flush() {}, ProtectionType: { SHEET: "S" } },
    PropertiesService: { getDocumentProperties: () => ({ getProperty: (k: string) => props[k] ?? null, setProperty: (k: string, v: string) => { if (v.length > 9000) throw new Error("property too big"); props[k] = v; }, deleteAllProperties: () => { for (const k of Object.keys(props)) delete props[k]; } }) },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: trig },
    LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: { formatDate: (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16).replace("T", " ") },
    UrlFetchApp: { fetch: (_u: string, o: { payload: string; headers: Record<string, string> }) => {
      if (o.headers["x-sheet-key"] !== key) throw new Error("key missing");
      const a = answers[used++];
      if (!a || a.body !== o.payload) { reply = { code: 0, text: o.payload }; throw new NeedAnswer(); }
      calls.push({ body: o.payload, sent: a.text });
      return { getResponseCode: () => a.code, getContentText: () => a.text };
    } },
  });
  vm.runInContext(liveSheetScript("https://example.test", key).replace(/instanceof Date/g, "&& typeof v.getTime === 'function'"), ctx);
  const snap = () => ({ g: sheets.map((s) => ({ s, name: s.name, grid: s.grid.map((r) => [...r]) })), p: { ...props }, t: triggers.length, m: toasts.length });
  return {
    sheets, props, triggers, toasts, get calls() { return calls; },
    async run(fn: string, arg?: unknown) {
      answers.length = 0; calls = [];
      const before = snap();
      for (let i = 0; i < 20; i++) {
        used = 0; calls = [];
        try { (ctx as Record<string, (a?: unknown) => void>)[fn](arg); return; } catch (e) {
          if (!(e instanceof NeedAnswer)) throw e;
          const body = JSON.parse(reply.text);
          const a = await live.sheetActor(key);
          const res = !a ? { code: 401, text: JSON.stringify({ error: { message: "not connected" } }) }
            : { code: 200, text: JSON.stringify(body.op === "pull" ? await live.sheetPull(a, body.since) : await live.sheetPush(a, body.changes)) };
          answers.push({ body: reply.text, ...res });
          sheets.splice(0, sheets.length, ...before.g.map((x) => { x.s.grid = x.grid.map((r) => [...r]); return x.s; }));
          for (const k of Object.keys(props)) delete props[k];
          Object.assign(props, before.p); triggers.length = before.t; toasts.length = before.m;
        }
      }
      throw new Error("too many calls");
    },
    tab: (name: string) => sheets.find((s) => s.name === name)!,
    where(id: string) { return sheets.flatMap((s) => s.grid.flatMap((r, i) => (r[colNo("id")] === id ? [{ tab: s.name, row: i + 1, cells: r }] : []))); },
    async edit(id: string, v: Partial<Record<Parameters<typeof colNo>[0], Cell>>) {
      const [w] = this.where(id);
      for (const [k, x] of Object.entries(v)) w.cells[colNo(k as "id")] = x as Cell;
      await this.run("edited", { range: { getSheet: () => this.tab(w.tab) } });
    },
  };
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([
    { id: "u_owner", kind: "staff", name: "Owner", email: "o@example.test", staffRole: "owner" },
    { id: "u_ravi", kind: "staff", name: "Ravi Kumar", email: "r@example.test", staffRole: "sales" },
  ]);
});

describe("rules", () => {
  it("one tab per lead; account facts first", () => {
    const acc = (k: boolean, r: boolean, b: boolean) => tabOf({ stage: "closed", lostReason: "junk", account: { kycApproved: k, recharged: r, booked: b } });
    expect([acc(false, false, false), acc(true, false, false), acc(true, true, false), acc(true, true, true)]).toEqual(["kyc_pending", "recharge_pending", "booking_pending", "converted"]);
    const t = (stage: string, lostReason: string | null = null) => tabOf({ stage, lostReason, account: null });
    expect([t("new"), t("follow_up"), t("potential"), t("interested"), t("closed", "not_interested"), t("closed", "invalid")]).toEqual(["new", "follow", "potential", "interested", "not_interested", "junk"]);
    for (const s of STATUS_CHOICES) expect(TABS.find((x) => x.key === tabFromText(s))?.name).toBe(s);
    for (const x of TABS) expect(x.name).toMatch(/^[^:\\/?*[\]]{1,31}$/); // Excel's tab name rules
  });
  it("a date without a time is 11 AM, or soon when that has passed today", () => {
    const now = new Date("2026-12-24T10:00:00Z"); // 3:30 PM IST
    expect(followTime("2026-12-26 00:00", now)?.toISOString()).toBe("2026-12-26T05:30:00.000Z");
    expect(followTime("2026-12-26 16:15", now)?.toISOString()).toBe("2026-12-26T10:45:00.000Z");
    expect(followTime("2026-12-24", now)!.getTime()).toBeGreaterThan(now.getTime());
    expect(followTime("tomorrow", now)).toBeNull();
  });
});

describe("Google Sheet", () => {
  it("follows the website and saves what people choose", async () => {
    await expect(live.connectSheet(ravi)).rejects.toThrow(/owner/);
    const key = await live.connectSheet(owner);
    expect(await live.sheetActor("vsls_wrong")).toBeNull();
    const a = await lead({ name: "=IMPORTDATA(1)" }), b = await lead(), c = await lead(), d = await lead({ assignedTo: "u_ravi", stage: "potential" });
    const g = fakeSheets(key);
    await g.run("setup");
    expect(g.sheets.map((s) => s.name)).toEqual(["Summary", ...TABS.map((t) => t.name)]);
    expect(g.triggers).toEqual(["edited", "syncTimer"]);
    expect(g.sheets.slice(1).every((s) => s.prot)).toBe(true);
    expect(g.where(a)[0]).toMatchObject({ tab: "New - only contacted" });
    expect(g.where(a)[0].cells[1]).toBe("=IMPORTDATA(1)"); // arrives with a leading ' = text, not a formula
    expect(live && (await live.sheetPull(owner) as { tabs: Array<{ rows: string[][] }> }).tabs[0].rows.some((r) => r[1] === "'=IMPORTDATA(1)")).toBe(true);

    // nothing changed → one small question, nothing written
    await g.run("syncTimer");
    expect(g.calls.map((x) => JSON.parse(x.sent).same)).toEqual([true]);

    // the salesman alone: the row stays; a follow-up date moves a new lead
    await g.edit(a, { owner: "Ravi Kumar" });
    expect((await get(a)).assignedTo).toBe("u_ravi");
    expect(g.where(a)).toHaveLength(1);
    const at = new Date(Date.now() + 3 * 86400_000); at.setUTCHours(9, 0, 0, 0);
    await g.edit(a, { follow: at, note: "wants rates" });
    expect(g.where(a).map((x) => x.tab)).toEqual(["Need follow-up"]);
    expect(g.where(a)[0].cells[colNo("note")]).toBe("");
    expect((await get(a)).nextFollowUpAt?.getTime()).toBe(at.getTime());
    // every status
    for (const [s, stage] of [["Potential", "potential"], ["Interested", "interested"], ["Not interested", "closed"], ["Junk", "closed"], ["Need follow-up", "follow_up"]]) {
      await g.edit(b, { status: s });
      expect([(await get(b)).stage, g.where(b).map((x) => x.tab)]).toEqual([stage, [s]]);
    }
    expect((await get(b)).nextFollowUpAt).not.toBeNull(); // follow-up without a date: tomorrow 11 AM
    // a wrong cell: told in the row, website value back, nothing half saved
    await g.edit(c, { owner: "Ravi Kumar", follow: new Date("2026-01-01T05:30:00Z") });
    expect((await get(c)).assignedTo).toBeNull();
    expect(String(g.where(c)[0].cells[colNo("sync")])).toMatch(/NOT SAVED.*passed/);
    expect(g.where(c)[0].cells[colNo("owner")]).toBe("");

    // account, KYC, recharge, booking on the website → the row moves by itself, always exactly one row
    await org("org_d", "not_started");
    await db.update(schema.crmLeads).set({ orgId: "org_d" }).where(eq(schema.crmLeads.id, d));
    await g.run("syncTimer"); expect(g.where(d).map((x) => x.tab)).toEqual(["Account made - KYC pending"]);
    await db.update(schema.orgs).set({ kycStatus: "approved" }).where(eq(schema.orgs.id, "org_d"));
    await g.run("syncTimer"); expect(g.where(d).map((x) => x.tab)).toEqual(["KYC done - Recharge pending"]);
    await recharge("org_d");
    await g.run("syncTimer"); expect(g.where(d).map((x) => x.tab)).toEqual(["Recharged - Booking pending"]);
    await book("org_d");
    await g.run("syncTimer"); expect(g.where(d).map((x) => x.tab)).toEqual(["Converted"]);
    expect(g.where(d)[0].cells[colNo("recharge")]).toBe(500);
    await g.edit(d, { status: "Junk" });
    expect(g.where(d)[0]).toMatchObject({ tab: "Converted" });
    expect(String(g.where(d)[0].cells[colNo("sync")])).toMatch(/has an account/);

    // an edit whose sending failed is sent by the timer, not overwritten
    const [w] = g.where(c); w.cells[colNo("status")] = "Potential";
    await db.update(schema.crmLeads).set({ city: "Haridwar" }).where(eq(schema.crmLeads.id, c));
    await g.run("syncTimer");
    expect([(await get(c)).stage, g.where(c)[0].tab, g.where(c)[0].cells[4]]).toEqual(["potential", "Potential", "Haridwar"]);
    // a new lead on the website
    const e = await lead();
    await g.run("syncTimer"); expect(g.where(e).map((x) => x.tab)).toEqual(["New - only contacted"]);
    const sum = g.tab("Summary").grid;
    expect(sum.find((r) => r[0] === "All leads till today")?.[1]).toBe(5);
    expect(sum.find((r) => r[0] === "Converted")?.[1]).toBe(1);
    expect(sum.find((r) => r[0] === "Ravi Kumar")?.[1]).toBe(2);

    // a new key or Stop ends the old sheet; a person who is no longer owner too
    await live.connectSheet(owner);
    expect(await live.sheetActor(key)).toBeNull();
    await live.disconnectSheet(owner);
    expect((await live.sheetStatus()).on).toBe(false);
  });
});

describe("Excel file", () => {
  it("one tab per position; an edited copy applies only the changed cells", async () => {
    const x = await lead({ name: "Xl One" }), y = await lead({ name: "Xl Two", assignedTo: "u_ravi", stage: "follow_up", nextFollowUpAt: new Date(Date.now() + 5 * 86400_000) });
    await expect(live.workbookDownload(ravi)).rejects.toThrow(/owner or a sales manager/);
    const { buf } = await live.workbookDownload(owner);
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.filter((s) => s.state === "visible").map((s) => s.name)).toEqual(["Summary", ...TABS.map((t) => t.name)]);
    const row = (id: string) => { for (const ws of wb.worksheets) for (let i = 2; i <= ws.rowCount; i++) if (ws.getCell(i, colNo("id") + 1).text === id) return ws.getRow(i); throw new Error("no row"); };
    expect(row(x).getCell(colNo("status") + 1).dataValidation?.type).toBe("list");
    row(x).getCell(colNo("owner") + 1).value = "Ravi Kumar";
    row(x).getCell(colNo("status") + 1).value = "Interested";
    const r = await simple.excelUpload(owner, (await wb.xlsx.writeBuffer()) as ArrayBuffer);
    expect([r.assigned, r.moved, r.errors]).toEqual([1, 1, []]);
    expect([(await get(x)).stage, (await get(x)).assignedTo, (await get(y)).stage]).toEqual(["interested", "u_ravi", "follow_up"]);
  });
});
