import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

// "Customer view" switch inside a staff "Login as customer" session (owner 2026-12-29)
const db = drizzle(new PGlite(), { schema });
const jar = new Map<string, string>();
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => jar.set(k, v), delete: (k: string) => jar.delete(k) }),
  headers: async () => new Headers(),
}));
const { createSession, readSession, setCustomerPreview } = await import("./session");
const { isAdminView } = await import("@/server/finance/admin-view-costs");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org_p", name: "P", businessName: "P" });
  await db.insert(schema.users).values({ id: "u_p", orgId: "org_p", kind: "customer", name: "P", email: "p@example.test" } as typeof schema.users.$inferInsert);
});
beforeEach(() => jar.clear());
const me = async () => (await readSession("customer"))!;

describe("Customer view switch", () => {
  it("staff: starts in Admin view, switches both ways, and a newly opened account is in Admin view again", async () => {
    await createSession("u_p", "customer", { impersonatorId: "u_staff" });
    expect(isAdminView(await me())).toBe(true);
    await setCustomerPreview(await me(), true);
    expect((await me()).customerPreview).toBe(true);
    expect(isAdminView(await me())).toBe(false);
    expect((await me()).impersonatorId).toBe("u_staff"); // still recorded as staff
    await setCustomerPreview(await me(), false);
    expect(isAdminView(await me())).toBe(true);
    await setCustomerPreview(await me(), true);
    await createSession("u_p", "customer", { impersonatorId: "u_staff" });
    expect(isAdminView(await me())).toBe(true);
  });
  it("a customer or franchise can never get the Admin view through it", async () => {
    for (const meta of [{}, { impersonatorId: "u_fr", impersonatorKind: "franchise" as const }]) {
      await createSession("u_p", "customer", meta);
      await setCustomerPreview(await me(), true);
      expect((await me()).customerPreview).toBe(false);
      await setCustomerPreview(await me(), false);
      expect(isAdminView(await me())).toBe(false);
    }
  });
});
