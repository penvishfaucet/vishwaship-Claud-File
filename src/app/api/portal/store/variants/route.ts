import { parseJson } from "@/server/http";
import { run, storeAudit, storeGuard } from "@/server/store/api";
import { BulkInput, bulkVariants, listVariants } from "@/server/store/variants";

/** GET ?q=&status=&page=&sort= → this store's variants (one page). */
export async function GET(req: Request) {
  const g = await storeGuard(); if (g.err) return g.err;
  const u = new URL(req.url).searchParams;
  const status = (["active", "inactive", "low", "out"] as const).find((x) => x === u.get("status")) ?? "";
  return run(() => listVariants(g.s.orgId, { q: u.get("q") ?? "", status, page: Number(u.get("page")) || 1, size: Number(u.get("size")) || 50, sort: u.get("sort") ?? "", productId: u.get("product") ?? undefined }));
}

/** { ids, set, apply } → preview (apply=false) or apply one bulk change to the chosen variants. */
export async function POST(req: Request) {
  const g = await storeGuard(); if (g.err) return g.err;
  const p = await parseJson(req, BulkInput); if (!p.ok) return p.res;
  return run(async () => {
    const r = await bulkVariants(g.s.orgId, g.s.userId, p.data);
    if (r.applied) await storeAudit(g.s, "variants.bulk", undefined, { count: p.data.ids.length, set: p.data.set });
    return r;
  });
}
