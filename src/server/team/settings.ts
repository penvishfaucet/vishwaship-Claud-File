import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/** Portal settings live in the existing key/value settings table, under keys that start with "team_". */
export async function teamSetting<T>(key: string, fallback: T): Promise<T> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, key));
  return row ? (row.value as T) : fallback;
}
export async function saveTeamSetting(key: string, value: unknown) {
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
}

/**
 * mock (default, everywhere): portal emails and WhatsApp messages are stored and shown as "Simulated" and never reach a provider.
 * live: only after the Super Admin switches it on (Team → Admin → Automation).
 */
export const deliveryMode = async (): Promise<"mock" | "live"> => ((await teamSetting<{ mode?: string }>("team_delivery_mode", {})).mode === "live" ? "live" : "mock");

export interface HiringSettings { offerValidDays: number; candidateRetentionDays: number; approvalDueHours: number; offerLinkDays: number }
export const HIRING_DEFAULTS: HiringSettings = { offerValidDays: 7, candidateRetentionDays: 180, approvalDueHours: 48, offerLinkDays: 7 };
export const hiringSettings = async (): Promise<HiringSettings> => ({ ...HIRING_DEFAULTS, ...(await teamSetting<Partial<HiringSettings>>("team_hiring", {})) });

/**
 * Sign-in and confirmation codes are shown on screen (labelled "Simulated") only in practice mode AND only outside
 * production. On the live site a code is always emailed to the person who asked for it and never shown, whatever the
 * delivery mode: otherwise the second step would protect nothing.
 */
export const codeOnScreen = async (): Promise<boolean> => process.env.NODE_ENV !== "production" && (await deliveryMode()) === "mock";
