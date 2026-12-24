import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { BOXES } from "@/lib/simple-crm";

// Owner 2026-12-24: Sales360 lists only people who came from an ad (and customers with an account); a plain WhatsApp
// chat stays in WhatsApp chats and is never lost.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));
const leads = await import("@/server/crm/leads");
const W = await import("@/server/crm/whatsapp");
const s360 = await import("./core");
const simple = await import("./simple");
const inbox = await import("./inbox");
const live = await import("./live-sheet");
const { report } = await import("./reports");

const owner = { userId: "u_owner", role: "owner" as const, s360: "owner" as const };
const PHONE = "555000111";
let n = 0;
const chat = (from: string, body: string, referral?: Record<string, unknown>) => W.handleCrmWebhook({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: PHONE },
  contacts: [{ wa_id: from, profile: { name: `P${from.slice(-3)}` } }], messages: [{ id: `w${++n}`, from, type: "text", text: { body }, ...(referral ? { referral } : {}) }] } }] }] }, PHONE);
const byMobile = async (m: string) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, m)))[0];
/** Where a person shows: [leads list, Simple CRM boxes, reports, WhatsApp chats]. */
async function where(id: string) {
  const boxes = (await Promise.all(BOXES.map((b) => simple.boxList(owner, b.key)))).flatMap((x) => x.rows.map((r) => r.id));
  return [(await s360.listLeads(owner, { view: "all" })).rows.some((r) => r.id === id), boxes.includes(id), (await inbox.listInbox(owner, "all")).some((r) => r.id === id)];
}
const counts = async () => { const k = await s360.kpis(owner), t = await s360.leadTotals(owner), b = await simple.boxCounts(owner), r = await report(owner);
  return [k.total, t.total, Object.values(b).reduce((x, y) => x + y, 0), Number((r as unknown as { total: { leads: number } }).total.leads)]; };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values([{ id: "u_owner", kind: "staff", name: "Owner", email: "o@example.test", staffRole: "owner" }, { id: "u_ravi", kind: "staff", name: "Ravi", email: "r@example.test", staffRole: "sales" }]);
}, 120_000);

