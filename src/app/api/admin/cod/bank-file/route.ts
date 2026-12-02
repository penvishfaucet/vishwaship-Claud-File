import { and, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { BANK_FILE_HEADERS, bankFileCsv, bankFileRows } from "@/server/cod/payouts";
import { xlsxBook } from "@/server/cod/statement";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";

/**
 * GET /api/admin/cod/bank-file?ids=a,b (or ?run=…, or nothing = every scheduled payout) — bank NEFT bulk-transfer file of
 * COD payouts not yet transferred. Excel by default (account numbers kept as text, an empty UTR column to fill and upload
 * back); ?format=csv for the older CSV.
 */
export async function GET(req: Request) {
  const s = await apiStaff("cod.remit");
  if (!s) return apiError(403, "forbidden", "You cannot download payout files");
  const u = new URL(req.url);
  const run = u.searchParams.get("run");
  let ids = (u.searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 20_000);
  const db = await getDb();
  if (run) ids = (await db.select({ id: schema.codRemittances.id }).from(schema.codRemittances).where(and(eq(schema.codRemittances.runId, run), eq(schema.codRemittances.status, "scheduled")))).map((x) => x.id);
  if (!ids.length) ids = (await db.select({ id: schema.codRemittances.id }).from(schema.codRemittances).where(eq(schema.codRemittances.status, "scheduled"))).map((x) => x.id);
  const day = new Date().toISOString().slice(0, 10);
  if (u.searchParams.get("format") === "csv") {
    const f = await bankFileCsv(ids);
    if (!f.count) return apiError(404, "not_found", "No scheduled payouts with a bank account to pay");
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "admin.cod_bank_file", details: { count: f.count, totalPaise: f.totalPaise, run, format: "csv" } });
    return new Response(f.csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="vishwaship-cod-neft-${day}.csv"`, "cache-control": "no-store" } });
  }
  const f = await bankFileRows(ids);
  if (!f.count) return apiError(404, "not_found", "No scheduled payouts with a bank account to pay");
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "admin.cod_bank_file", details: { count: f.count, totalPaise: f.totalPaise, run, format: "xlsx" } });
  const buf = await xlsxBook([{ name: "NEFT", headers: BANK_FILE_HEADERS, rows: [...f.rows, ["Total", "", "", "", (f.totalPaise / 100).toFixed(2), `${f.count} payouts`, "", "", ""]], text: [1, 2, 6, 8], widths: [28, 22, 14, 18, 14, 26, 30, 28, 22] }]);
  return new Response(buf, { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="vishwaship-cod-neft-${day}.xlsx"`, "cache-control": "no-store" } });
}
