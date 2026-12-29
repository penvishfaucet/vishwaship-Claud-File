import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
type Sess = { userId: string; orgId?: string | null; name: string; impersonatorId?: string | null; impersonatorKind?: string | null } | null;
const login: { customer: Sess; client_staff: Sess } = { customer: null, client_staff: null };
const revoked: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({
  apiCustomer: async () => (login.customer?.orgId ? login.customer : null), readSession: async (k: "customer" | "client_staff") => login[k] ?? null, requireCustomer: async () => login.customer,
  franchiseActing: (s: Sess) => s?.impersonatorKind === "franchise", revokeAllSessions: async (id: string) => { revoked.push(id); },
}));
/** A pretend Graph API: every address asked, and the token used. */
const calls: Array<{ url: string; method: string; token: string; body: string }> = [];
let graph: (url: URL, method: string) => unknown = () => ({});
vi.mock("@/server/security/safe-fetch", async (real) => ({
  ...(await real<object>()),
  safeFetch: async (raw: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    const h = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ url: raw, method: init.method ?? "GET", token: (h.authorization ?? "").replace("Bearer ", ""), body: String(init.body ?? "") });
    const r = graph(new URL(raw), init.method ?? "GET") as { error?: unknown };
    return new Response(JSON.stringify(r), { status: r?.error ? 400 : 200 });
  },
}));
const { hmacSha256Hex } = await import("@/server/security/crypto");
const C = await import("./core"), Meta = await import("./meta"), Wa = await import("./whatsapp"), Conn = await import("./connections"), Actor = await import("./actor"), View = await import("./view");
const { hasFeature } = await import("@/server/features");
const portal = await import("@/app/api/portal/crm/route"), staffApi = await import("@/app/api/client-crm/route"), hook = await import("@/app/api/webhooks/client-whatsapp/[key]/route");
const { SimpleBoxes } = { SimpleBoxes: (await import("@/lib/client-crm")).CLIENT_BOXES };

