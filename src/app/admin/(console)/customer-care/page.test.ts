import { writeFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

// The admin page with real data, and its two forms sent as the browser sends them.
const db = drizzle(new PGlite(), { schema });
let role = "owner";
vi.stubGlobal("React", React);
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/integrations/services", () => ({ activeService: async () => null }));
vi.mock("@/server/auth/session", () => ({ requireStaff: async () => ({ userId: "u1", role }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`to ${u}`); }, useRouter: () => ({ refresh: () => {} }) }));
const Page = (await import("./page")).default;
const S = await import("@/server/care/line");
const page = (q = {}) => Page({ searchParams: Promise.resolve(q) });
type El = { type?: unknown; props?: { children?: unknown; action?: (f: FormData) => Promise<void> } };
const forms = (e: unknown): Array<(f: FormData) => Promise<void>> => Array.isArray(e) ? e.flatMap(forms) : e && typeof e === "object" && (e as El).props
  ? [...((e as El).type === "form" ? [(e as El).props!.action!] : []), ...forms((e as El).props!.children)] : [];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values({ id: "u1", kind: "staff", name: "O", email: "o@example.test", staffRole: "owner" });
  const t = (m: number) => new Date(Date.now() - m * 60_000);
  await db.insert(schema.careCalls).values([
    { id: "a", callUuid: "a", mobile: "9811100001", name: "Mohan Traders", topic: "delivery", status: "missed", startedAt: t(12) },
    { id: "b", callUuid: "b", mobile: "9811100002", topic: "sales", status: "missed", closed: true, startedAt: t(700) },
    { id: "c", callUuid: "c", mobile: "9811100003", name: "Ganga Sarees", topic: "account", status: "answered", agent: "Asha", seconds: 95, recordUrl: "https://media.vobiz.ai/r.mp3", startedAt: t(30) },
    { id: "d", callUuid: "d", mobile: "", status: "live", startedAt: t(1) },
  ]);
}, 60_000);

it("settings form saves the team, days and texts; a wrong number is reported", async () => {
  const fd = new FormData();
  for (const [k, v] of [["name0", "Asha"], ["mobile0", "98765 00001"], ["topics0", "delivery"], ["topics0", "account"], ["name1", "Ravi"], ["mobile1", "123"], ["from", "09:30"], ["to", "18:00"], ["ring", "25"], ["days", "1"], ["days", "2"], ["p_welcome", "नमस्ते जी।"]]) fd.append(k, v);
  await expect(forms(await page()).at(-1)!(fd)).rejects.toThrow("to /admin/customer-care/?saved=vobiz&bad=1");
  const s = await S.careSettings();
  expect(s).toMatchObject({ agents: [{ name: "Asha", mobile: "9876500001", topics: ["delivery", "account"] }], from: "09:30", to: "18:00", days: [1, 2], ringSeconds: 25, record: false });
  expect([s.phrases.welcome, s.phrases.main.includes("दो दबाएँ")]).toEqual(["नमस्ते जी।", true]);
});
it("shows calls, and the secret addresses only to those who may change settings", async () => {
  const html = renderToStaticMarkup(await page({ saved: "vobiz", bad: "1" }));
  for (const x of ["इन्हें वापस कॉल करें (2)", "Mohan Traders", "tel:+919811100001", "1:35 मिनट", "नंबर छिपा है", "/api/admin/care-line/recording/c/", "10 अंक का मोबाइल"]) expect(html).toContain(x);
  if (process.env.CARE_HTML) writeFileSync(process.env.CARE_HTML, html);
  const { token } = await S.careSettings();
  expect(html).toContain(token);
  role = "support"; expect(renderToStaticMarkup(await page())).not.toContain(token); role = "owner";
});
it("call-back form takes the call off the list", async () => {
  const fd = new FormData(); fd.set("id", "b"); fd.set("note", "रेट बताया");
  await forms(await page())[0](fd);
  expect((await S.careBoard()).waiting.map((c) => c.id)).toEqual(["a"]);
});
