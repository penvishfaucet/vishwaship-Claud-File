import Link from "next/link";
import { Download, RefreshCw } from "lucide-react";
import { carrierLogo } from "@/lib/site";
import { formatINR } from "@/lib/money";
import { type ChartMode, type Cell, type PriceRow, priceList } from "@/server/price-list";
import { LiteGate } from "@/components/portal/lite/Lite";
import { portalContext } from "@/server/portal/context";
import { rateLimit } from "@/server/security/rate-limit";
import { orgSetting } from "@/server/couriers";
import { orgPlan } from "@/server/plans";
import { PLAN_KEYS, PLAN_LABEL, PLANS_ON, type PlanKey, isPlanKey } from "@/lib/plans";

type View = "forward" | "rto" | "both" | "flat";
const VIEWS: Array<{ key: View; label: string; help: string }> = [
  { key: "forward", label: "Forward", help: "Delivery charge to the buyer (prepaid)." },
  { key: "rto", label: "RTO (Return)", help: "Charged when a delivery fails and the parcel returns to you. COD charges are not charged again on RTO." },
  { key: "both", label: "Forward + RTO", help: "What one parcel costs in total if it goes out and comes back (forward + RTO)." },
  { key: "flat", label: "Flat rate (All India)", help: "One price for every zone in India — your average over where your orders go, never below our cost on any zone." },
];
const slabLabel = (g: number) => `${g / 1000} kg`;
/** Whole rupees print without paise ("₹28"), like a printed rate chart. */
const inr = (p: number) => (p % 100 === 0 ? formatINR(p).replace(/\.00$/, "") : formatINR(p));
const valueOf = (c: Cell | undefined, view: View) => (!c ? null : view === "forward" ? c.fwd : view === "rto" ? c.rto : c.fwd + c.rto);