const A = { orgId: "a", userId: "ua", name: "Owner A", role: "owner" as const }, B = { orgId: "b", userId: "ub", name: "Owner B", role: "owner" as const };
const asOwner = (o: "a" | "b" | "off") => { login.customer = { userId: `u${o}`, orgId: o, name: `Owner ${o}`, impersonatorId: null, impersonatorKind: null }; };
const call = async (api: { POST: (r: Request) => Promise<Response> }, body: object) => { const r = await api.POST(new Request("http://x/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })); return { status: r.status, j: await r.json() }; };
const TOKEN = "EAAG" + "x".repeat(60), SECRET = "0123456789abcdef0123456789abcdef";
const staff: Record<string, string> = {};
let seq = 0;
const mob = () => `98${String(10_000_000 + ++seq).slice(-8)}`;
const lead = async (org: "a" | "b" = "a", mobile = mob()) => (await C.createLead(org, { name: `Lead ${mobile}`, mobile }, null)).id;
const row = async (id: string) => (await db.select().from(schema.ccrmLeads).where(eq(schema.ccrmLeads.id, id)))[0];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([
    { id: "a", name: "a", businessName: "Penvish Bath Fitting" }, { id: "b", name: "b", businessName: "Ganga Super Collection" }, { id: "off", name: "off", businessName: "Penvish Bath Fitting Dealer" }, { id: "x", name: "x", businessName: "Some Shop" },
  ] as never);
  await db.insert(schema.users).values(["a", "b", "off"].map((o) => ({ id: `u${o}`, kind: "customer", orgId: o, name: `Owner ${o}`, email: `${o}@x.in` })) as never);
  // the migration's own switch, run on these accounts
  const parts = readFileSync("migrations/0146_client_crm.sql", "utf8").split("--> statement-breakpoint").filter((s) => /INSERT INTO "feature_overrides"/i.test(s));
  expect(parts.length).toBe(1);
  await db.execute(sql.raw(parts[0]));
  await db.insert(schema.featureOverrides).values({ id: "fo_off", orgId: "off", module: "client_crm", enabled: false }); // switched off by Admin
  asOwner("a");
  for (const [k, role, m] of [["s1", "executive", "9811111111"], ["s2", "executive", "9822222222"], ["mgr", "manager", "9833333333"]]) await call(portal, { op: "staff_add", name: k, mobile: m, role, password: "password-1" });
  asOwner("b");
  await call(portal, { op: "staff_add", name: "bstaff", mobile: "9844444444", role: "executive", password: "password-1" });
  for (const u of await db.select().from(schema.users).where(eq(schema.users.kind, "client_staff"))) staff[u.name] = u.id;
}, 240_000);
beforeEach(() => { login.customer = null; login.client_staff = null; calls.length = 0; graph = () => ({}); });
const asStaff = (n: string) => { login.client_staff = { userId: staff[n], name: n }; };
const act = async (n: string) => (await Actor.memberActor(staff[n], n))!;

describe("who gets in", () => {
  it("the migration switches on only the two accounts", async () => {
    const on = await db.select({ o: schema.featureOverrides.orgId }).from(schema.featureOverrides).where(and(eq(schema.featureOverrides.module, "client_crm"), eq(schema.featureOverrides.enabled, true)));
    expect(on.map((x) => x.o).sort()).toEqual(["a", "b"]);
  });
  it("every other customer has it too, until Admin switches it off for the account or for all", async () => {
    expect(await hasFeature("x", "client_crm")).toBe(true); expect(await hasFeature("off", "client_crm")).toBe(false);
    await db.insert(schema.featureOverrides).values({ id: "fo_all", orgId: null, module: "client_crm", enabled: false });
    expect(await hasFeature("x", "client_crm")).toBe(false); expect(await hasFeature("a", "client_crm")).toBe(true);
    await db.delete(schema.featureOverrides).where(eq(schema.featureOverrides.id, "fo_all"));
  });
  it("nobody without a login, no account without the switch, no franchise", async () => {
    expect((await call(portal, { op: "meta_sync" })).status).toBe(401);
    asOwner("off"); expect((await call(portal, { op: "meta_sync" })).status).toBe(401); expect((await portal.GET()).status).toBe(401);
    asOwner("a"); login.customer!.impersonatorKind = "franchise"; login.customer!.impersonatorId = "f";
    expect((await call(portal, { op: "add_lead", name: "x", mobile: "9800000001" })).status).toBe(401);
  });
  it("a staff login never opens the owner's door, and the owner's login never the staff door", async () => {
    asStaff("s1"); expect((await call(portal, { op: "note", id: "abc", body: "x" })).status).toBe(401);
    login.client_staff = null; asOwner("a"); expect((await call(staffApi, { op: "note", id: "abc", body: "x" })).status).toBe(401);
  });
  it("staff only do sales work: no staff, connections; salesman no Excel, assign or reports", async () => {
    const id = await lead();
    asStaff("mgr");
    for (const b of [{ op: "staff_add", name: "zz", mobile: "9855555555", role: "manager", password: "password-1" }, { op: "staff_edit", id: staff.s1, role: "manager" }, { op: "staff_active", id: staff.s1, active: false }, { op: "meta_connect", pageId: "12345678", token: TOKEN }, { op: "disconnect", kind: "meta" },
      { op: "wa_connect", phoneNumberId: "12345678", wabaId: "12345678", token: TOKEN, appSecret: SECRET }]) expect((await call(staffApi, b)).status, b.op).toBe(403);
    expect((await staffApi.GET()).status).toBe(200);
    asStaff("s1");
    expect((await staffApi.GET()).status).toBe(403);
    expect((await call(staffApi, { op: "assign", id, to: staff.s1 })).status).toBe(403);
    expect((await call(staffApi, { op: "settings", autoAssign: true })).status).toBe(403);
    await expect(C.report(await act("s1"))).rejects.toThrow();
  });
});

describe("accounts never see each other", () => {
  it("every action on another account's lead says not found and changes nothing", async () => {
    const id = await lead("b"), before = await row(id);
    asOwner("a");
    for (const b of [{ op: "move", id, box: "junk" }, { op: "call", id, result: "no_answer" }, { op: "message", id }, { op: "undo_call", id }, { op: "assign", id, to: "ua" }, { op: "bulk_assign", ids: [id], to: "ua" }, { op: "followup", id, preset: "tomorrow" }, { op: "note", id, body: "hello" },
      { op: "quality", id, quality: "hot" }, { op: "profile", id, name: "Stolen" }, { op: "wa_send", id, text: "hi" }]) expect((await call(portal, b)).status, b.op).toBe(404);
    expect(await row(id)).toEqual(before);
    await expect(C.timeline(A, id)).rejects.toThrow("not found"); await expect(Wa.chat(A, id)).rejects.toThrow("not found");
    expect((await C.boxList(A, "ready", { ids: [id] })).rows).toEqual([]);
    expect((await C.boxList(A, "ready", { q: before.mobile! })).rows).toEqual([]);
    expect((await C.talks(A, [id])).size).toBe(0);
  });
  it("lists, counts and Excel hold only the own account", async () => {
    const b = await lead("b");
    const all = await Promise.all(SimpleBoxes.map((x) => C.boxList(A, x.key)));
    expect(all.flatMap((x) => x.rows).every((r) => r.orgId === "a")).toBe(true);
    asOwner("a");
    const wb = new (await import("exceljs")).default.Workbook();
    await wb.xlsx.load(await (await portal.GET()).arrayBuffer());
    const keys: string[] = []; wb.getWorksheet("Leads")!.eachRow((r, n) => { if (n > 1) keys.push(String(r.getCell(1).text)); });
    expect(keys.length).toBeGreaterThan(0); expect(keys).not.toContain(b);
  });
  it("a lead cannot be given to another account's person, and their staff cannot be managed", async () => {
    const id = await lead(); asOwner("a");
    for (const to of ["ub", staff.bstaff]) expect((await call(portal, { op: "assign", id, to })).status).toBe(400);
    expect((await call(portal, { op: "staff_active", id: staff.bstaff, active: false })).status).toBe(404);
    expect((await call(portal, { op: "staff_edit", id: staff.bstaff, password: "hacked-123" })).status).toBe(404);
    expect((await C.people("a")).map((p) => p.id)).not.toContain("ub"); expect([...(await C.namesOf("a")).keys()]).not.toContain(staff.bstaff);
  });
  it("Vishwaship's own leads are never read or written", async () => {
    await db.execute(sql`insert into crm_leads (id, lead_no, name, mobile) values ('vs1', 999001, 'Vishwaship lead', '9877777777')`);
    const n = async () => Number(((await db.execute(sql`select count(*)::int n from crm_leads`)).rows[0] as { n: number }).n), before = await n();
    asOwner("a");
    expect((await call(portal, { op: "note", id: "vs1", body: "x" })).status).toBe(404);
    expect((await C.boxList(A, "ready", { q: "Vishwaship lead" })).total).toBe(0);
    await lead("a", "9877777777");
    expect(await n()).toBe(before);
    for (const f of ["core", "staff", "meta", "whatsapp", "excel", "view", "connections", "api"]) expect(readFileSync(`src/server/client-crm/${f}.ts`, "utf8")).not.toMatch(/schema\.crm[A-Z]|from crm_|update crm_|into crm_/);
  });
  it("the database refuses an activity that mixes two accounts", async () => {
    const id = await lead("b");
    await expect(db.insert(schema.ccrmActivities).values({ id: "mix", orgId: "a", leadId: id, kind: "note", body: "x" })).rejects.toThrow();
  });
  it("a salesman sees and works only their own leads", async () => {
    const mine = await lead(), other = await lead();
    await C.assign(A, [mine], staff.s1); await C.assign(A, [other], staff.s2);
    asStaff("s1");
    expect((await call(staffApi, { op: "note", id: other, body: "x" })).status).toBe(404);
    expect((await call(staffApi, { op: "note", id: mine, body: "x" })).status).toBe(200);
    const s1 = await act("s1"), rows = (await C.boxList(s1, "first_call", { owner: staff.s2 })).rows;
    expect(rows.length).toBeGreaterThan(0); expect(rows.every((r) => r.assignedTo === staff.s1)).toBe(true);
    await expect(C.addLead(s1, { name: "dup", mobile: (await row(other)).mobile! })).rejects.toThrow("another salesman");
  });
});

describe("boxes and calls", () => {
  it("SQL and code agree on the box of every kind of lead", async () => {
    const x = async (v: object) => { const id = await lead("b"); await db.update(schema.ccrmLeads).set(v).where(eq(schema.ccrmLeads.id, id)); return id; };
    for (const stage of ["new", "follow_up", "potential", "won", "closed"]) for (const assignedTo of [null, "ub"]) for (const lastCallOutcome of [null, "no_answer", "callback"]) await x({ stage, assignedTo, lastCallOutcome });
    const all = await db.select().from(schema.ccrmLeads).where(eq(schema.ccrmLeads.orgId, "b"));
    const seen: string[] = [];
    for (const b of SimpleBoxes) for (const r of await db.select().from(schema.ccrmLeads).where(and(eq(schema.ccrmLeads.orgId, "b"), C.boxSql(b.key)))) { expect(C.boxOf(r)).toBe(b.key); seen.push(r.id); }
    expect(seen.sort()).toEqual(all.map((r) => r.id).sort());
  });
  it("the whole path: assign → not picked up → talked → potential → order", async () => {
    const id = await lead(); await C.assign(A, [id], staff.s1); asStaff("s1");
    let r = await call(staffApi, { op: "call", id, result: "no_answer" });
    expect(r.j).toMatchObject({ ok: true, calls: 1, box: "not_connected" }); expect((await row(id)).nextFollowUpAt!.getTime()).toBeGreaterThan(Date.now());
    r = await call(staffApi, { op: "call", id, result: "call_again" }); expect(r.status).toBe(400); expect(r.j.error.message).toContain("discussed");
    r = await call(staffApi, { op: "call", id, result: "call_again", note: "wants price list" }); expect(r.j).toMatchObject({ calls: 2, box: "need_call" });
    r = await call(staffApi, { op: "call", id, result: "potential", note: "will order 10 taps" }); expect(r.j.box).toBe("potential");
    expect((await call(staffApi, { op: "move", id, box: "need_call" })).status).toBe(403); // a salesman never moves back
    r = await call(staffApi, { op: "call", id, result: "won", note: "paid advance" }); expect(r.j.box).toBe("converted");
    const card = (await View.cards(A, (await C.boxList(A, "converted", { ids: [id] })).rows))[0];
    expect(card.callN).toBe(4); expect(card.talks[0].text).toContain("paid advance");
    expect((await C.undoCall(A, id)).calls).toBe(3);
  });
  it("a booked order makes the lead a customer; moved back by the owner it stays back", async () => {
    const m = mob(), id = await lead("a", m), old = await lead("a", mob());
    const order = (oid: string, orgId: string, mobile: string, o: object = {}) => db.insert(schema.orders).values({ id: oid, orgId, orderNumber: oid, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, status: "booked", consignee: { name: "x", mobile }, ...o } as never);
    await order("o1", "b", m); await C.markOrdered("a"); expect((await row(id)).stage).toBe("new"); // another account's order says nothing
    await order("o2", "a", `+91 ${m}`); await order("o3", "a", (await row(old)).mobile!, { status: "cancelled" });
    await C.markOrdered("a"); expect((await row(id)).stage).toBe("won"); expect((await row(old)).stage).toBe("new");
    await C.moveToBox(A, id, "ready"); await C.markOrdered("a"); expect((await row(id)).stage).toBe("new");
  });
});

describe("new leads", () => {
  it("same mobile = same lead, closed opens again; numbers run per account; races make one lead", async () => {
    const m = mob(), id = await lead("a", m);
    expect(await C.createLead("a", { name: "Again", mobile: `+91${m}` }, null)).toEqual({ id, existing: true });
    await C.moveToBox(A, id, "junk"); await C.createLead("a", { name: "Again", mobile: m }, null); expect((await row(id)).stage).toBe("new");
    expect((await C.createLead("b", { name: "Other", mobile: m }, null)).existing).toBe(false);
    const n = mob(), many = await Promise.all([1, 2, 3].map(() => C.createLead("a", { name: "R", mobile: n, metaLeadId: "777001" }, null)));
    expect(new Set(many.map((x) => x.id)).size).toBe(1);
    const nos = (await db.select({ n: schema.ccrmLeads.leadNo }).from(schema.ccrmLeads).where(eq(schema.ccrmLeads.orgId, "a"))).map((x) => x.n);
    expect(new Set(nos).size).toBe(nos.length);
  });
  it("automatic assignment goes round the ticked staff only", async () => {
    asOwner("a"); await call(portal, { op: "settings", autoAssign: true }); await call(portal, { op: "staff_edit", id: staff.mgr, getsLeads: false });
    await db.update(schema.ccrmLeads).set({ assignedAt: null }).where(eq(schema.ccrmLeads.orgId, "a"));
    const got = []; for (let i = 0; i < 4; i++) got.push((await row(await lead())).assignedTo);
    expect(got.filter((x) => x === staff.s1).length).toBe(2); expect(got.filter((x) => x === staff.s2).length).toBe(2);
    await call(portal, { op: "settings", autoAssign: false }); expect((await row(await lead())).assignedTo).toBeNull();
  });
  it("Excel: moves, assigns, adds, and refuses another account's key", async () => {
    const id = await lead(), foreign = await lead("b"), wb = new (await import("exceljs")).default.Workbook(), ws = wb.addWorksheet("Leads"), m = mob();
    ws.addRow(["Key (do not change)", "Name", "Mobile", "Move to", "Assign to", "New note"]);
    ws.addRow([id, "", "", "Need another call", "s1", "called from fair"]); ws.addRow([foreign, "", "", "Not interested / Junk", "", ""]); ws.addRow(["", "New one", m, "", "s2", ""]); ws.addRow(["", "Bad", "123", "", "", ""]);
    const fd = new FormData(); fd.set("file", new File([await wb.xlsx.writeBuffer() as ArrayBuffer], "l.xlsx"));
    asOwner("a"); const r = await (await portal.POST(new Request("http://x/", { method: "POST", body: fd }))).json();
    expect(r).toMatchObject({ moved: 1, assigned: 2, added: 1 }); expect(r.errors.map((e: { row: number }) => e.row)).toEqual([3, 5]);
    expect((await row(foreign)).stage).toBe("new"); expect(C.boxOf(await row(id))).toBe("need_call");
  });
});

describe("staff", () => {
  it("switched off: signed out, leads free again, no way in; the password is hashed", async () => {
    const id = await lead(); await C.assign(A, [id], staff.s2); asOwner("a");
    expect((await call(portal, { op: "staff_active", id: staff.s2, active: false })).status).toBe(200);
    expect(revoked).toContain(staff.s2); expect((await row(id)).assignedTo).toBeNull();
    asStaff("s2"); expect((await call(staffApi, { op: "note", id, body: "x" })).status).toBe(401);
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, staff.s2)); expect(u.passwordHash).not.toContain("password-1"); expect(u.orgId).toBeNull();
    asOwner("a"); await call(portal, { op: "staff_active", id: staff.s2, active: true });
  });
  it("one mobile, one staff login", async () => { asOwner("b"); expect((await call(portal, { op: "staff_add", name: "dup", mobile: "9811111111", role: "executive", password: "password-1" })).status).toBe(400); });
});

