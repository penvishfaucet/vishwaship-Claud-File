import { RateCalculator, type RateCalcRow } from "@/components/admin/RateCalculator";
import { requireStaff } from "@/server/auth/session";
import { QuoteInput, toQuoteRequest } from "@/server/quotes/input";
import { getQuotes } from "@/server/quotes/service";

type SP = { mode?: string; origin?: string; dest?: string; pay?: string; cod?: string; kg?: string; l?: string; b?: string; h?: string; adj?: string };

/**
 * Admin Rate Calculator (owner 2026-12-12): one parcel's live rate from every courier partner, with the partner code,
 * what Vishwaship pays the courier, what the system shows today (default margins), and the price at the default
 * margins plus or minus a few points — changed live on the page, nothing saved.
 */
export default async function AdminRateCalculatorPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  await requireStaff("pricing.read");
  const mode = sp.mode === "B2B" ? "B2B" : "B2C";
  const pay = sp.pay === "cod" ? "cod" : "prepaid";
  const num = (v: string | undefined, d: number) => (v != null && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
  const f = {
    origin: (sp.origin ?? "").trim(), dest: (sp.dest ?? "").trim(),
    kg: num(sp.kg, 0.5), l: num(sp.l, 10), b: num(sp.b, 10), h: num(sp.h, 10), cod: num(sp.cod, 0), adj: num(sp.adj, 0),
  };

  let rows: RateCalcRow[] | null = null;
  let errors: string[] = [];
  if (f.origin && f.dest) {
    const parsed = QuoteInput.safeParse({
      mode, originPincode: f.origin, destinationPincode: f.dest, paymentType: pay,
      ...(pay === "cod" ? { codAmountRupees: f.cod } : {}),
      packages: [{ count: 1, lengthCm: f.l, breadthCm: f.b, heightCm: f.h, weightKg: f.kg }],
    });
    if (!parsed.success) errors = parsed.error.issues.map((i) => i.message);
    else {
      // orgId null = the default margins: exactly what the website / portal Rate Calculator and booking show a default account
      const res = await getQuotes(toQuoteRequest(parsed.data), null, { persist: false });
      errors = res.errors;
      rows = res.offers.map((o) => ({
        key: o.quoteId,
        carrierName: o.carrierName,
        serviceName: o.serviceName,
        partnerCode: o.partnerCode,
        source: o.pricingSource,
        etaDays: o.etaDays ?? null,
        chargeableGrams: o.chargeableWeightGrams,
        costPreTax: o.costPreTax,
        eligibleCostPreTax: o.eligibleCostPreTax,
        passThroughPreTax: o.passThroughPreTax,
        gstBps: o.gstBps,
        defaultMarginBps: o.markup.marginBps ?? o.markup.bps,
        upliftBps: o.markup.baseUpliftBps ?? 0,
        systemTotal: o.total,
        pending: o.pending ?? null,
        warning: (o as { warning?: string }).warning ?? null,
      }));
    }
  }

  return (
    <>
      <div className="page-h"><h1>Rate Calculator</h1></div>
      <p className="small muted" style={{ marginTop: -6, maxWidth: 860 }}>
        Live rates from every courier partner for one parcel: partner code, what we pay the courier, what the system shows today,
        and the price at the default margins plus or minus a few points.
      </p>
      <section className="card mb16" style={{ padding: 18 }}>
        <form className="row wrap" style={{ gap: 12, alignItems: "end" }}>
          <div className="field"><label htmlFor="rmode">Type</label><select id="rmode" name="mode" className="select" defaultValue={mode}><option value="B2C">B2C (parcels)</option><option value="B2B">B2B (cargo)</option></select></div>
          <div className="field"><label htmlFor="rorigin">Pickup PIN</label><input id="rorigin" name="origin" className="input" inputMode="numeric" pattern="[1-9][0-9]{5}" required defaultValue={f.origin} style={{ maxWidth: 120 }} /></div>
          <div className="field"><label htmlFor="rdest">Delivery PIN</label><input id="rdest" name="dest" className="input" inputMode="numeric" pattern="[1-9][0-9]{5}" required defaultValue={f.dest} style={{ maxWidth: 120 }} /></div>
          <div className="field"><label htmlFor="rkg">Weight (kg)</label><input id="rkg" name="kg" className="input" type="number" step="0.01" min="0.01" required defaultValue={f.kg} style={{ maxWidth: 90 }} /></div>
          <div className="field"><label>L × B × H (cm)</label>
            <div className="row" style={{ gap: 4 }}>
              {(["l", "b", "h"] as const).map((k) => <input key={k} name={k} aria-label={k.toUpperCase()} className="input" type="number" step="0.1" min="0.1" required defaultValue={f[k]} style={{ maxWidth: 70 }} />)}
            </div>
          </div>
          <div className="field"><label htmlFor="rpay">Payment</label><select id="rpay" name="pay" className="select" defaultValue={pay}><option value="prepaid">Prepaid</option><option value="cod">COD</option></select></div>
          <div className="field"><label htmlFor="rcod">COD amount (₹)</label><input id="rcod" name="cod" className="input" type="number" step="1" min="0" defaultValue={f.cod || ""} style={{ maxWidth: 110 }} /></div>
          <div className="field"><label htmlFor="radj">Margin ± %</label><input id="radj" name="adj" className="input" type="number" step="0.5" min="-100" max="100" defaultValue={f.adj} style={{ maxWidth: 90 }} /></div>
          <button className="btn btn-navy">Get rates</button>
        </form>
        {errors.length > 0 && <ul className="small err mt12" role="alert" style={{ paddingLeft: 18 }}>{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
      </section>
      {rows && (rows.length
        ? <RateCalculator key={`${f.origin}-${f.dest}-${f.adj}`} rows={rows} initialAdj={f.adj} />
        : <p className="small muted">No courier serves this parcel on this lane right now.</p>)}
    </>
  );
}

export const maxDuration = 120;