export default async function PriceListPage({ searchParams }: { searchParams: Promise<{ refresh?: string; mode?: string; view?: string; plan?: string }> }) {
  const sp = await searchParams;
  const mode: ChartMode = sp.mode === "B2B" ? "B2B" : "B2C";
  const view: View = VIEWS.some((v) => v.key === sp.view) ? (sp.view as View) : "forward";
  const ctx = await portalContext();
  // ?plan=gold: the same chart at another plan's prices (compare plans); the customer's own plan = their real prices
  const myPlan = (await orgPlan(ctx.org.id)).plan;
  const preview: PlanKey | undefined = PLANS_ON && isPlanKey(sp.plan) && sp.plan !== myPlan ? sp.plan : undefined;
  let refresh = false;
  if (sp.refresh) refresh = (await rateLimit(`pricelist:${ctx.org.id}:${mode}:${preview ?? "own"}`, 1, 600)).ok;
  const pl = await priceList(ctx.org.id, refresh, mode, preview);
  const flatPlanOn = !!(await orgSetting<{ enabled?: boolean }>(ctx.org.id, "flat_plan"))?.enabled;
  const href = (m: ChartMode, v: View, p: PlanKey | undefined = preview) => `/portal/tools/price-list/?mode=${m}&view=${v}${p ? `&plan=${p}` : ""}`;
  const rows: PriceRow[] = "error" in pl ? [] : pl.rows;
  const sameName = (r: PriceRow) => rows.filter((x) => x.carrierName === r.carrierName).length > 1;
  const current = VIEWS.find((v) => v.key === view)!;

  return (
    <LiteGate text="Rate Chart: these are the prices you pay Vishwaship, without your own margin. Do not share this page or its PDF with your customers.">
      <div className="page-h">
        <div><h1>Rate Chart</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Your rates for every courier partner, weight and zone, including GST — the same prices you pay when booking.</p></div>
        <div className="actions"><a className="btn btn-navy" href={`/api/portal/rate-chart/${preview ? `?plan=${preview}` : ""}`} download title="Your rate chart as a printable PDF (B2C and B2B, every view)"><Download size={16} /> Download PDF</a><Link className="btn btn-outline" href={`${href(mode, view)}&refresh=1`}><RefreshCw size={16} /> Refresh rates</Link><Link className="btn btn-orange" href="/portal/rates/">Rate Calculator</Link></div>
      </div>
      {PLANS_ON && <div className="pills mb12" role="tablist" aria-label="Plan">
        <span className="small muted" style={{ alignSelf: "center", marginRight: 4 }}>Prices on:</span>
        {myPlan === "standard" && <Link role="tab" aria-selected={!preview} className={!preview ? "pill on" : "pill"} href={href(mode, view, undefined)}>My rates</Link>}
        {PLAN_KEYS.map((k) => {
          const on = k === myPlan ? !preview : preview === k;
          return <Link key={k} role="tab" aria-selected={on} className={on ? "pill on" : "pill"} href={href(mode, view, k === myPlan ? undefined : k)}>{PLAN_LABEL[k]}{k === myPlan ? " (your plan)" : ""}</Link>;
        })}
        <Link className="small link-navy" style={{ alignSelf: "center", marginLeft: 6 }} href="/portal/plan/">About plans →</Link>
      </div>}
      {preview && <p className="note small" role="status">{PLAN_LABEL[preview]} plan prices, for comparison. Your bookings are charged at your own plan&apos;s prices{myPlan !== "standard" ? ` (${PLAN_LABEL[myPlan]})` : ""}.</p>}
      <nav className="tabs" aria-label="Shipment type">
        <Link href={href("B2C", view)} className={mode === "B2C" ? "on" : ""} aria-current={mode === "B2C" ? "page" : undefined}>B2C (single parcel)</Link>
        <Link href={href("B2B", view)} className={mode === "B2B" ? "on" : ""} aria-current={mode === "B2B" ? "page" : undefined}>B2B (cartons / heavy)</Link>
      </nav>
      <div className="pills mb12" role="tablist" aria-label="Charge type">
        {VIEWS.map((v) => <Link key={v.key} role="tab" aria-selected={view === v.key} className={view === v.key ? "pill on" : "pill"} href={href(mode, v.key)}>{v.label}</Link>)}
      </div>
      {"error" in pl ? <div className="card empty"><p className="muted">{pl.error}</p><Link className="btn btn-navy" href="/portal/addresses/">Add warehouse</Link></div> : (
        <>
          <div className="card mb12 row wrap" style={{ padding: 12, gap: 16 }}>
            <span className="small">From PIN <b>{pl.origin}</b> (default warehouse)</span>
            <span className="small">{pl.personalized ? <><span className="chip c-active">Personalized rates</span>{pl.effectiveFrom && <> effective {new Date(pl.effectiveFrom).toLocaleDateString("en-IN")}</>}</> : pl.planLabel ? <span className={`plan-badge plan-${pl.planLabel.toLowerCase()}`}>{pl.planLabel} plan</span> : <span className="chip c-draft">Standard rates</span>}</span>
            <span className="small muted">GST {pl.gstPct}% included · updated {new Date(pl.generatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</span>
          </div>
          <p className="small mb12"><b>{current.label}:</b> {current.help}{view === "flat" && flatPlanOn && <span className="chip c-active" style={{ marginLeft: 8 }}>Your plan: Flat rate</span>}</p>
          {rows.length === 0 ? <div className="card empty"><p className="muted">No {mode} courier is serviceable for these sample routes right now.</p></div> : (
            <div className="card p0 rc-card">
              {view === "flat" ? (
                <div className="rc-legend">
                  <span>Your order mix {pl.mixFromOrders ? "(last 90 days)" : "(typical — until you have 20+ orders)"}:</span>
                  {pl.zones.map((z) => <span key={z.zone}><b>Zone {z.zone}</b> {pl.zoneMix[z.zone as keyof typeof pl.zoneMix] ?? 0}%</span>)}
                </div>
              ) : (
                <div className="rc-legend">{pl.zones.map((z) => <span key={z.zone}><b>Zone {z.zone}</b> — {z.label}</span>)}</div>
              )}
              <div className="tbl-wrap">
                <table className="rc-tbl">
                  <thead>
                    <tr>
                      <th>Courier Partner</th>
                      <th className="r">Weight up to</th>
                      {view === "flat" ? <th className="r">All India</th> : pl.zones.map((z) => <th key={z.zone} className="r">Zone {z.zone}<div className="tiny muted" style={{ fontWeight: 400 }}>{z.label}</div></th>)}
                      {view !== "rto" && <th className="r">COD Charges</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.flatMap((r) => {
                      const logo = carrierLogo(r.carrierCode);
                      return pl.slabs.map((w, i) => (
                        <tr key={`${r.carrierCode}|${r.serviceName}|${w}`} className={i === 0 ? "rc-first" : undefined}>
                          <td>
                            {i === 0 && (
                              <span className="rc-courier">
                                <span className="rc-logo">{logo ? <img src={logo} alt="" /> : <b>{r.carrierName.slice(0, 2).toUpperCase()}</b>}</span>
                                <span>{r.carrierName}{sameName(r) && <span className="rc-svc"> · {r.serviceName}</span>}</span>
                              </span>
                            )}
                          </td>
                          <td className="r rc-slab">{slabLabel(w)}</td>
                          {view === "flat"
                            ? <td className="r">{r.flat[w] ? <b>{inr(r.flat[w].flat)}</b> : <span className="rc-dash">—</span>}</td>
                            : pl.zones.map((z) => {
                              const v = valueOf(r.zones[z.zone]?.[w], view);
                              return <td key={z.zone} className="r">{v != null ? inr(v) : <span className="rc-dash">—</span>}</td>;
                            })}
                          {view !== "rto" && <td className="r rc-cod">{i === 0 && (r.codFee != null ? <>{inr(r.codFee)}{r.codPct != null && <small> or {r.codPct}%</small>}</> : <span className="rc-dash">—</span>)}</td>}
                        </tr>
                      ));
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <p className="tiny muted mt8">
            {view !== "rto" && "COD charges are before GST: the flat amount or the percentage of the COD value, whichever is higher. "}
            {view === "flat" && (flatPlanOn ? "Your account is on the Flat plan: B2C bookings up to 10 kg are charged these prices (plus COD charges) for every zone. " : "The Flat rate is your average price over the zones your orders go to, never lower than the highest courier cost on any zone. Bookings are charged by zone unless your account is on the Flat plan — ask Vishwaship to switch. ")}
            {view !== "forward" && view !== "flat" && "RTO is an estimate from the courier's forward freight; the final RTO charge follows the courier's invoice. "}
            “—” means the courier does not serve that zone or weight from your pickup PIN. Volumetric weight (L×B×H ÷ divisor) applies when larger than actual weight. Surcharges such as ODA or docket are added at booking when they apply. Couriers you switched off in Manage Courier are not listed.
          </p>
        </>
      )}
    </LiteGate>
  );
}
