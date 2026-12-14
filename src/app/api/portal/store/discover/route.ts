import { orgSetting, saveOrgSetting } from "@/server/couriers";
import { run, storeGuard } from "@/server/store/api";
import { DISCOVER_KEY } from "@/server/store/features";

/** Hide the "New in your store builder" card on the store overview (per account, remembered). */
export async function POST() {
  const g = await storeGuard(); if (g.err) return g.err;
  return run(async () => {
    if (!(await orgSetting(g.s.orgId, DISCOVER_KEY))) await saveOrgSetting(g.s.orgId, DISCOVER_KEY, { at: new Date().toISOString() }, g.s.userId);
    return { ok: true };
  });
}
