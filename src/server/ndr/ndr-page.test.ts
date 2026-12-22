import { beforeAll, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import * as schema from "@/server/db/schema";

// The customer's NDR page, rendered from real rows: what each failed delivery shows and which ones can be asked again.
(globalThis as { React?: unknown }).React = React; // the test build uses the classic JSX runtime
const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }), usePathname: () => "/portal/ndr/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/components/portal/daily/HelpTip", () => ({ HelpTip: () => null }));
vi.mock("@/server/portal/context", () => ({ portalContext: async () => ({ org: { id: "org" }, credits: 0 }) }));
vi.mock("@/server/ndr/ai-call", () => ({ bolnaAccount: async () => null }));
vi.mock("@/server/own-providers", () => ({ ownCalling: async () => null }));
vi.mock("@/server/whatsapp/service", () => ({ creditCost: async () => 1, ndrWhatsappOn: async () => false, whatsappMode: async () => "demo" }));
const { default: NdrPage } = await import("@/app/portal/ndr/page");

const ago = (h: number) => new Date(Date.now() - h * 3600_000);
async function row(i: number, c: Partial<typeof schema.ndrCases.$inferInsert>, status = "ndr") {
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: "org", orderNumber: `VS-${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 1000, consignee: { name: "Ravi" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `s${i}`, orgId: "org", orderId: `o${i}`, providerAccountId: "p", provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB700${i}`, bookingStatus: "confirmed", status, quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
  await db.insert(schema.ndrCases).values({ id: `c${i}`, orgId: "org", shipmentId: `s${i}`, kind: "ndr", reason: "Consignee Unavailable", createdAt: ago(20), ...c });
}
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "Shree", businessName: "Shree Traders" });
  await row(1, { status: "open", deadlineAt: ago(-10) });
  await row(2, { status: "action_requested", requestedAction: "reattempt", requestPayload: { manual: true, requestedAt: ago(14).toISOString(), mailId: "m2" } });
  await row(3, { status: "action_requested", requestedAction: "reattempt", requestPayload: { manual: true, requestedAt: ago(1).toISOString(), mailNote: "Daily limit" } });
  await row(4, { status: "open" }, "rto_initiated");
  await db.insert(schema.partnerEscalations).values({ id: "e2", ref: "VSE-AAAAAA", shipmentId: "s2", awb: "AWB7002", provider: "shipmozo", carrierCode: "delhivery", issueType: "reattempt", status: "replied", subject: "s", createdBy: "system:ndr", lastReplyAt: ago(10), ticketId: "t2" });
  await db.insert(schema.supportAgentMessages).values({ id: "m2", kind: "partner_email", escalationId: "e2", subject: "s", body: "b", status: "sent", sentAt: ago(13.9), createdBy: "system:ndr" });
});

it("shows the buttons, the way of the request, and 'ask again' only when due", async () => {
  const html = renderToStaticMarkup(await NdrPage({ searchParams: Promise.resolve({}) }));
  if (process.env.NDR_HTML) writeFileSync(process.env.NDR_HTML, html);
  const tr = (awb: string) => html.split("<tr>").find((x) => x.includes(awb))!;
  expect(tr("AWB7001")).toContain(">Reattempt<");
  expect(tr("AWB7002")).toMatch(/Re-attempt requested[\s\S]*Sent to the courier[\s\S]*Courier replied[\s\S]*\/portal\/support\/t2[\s\S]*Ask again[\s\S]*>Reattempt</);
  expect(tr("AWB7003")).toContain("Going to the courier");
  expect(tr("AWB7003")).not.toMatch(/Daily limit|>Reattempt</);
  expect(tr("AWB7004")).not.toContain(">Reattempt<");
  expect(html).not.toMatch(/shipmozo/i);
});
