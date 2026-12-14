import { z } from "zod";
import { parseJson } from "@/server/http";
import { fail, run, storeAudit, storeGuard } from "@/server/store/api";
import { storeFeatures } from "@/server/store/features";
import { CatalogInput, catalogOverview, catalogReportCsv, checkCatalog, disconnectCatalog, saveCatalog, syncCatalog } from "@/server/store/meta-catalog";
import { storeForOrg } from "@/server/store/service";

async function gate(orgId: string) {
  const s = await storeForOrg(orgId);
  if (!s) return null;
  const f = await storeFeatures(s.id);
  return f.meta_catalog ? s : null;
}

/** GET → catalogue status (never the token); ?report=1 → per-item sync report as CSV. */
export async function GET(req: Request) {
  const g = await storeGuard(); if (g.err) return g.err;
  const s = await gate(g.s.orgId); if (!s) return fail("The Meta catalogue is not available for this store", 403);
  if (new URL(req.url).searchParams.get("report")) {
    const csv = await catalogReportCsv(s.id);
    return new Response(`﻿${csv}`, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="meta-catalogue-report.csv"`, "cache-control": "private, no-store" } });
  }
  return run(() => catalogOverview(g.s.orgId, s.id));
}

/** Save catalogue ID / token (checked live with Meta). A blank token keeps the saved one. */
export async function PUT(req: Request) {
  const g = await storeGuard(); if (g.err) return g.err;
  const s = await gate(g.s.orgId); if (!s) return fail("The Meta catalogue is not available for this store", 403);
  const p = await parseJson(req, CatalogInput); if (!p.ok) return p.res;
  return run(async () => {
    const r = await saveCatalog(g.s.orgId, g.s.userId, p.data);
    await storeAudit(g.s, "meta_catalog.save", s.id, { catalogId: p.data.catalogId, tokenChanged: !!p.data.token, ok: r.ok });
    return r;
  });
}

/** { action: check | sync | disconnect } */
export async function POST(req: Request) {
  const g = await storeGuard(); if (g.err) return g.err;
  const s = await gate(g.s.orgId); if (!s) return fail("The Meta catalogue is not available for this store", 403);
  const p = await parseJson(req, z.object({ action: z.enum(["check", "sync", "disconnect"]), full: z.boolean().default(false) })); if (!p.ok) return p.res;
  return run(async () => {
    if (p.data.action === "check") return checkCatalog(g.s.orgId, g.s.userId);
    if (p.data.action === "disconnect") { await disconnectCatalog(g.s.orgId); await storeAudit(g.s, "meta_catalog.disconnect", s.id); return { ok: true, message: "Catalogue disconnected" }; }
    if (s.status !== "live") return { ok: false, message: "Publish your store first — Meta needs live product links" };
    const r = await syncCatalog(s.id, p.data.full ? "full" : "manual");
    await storeAudit(g.s, "meta_catalog.sync", s.id, { ok: r.ok, message: r.message });
    return { ok: r.ok, message: r.message };
  });
}
