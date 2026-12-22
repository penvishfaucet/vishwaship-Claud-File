import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on in-memory PGlite: NDR case opening, the AI-call answer, credits and the manual push queue.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { openNdrCase, requestNdrAction, markPushed } = await import("./service");
const { mailNdrRequest } = await import("./courier-mail");
const mailJob = async (id: string) => mailNdrRequest(id, ((await caseOf(id)).requestPayload as { requestedAt: string }).requestedAt);
const { handleBolnaWebhook, decisionOf } = await import("./ai-call");

const ORG = "org_ndr";
let n = 0;
async function shipment(provider: "demo" | "delhivery_b2b") {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: ORG, orderNumber: `VS-N${i}`, mode: "B2C", paymentType: "cod", codAmountPaise: 50000, declaredValuePaise: 50000,
    consignee: { name: "Ravi Kumar", mobile: "9876543210", line1: "1 MG Road", city: "Bengaluru", state: "KA", pincode: "560001" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `s${i}`, orgId: ORG, orderId: `o${i}`, providerAccountId: provider === "demo" ? "pa_demo" : "pa_dl", provider, carrierCode: provider, carrierName: provider === "demo" ? "Demo" : "Delhivery", serviceName: "Surface",
    awb: `AWBN${i}`, bookingStatus: "confirmed", pickupStatus: "picked_up", status: "ndr", quoteId: "q", sellPaise: 10000, costPaise: 8000, chargeableWeightGrams: 500 });
  return `s${i}`;
}
const caseOf = async (id: string) => (await db.select().from(schema.ndrCases).where(eq(schema.ndrCases.id, id)))[0];
const credits = async () => (await db.select().from(schema.creditBalances).where(eq(schema.creditBalances.orgId, ORG)))[0].credits;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "NDR Test", businessName: "NDR Test Store" });
  await db.insert(schema.providerAccounts).values([
    { id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" },
    { id: "pa_dl", adapter: "delhivery_b2b", category: "shipping", label: "Delhivery B2B", status: "enabled" },
  ]);
  await db.insert(schema.creditBalances).values({ orgId: ORG, credits: 100 });
});

describe("NDR cases", () => {
  it("open automatically, one per failed attempt, and start the AI call only when switched on", async () => {
    const sid = await shipment("demo");
    const id1 = (await openNdrCase(sid))!;
    expect(await openNdrCase(sid)).toBe(id1); // same attempt reported twice
    expect((await caseOf(id1)).attempt).toBe(1);
    expect(await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ndr.ai_call"))).toHaveLength(0);

    await db.insert(schema.notificationSettings).values({ id: "ns_v", orgId: ORG, channel: "voice", event: "ndr_ai_call", enabled: true });
    const sid2 = await shipment("demo");
    const id2 = (await openNdrCase(sid2))!;
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ndr.ai_call"));
    expect(jobs.map((j) => (j.payload as { caseId: string }).caseId)).toContain(id2);
  });

  it("a courier without an NDR API goes to the Vishwaship push queue; marking it pushed closes it", async () => {
    const id = (await openNdrCase(await shipment("delhivery_b2b")))!;
    const r = await requestNdrAction({ caseId: id, orgId: ORG, kind: "reattempt", source: "client" });
    expect(r).toMatchObject({ ok: true, status: "queued" });
    const c = await caseOf(id);
    expect(c.status).toBe("action_requested");
    expect((c.requestPayload as { manual?: boolean }).manual).toBe(true);
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ndr.courier_mail"))).map((j) => (j.payload as { caseId: string }).caseId)).toContain(id);
    expect(await mailJob(id)).toBe("waiting"); // the mail cannot leave here: staff are told
    expect((await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "ndr_push"))).length).toBeGreaterThan(0);
    // a second click (or a late AI answer) cannot act again
    expect((await requestNdrAction({ caseId: id, orgId: ORG, kind: "rto", source: "ai_call" })).ok).toBe(false);
    expect(await markPushed(id, "staff_1")).toBe(true);
    expect((await caseOf(id)).status).toBe("acknowledged");
  });
});

