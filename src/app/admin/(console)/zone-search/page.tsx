import { ZoneSearch } from "@/components/ZoneSearch";
import { requireStaff } from "@/server/auth/session";
import { studioCustomers } from "@/server/rate-studio";
import { cityZones, readCityZones, zoneCheck } from "@/server/zone-check";

/** Admin Zone Search + Zone Matrix (owner 2026-12-08): default prices, or one customer's own prices. */
export default async function AdminZoneSearchPage({ searchParams }: { searchParams: Promise<{ mode?: string; origin?: string; dest?: string; org?: string; matrix?: string }> }) {
  const sp = await searchParams;
  await requireStaff("pricing.read");
  const mode = sp.mode === "B2B" ? "B2B" : "B2C";
  const customers = await studioCustomers();
  const orgId = customers.some((c) => c.id === sp.org) ? sp.org! : null;
  const origin = (sp.origin ?? "").trim();
  const dest = (sp.dest ?? "").trim();
  const result = origin && dest ? await zoneCheck(mode, origin, dest, orgId) : null;
  const okPin = /^[1-9]\d{5}$/.test(origin);
  const cities = okPin ? (sp.matrix === "1" ? await cityZones(mode, origin) : await readCityZones(mode, origin)) : null;
  const matrixHref = `/admin/zone-search/?mode=${mode}&origin=${origin}&dest=${dest}${orgId ? `&org=${orgId}` : ""}&matrix=1`;
  return (
    <>
      <div className="page-h"><h1>Zone Search</h1></div>
      <p className="small muted" style={{ marginTop: -6, maxWidth: 860 }}>
        Which zone a lane falls in, per courier, with the price booking charges — the website default prices, or a customer&apos;s own prices.
      </p>
      <ZoneSearch mode={mode} origin={origin} dest={dest} result={result} cities={cities} matrixHref={matrixHref}>
        <div className="field" style={{ minWidth: 240 }}>
          <label htmlFor="zorg">Prices of</label>
          <select id="zorg" name="org" className="select" defaultValue={orgId ?? ""}>
            <option value="">— Website default prices —</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      </ZoneSearch>
    </>
  );
}

export const maxDuration = 120;
