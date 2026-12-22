import "server-only";
import { asc } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { fromExclusive, fromInclusive } from "@/lib/gst";
import { istYmd } from "@/lib/fin";

/**
 * Tax rule per service and date. A new or changed rule is a new row and is used only after the CA approved it, so an
 * unapproved rate never reaches an invoice; the rows carried over by migration 0129 ("gsc_…", today's live treatment)
 * are used until an approved rule replaces them.
 */
export type ServiceKey = "shipping" | "same_day" | "notifications" | "store" | "subscription" | "early_cod" | "other";
export const SERVICE_KEYS: ServiceKey[] = ["shipping", "same_day", "notifications", "store", "subscription", "early_cod", "other"];
export type ServiceConfig = typeof schema.gstServiceConfigs.$inferSelect;

export async function serviceConfigs(): Promise<ServiceConfig[]> {
  const db = await getDb();
  return db.select().from(schema.gstServiceConfigs).orderBy(asc(schema.gstServiceConfigs.service), asc(schema.gstServiceConfigs.effectiveFrom));
}
export function configOn(all: ServiceConfig[], service: string, at: Date): ServiceConfig {
  const d = istYmd(at);
  const usable = all.filter((c) => c.service === service && (c.caStatus === "approved" || (c.id.startsWith("gsc_"))) && c.effectiveFrom <= d && (!c.effectiveTo || c.effectiveTo >= d));
  const hit = usable.at(-1);
  if (!hit) throw new Error(`No approved GST rule for "${service}" on ${d}`);
  return hit;
}
/** GST charged by Vishwaship on a rule: exempt / nil / non-GST supplies and reverse charge carry none. */
export const chargedBps = (c: Pick<ServiceConfig, "taxability" | "mechanism" | "rateBps">) => (c.taxability === "taxable" && c.mechanism === "forward" ? c.rateBps : 0);

/** Tax on an amount by the rule. Prices are exclusive of GST unless the rule (or the caller) says they include it. */
export function taxOn(c: Pick<ServiceConfig, "taxability" | "mechanism" | "rateBps" | "priceBasis">, amountPaise: number, basis = c.priceBasis) {
  const bps = chargedBps(c);
  const r = basis === "inclusive" ? fromInclusive(amountPaise, bps) : fromExclusive(amountPaise, bps);
  return { ...r, totalPaise: r.taxablePaise + r.gstPaise, rateBps: bps };
}
