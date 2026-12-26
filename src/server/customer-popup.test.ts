import { beforeAll, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const db = drizzle(new PGlite(), { schema });
const who = vi.hoisted(() => ({ s: null as null | { orgId: string; userId: string; impersonatorId?: string } }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ apiCustomer: async () => who.s }));
const { customerPopup, popupToShow, removeCustomerPopup, sendCustomerPopup } = await import("./customer-popup");
const { POST } = await import("@/app/api/portal/popup/route");
const post = (body: unknown) => POST(new Request("http://x/", { method: "POST", body: JSON.stringify(body) })).then((r) => r.status);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const id of ["a", "b"]) await db.insert(schema.orgs).values({ id, name: id, businessName: id });
});

it("one customer only, until closed; a new message shows again", async () => {
  expect((await sendCustomerPopup("a", "st", "x", "too short a heading")).ok).toBe(false);
  expect((await sendCustomerPopup("a", "st", "Sorry", "y".repeat(901))).ok).toBe(false);
  expect((await sendCustomerPopup("a", "st", " We are sorry ", "Line one\r\n\r\nLine two")).ok).toBe(true);
  const p = (await popupToShow("a", false))!;
  expect(p).toMatchObject({ title: "We are sorry", body: "Line one\n\nLine two" });
  expect([await popupToShow("b", false), await popupToShow("a", true)]).toEqual([null, null]);

  who.s = null; expect(await post({ id: p.id })).toBe(401);
  who.s = { orgId: "a", userId: "u" }; expect(await post({})).toBe(422);
  who.s = { orgId: "b", userId: "u" }; await post({ id: p.id }); // another account cannot close it
  who.s = { orgId: "a", userId: "st", impersonatorId: "st" }; await post({ id: p.id }); // nor staff viewing the account
  expect(await popupToShow("a", false)).not.toBeNull();
  who.s = { orgId: "a", userId: "u" }; expect(await post({ id: p.id })).toBe(200);
  expect(await popupToShow("a", false)).toBeNull();
  expect((await customerPopup("a"))?.seenAt).toBeTruthy();

  await sendCustomerPopup("a", "st", "Delivered", "Your parcel has arrived.");
  await post({ id: p.id }); // the old message, closed late, does not hide the new one
  expect(await popupToShow("a", false)).toMatchObject({ title: "Delivered" });
  await removeCustomerPopup("a");
  expect(await customerPopup("a")).toBeNull();
});