describe("Meta lead forms", () => {
  const PAGE = "555000111222";
  const meta = (exp = 0) => (u: URL) => {
    if (u.pathname.endsWith("/debug_token")) return { data: { expires_at: exp } };
    if (u.pathname.endsWith("/leadgen_forms")) return { data: [{ id: "9001", name: "Diwali form" }] };
    if (u.pathname.endsWith("/9001/leads")) return u.searchParams.get("after") ? { data: [{ id: "800002", field_data: [{ name: "full_name", values: ["Second"] }, { name: "phone_number", values: ["+919700000002"] }] }] }
      : { data: [{ id: "800001", campaign_name: "Taps", ad_name: "Ad 1", field_data: [{ name: "full_name", values: ["Ravi"] }, { name: "phone_number", values: ["+919700000001"] }, { name: "city", values: ["Agra"] }] }], paging: { next: "https://graph.facebook.com/v23.0/9001/leads?after=x&access_token=LEAK" } };
    if (u.pathname.endsWith("/800003")) return { id: "800003", form_id: "9001", field_data: [{ name: "full_name", values: ["Third"] }, { name: "phone_number", values: ["9700000003"] }] };
    return { name: "Penvish Page", access_token: "PAGE-" + TOKEN };
  };
  it("a temporary token is refused; a good one is saved encrypted and never sent back", async () => {
    asOwner("a"); graph = meta(Math.floor(Date.now() / 1000) + 3600);
    expect((await call(portal, { op: "meta_connect", pageId: PAGE, token: TOKEN })).j.error.message).toContain("temporary");
    graph = () => ({ error: { message: "Invalid OAuth access token" } });
    expect((await call(portal, { op: "meta_connect", pageId: PAGE, token: TOKEN })).j.error.message).toContain("Invalid OAuth");
    expect(await Conn.connection("a", "meta")).toBeNull();
    graph = meta(); const r = await call(portal, { op: "meta_connect", pageId: PAGE, token: TOKEN });
    expect(r.status).toBe(200); expect(JSON.stringify(r.j)).not.toContain(TOKEN);
    const c = (await Conn.connection("a", "meta"))!; expect(JSON.stringify(c)).not.toContain(TOKEN); expect(Conn.secretOf<{ token: string }>(c).token).toBe("PAGE-" + TOKEN);
    expect(JSON.stringify(await db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, "a")))).not.toContain(TOKEN);
  });
  it("reads every page of leads once, into the right account", async () => {
    graph = meta(); const c = (await Conn.connection("a", "meta"))!;
    expect(await Meta.pollConnection(c.id)).toBe(2); expect(await Meta.pollConnection(c.id)).toBe(0);
    expect(calls.some((x) => x.url.includes("LEAK"))).toBe(false); expect(calls.every((x) => x.token)).toBe(true);
    const rows = await db.select().from(schema.ccrmLeads).where(eq(schema.ccrmLeads.mobile, "9700000001"));
    expect(rows.length).toBe(1); expect(rows[0]).toMatchObject({ orgId: "a", name: "Ravi", city: "Agra", source: "meta_form", campaign: "Taps", adName: "Ad 1", formName: "Diwali form" });
  });
  it("a webhook lead goes only to the account that connected the Page, once", async () => {
    graph = meta(); expect(await Meta.queueClientLead("999888777", "800003")).toBe(0); expect(await Meta.queueClientLead(PAGE, "800003")).toBe(1);
    const c = (await Conn.connection("a", "meta"))!; await Meta.deliverClientLead(c.id, "800003"); await Meta.deliverClientLead(c.id, "800003");
    expect((await db.select().from(schema.ccrmLeads).where(eq(schema.ccrmLeads.mobile, "9700000003"))).map((x) => x.orgId)).toEqual(["a"]);
  });
  it("a broken token is shown, not hidden; module off = nothing is read", async () => {
    const c = (await Conn.connection("a", "meta"))!; graph = () => ({ error: { message: "Token expired" } });
    await Meta.pollConnection(c.id); expect((await Conn.connection("a", "meta"))!.lastError).toContain("Token expired");
    await db.update(schema.featureOverrides).set({ enabled: false }).where(and(eq(schema.featureOverrides.orgId, "a"), eq(schema.featureOverrides.module, "client_crm")));
    calls.length = 0; await Meta.pollConnection(c.id); await Meta.deliverClientLead(c.id, "800009"); expect(calls.length).toBe(0);
    asOwner("a"); expect((await call(portal, { op: "meta_sync" })).status).toBe(401);
    await db.update(schema.featureOverrides).set({ enabled: true }).where(and(eq(schema.featureOverrides.orgId, "a"), eq(schema.featureOverrides.module, "client_crm")));
  });
});

