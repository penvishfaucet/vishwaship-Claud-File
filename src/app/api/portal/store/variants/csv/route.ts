import { z } from "zod";
import { parseJson } from "@/server/http";
import { run, storeAudit, storeGuard } from "@/server/store/api";
import { exportVariantsCsv, importVariantsCsv } from "@/server/store/variants";

/** GET → every variant of the store as CSV (edit in Excel / Google Sheets, then import). */
export async function GET() {
  const g = await storeGuard(); if (g.err) return g.err;
  const csv = await exportVariantsCsv(g.s.orgId);
  const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  return new Response(`﻿${csv}`, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="variants-${day}.csv"`, "cache-control": "private, no-store" } });
}

/** { text, apply? } → preview with per-row problems; apply = true saves everything (or nothing when a row has an error). */
export async function POST(req: Request) {
  const g = await storeGuard(); if (g.err) return g.err;
  const p = await parseJson(req, z.object({ text: z.string().min(1).max(3_000_000), apply: z.boolean().default(false) })); if (!p.ok) return p.res;
  return run(async () => {
    const r = await importVariantsCsv(g.s.orgId, g.s.userId, p.data.text, p.data.apply);
    if (r.applied) await storeAudit(g.s, "variants.csv_import", undefined, { rows: r.changes.length });
    return r;
  });
}