describe("only people from ads are leads", () => {
  it("keeps a plain WhatsApp chat out of the leads, but in WhatsApp chats", async () => {
    await chat("919800000101", "Mera parcel kahan hai?");
    const l = await byMobile("9800000101");
    expect(l.inLeads).toBe(false);
    expect(await where(l.id)).toEqual([false, false, true]);
    expect(await counts()).toEqual([0, 0, 0, 0]);
  });
  it("shows a chat opened from a Click-to-WhatsApp ad, not one from an ordinary post", async () => {
    await chat("919800000102", "Rates?", { source_type: "ad", source_id: "1202", headline: "₹28 per parcel" });
    await chat("919800000103", "Hi", { source_type: "post", source_id: "77", headline: "Our office" });
    expect(await where((await byMobile("9800000102")).id)).toEqual([true, true, true]);
    expect(await where((await byMobile("9800000103")).id)).toEqual([false, false, true]);
    expect(await counts()).toEqual([1, 1, 1, 1]);
  });
  it("a WhatsApp person becomes a lead when they click an ad, fill the ad form, or staff assign them", async () => {
    for (const m of ["104", "105", "106"]) await chat(`919800000${m}`, "Hello");
    await chat("919800000104", "Hi again", { source_type: "ad", ctwa_clid: "abc" });
    const r = await leads.createLead({ name: "Form", mobile: "9800000105", source: "website", campaign: "Ad 1", fromAd: true }, null);
    expect(r.existing).toBe(true);
    const c = await byMobile("9800000106");
    await s360.assignLead(owner, c.id, "u_ravi");
    for (const m of ["104", "105", "106"]) expect(await where((await byMobile(`9800000${m}`)).id)).toEqual([true, true, true]);
    const note = await db.select().from(schema.crmNotifications).where(eq(schema.crmNotifications.category, "new_lead"));
    expect(note.filter((x) => x.body?.includes("came from an ad"))).toHaveLength(2);
  });
  it("shows customers with an account, Meta forms and staff's own entries; not an untagged website visitor", async () => {
    await db.insert(schema.orgs).values({ id: "o1", name: "Shop", businessName: "Shop" });
    await db.update(schema.crmLeads).set({ orgId: "o1" }).where(eq(schema.crmLeads.mobile, "9800000101"));
    expect((await where((await byMobile("9800000101")).id)).slice(0, 2)).toEqual([true, true]);
    const add = async (v: Parameters<typeof leads.createLead>[0], by: string | null) => (await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, (await leads.createLead(v, by)).id)))[0].inLeads;
    expect(await add({ name: "A", mobile: "9800000201", source: "meta_form", meta: { isOrganic: false } }, null)).toBe(true);
    expect(await add({ name: "B", mobile: "9800000202", source: "meta_form", meta: { isOrganic: true } }, null)).toBe(false);
    expect(await add({ name: "C", mobile: "9800000203", source: "call" }, "u_owner")).toBe(true);
    expect(await add({ name: "D", mobile: "9800000204", source: "website", fromAd: leads.adVisit({ source: "chatgpt.com" }) }, null)).toBe(false);
    expect(leads.adVisit({ source: "facebook" }) && leads.adVisit({ campaign: "x" }) && leads.adVisit({ fbclid: "y" })).toBe(true);
    expect(leads.adVisit(null)).toBe(false);
  });
  it("the Google Sheet and the Excel file hold exactly the shown leads", async () => {
    const shown = (await db.select().from(schema.crmLeads)).filter((l) => l.inLeads || l.orgId).map((l) => l.id).sort();
    const all = (await db.select().from(schema.crmLeads)).length;
    expect(all).toBeGreaterThan(shown.length);
    const pulled = (await live.sheetPull(owner)) as unknown as { tabs: Array<{ rows: Array<Array<string | number>> }> };
    const ids = JSON.stringify(pulled.tabs);
    for (const l of await db.select().from(schema.crmLeads)) expect(ids.includes(l.id)).toBe(shown.includes(l.id));
    expect((await simple.excelDownload(owner)).count).toBe(shown.length);
  });
  it("the migration sorts the leads that exist already the same way", async () => {
    const sqlText = readFileSync("./migrations/0137_ads_only_leads.sql", "utf8").split("--> statement-breakpoint")[1];
    const row = (id: string, v: Partial<typeof schema.crmLeads.$inferInsert>) => db.insert(schema.crmLeads).values({ id, name: id, source: "website", ...v });
    await row("m_wa", { source: "whatsapp", campaign: "WhatsApp message" });
    await row("m_waad", { source: "whatsapp", campaign: "Meta ad (WhatsApp): Vishwaship" });
    await row("m_waform", { source: "whatsapp", campaign: "WhatsApp message" });
    await row("m_wapost", { source: "whatsapp", campaign: "WhatsApp message" });
    await row("m_waclick", { source: "whatsapp", campaign: "WhatsApp message" });
    await row("m_tag", { campaign: "Vishwaship Leads - Form", answers: [{ q: "Business type", a: "x" }, { q: "Came from", a: "facebook" }] });
    await row("m_plain", { campaign: null });
    await row("m_sys", { source: "manual", createdBy: "system:marketing-intake" });
    await row("m_staff", { source: "manual", createdBy: "u_owner" });
    await row("m_organic", { source: "meta_form", metaIsOrganic: true }); await row("m_meta", { source: "meta_form" });
    const act = (leadId: string, body: string, meta: Record<string, unknown>) => db.insert(schema.crmActivities).values({ id: `a_${leadId}`, leadId, kind: "form", body, meta });
    await act("m_waform", "Filled the short form", { page: "start" });
    await act("m_wapost", "📣 Came from facebook / instagram post → WhatsApp", { adReferral: true });
    await act("m_waclick", "📣 Came from meta ad → WhatsApp", { adReferral: true });
    await client.exec(sqlText);
    const rows = await db.select().from(schema.crmLeads);
    const m = Object.fromEntries(rows.filter((r) => r.id.startsWith("m_")).map((r) => [r.id, r.inLeads]));
    expect(m).toEqual({ m_wa: false, m_waad: true, m_waform: true, m_wapost: false, m_waclick: true, m_tag: true, m_plain: false, m_sys: false, m_staff: true, m_organic: false, m_meta: true });
  });
});