describe("own WhatsApp number", () => {
  const PH = "444000111", WABA = "333000111";
  const wa = (u: URL, m: string) => u.pathname.endsWith("/phone_numbers") ? { data: [{ id: PH, display_phone_number: "+91 99999 00000", verified_name: "Penvish" }] } : u.pathname.endsWith("/messages") ? { messages: [{ id: `wamid.${++seq}` }] }
    : u.pathname.endsWith("/message_templates") ? { data: [{ name: "hello_offer", language: "en", status: "APPROVED", category: "MARKETING", components: [{ type: "BODY", text: "Hello {{1}}, new offer", example: { body_text: [["Asha"]] } }] }] } : { success: m === "POST" };
  const event = (from: string, id: string, extra: object = {}, phone = PH) => JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: phone }, contacts: [{ wa_id: from, profile: { name: "Asha" } }], messages: [{ from, id, type: "text", text: { body: "Price?" }, ...extra }] } }] }] });
  const send = async (key: string, raw: string, secret = SECRET) => (await hook.POST(new Request("http://x/", { method: "POST", body: raw, headers: { "x-hub-signature-256": `sha256=${hmacSha256Hex(secret, raw)}` } }), { params: Promise.resolve({ key }) })).status;
  let key = "";
  it("connects only a number of that WhatsApp account; keys stay encrypted", async () => {
    asOwner("a"); graph = wa;
    expect((await call(portal, { op: "wa_connect", phoneNumberId: "111222333", wabaId: WABA, token: TOKEN, appSecret: SECRET })).status).toBe(400);
    const r = await call(portal, { op: "wa_connect", phoneNumberId: PH, wabaId: WABA, token: TOKEN, appSecret: SECRET }); expect(r.status).toBe(200);
    const c = (await Conn.connection("a", "whatsapp"))!; key = c.webhookKey; expect(JSON.stringify(c)).not.toContain(TOKEN); expect(JSON.stringify(c)).not.toContain(SECRET); expect(c.lastEventAt).toBeNull();
    const v = await hook.GET(new Request(`http://x/?hub.mode=subscribe&hub.challenge=42&hub.verify_token=${(await Wa.webhookSetup(A))!.verifyToken}`), { params: Promise.resolve({ key }) }); expect(await v.text()).toBe("42");
    expect((await hook.GET(new Request("http://x/?hub.mode=subscribe&hub.verify_token=wrong"), { params: Promise.resolve({ key }) })).status).toBe(403);
  });
  it("only events signed with that account's secret count; strangers are chats, ad clicks are leads", async () => {
    expect(await send(key, event("919600000001", "w1"), "f".repeat(32))).toBe(401); expect(await send("nokeynokeynokeynokey", event("919600000001", "w1"))).toBe(404);
    expect(await send(key, event("919600000001", "w1"))).toBe(200); expect(await send(key, event("919600000001", "w1"))).toBe(200); expect(await send(key, event("919600000009", "w9", {}, "other"))).toBe(200);
    expect((await db.select().from(schema.ccrmMessages)).map((x) => [x.orgId, x.mobile, x.leadId])).toEqual([["a", "9600000001", null]]);
    expect((await Wa.inbox(A)).others.length).toBe(1); expect((await Wa.inbox(B)).others.length).toBe(0); expect((await Wa.inbox(await act("s1"))).others.length).toBe(0);
    await expect(Wa.chatToLead(B, "9600000001")).rejects.toThrow("not found");
    const id = await Wa.chatToLead(A, "9600000001"); expect((await Wa.chat(A, id)).rows.length).toBe(1);
    await send(key, event("919600000002", "w2", { referral: { source_type: "ad", source_id: "1", headline: "Taps" } }));
    expect((await db.select().from(schema.ccrmLeads).where(eq(schema.ccrmLeads.mobile, "9600000002"))).map((x) => [x.orgId, x.source])).toEqual([["a", "whatsapp"]]);
  });
  it("sends with the account's own token; free text only inside 24 hours; STOP is respected", async () => {
    graph = wa; const [l] = await db.select().from(schema.ccrmLeads).where(eq(schema.ccrmLeads.mobile, "9600000002")); calls.length = 0;
    await Wa.send(A, l.id, { text: "Hello" }); const c = calls.find((x) => x.url.endsWith("/messages"))!; expect(c.url).toContain(PH); expect(c.token).toBe(TOKEN); expect(JSON.parse(c.body).to).toBe("919600000002");
    await db.update(schema.ccrmLeads).set({ lastWaInAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(schema.ccrmLeads.id, l.id));
    await expect(Wa.send(A, l.id, { text: "Hello" })).rejects.toThrow("24 hours"); await Wa.send(A, l.id, { template: "hello_offer" });
    await send(key, event("919600000002", "w3", { text: { body: "STOP" } })); await expect(Wa.send(A, l.id, { template: "hello_offer" })).rejects.toThrow("STOP");
    const bl = await lead("b"); await expect(Wa.send(B, bl, { text: "x" })).rejects.toThrow("Connect your WhatsApp"); // never falls back to another number
  });
  it("disconnect deletes the token", async () => { asOwner("a"); await call(portal, { op: "disconnect", kind: "whatsapp" }); expect(await Conn.connection("a", "whatsapp")).toBeNull(); expect(await send(key, event("919600000001", "w7"))).toBe(404); });
});
