import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Meta's template review result reaches Admin → WhatsApp Ops without anyone clicking Check.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const sync = await import("./template-sync");
const stateOf = async (event: string) => (await db.select().from(schema.notificationTemplates).where(eq(schema.notificationTemplates.event, event)))[0].approvalState;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.notificationTemplates).values([
    { id: "t1", channel: "whatsapp", event: "cod_confirmation", providerTemplateName: "vs_cod_confirm_en", language: "en", body: "x", approvalState: "submitted" },
    { id: "t2", channel: "whatsapp", event: "ndr_confirmation", providerTemplateName: "vs_ndr_confirm_en", language: "en", body: "x", approvalState: "submitted" },
  ]);
});

describe("template review sync", () => {
  it("maps Meta's statuses", () => {
    expect(sync.stateFromMeta("APPROVED")).toBe("approved");
    expect(sync.stateFromMeta("rejected")).toBe("rejected");
    expect(sync.stateFromMeta("PAUSED")).toBe("rejected");
    expect(sync.stateFromMeta("PENDING")).toBe("submitted");
    expect(sync.stateFromMeta("whatever")).toBeNull();
  });

  it("the webhook marks templates approved / rejected by name", async () => {
    const n = await sync.handleTemplateStatusWebhook({ entry: [{ changes: [
      { field: "message_template_status_update", value: { event: "APPROVED", message_template_name: "vs_cod_confirm_en" } },
      { field: "message_template_status_update", value: { event: "REJECTED", message_template_name: "vs_ndr_confirm_en", reason: "INVALID_FORMAT" } },
      { field: "messages", value: {} },
    ] }] });
    expect(n).toBe(2);
    expect(await stateOf("cod_confirmation")).toBe("approved");
    expect(await stateOf("ndr_confirmation")).toBe("rejected");
  });
});
