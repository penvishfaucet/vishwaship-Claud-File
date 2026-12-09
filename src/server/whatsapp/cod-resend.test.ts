import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on in-memory PGlite: a client resends the COD confirmation to a buyer who did not answer.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { resendCodConfirmation, sendCodConfirmation, COD_MAX_SENDS } = await import("./service");

const ORG = "org_cod";
const conf = async (id: string) => (await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.id, id)))[0];

async function heldOrder(i: number, status: string, orderStatus = "cod_hold") {
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: ORG, orderNumber: `VS-C${i}`, mode: "B2C", paymentType: "cod", codAmountPaise: 49900, declaredValuePaise: 49900,
    consignee: { name: "Ravi Kumar", mobile: "9876543210", line1: "1 MG Road", city: "Bengaluru", state: "KA", pincode: "560001" }, status: orderStatus });
  await db.insert(schema.codConfirmations).values({ id: `c${i}`, orgId: ORG, orderId: `o${i}`, status, sentAt: new Date() });
  await db.insert(schema.whatsappMessages).values({ id: `m${i}`, orgId: ORG, orderId: `o${i}`, event: "cod_confirmation", recipientMasked: "+91••••3210", dedupeKey: `wa:cod:o${i}`, status: "sent", providerMessageId: `wamid.first${i}` });
  return `c${i}`;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "COD Test", businessName: "COD Test Store" });
  await db.insert(schema.creditBalances).values({ orgId: ORG, credits: 100 });
});

describe("COD resend", () => {
  it("re-arms a no-response confirmation and sends one new message", async () => {
    const id = await heldOrder(1, "no_response");
    const r = await resendCodConfirmation(id, ORG);
    expect(r.ok).toBe(true);
    expect((await conf(id)).status).toBe("pending");
    expect((await conf(id)).sentAt).toBeNull();
    const jobs = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, "cod.send:o1:resend:%"));
    expect(jobs).toHaveLength(1);
    // the first message is kept as history under a retired key; the resend gets the live key
    expect((await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.id, "m1")))[0].dedupeKey).toMatch(/^wa:cod:o1:retired:/);
    expect((await sendCodConfirmation("o1")).status).toBe("sent");
    expect(await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.orderId, "o1"))).toHaveLength(2);
    // now waiting for the buyer again → no second resend
    expect((await resendCodConfirmation(id, ORG)).ok).toBe(false);
  });

  it("refuses when the order is no longer on hold, belongs to someone else, or was sent too often", async () => {
    expect((await resendCodConfirmation(await heldOrder(2, "no_response", "ready"), ORG)).ok).toBe(false);
    expect((await resendCodConfirmation(await heldOrder(3, "no_response"), "org_other")).ok).toBe(false);
    const id = await heldOrder(4, "send_failed");
    for (let k = 1; k < COD_MAX_SENDS; k++) {
      await db.insert(schema.whatsappMessages).values({ id: `m4_${k}`, orgId: ORG, orderId: "o4", event: "cod_confirmation", recipientMasked: "x", dedupeKey: `wa:cod:o4:retired:${k}`, status: "delivered" });
    }
    const r = await resendCodConfirmation(id, ORG);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Already sent/);
  });
});
