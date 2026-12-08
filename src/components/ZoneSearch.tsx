import { formatINR } from "@/lib/money";
import { type Zone, ZONE_LABELS, zoneMatrix } from "@/lib/rate-chart";
import type { CityZone, ZoneCheck } from "@/server/zone-check";

const ZONES: Zone[] = ["A", "B", "C", "D", "E"];

/**
 * Zone search + zone matrix (owner 2026-12-08), the same on Admin and the Customer Portal: a GET form (Type, Pickup PIN,
 * Delivery PIN), the zone of that lane per courier with this account's booking price, and every state's big cities with
 * their zone from the pickup.
 */
export function ZoneSearch({ mode, origin, dest, result, cities = null, matrixHref, action, hidden = {}, children }: {
  mode: "B2C" | "B2B"; origin: string; dest: string; result: ZoneCheck | { error: string } | null;
  /** The couriers' own zone per city (saved for 12 h); null = the usual rule, with a link to check live. */
  cities?: CityZone[] | null; matrixHref?: string; /** form target, e.g. "#zones" to come back to the section */ action?: string;
  hidden?: Record<string, string>; children?: React.ReactNode;
}) {
  const matrix = cities ?? zoneMatrix(origin);
  const ok = result && !("error" in result) ? result : null;
  const zoneName = (z: Zone) => `Zone ${z} — ${ZONE_LABELS[z]}`;
  const place = (p: { pin: string; city?: string; state?: string }) => [p.city, p.state].filter(Boolean).join(", ") || p.pin;
  return (
    <>
      <section className="card mb16" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Zone Search</h2>
        <form action={action} className="row wrap" style={{ gap: 12, alignItems: "end" }}>
          {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          {children}
          <div className="field"><label htmlFor="zmode">Type</label><select id="zmode" name="mode" className="select" defaultValue={mode}><option value="B2C">B2C (parcels)</option><option value="B2B">B2B (cargo)</option></select></div>
          <div className="field"><label htmlFor="zorigin">Origin (pickup) PIN</label><input id="zorigin" name="origin" className="input" inputMode="numeric" pattern="[1-9][0-9]{5}" required defaultValue={origin} style={{ maxWidth: 130 }} /></div>
          <div className="field"><label htmlFor="zdest">Delivery PIN</label><input id="zdest" name="dest" className="input" inputMode="numeric" pattern="[1-9][0-9]{5}" defaultValue={dest} style={{ maxWidth: 130 }} /></div>
          <button className="btn btn-navy">Search</button>
        </form>
        {result && "error" in result && <p className="small err mt12" role="alert">{result.error}</p>}
        {ok && (
          <div className="mt12">
            <p className="small" style={{ margin: "0 0 4px" }}>{place(ok.origin)} ({ok.origin.pin}) → {place(ok.dest)} ({ok.dest.pin})</p>
            <p style={{ margin: "0 0 4px", fontSize: 18 }} className="b">{zoneName(ok.courierZone ?? ok.ruleZone)}</p>
            <p className="tiny muted" style={{ margin: "0 0 10px" }}>
              {ok.courierZone && ok.courierZone !== ok.ruleZone
                ? <>By the usual rule this lane is {zoneName(ok.ruleZone)}, but most couriers charge it as Zone {ok.courierZone}. Each courier&apos;s own zone is below.</>
                : <>Each courier&apos;s own zone for this lane is below — a courier may put a lane in a different zone.</>}
            </p>
            {ok.rows.length === 0 ? <p className="small muted">No courier serves this lane right now.</p> : (
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>Courier</th><th>Zone</th><th>Price ({ok.mode === "B2C" ? `${ok.grams / 1000} kg` : `${ok.grams / 1000} kg`}, prepaid, incl. GST)</th><th>ETA</th></tr></thead>
                <tbody>{ok.rows.map((r) => (
                  <tr key={r.carrierName + r.serviceName}>
                    <td className="small b">{r.carrierName}<div className="tiny muted">{r.serviceName}</div></td>
                    <td className="small">{r.zone ? <><b>Zone {r.zone}</b><div className="tiny muted">{ZONE_LABELS[r.zone]}</div></> : <span className="muted">—</span>}</td>
                    <td className="small b">{formatINR(r.pricePaise)}</td>
                    <td className="small">{r.etaDays != null ? `${r.etaDays} day${r.etaDays === 1 ? "" : "s"}` : "—"}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
            <p className="tiny muted" style={{ marginTop: 6 }}>These are the same prices as the Rate Calculator, booking and the Rate Chart PDF.</p>
          </div>
        )}
      </section>

      {matrix.length > 0 && (
        <section className="card mb16" style={{ padding: 18 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Zone Matrix — from pickup PIN {origin}</h2>
          <p className="tiny muted" style={{ marginTop: -4 }}>
            Zone A: within city (all of Delhi NCR is one city) · B: within state / nearby region (e.g. Delhi → Meerut, Panipat, Chandigarh) · C: metro to metro · D: rest of India · E: North East, J&amp;K, Andaman.
            {cities ? <>Worked out from the couriers&apos; live rates from this pickup (each city&apos;s rate matched with each zone&apos;s rate).</>
              : <>This list follows the usual rule; couriers often put nearby states in Zone B too. {matrixHref && <a className="link-navy" href={matrixHref}>Check every city with live courier rates (takes about 30 seconds)</a>}</>}
          </p>
          <div className="row wrap" style={{ gap: 12, alignItems: "start" }}>
            {ZONES.map((z) => {
              const list = matrix.filter((m) => m.zone === z);
              return (
                <div key={z} className="card" style={{ padding: 12, minWidth: 190, flex: "1 1 190px" }}>
                  <div className="b small">{zoneName(z)}</div>
                  {list.length === 0 ? <div className="tiny muted mt8">Your own city / nearby PINs</div> : (
                    <ul className="tiny" style={{ margin: "8px 0 0", paddingLeft: 16 }}>
                      {list.map((m) => <li key={m.pin}>{m.city}, {m.state} <span className="muted">({m.pin})</span></li>)}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
