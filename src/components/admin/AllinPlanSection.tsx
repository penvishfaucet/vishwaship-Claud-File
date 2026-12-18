import Link from "next/link";
import { allinAction } from "@/app/admin/(console)/pricing/allin-actions";
import { ALLIN_SLABS, ALLIN_SPEEDS, ALLIN_SPEED_LABEL, preTax } from "@/lib/allin";
import { formatINR } from "@/lib/money";
import { allinAccounts, allinCard } from "@/server/pricing/allin";

const kg = (g: number) => `${g / 1000} kg`;

/** Admin → Pricing → Flat All-in plan (owner 2026-12-18): one all-India price per slab, COD + RTO included. */
export async function AllinPlanSection({ canWrite, msg, err }: { canWrite: boolean; msg?: string; err?: string }) {
  const card = await allinCard();
  const accounts = await allinAccounts();
  const c = card.config;
  const hasCard = Object.keys(card.cells).length > 0;
  return (
    <section className="card mb16" style={{ padding: 18 }} id="allin">
      <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Flat All-in plan — one price for all of India, COD + RTO included</h2>
      <p className="small muted" style={{ marginTop: 0 }}>
        One Vishwaship price per weight, the same for every zone: <b>Surface</b> and <b>Express</b>. The <b>COD charge</b> (up to the COD amount below) and the <b>RTO</b> (return) are included — the customer is never charged for a return. The customer sees every courier that can carry the parcel at that one price; we never show which partner is behind it.
        Behind each price the courier partner&apos;s real bill is checked for every shipment: a courier is shown only if the shipment still earns at least the minimum profit after the partner&apos;s bill, its COD charge and the RTO share — so no shipment is booked at a loss.
        The price is the <b>average</b> all-in cost of the three cheapest couriers over the usual zone mix (most parcels go to zone D, Rest of India — never the dearest zone) + the target profit, with GST, rounded up to the rupee. Parcels above {kg(ALLIN_SLABS[ALLIN_SLABS.length - 1])} are charged at the customer&apos;s normal rate. Weight disputes are charged as usual.
      </p>
      {msg && <p className="small t-credit" role="status">{msg.startsWith("recalc") ? `Card worked out from today's courier costs: ${msg.split("-")[1]} prices. Check them below; customers on the plan use them now.` : "Flat All-in card saved. Customers on the plan use it now."}</p>}
      {err && <p className="small err" role="alert">{err}</p>}
      <form action={allinAction}>
        <div className="row wrap" style={{ gap: 12, alignItems: "end" }}>
          <div className="field"><label htmlFor="ai-m">Target profit %</label><input id="ai-m" name="marginPct" className="input" type="number" step="0.5" min="0" max="100" defaultValue={c.marginBps / 100} style={{ width: 100 }} disabled={!canWrite} /></div>
          <div className="field"><label htmlFor="ai-mm">Least profit per shipment %</label><input id="ai-mm" name="minMarginPct" className="input" type="number" step="0.5" min="0" max="50" defaultValue={c.minMarginBps / 100} style={{ width: 100 }} disabled={!canWrite} /></div>
          <div className="field"><label htmlFor="ai-r">RTO share % (returns expected)</label><input id="ai-r" name="rtoPct" className="input" type="number" step="1" min="0" max="100" defaultValue={c.rtoBps / 100} style={{ width: 100 }} disabled={!canWrite} /></div>
          <div className="field"><label htmlFor="ai-c">COD included up to ₹</label><input id="ai-c" name="codCapRs" className="input" type="number" step="100" min="0" defaultValue={c.codCapPaise / 100} style={{ width: 110 }} disabled={!canWrite} /></div>
          <div className="field"><label htmlFor="ai-x">Above that: % of extra COD</label><input id="ai-x" name="codExtraPct" className="input" type="number" step="0.1" min="0" max="20" defaultValue={c.codExtraBps / 100} style={{ width: 100 }} disabled={!canWrite} /></div>
          {canWrite && <button className="btn btn-outline" name="op" value="recalc">Work out from today&apos;s courier costs</button>}
        </div>
        <p className="tiny muted mt8">Working out asks every courier partner for live COD rates from Haridwar ({card.origin}) to each zone and weight — it takes up to a minute. {card.generatedAt ? `Last worked out ${new Date(card.generatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}.` : "Not worked out yet."}</p>
        <div className="table-wrap mt12"><table className="table">
          <thead><tr><th>Weight</th>{ALLIN_SPEEDS.map((sp) => <th key={sp} colSpan={3}>{ALLIN_SPEED_LABEL[sp]}</th>)}</tr>
            <tr><th />{ALLIN_SPEEDS.map((sp) => [<th key={`${sp}p`}>Customer price ₹ (incl. GST)</th>, <th key={`${sp}c`}>Avg all-in cost · profit</th>, <th key={`${sp}k`}>Couriers shown</th>])}</tr></thead>
          <tbody>{ALLIN_SLABS.map((g) => (
            <tr key={g}><td className="b">Up to {kg(g)}</td>
              {ALLIN_SPEEDS.map((sp) => {
                const cell = card.cells[String(g)]?.[sp];
                const pre = cell ? preTax(cell.pricePaise, card.gstBps) : 0;
                const profit = cell && cell.basisCostPaise > 0 ? pre - cell.basisCostPaise : null;
                return [
                  <td key={`${sp}p`}><input name={`p-${g}-${sp}`} className="input" type="number" step="1" min="0" defaultValue={cell ? cell.pricePaise / 100 : ""} placeholder="not offered" style={{ width: 110 }} disabled={!canWrite} aria-label={`${ALLIN_SPEED_LABEL[sp]} up to ${kg(g)}`} /></td>,
                  <td key={`${sp}c`} className="small">{cell && cell.basisCostPaise > 0 ? <>{formatINR(cell.basisCostPaise)} · <b>{formatINR(profit!)}</b> ({Math.round((profit! / cell.basisCostPaise) * 1000) / 10}%)</> : "—"}</td>,
                  <td key={`${sp}k`} className="tiny">{cell ? <>{cell.couriers.join(", ") || "—"}{cell.partial.length ? <span className="muted"> · some zones: {cell.partial.join(", ")}</span> : null}</> : "—"}</td>,
                ];
              })}
            </tr>))}
          </tbody></table></div>
        {Object.keys(card.byCourier ?? {}).length > 0 && ALLIN_SPEEDS.map((sp) => {
          const list = Object.entries(card.byCourier ?? {}).filter(([, co]) => ALLIN_SLABS.some((g) => co.cells[String(g)]?.[sp]))
            .sort(([, a], [, b]) => (a.cells["500"]?.[sp]?.pricePaise ?? 1e12) - (b.cells["500"]?.[sp]?.pricePaise ?? 1e12));
          if (!list.length) return null;
          return (
            <div key={sp} className="mt16">
              <h3 className="b" style={{ fontSize: 14, margin: "8px 0 4px" }}>{ALLIN_SPEED_LABEL[sp]} — each courier&apos;s own price for all of India (₹ incl. GST)</h3>
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Courier</th>{ALLIN_SLABS.map((g) => <th key={g}>Up to {kg(g)}</th>)}</tr></thead>
                <tbody>{list.map(([k, co]) => (
                  <tr key={k}><td className="b">{co.name}</td>
                    {ALLIN_SLABS.map((g) => {
                      const cc = co.cells[String(g)]?.[sp];
                      const profit = cc && cc.basisCostPaise > 0 ? preTax(cc.pricePaise, card.gstBps) - cc.basisCostPaise : null;
                      return <td key={g}>
                        <input name={`c|${k}|${g}|${sp}`} className="input" type="number" step="1" min="0" defaultValue={cc ? cc.pricePaise / 100 : ""} placeholder="—" style={{ width: 84 }} disabled={!canWrite} aria-label={`${co.name} ${ALLIN_SPEED_LABEL[sp]} up to ${kg(g)}`} />
                        {cc && profit != null && <div className="tiny muted">cost {formatINR(cc.basisCostPaise)} · +{formatINR(profit)}</div>}
                      </td>;
                    })}
                  </tr>))}
                </tbody></table></div>
            </div>
          );
        })}
        <p className="tiny muted mt8">Each courier&apos;s own price = that courier&apos;s average all-in cost over the zone mix (from whichever partner gives it cheapest on each zone) + the target profit. The customer sees every courier at its own one price for all of India; a booking goes to the partner whose bill for that courier is lowest at that moment. A courier with no own price uses the slab price in the first table.</p>
        <p className="tiny muted mt8">Avg all-in cost = the courier partner&apos;s bill before GST (freight, fuel, COD charge at the included COD amount) + the RTO share of the return cost, averaged over the zone mix for the three cheapest couriers. Profit is before GST. You can type your own price; an empty box = that weight and speed are not offered. Every shipment is still checked against its own cost at booking.</p>
        {canWrite && hasCard && <button className="btn btn-orange mt8" name="op" value="save">Save card</button>}
      </form>
      {hasCard && <form method="get" action="/api/admin/allin/pdf/" className="row wrap mt12" style={{ gap: 8, alignItems: "end" }}>
        <div className="field"><label htmlFor="ai-for">Rate list PDF for (customer / business name)</label><input id="ai-for" name="for" className="input" maxLength={80} placeholder="Our valued customer" style={{ width: 260 }} /></div>
        <button className="btn btn-outline">Download Flat All-in rate list (PDF)</button>
      </form>}
      <p className="small mt12"><b>Customers on the plan ({accounts.length}):</b> {accounts.length ? accounts.map((a, i) => <span key={a.orgId}>{i ? ", " : ""}<Link href={`/admin/customers/${a.orgId}/?tab=pricing#allin`}>{a.name}</Link></span>) : "none yet"}. To switch a customer on: Customers → customer → Pricing → Flat All-in plan.</p>
    </section>
  );
}