describe("AI call result (Bolna webhook)", () => {
  async function calling(exec: string, provider: "demo" | "delhivery_b2b" = "demo") {
    const id = (await openNdrCase(await shipment(provider)))!;
    await db.update(schema.creditBalances).set({ credits: 68 }).where(eq(schema.creditBalances.orgId, ORG)); // 100 − 32 held
    await db.insert(schema.creditEntries).values({ id: `ce_${exec}`, orgId: ORG, kind: "settle", credits: -32, idempotencyKey: `ndr:charge:${id}:1`, refType: "ndr_ai_call", refId: `${id}:1` });
    await db.update(schema.ndrCases).set({ requestPayload: { aiCall: { state: "calling", attempts: 1, executionId: exec, credits: 32, chargedKey: `${id}:1`, updatedAt: "" } } }).where(eq(schema.ndrCases.id, id));
    return id;
  }

  it("buyer says yes → re-attempt sent to the courier, credits kept", async () => {
    const id = await calling("ex_yes");
    const r = await handleBolnaWebhook({ id: "ex_yes", status: "completed", conversation_duration: 48, extracted_data: { ndr_decision: "reattempt", preferred_date: "tomorrow evening" } });
    expect(r.result).toBe("ok:reattempt:acknowledged");
    const c = await caseOf(id);
    expect(c).toMatchObject({ status: "acknowledged", requestedAction: "reattempt" });
    expect((c.requestPayload as { aiCall: { preferredDate: string } }).aiCall.preferredDate).toBe("tomorrow evening");
    expect(await credits()).toBe(68);
    expect((await handleBolnaWebhook({ id: "ex_yes", status: "completed" })).result).toBe("duplicate");
  });

  it("buyer says no → return requested (queued for the team when the courier has no API)", async () => {
    const id = await calling("ex_no", "delhivery_b2b");
    const r = await handleBolnaWebhook({ execution_id: "ex_no", status: "completed", conversation_duration: 30, extracted_data: { ndr_decision: "rto" } });
    expect(r.result).toBe("ok:rto:queued");
    expect(await caseOf(id)).toMatchObject({ status: "action_requested", requestedAction: "rto" });
  });

  it("no answer → credits given back and one more call scheduled", async () => {
    const id = await calling("ex_na");
    const r = await handleBolnaWebhook({ id: "ex_na", status: "no-answer", conversation_duration: 0 });
    expect(r.result).toBe("ok:no_answer");
    expect(await credits()).toBe(100);
    const retry = await db.select().from(schema.jobs).where(and(eq(schema.jobs.queue, "ndr.ai_call"), eq(schema.jobs.dedupeKey, `ndr.ai_call:${id}:2`)));
    expect(retry).toHaveLength(1);
    expect((await caseOf(id)).status).toBe("open");
  });
});

describe("reading the buyer's answer", () => {
  it("from extracted fields, in English or Hindi", () => {
    expect(decisionOf({ extracted_data: { ndr_decision: "reattempt" } }).outcome).toBe("reattempt");
    expect(decisionOf({ extracted_data: { wants_delivery: "Yes" } }).outcome).toBe("reattempt");
    expect(decisionOf({ extracted_data: { customer_decision: "haan, kal bhej do" } }).outcome).toBe("reattempt");
    expect(decisionOf({ extracted_data: { wants_delivery: "No" } }).outcome).toBe("rto");
    expect(decisionOf({ extracted_data: { decision: "nahi chahiye, cancel" } }).outcome).toBe("rto");
    expect(decisionOf({ extracted_data: {} }).outcome).toBe("unclear");
  });
});

