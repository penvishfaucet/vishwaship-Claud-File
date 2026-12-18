import Link from "next/link";
import { allinAction } from "@/app/admin/(console)/pricing/allin-actions";
import { ALLIN_SLABS, ALLIN_SPEEDS, ALLIN_SPEED_LABEL, type AllinConfig, allinIncludes, preTax } from "@/lib/allin";
import { formatINR } from "@/lib/money";
import { allinAccounts, allinPlans } from "@/server/pricing/allin";

const kg = (g: number) => `${g / 1000} kg`;

/** Settings of a Flat plan (new plan form and the plan's own form). */
function Settings({ c, canWrite, idp }: { c: AllinConfig; canWrite: boolean; idp: string }) {
  return (
    <div className="row wrap" style={{ gap: 12, alignItems: "end" }}>
      <div className="field"><label htmlFor={`${idp}-m`}>Profit % (target)</label><input id={`${idp}-m`} name="marginPct" className="input" type="number" step="0.5" min="0" max="100" defaultValue={c.marginBps / 100} style={{ width: 90 }} disabled={!canWrite} /></div>
      <div className="field"><label htmlFor={`${idp}-mm`}>Least profit per shipment %</label><input id={`${idp}-mm`} name="minMarginPct" className="input" type="number" step="0.5" min="0" max="50" defaultValue={c.minMarginBps / 100} style={{ width: 90 }} disabled={!canWrite} /></div>
      <div className="field"><label htmlFor={`${idp}-cod`}>COD charge</label>
        <select id={`${idp}-cod`} name="includeCod" className="input" defaultValue={c.includeCod ? "1" : "0"} disabled={!canWrite}><option value="1">Included in the price</option><option value="0">Separate (flat COD charge)</option></select></div>
      <div className="field"><label htmlFor={`${idp}-rto`}>RTO (return)</label>
        <select id={`${idp}-rto`} name="includeRto" className="input" defaultValue={c.includeRto ? "1" : "0"} disabled={!canWrite}><option value="1">Included in the price</option><option value="0">Separate (charged on return)</option></select></div>
      <div className="field"><label htmlFor={`${idp}-r`}>RTO share % (if included)</label><input id={`${idp}-r`} name="rtoPct" className="input" type="number" step="1" min="0" max="100" defaultValue={c.rtoBps / 100} style={{ width: 90 }} disabled={!canWrite} /></div>
      <div className="field"><label htmlFor={`${idp}-c`}>COD covered up to ₹</label><input id={`${idp}-c`} name="codCapRs" className="input" type="number" step="100" min="0" defaultValue={c.codCapPaise / 100} style={{ width: 100 }} disabled={!canWrite} /></div>
      <div className="field"><label htmlFor={`${idp}-x`}>Above that: % of extra COD</label><input id={`${idp}-x`} name="codExtraPct" className="input" type="number" step="0.1" min="0" max="20" defaultValue={c.codExtraBps / 100} style={{ width: 90 }} disabled={!canWrite} /></div>
    </div>
  );
}

/**
 * Admin → Pricing → Flat plans (owner 2026-12-18): several named plans like the price lists — one all-India price per
 * courier and weight, each plan with its own profit % and COD / RTO included or separate. A plan is switched on per
 * customer (Customers → customer → Pricing → Flat plan).
 */
