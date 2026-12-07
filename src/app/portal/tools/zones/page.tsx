import { and, eq } from "drizzle-orm";
import { ZoneSearch } from "@/components/ZoneSearch";
import { getDb, schema } from "@/server/db/client";
import { portalContext } from "@/server/portal/context";
import { rateLimit } from "@/server/security/rate-limit";
import { cityZones, readCityZones, zoneCheck } from "@/server/zone-check";

/** Customer Portal Zone Search + Zone Matrix (owner 2026-12-08): the zone of a lane, at this account's own prices. */
export default async function ZonesPage({ searchParams }: { searchParams: Promise<{ mode?: string; origin?: string; dest?: string; matrix?: string }> }) {
  const sp = await searchParams;
  const ctx = await portalContext();
  const mode = sp.mode === "B2B" ? "B2B" : "B2C";
  const db = await getDb();
  const [wh] = await db.select({ pincode: schema.warehouses.pincode }).from(schema.warehouses).where(and(eq(schema.warehouses.orgId, ctx.org.id), eq(schema.warehouses.active, true))).limit(1);
  const origin = (sp.origin ?? wh?.pincode ?? "").trim();
  const dest = (sp.dest ?? "").trim();
  let result = null;
  if (origin && dest) {
    const rl = await rateLimit(`zones:${ctx.org.id}`, 20, 60);
    result = rl.ok ? await zoneCheck(mode, origin, dest, ctx.org.id) : { error: "Too many searches. Please wait a minute and try again." };
  }
  let cities = /^[1-9]\d{5}$/.test(origin) ? await readCityZones(mode, origin) : null;
  if (!cities && sp.matrix === "1" && /^[1-9]\d{5}$/.test(origin)) {
    const rl = await rateLimit(`zones-matrix:${ctx.org.id}`, 3, 600);
    if (rl.ok) cities = await cityZones(mode, origin);
  }
  const matrixHref = `/portal/tools/zones/?mode=${mode}&origin=${origin}&dest=${dest}&matrix=1`;
  return (
    <>
      <div className="page-h">
        <div>
          <h1>Zone Search</h1>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Find which zone a pickup and delivery PIN fall in, and your price for it.</p>
        </div>
      </div>
      <ZoneSearch mode={mode} origin={origin} dest={dest} result={result} cities={cities} matrixHref={matrixHref} />
    </>
  );
}

export const maxDuration = 120;