describe("NDR WhatsApp to the buyer", () => {
  const press = (contextId: string, text: string, id: string) => ({ entry: [{ changes: [{ value: { messages: [{ from: "919876543210", id, type: "button", button: { text }, context: { id: contextId } }] } }] }] });
  const sentMessage = async (caseId: string) => (await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.dedupeKey, `wa:ndr:${caseId}`)))[0];

  it("is queued when a case opens, then sent once", async () => {
    const { sendNdrWhatsapp } = await import("@/server/whatsapp/service");
    const id = (await openNdrCase(await shipment("demo")))!;
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "ndr.whatsapp"));
    expect(jobs.map((j) => (j.payload as { caseId: string }).caseId)).toContain(id);
    expect((await sendNdrWhatsapp(id)).status).toBe("sent");
    expect((await sendNdrWhatsapp(id)).status).toBe("duplicate");
    expect(((await caseOf(id)).requestPayload as { whatsapp?: { state: string } }).whatsapp?.state).toBe("sent");
  });

  it("“Return the order” requests RTO; a second tap changes nothing", async () => {
    const { sendNdrWhatsapp, handleMetaWebhook } = await import("@/server/whatsapp/service");
    const id = (await openNdrCase(await shipment("delhivery_b2b")))!;
    await sendNdrWhatsapp(id);
    const m = await sentMessage(id);
    expect(m.providerMessageId).toBeTruthy();
    const r = await handleMetaWebhook(press(m.providerMessageId!, "Return the order", "wamid.rto1"));
    expect(r.result).toBe("ok:ndr:rto:queued"); // Delhivery B2B has no NDR API → Vishwaship push queue
    expect(await caseOf(id)).toMatchObject({ status: "action_requested", requestedAction: "rto" });
    expect(((await caseOf(id)).requestPayload as { source?: string }).source).toBe("whatsapp");
    expect((await handleMetaWebhook(press(m.providerMessageId!, "Deliver again", "wamid.rto2"))).result).toBe("ignored:ndr_already_decided");
    const alerts = await db.select().from(schema.inAppAlerts).where(and(eq(schema.inAppAlerts.orgId, ORG), eq(schema.inAppAlerts.kind, "ndr")));
    expect(alerts.some((a) => a.title.includes("Return the order"))).toBe(true);
  });

  it("“Deliver again” requests a re-attempt", async () => {
    const { sendNdrWhatsapp, handleMetaWebhook } = await import("@/server/whatsapp/service");
    const id = (await openNdrCase(await shipment("demo")))!;
    await sendNdrWhatsapp(id);
    const m = await sentMessage(id);
    const r = await handleMetaWebhook(press(m.providerMessageId!, "Deliver again", "wamid.re1"));
    expect(r.result).toMatch(/^ok:ndr:reattempt:/);
    expect((await caseOf(id)).requestedAction).toBe("reattempt");
  });

  it("is not sent when the client switched it off", async () => {
    const { sendNdrWhatsapp } = await import("@/server/whatsapp/service");
    await db.insert(schema.notificationSettings).values({ id: "ns_ndr_wa", orgId: ORG, channel: "whatsapp", event: "ndr_confirmation", enabled: false });
    const id = (await openNdrCase(await shipment("demo")))!;
    expect((await sendNdrWhatsapp(id)).status).toBe("skipped");
    expect(((await caseOf(id)).requestPayload as { whatsapp?: { state: string } }).whatsapp?.state).toBe("skipped");
  });
});