export async function AllinPlanSection({ canWrite, msg, err, planId }: { canWrite: boolean; msg?: string; err?: string; planId?: string }) {
  const plans = await allinPlans();
  const accounts = await allinAccounts();
  const card = plans.find((p) => p.id === planId) ?? plans[0];
  const c = card.config;
  const hasCard = Object.keys(card.cells).length > 0;
  const onThis = accounts.filter((a) => a.planId === card.id);
  const href = (id: string) => `/admin/pricing/?allinPlan=${encodeURIComponent(id)}#allin`;
  return (
    <section className="card mb16" style={{ padding: 18 }} id="allin">
      <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Flat plans — one price for all of India, per courier</h2>
      <p className="small muted" style={{ marginTop: 0 }}>
        Make as many Flat plans as you like (like the price lists): each has its own name, profit % and whether the <b>COD charge</b> and the <b>RTO</b> are included in the price or charged separately.
        Prices are worked out from today&apos;s live courier costs: every courier gets its own one price for all of India per weight (its average cost over the usual zone mix, most parcels to zone D — never the dearest zone — + the profit %).
        Every shipment is still checked against its own partner bill: a courier is shown only if that shipment keeps the least profit, and a booking goes to the partner that is cheapest for that courier at that moment. Parcels above {kg(ALLIN_SLABS[ALLIN_SLABS.length - 1])} pay the customer&apos;s normal rate.
      </p>
      {msg && <p className="small t-credit" role="status">{msg === "created" ? `Plan "${card.name}" created and worked out from today's courier costs.` : msg.startsWith("recalc") ? `Card worked out from today's courier costs: ${msg.split("-")[1]} prices. Customers on the plan use them now.` : msg === "deleted" ? "Plan deleted." : "Plan saved. Customers on the plan use it now."}</p>}
      {err && <p className="small err" role="alert">{err}</p>}

      {/* plans */}
      <div className="row wrap" style={{ gap: 8, margin: "8px 0 14px" }}>
        {plans.map((p) => {
          const n = accounts.filter((a) => a.planId === p.id).length;
          return (
            <Link key={p.id} href={href(p.id!)} className={p.id === card.id ? "btn btn-orange" : "btn btn-outline"} style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-start", lineHeight: 1.25 }}>
              <span className="b">{p.name}</span>
              <span className="tiny" style={{ opacity: 0.85 }}>{p.config.marginBps / 100}% · {allinIncludes(p.config)} · {n} customer{n === 1 ? "" : "s"}</span>
            </Link>
          );
        })}
      </div>
      {canWrite && (
        <details className="mb16">
          <summary className="b small" style={{ cursor: "pointer" }}>+ New Flat plan</summary>
          <form action={allinAction} className="mt8" style={{ padding: 12, border: "1px dashed var(--line, #dde3ec)", borderRadius: 10 }}>
            <input type="hidden" name="op" value="create" />
            <div className="field"><label htmlFor="ai-new">Plan name</label><input id="ai-new" name="name" className="input" required minLength={2} maxLength={60} placeholder="e.g. Flat 10% - RTO separate" style={{ width: 300 }} /></div>
            <div className="mt8"><Settings c={{ ...c, marginBps: c.marginBps }} canWrite={canWrite} idp="ai-n" /></div>
            <button className="btn btn-orange mt8">Create plan and work out its prices</button>
            <p className="tiny muted mt8">Working out asks every courier partner for live rates from Haridwar to each zone and weight — it takes up to a minute.</p>
          </form>
        </details>
      )}

      {/* the chosen plan */}
      <form action={allinAction}>
        <input type="hidden" name="planId" value={card.id} />
        <div className="row wrap" style={{ gap: 10, alignItems: "end", marginBottom: 10 }}>
          <div className="field"><label htmlFor="ai-name">Plan name</label><input id="ai-name" name="name" className="input" defaultValue={card.name} minLength={2} maxLength={60} style={{ width: 260 }} disabled={!canWrite} /></div>
          <span className="chip c-active" style={{ marginBottom: 6 }}>{allinIncludes(c)}</span>
        </div>
        <Settings c={c} canWrite={canWrite} idp="ai" />
        <div className="row wrap mt8" style={{ gap: 8 }}>
          {canWrite && <button className="btn btn-outline" name="op" value="recalc">Work out from today&apos;s courier costs</button>}
          {canWrite && hasCard && <button className="btn btn-orange" name="op" value="save">Save plan</button>}
        </div>
        <p className="tiny muted mt8">Changing the profit % or COD / RTO included: press <b>Work out</b> to make new prices with them (Save keeps the prices you typed). {card.generatedAt ? `Last worked out ${new Date(card.generatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}.` : "Not worked out yet."}</p>

        <div className="table-wrap mt12"><table className="table">
          <thead><tr><th>Weight</th>{ALLIN_SPEEDS.map((sp) => <th key={sp} colSpan={2}>{ALLIN_SPEED_LABEL[sp]} — default price ₹</th>)}</tr></thead>
          <tbody>{ALLIN_SLABS.map((g) => (
            <tr key={g}><td className="b">Up to {kg(g)}</td>
              {ALLIN_SPEEDS.map((sp) => {
                const cell = card.cells[String(g)]?.[sp];
                const pre = cell ? preTax(cell.pricePaise, card.gstBps) : 0;
                const profit = cell && cell.basisCostPaise > 0 ? pre - cell.basisCostPaise : null;
                return [
                  <td key={`${sp}p`}><input name={`p-${g}-${sp}`} className="input" type="number" step="1" min="0" defaultValue={cell ? cell.pricePaise / 100 : ""} placeholder="not offered" style={{ width: 100 }} disabled={!canWrite} aria-label={`${ALLIN_SPEED_LABEL[sp]} up to ${kg(g)}`} /></td>,
                  <td key={`${sp}c`} className="tiny">{cell && profit != null ? <>avg cost {formatINR(cell.basisCostPaise)} · <b>+{formatINR(profit)}</b></> : "—"}</td>,
                ];
              })}
            </tr>))}
          </tbody></table></div>
        <p className="tiny muted mt8">The default price is used for a courier that has no own price below, and an empty box switches that weight and speed off for the whole plan.</p>

        {ALLIN_SPEEDS.map((sp) => {
          const list = Object.entries(card.byCourier ?? {}).filter(([, co]) => ALLIN_SLABS.some((g) => co.cells[String(g)]?.[sp]))
            .sort(([, a], [, b]) => (a.cells["500"]?.[sp]?.pricePaise ?? 1e12) - (b.cells["500"]?.[sp]?.pricePaise ?? 1e12));
          if (!list.length) return null;
          return (
            <div key={sp} className="mt16">
              <h3 className="b" style={{ fontSize: 14, margin: "8px 0 4px" }}>{ALLIN_SPEED_LABEL[sp]} — each courier&apos;s price for all of India (₹ incl. GST)</h3>
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Courier</th>{ALLIN_SLABS.map((g) => <th key={g}>Up to {kg(g)}</th>)}{!c.includeCod && sp === "surface" ? <th>COD charge</th> : null}</tr></thead>
                <tbody>{list.map(([k, co]) => (
                  <tr key={k}><td className="b">{co.name}</td>
                    {ALLIN_SLABS.map((g) => {
                      const cc = co.cells[String(g)]?.[sp];
                      const profit = cc && cc.basisCostPaise > 0 ? preTax(cc.pricePaise, card.gstBps) - cc.basisCostPaise : null;
                      return <td key={g}>
                        <input name={`c|${k}|${g}|${sp}`} className="input" type="number" step="1" min="0" defaultValue={cc ? cc.pricePaise / 100 : ""} placeholder="—" style={{ width: 80 }} disabled={!canWrite} aria-label={`${co.name} ${ALLIN_SPEED_LABEL[sp]} up to ${kg(g)}`} />
                        {cc && profit != null && <div className="tiny muted">cost {formatINR(cc.basisCostPaise)} · +{formatINR(profit)}</div>}
                        {cc?.rtoPaise && !c.includeRto ? <div className="tiny" style={{ color: "#c2410c" }}>RTO {formatINR(cc.rtoPaise)}</div> : null}
                      </td>;
                    })}
                    {!c.includeCod && sp === "surface" ? <td><input name={`cod|${k}`} className="input" type="number" step="1" min="0" defaultValue={co.codPaise ? co.codPaise / 100 : ""} placeholder="auto" style={{ width: 80 }} disabled={!canWrite} aria-label={`${co.name} COD charge`} /></td> : null}
                  </tr>))}
                </tbody></table></div>
            </div>
          );
        })}
        <p className="tiny muted mt8">Cost = the partner&apos;s bill before GST (freight, fuel{c.includeCod ? ", COD charge at the covered COD amount" : ""}{c.includeRto ? " + the RTO share of the return cost" : ""}), averaged over the zone mix from whichever partner gives that courier cheapest. {!c.includeCod && "COD separate: each courier's flat COD charge is added to every COD order (COD above the covered amount adds the extra %). "}{!c.includeRto && "RTO separate: a returned parcel is charged the RTO price shown under the courier's price (never below its real return cost + the least profit). "}</p>
      </form>

      <div className="row wrap mt12" style={{ gap: 12, alignItems: "end" }}>
        {hasCard && <form method="get" action="/api/admin/allin/pdf/" className="row wrap" style={{ gap: 8, alignItems: "end" }}>
          <input type="hidden" name="plan" value={card.id} />
          <div className="field"><label htmlFor="ai-for">Rate list PDF for (customer / business name)</label><input id="ai-for" name="for" className="input" maxLength={80} placeholder="Our valued customer" style={{ width: 240 }} /></div>
          <button className="btn btn-outline">Download {card.name} rate list (PDF)</button>
        </form>}
        {canWrite && card.id !== "allin" && (
          <form action={allinAction}><input type="hidden" name="planId" value={card.id} /><button className="btn btn-outline" name="op" value="delete" disabled={onThis.length > 0} title={onThis.length ? "Switch its customers to another plan first" : "Delete this plan"}>Delete plan</button></form>
        )}
      </div>
      <p className="small mt12"><b>Customers on {card.name} ({onThis.length}):</b> {onThis.length ? onThis.map((a, i) => <span key={a.orgId}>{i ? ", " : ""}<Link href={`/admin/customers/${a.orgId}/?tab=pricing#allin`}>{a.name}</Link></span>) : "none yet"}. To put a customer on a plan: Customers → customer → Pricing → Flat plan.</p>
    </section>
  );
}
