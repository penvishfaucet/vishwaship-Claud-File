import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { parseSeries, s10Barcode } from "./indiapost";
import type { Result } from "./types";

/**
 * Next barcode from the series India Post assigned to the account (Admin → Courier Integrations → India Post →
 * Credentials: "Barcode series from / to", per environment). One atomic UPDATE … RETURNING on the account row
 * (config_public.ipBarcodeNext.<mode>), so two bookings never get the same number. India Post also rejects a
 * repeated barcode, so a lost race can only fail a booking, never double-book.
 */
export async function allocateIndiaPostBarcode(accountId: string, mode: "test" | "live", from?: string, to?: string): Promise<Result<string>> {
  const a = parseSeries(from), b = parseSeries(to);
  if (!a) return { ok: false, error: { category: "validation", message: "India Post barcode series (from) is not saved for this account", retryable: false } };
  const last = b && b.prefix === a.prefix ? b.serial : a.serial + 999;
  const db = await getDb();
  const res = await db.execute(sql`
    update provider_accounts
       set config_public = coalesce(config_public, '{}'::jsonb) || jsonb_build_object('ipBarcodeNext',
             coalesce(config_public->'ipBarcodeNext', '{}'::jsonb) || jsonb_build_object(${mode}::text,
               greatest(coalesce((config_public->'ipBarcodeNext'->>${mode})::bigint, ${a.serial}), ${a.serial}) + 1))
     where id = ${accountId}
     returning greatest(coalesce((config_public->'ipBarcodeNext'->>${mode})::bigint, ${a.serial + 1}), ${a.serial + 1}) - 1 as serial`);
  const rows = ((res as { rows?: Array<Record<string, unknown>> }).rows ?? (res as unknown as Array<Record<string, unknown>>)) ?? [];
  const serial = Number(rows[0]?.serial);
  if (!Number.isFinite(serial)) return { ok: false, error: { category: "upstream", message: "Could not reserve an India Post barcode", retryable: true } };
  if (serial > last) return { ok: false, error: { category: "validation", message: `India Post barcode series ${a.prefix}${String(a.serial).padStart(8, "0")}–${String(last).padStart(8, "0")} is used up — ask India Post for a new series and save it`, retryable: false } };
  return { ok: true, value: s10Barcode(a.prefix, serial) };
}