describe("RTO on a partner that takes returns only in its panel (Shipmozo)", () => {
  const alerts = async (sid: string) => db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.id, `rtop_${sid}`));
  const pushes = async (sid: string) => (await db.select().from(schema.crmNotifications)).filter((x) => x.dedupeKey?.startsWith(`rto-panel:${sid}:`)).map((x) => x.userId).sort();
  async function shipmozo(status = "ndr") {
    const sid = await shipment("delhivery_b2b");
    await db.update(schema.shipments).set({ provider: "shipmozo", status }).where(eq(schema.shipments.id, sid));
    return sid;
  }
  beforeAll(async () => {
    await db.insert(schema.users).values([
      { id: "st_owner", kind: "staff", name: "Owner", email: "o@x.test", staffRole: "owner" },
      { id: "st_support", kind: "staff", name: "Support", email: "s@x.test", staffRole: "support" },
      { id: "st_sales", kind: "staff", name: "Sales", email: "sa@x.test", staffRole: "sales" },
      { id: "st_gone", kind: "staff", name: "Gone", email: "g@x.test", staffRole: "owner", active: false },
    ]);
  });

  it("asked on a ticket: waits in the push queue; bell + phone once, not to sales or former staff", async () => {
    const { queuePanelReturn } = await import("./panel-return");
    const sid = await shipmozo();
    const id = (await openNdrCase(sid))!;
    expect(await queuePanelReturn(sid)).toBe(true);
    expect(await caseOf(id)).toMatchObject({ status: "action_requested", requestedAction: "rto", requestPayload: { manual: true } });
    const [al] = await alerts(sid);
    expect(al.title).toContain("press Return in the Shipmozo panel");
    expect(al.title).toContain("NDR Test Store");
    expect(await pushes(sid)).toEqual(["st_owner", "st_support"]);
    expect(await queuePanelReturn(sid)).toBe(false); // the customer writes again
    await markPushed(id, "st_owner");
    expect(await queuePanelReturn(sid)).toBe(false); // done already
    expect(await alerts(sid)).toHaveLength(1);
  });

  it("the customer's own Return click gives the same alert; a re-attempt does not give the RTO one", async () => {
    const a = await shipmozo(), b = await shipmozo();
    await requestNdrAction({ caseId: (await openNdrCase(a))!, orgId: ORG, kind: "rto", source: "client" });
    await requestNdrAction({ caseId: (await openNdrCase(b))!, orgId: ORG, kind: "reattempt", source: "client" });
    expect(await alerts(a)).toHaveLength(1);
    expect(await alerts(b)).toHaveLength(0);
  });

  it("a return after a re-attempt request, or with no failed attempt on record, still reaches the queue", async () => {
    const { queuePanelReturn } = await import("./panel-return");
    const a = await shipmozo(), b = await shipmozo("in_transit");
    const id = (await openNdrCase(a))!;
    await requestNdrAction({ caseId: id, orgId: ORG, kind: "reattempt", source: "client" });
    await markPushed(id, "st_owner");
    expect(await queuePanelReturn(a)).toBe(true);
    const c = await caseOf(id);
    expect(c).toMatchObject({ status: "action_requested", requestedAction: "rto" });
    expect((c.requestPayload as { pushedAt?: string }).pushedAt).toBeUndefined();
    expect(await queuePanelReturn(b)).toBe(true);
    expect((await db.select().from(schema.ndrCases).where(eq(schema.ndrCases.shipmentId, b)))[0]).toMatchObject({ status: "action_requested", requestedAction: "rto" });
  });

  it("a re-attempt rings the bell and the phones once per failed attempt, with the panel's button; also when asked on a ticket", async () => {
    const { queuePanelReattempt } = await import("./panel-return");
    const sid = await shipmozo();
    const bell = async (id: string) => db.select().from(schema.staffAlerts).where(like(schema.staffAlerts.id, `ndrp_${id}%`));
    const rang = async (id: string) => (await db.select().from(schema.crmNotifications)).filter((x) => x.dedupeKey?.startsWith(`ndr-panel:${id}:`)).map((x) => x.userId).sort();
    const first = (await openNdrCase(sid))!;
    expect(await queuePanelReattempt(sid)).toBe(true);
    expect(await caseOf(first)).toMatchObject({ status: "action_requested", requestedAction: "reattempt", requestPayload: { manual: true } });
    expect((await bell(first))[0].title).toContain("press Re-Attempt in the Shipmozo panel");
    expect(await rang(first)).toEqual(["st_owner", "st_support"]);
    expect(await queuePanelReattempt(sid)).toBe(false); // written again
    expect(await rang(first)).toHaveLength(2);
    await markPushed(first, "st_owner");
    const second = (await openNdrCase(sid))!; // the courier fails again
    await requestNdrAction({ caseId: second, orgId: ORG, kind: "reattempt", source: "whatsapp" });
    expect(await rang(second)).toEqual(["st_owner", "st_support"]);
    // another partner without an API: alerted too, without the Shipmozo steps
    const other = (await openNdrCase(await shipment("delhivery_b2b")))!;
    await requestNdrAction({ caseId: other, orgId: ORG, kind: "update_address", payload: { line1: "2 New Road" }, source: "client" });
    expect(await bell(other)).toHaveLength(0); // the mail first
    await mailJob(other);
    expect((await bell(other))[0].title).toMatch(/^New address: pass it to the courier/);
    expect(await rang(other)).toHaveLength(2);
    // no failed attempt waiting: nothing
    expect(await queuePanelReattempt(await shipmozo("in_transit"))).toBe(false);
  });

  it("nothing for other partners, or for a parcel already returning or delivered", async () => {
    const { queuePanelReturn } = await import("./panel-return");
    for (const sid of [await shipment("delhivery_b2b"), await shipmozo("rto_initiated"), await shipmozo("delivered")]) {
      expect(await queuePanelReturn(sid)).toBe(false);
      expect(await alerts(sid)).toHaveLength(0);
    }
  });
});
