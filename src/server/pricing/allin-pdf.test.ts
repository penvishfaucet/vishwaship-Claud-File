import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/auth/session", () => ({ apiStaff: async () => ({ userId: "staff1" }) }));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
});

describe("Flat All-in rate list PDF", () => {
  it("refuses before the card exists, then gives a PDF", async () => {
    const { GET } = await import("@/app/api/admin/allin/pdf/route");
    expect((await GET(new Request("http://x/api/admin/allin/pdf/?for=Test"))).status).toBe(409);
    await (await import("./allin")).recalcAllinCard({}, "staff1");
    const r = await GET(new Request("http://x/api/admin/allin/pdf/?for=Test%20Shop"));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/pdf");
    const b = new Uint8Array(await r.arrayBuffer());
    expect(new TextDecoder().decode(b.slice(0, 5))).toBe("%PDF-");
    if (process.env.ALLIN_PDF_OUT) writeFileSync(process.env.ALLIN_PDF_OUT, b);
  });
});
