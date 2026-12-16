import { beforeAll, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const { ticketStates } = await import("./state");
const T = schema.tickets, E = schema.partnerEscalations;
let n = 0;
const say = (ticketId: string, authorKind: string, clientId: string | null = null) => db.insert(schema.ticketMessages).values({ id: `m${++n}`, ticketId, authorUserId: "u", authorKind, body: "x", clientId, createdAt: new Date(Date.now() + n * 1000) });
const state = async (id: string) => { const [t] = await db.select().from(T).where(eq(T.id, id)); return (await ticketStates([t])).get(id); };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "migrations" });
  await db.insert(schema.orgs).values({ id: "o", name: "O", businessName: "O" });
  await db.insert(T).values(["a", "b"].map((id) => ({ id, orgId: "o", number: id, category: "chat", subject: "s", shipmentId: "shp" })));
});

it("a ticket goes pending → in progress → with courier → courier replied → solved → closed", async () => {
  await say("a", "customer");
  expect(await state("a")).toBe("pending");
  await say("a", "staff", "ack_a");
  await say("a", "staff", "raised_1");
  expect(await state("a")).toBe("pending"); // automatic notes are not an answer
  await say("a", "staff", "c1");
  expect(await state("a")).toBe("in_progress");
  await db.insert(E).values({ id: "e", ref: "VSE-1", shipmentId: "shp", awb: "A", provider: "velocity", ticketId: "a", issueType: "other", status: "draft", subject: "s", createdBy: "x" });
  expect(await state("a")).toBe("in_progress"); // a draft has not reached the courier
  await db.update(E).set({ status: "awaiting_reply", lastSentAt: new Date() });
  expect(await state("a")).toBe("with_courier");
  await say("b", "staff");
  expect(await state("b")).toBe("with_courier"); // another ticket about the same shipment
  await db.update(E).set({ status: "replied" });
  expect(await state("a")).toBe("courier_replied");
  await say("a", "customer");
  expect(await state("a")).toBe("pending");
  for (const s of ["resolved", "closed"] as const) { await db.update(T).set({ status: s }).where(eq(T.id, "a")); expect(await state("a")).toBe(s); }
  expect((await ticketStates([])).size).toBe(0);
});
