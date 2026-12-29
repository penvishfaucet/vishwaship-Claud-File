import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const CFG = { phoneNumberId: "555000111", wabaId: "999000", accessToken: "EAAtest", appSecret: "s", verifyToken: "v".repeat(16) };
vi.mock("@/server/integrations/services", () => ({ activeService: async (a: string) => (a === "crm_whatsapp" ? CFG : null) }));
type Sent = { type: string; template?: { name: string; components: Array<{ type: string; parameters: Array<{ text?: string; parameter_name?: string }> }> }; text?: { body: string } };
let sent: Sent[] = [], approved = false;
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: { body?: string }) => {
    if (url.includes("/message_templates")) {
      const { CRM_EXTRA_TEMPLATES, onboardingComponents } = await import("@/server/crm/onboarding-wa");
      const t = CRM_EXTRA_TEMPLATES.walletNegative;
      return Response.json({ data: [{ name: t.name, status: approved ? "APPROVED" : "PENDING", language: "en", category: "UTILITY", components: onboardingComponents(t, "h") }] });
    }
    const b = JSON.parse(init.body ?? "{}"); if (b.type) sent.push(b);
    return Response.json({ messages: [{ id: `wamid.${sent.length}` }] });
  },
}));
const wh = await import("./wallet-hold");
const h = 3600_000, nine = Date.parse("2026-12-30T09:00:00+05:30");
const vals = () => Object.fromEntries(sent[0].template!.components.find((c) => c.type === "body")!.parameters.map((p) => [p.parameter_name, p.text]));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const o of ["org_1", "org_2"]) {
    await db.insert(schema.orgs).values({ id: o, name: o, businessName: `${o} Traders` });
    await db.insert(schema.users).values({ id: `u_${o}`, kind: "customer", orgId: o, name: "Ravi Kumar", email: `${o}@x.test`, mobile: o === "org_1" ? "9876543210" : "9876543211" });
    await db.insert(schema.wallets).values({ id: `w_${o}`, orgId: o, postedPaise: o === "org_1" ? -120_12 : 0 });
  }
}, 60_000);

describe("negative wallet warning on WhatsApp (owner 2026-12-29)", () => {
  it("not approved yet: nothing goes, the bell does; approved later: once, with the amount and a full 6 hours", async () => {
    await wh.noticeWalletDue("org_1", nine);
    expect(sent).toHaveLength(0);
    expect(await db.select().from(schema.inAppAlerts).where(like(schema.inAppAlerts.id, "al_wdue6_%"))).toHaveLength(1);
    approved = true;
    await wh.noticeWalletDue("org_1", nine + 5 * h);
    expect(sent).toHaveLength(1);
    expect(sent[0].template!.name).toBe("vishwaship_wallet_negative_v1");
    expect(vals()).toEqual({ name: "Ravi", due: "₹120.12", deadline: "30 Dec, 8:00 pm" });
    expect((await wh.walletDue("org_1", nine + 5 * h)).deadline).toBe(new Date(nine + 11 * h).toISOString()); // the popup says the same time
    await wh.noticeWalletDue("org_1", nine + 5 * h + 300_000);
    expect(sent).toHaveLength(1);
  });
  it("nothing at night, nothing for a wallet at ₹0 or more; popup and WhatsApp show the same time", async () => {
    sent = [];
    await wh.noticeWalletDue("org_2", nine);
    await db.update(schema.wallets).set({ postedPaise: -5_00 }).where(eq(schema.wallets.id, "w_org_2"));
    await wh.noticeWalletDue("org_2", nine - 2 * h);
    expect(sent).toHaveLength(0);
    await wh.noticeWalletDue("org_2", nine);
    expect(vals()).toMatchObject({ due: "₹5.00", deadline: "30 Dec, 3:00 pm" });
    expect((await wh.walletDue("org_2", nine)).deadline).toBe(new Date(nine + 6 * h).toISOString());
  });
});
