import "server-only";
import { desc, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";

/**
 * Decisions only a chartered accountant can take. They are recorded, never assumed: by the CA's own login (role "ca"), or
 * by the owner with the reference of the CA's written approval. Rows are append-only; the latest one of a topic counts.
 */
export const TOPICS = {
  tax_classification: { title: "Tax classification of every service", ask: "SAC, GST rate and place-of-supply rule of each service in Tax Setup", choices: null },
  wallet_advance: { title: "Wallet recharges", ask: "Is unused wallet money an advance for services (GST on receipt, receipt vouchers) or a genuine refundable deposit?", choices: ["advance", "deposit"] },
  eco: { title: "E-commerce operator (sections 52 and 9(5))", ask: "Do TCS and GSTR-8, or section 9(5), apply to Vishwaship's Online Store and local delivery?", choices: ["not_applicable", "applicable"] },
  historical_migration: { title: "Earlier months and old invoices", ask: "How earlier months, missing invoices and old document numbers are treated", choices: null },
  unregistered_pos: { title: "Place of supply for customers without a GSTIN", ask: "Courier services: the customer's address, or the place where the goods are handed over (IGST Act 12(8)(b))?", choices: ["billing_address", "handover"] },
  invoice_date: { title: "Date of the monthly invoice", ask: "Made on the 1st: dated the last day of the billed month, or the day it is made? Rule 47 allows 30 days from the supply; does monthly billing count as continuous supply, s.31(5)?", choices: ["month_end", "issue_date"] },
} as const;
export type Topic = keyof typeof TOPICS;
/** All four are needed before automatic monthly invoices start. */
export const REQUIRED: Topic[] = ["tax_classification", "wallet_advance", "eco", "historical_migration"];
export type Approval = typeof schema.caApprovals.$inferSelect;

export async function approvals(): Promise<Record<Topic, Approval | null>> {
  const db = await getDb();
  const rows = await db.select().from(schema.caApprovals).orderBy(desc(schema.caApprovals.createdAt));
  return Object.fromEntries(Object.keys(TOPICS).map((t) => [t, rows.find((r) => r.topic === t) ?? null])) as Record<Topic, Approval | null>;
}
export async function approvedChoice(topic: Topic) { const a = (await approvals())[topic]; return a?.decision === "approved" ? a : null; }

export class FinError extends Error {}

export async function recordApproval(by: { userId: string; role: string }, a: { topic: Topic; decision: "approved" | "rejected"; choice?: string; caName: string; caMembership?: string; reference: string; note?: string; evidenceKey?: string }) {
  const t = TOPICS[a.topic];
  if (a.decision === "approved" && t.choices && !(t.choices as readonly string[]).includes(a.choice ?? "")) throw new FinError("Choose which treatment the CA approved");
  const db = await getDb();
  const id = newId("caa");
  await db.transaction(async (tx) => {
    await tx.insert(schema.caApprovals).values({ id, topic: a.topic, decision: a.decision, choice: a.choice || null, caName: a.caName, caMembership: a.caMembership || null, reference: a.reference, note: a.note || null, evidenceKey: a.evidenceKey ?? null, recordedBy: by.userId, recordedRole: by.role });
    if (a.topic === "tax_classification") await tx.update(schema.gstServiceConfigs).set({ caStatus: a.decision, caBy: a.caName, caAt: new Date() }).where(eq(schema.gstServiceConfigs.caStatus, "pending"));
  });
  await audit({ actorUserId: by.userId, actorKind: "staff", action: "gst.ca_approval", targetType: "ca_approval", targetId: id, details: { topic: a.topic, decision: a.decision, choice: a.choice ?? null, caName: a.caName, reference: a.reference } });
  return id;
}

export type LiveState = { ready: boolean; on: boolean; missing: Topic[]; startedAt: string | null };
/** Automatic monthly billing runs only when every required topic is approved and the owner has switched it on. */
export async function liveState(): Promise<LiveState> {
  const { getSetting } = await import("@/server/quotes/service");
  const [a, s] = await Promise.all([approvals(), getSetting<{ on?: boolean; at?: string } | null>("gst_live_billing", null)]);
  const missing = REQUIRED.filter((t) => a[t]?.decision !== "approved");
  return { ready: missing.length === 0, on: missing.length === 0 && !!s.value?.on, missing, startedAt: s.value?.at ?? null };
}
export async function setLive(actor: string, on: boolean) {
  const st = await liveState();
  if (on && !st.ready) throw new FinError(`CA approval is missing for: ${st.missing.map((m) => TOPICS[m].title).join("; ")}`);
  const db = await getDb();
  const value = { on, at: new Date().toISOString(), by: actor };
  await db.insert(schema.pricingSettings).values({ key: "gst_live_billing", value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  await audit({ actorUserId: actor, actorKind: "staff", action: "gst.live_billing", details: { on } });
}
/** Staff bell, once per key (the hourly jobs call this again and again). */
export async function alertOnce(key: string, title: string, href: string, perm = "finance.read") {
  const db = await getDb();
  await db.insert(schema.staffAlerts).values({ id: `fin_${key}`.slice(0, 120), kind: "gst_finance", title: title.slice(0, 200), href, perm }).onConflictDoNothing();
}
