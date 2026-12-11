import Link from "next/link";
import { redirect } from "next/navigation";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { formatINR } from "@/lib/money";
import { rupees } from "@/server/rate-chart-pdf";
import { cityZones } from "@/server/zone-check";
import {
  accountMatch, accountsOffDefault, activateStudioRates, resetToDefaultRates, suggestedCover, clientRateState, clientRtoRate, defaultMarginTable, loadSnapshot, parseStudioParams, readSnapshot,
  cheapestByCourier, studioChart, studioCustomers, studioQuery, type StudioCell, type StudioChart, type StudioParams,
} from "@/server/rate-studio";
import { STUDIO_PDFS, type StudioPdfKind } from "@/server/rate-studio-pdf";
import { rtoCoverPool } from "@/server/rto/charges";
import { CLIENT_MARGIN_PROVIDERS, GLOBAL_MARKUP_KEY } from "@/server/pricing/engine";

export const metadata = { title: "Rate Charts — Admin" };
export const dynamic = "force-dynamic";
export const maxDuration = 120;

type SP = Record<string, string | undefined>;
const pctTxt = (bps: number) => `${(bps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
/** Exactly the website / booking price (to the paisa), as on the PDFs. */
const rs = (p: number) => `₹${rupees(p)}`;
const VIEWS: Array<{ key: StudioPdfKind; label: string; b2b: boolean }> = [
  { key: "rates", label: "1 · Rate chart", b2b: true },
  { key: "flat", label: "2 · Flat rate", b2b: false },
  { key: "net", label: "3 · Forward + RTO", b2b: false },
  { key: "rto", label: "4 · RTO charges", b2b: true },
];

const fdParams = (fd: FormData): SP => Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === "string") as Array<[string, string]>);

async function loadRates(fd: FormData) {
  "use server";
  await requireStaff("pricing.read");
  const p = await parseStudioParams(fdParams(fd));
  // the courier zone of every big city from this pickup (for the PDF's "Which zone is your city?"), alongside
  const [r] = await Promise.all([loadSnapshot(p.mode, p.origin, p.orgId), cityZones(p.mode, p.origin).catch(() => [])]);
  redirect(`/admin/rate-charts/?${studioQuery(p, "error" in r ? { err: r.error } : { loaded: "1" })}`);
}

async function resetAccount(fd: FormData) {
  "use server";
  const st = await requireStaff("pricing.write");
  const orgId = String(fd.get("orgId") ?? "");
  if (orgId) await resetToDefaultRates(orgId, st.userId);
  redirect(`/admin/rate-charts/?reset=1#accounts`);
}

async function activate(fd: FormData) {
  "use server";
  const st = await requireStaff("pricing.write");
  const p = await parseStudioParams(fdParams(fd));
  if (!p.orgId) redirect(`/admin/rate-charts/?${studioQuery(p, { err: "Choose a customer first." })}`);
  if (fd.get("confirm") !== "on") redirect(`/admin/rate-charts/?${studioQuery(p, { err: "Tick the confirmation box to activate." })}#activate`);
  const chart = await studioChart(p.mode, p.origin, p.orgId, p.adjBps, p.cover);
  if (!chart) redirect(`/admin/rate-charts/?${studioQuery(p, { err: "Load live rates first." })}`);
  if (chart.check.belowCost > 0) redirect(`/admin/rate-charts/?${studioQuery(p, { err: "Some prices would be below cost — not activated." })}`);
  await activateStudioRates(p.orgId, { adjBps: p.adjBps, flat: fd.get("flat") === "on", cover: fd.get("cover_on") === "on" ? p.cover : null, origin: p.origin }, st.userId);
  redirect(`/admin/rate-charts/?${studioQuery(p, { activated: "1" })}#activate`);
}

function cellValue(kind: StudioPdfKind, c: StudioCell) { return kind === "rto" ? c.rto : kind === "net" ? c.net : c.fwd; }

function Preview({ chart, kind }: { chart: StudioChart; kind: StudioPdfKind }) {
  const { snap } = chart;
  const flat = kind === "flat";
  // same rows as the PDF: one per courier, its lowest price per zone and weight
  const rows = cheapestByCourier(chart.rows, kind === "rates" || kind === "cost" ? "fwd" : kind);
  return (
    <div className="tbl-wrap"><table className="tbl">
      <thead><tr><th>Courier</th><th>Margin</th><th>Weight</th>{flat ? <th>All India</th> : snap.zones.map((z) => <th key={z.zone} title={`${z.label} · PIN ${z.pin}`}>Zone {z.zone}<div className="tiny" style={{ fontWeight: 400 }}>{z.label}</div></th>)}{kind !== "rto" && <th>COD</th>}</tr></thead>
      <tbody>{rows.flatMap((r) => snap.slabs.map((g, i) => (
        <tr key={`${r.carrierName}|${g}`}>
          {i === 0 && <td rowSpan={snap.slabs.length} className="small b">{r.carrierName}<div className="tiny muted">{r.services.length} service{r.services.length > 1 ? "s" : ""} · lowest shown</div></td>}
          {i === 0 && <td rowSpan={snap.slabs.length} className="small">{r.marginPct.min === r.marginPct.max ? `${r.marginPct.min}%` : `${r.marginPct.min}–${r.marginPct.max}%`}</td>}
          <td className="small">{g / 1000} kg</td>
          {flat
            ? <td className="small b" title={r.flat[g] ? `Average price ${rs(r.flat[g].average)} · average cost + 5% ${rs(r.flat[g].floor)}` : ""}>{r.flat[g] ? rs(r.flat[g].flat) : "—"}{r.flat[g] && <div className="tiny muted">{r.flat[g].service} · avg cost + 5%: {rs(r.flat[g].floor)}</div>}</td>
            : snap.zones.map((z) => {
              const c = r.cells[z.zone]?.[g];
              if (!c) return <td key={z.zone} className="small muted">—</td>;
              const cost = kind === "rto" ? c.rtoCost : c.fwdCost;
              return <td key={z.zone} className="small"><b>{rs(cellValue(kind, c))}</b><div className="tiny muted" title={c.service}>cost {rs(cost)}</div></td>;
            })}
          {kind !== "rto" && i === 0 && <td rowSpan={snap.slabs.length} className="small">{r.codFee != null ? `${formatINR(r.codFee)}${r.codPct != null ? ` or ${r.codPct}%` : ""}` : "—"}</td>}
        </tr>
      )))}</tbody>
    </table></div>
  );
}

export default async function RateChartsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const st = await requireStaff("pricing.read");
  const canWrite = can(st.role, "pricing.write");
  const p = await parseStudioParams(sp);
  const view: StudioPdfKind = (VIEWS.find((v) => v.key === sp.view && (v.b2b || p.mode === "B2C"))?.key) ?? "rates";
  const [customers, snap, defaults] = await Promise.all([studioCustomers(), readSnapshot(p.mode, p.origin, p.orgId), defaultMarginTable()]);
  const chart = snap ? await studioChart(p.mode, p.origin, p.orgId, p.adjBps, p.cover) : null;
  const client = p.orgId ? await Promise.all([clientRateState(p.orgId), clientRtoRate(p.orgId), rtoCoverPool(p.orgId)]) : null;
  const matchState = p.orgId ? await accountMatch(p.orgId, p.adjBps) : null;
  const offDefault = await accountsOffDefault();
  const sug = await suggestedCover(p.orgId);
  const q = (extra: Partial<Record<keyof StudioParams | "view", string>> & Record<string, string> = {}) => `/admin/rate-charts/?${studioQuery(p, { view, ...extra })}`;
  const adjLink = (d: number) => q({ adj: String(Math.round((p.adjBps / 100 + d) * 100) / 100) });
  const pdfHref = (k: StudioPdfKind) => `/api/admin/rate-charts/pdf/?${studioQuery(p, { kind: k })}`;
  // illustration for the cover: zone D (rest of India), smallest slab, first courier that serves it
  const sample = chart?.rows.map((r) => ({ r, c: r.cells.D?.[chart.snap.slabs[0]] })).find((x) => x.c);
  const clientRto = client?.[1] ?? null;

  return (
    <>
      <div className="page-h"><h1>Rate Charts</h1><Link className="btn btn-sm btn-outline" href={`/admin/zone-search/?mode=${p.mode}&origin=${p.origin}${p.orgId ? `&org=${p.orgId}` : ""}`}>Zone Search</Link></div>
      <p className="small muted" style={{ marginTop: -6, maxWidth: 860 }}>
        Make four client PDFs from live courier rates — the zone-wise <b>Rate chart</b>, the <b>Flat rate</b> (one price for all India),
        the <b>Forward + RTO net rate</b> and the <b>RTO charges</b> — at today&apos;s default margins, or move every margin up or down.
        Every price comes from the booking engine itself, so a chart can never be below courier cost. When a client agrees, activate the
        same prices on their account in one click.
      </p>

      {sp.err && <p className="small err mb12" role="alert">{sp.err}</p>}
      {sp.loaded && <p className="small t-credit mb12" role="status">Live rates loaded.</p>}

      <section className="card mb16" style={{ padding: 18 }}>
        <form className="row wrap" style={{ gap: 12, alignItems: "end" }}>
          <input type="hidden" name="view" value={view} />
          <div className="field" style={{ minWidth: 240 }}>
            <label htmlFor="org">Prepare for customer (optional)</label>
            <select id="org" name="org" className="select" defaultValue={p.orgId ?? ""}>
              <option value="">— General chart (no customer) —</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status !== "active" ? " (suspended)" : ""}</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="origin">Pickup PIN</label><input id="origin" name="origin" className="input" inputMode="numeric" pattern="[1-9][0-9]{5}" defaultValue={p.origin} style={{ maxWidth: 110 }} /></div>
          <div className="field"><label htmlFor="mode">Service</label><select id="mode" name="mode" className="select" defaultValue={p.mode}><option value="B2C">B2C (parcels)</option><option value="B2B">B2B (cargo)</option></select></div>
          <div className="field"><label htmlFor="adj">Margin change (% points)</label><input id="adj" name="adj" type="number" step="0.5" min="-100" max="100" className="input" defaultValue={p.adjBps / 100} style={{ maxWidth: 110 }} /></div>
          <div className="field"><label htmlFor="cover">RTO % in the net rate</label><input id="cover" name="cover" type="number" step="0.5" min="2" max="60" className="input" defaultValue={p.cover.coverBps / 100} style={{ maxWidth: 100 }} /></div>
          <div className="field"><label htmlFor="cm">Margin on the RTO part (%)</label><input id="cm" name="cm" type="number" step="1" min="0" max="50" className="input" defaultValue={p.cover.marginBps / 100} style={{ maxWidth: 100 }} /></div>
          <div className="field" style={{ minWidth: 200 }}><label htmlFor="for">Name on the PDF</label><input id="for" name="for" className="input" defaultValue={p.preparedFor} maxLength={80} /></div>
          <button className="btn btn-navy">Show</button>
        </form>
        <div className="row wrap mt12" style={{ gap: 6, alignItems: "center" }}>
          <span className="small b">Quick margin:</span>
          {[-5, -2, -1].map((d) => <Link key={d} className="btn btn-sm btn-outline" href={adjLink(d)}>{d}</Link>)}
          <Link className={`btn btn-sm ${p.adjBps === 0 ? "btn-navy" : "btn-outline"}`} href={q({ adj: "0" })}>Default</Link>
          {[1, 2, 5].map((d) => <Link key={d} className="btn btn-sm btn-outline" href={adjLink(d)}>+{d}</Link>)}
          <span className="small muted" style={{ marginLeft: 8 }}>Now: <b>{p.adjBps === 0 ? "default margins" : `default ${p.adjBps > 0 ? "+" : "−"} ${Math.abs(p.adjBps / 100)} points`}</b> (never below 0% — no price below courier cost)</span>
        </div>
      </section>

      {!snap ? (
        <section className="card mb16" style={{ padding: 18 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Load live courier rates</h2>
          <p className="small muted">Asks every active courier for {p.mode} rates from PIN <b>{p.origin}</b>{p.orgName ? <> with <b>{p.orgName}</b>&apos;s couriers and order mix</> : ""}: 5 zones × {p.mode === "B2C" ? "5" : "4"} weights + COD. Takes up to a minute; kept for 12 hours, and every margin you try after that is instant.</p>
          <form action={loadRates}>
            {Object.entries({ mode: p.mode, origin: p.origin, org: p.orgId ?? "", adj: String(p.adjBps / 100), cover: String(p.cover.coverBps / 100), cm: String(p.cover.marginBps / 100), for: p.preparedFor }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <button className="btn btn-orange">Load live rates</button>
          </form>
        </section>
      ) : chart && (
        <>
          <section className="card mb16" style={{ padding: 18 }}>
            <div className="row between wrap" style={{ gap: 12, alignItems: "start" }}>
              <div>
                <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Download PDFs for the client</h2>
                <p className="small muted" style={{ margin: "4px 0 0" }}>
                  {p.mode} from PIN {snap.origin} · {chart.rows.length} courier services · live rates of {new Date(snap.fetchedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}
                  {" · "}zone mix {snap.zones.map((z) => `${z.zone} ${snap.mix[z.zone as keyof typeof snap.mix] ?? 0}%`).join(", ")}{snap.mixFromOrders ? " (client's own orders)" : " (typical)"}
                </p>
              </div>
              <form action={loadRates}>
                {Object.entries({ mode: p.mode, origin: p.origin, org: p.orgId ?? "", adj: String(p.adjBps / 100), cover: String(p.cover.coverBps / 100), cm: String(p.cover.marginBps / 100), for: p.preparedFor }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
                <button className="btn btn-sm btn-outline">Reload live rates</button>
              </form>
            </div>
            {matchState && (matchState.match
              ? <p className="small mt12" style={{ margin: "12px 0 0", padding: "8px 12px", borderRadius: 8, background: "#e8f7ee", color: "#146c3a" }}>✓ These are exactly the rates on {p.orgName}&apos;s account: every price in the PDFs is what they will see when they book (courier rate changes apply to both).</p>
              : <p className="small mt12" style={{ margin: "12px 0 0", padding: "8px 12px", borderRadius: 8, background: "#fff4e5", color: "#8a4b00" }}>These rates are <b>not on {p.orgName}&apos;s account yet</b> ({matchState.differ.length} margin{matchState.differ.length === 1 ? "" : "s"} differ). Their account shows these same prices only after you click <b>Activate</b> below.</p>)}
            <div className="row wrap mt12" style={{ gap: 8 }}>
              {VIEWS.map((v) => (v.b2b || p.mode === "B2C")
                ? <a key={v.key} className="btn btn-orange" href={pdfHref(v.key)} download>{STUDIO_PDFS[v.key].label} PDF</a>
                : null)}
            </div>
            <div className="row wrap mt12" style={{ gap: 8, alignItems: "center" }}>
              <a className="btn btn-navy" href={pdfHref("cost")} download>{STUDIO_PDFS.cost.label} PDF</a>
              <span className="tiny muted">INTERNAL — our own cheapest courier cost per courier, zone and weight, before GST and with no margin, and which account gives it. Not for clients. The four client PDFs above are this cost + the margins below (change them with Margin change).</span>
            </div>
            {p.mode === "B2B" && <p className="tiny muted mt8">Flat rate and Forward + RTO are B2C plans (bookings apply them to B2C parcels only).</p>}
          </section>

          <section className={`card mb16 ${chart.check.belowCost ? "err" : ""}`} style={{ padding: 18 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>No-loss check {chart.check.belowCost === 0 ? <span className="chip c-active">Passed</span> : <span className="chip c-cancelled">Failed</span>}</h2>
            <div className="row wrap" style={{ gap: 24 }}>
              <div className="small"><div className="muted">Prices checked</div><b>{chart.check.cells}</b></div>
              <div className="small"><div className="muted">Below courier cost</div><b>{chart.check.belowCost}</b></div>
              <div className="small"><div className="muted">Lowest forward profit / parcel</div><b>{formatINR(chart.check.minFwdProfit)}</b></div>
              <div className="small"><div className="muted">Lowest RTO profit / return</div><b>{formatINR(chart.check.minRtoProfit)}</b></div>
              {p.mode === "B2C" && <div className="small"><div className="muted">Lowest flat rate over avg cost + 5%</div><b>{formatINR(chart.check.minFlatProfit)}</b></div>}
            </div>
            <p className="tiny muted mt8" style={{ maxWidth: 900 }}>
              Forward and RTO: courier cost × (1 + margin) + GST, margin never below 0% (Shypfy B2B keeps its 10% safety uplift on top; Velocity is net 18% by default, no uplift).
              Flat: the average price over the zone mix, never below the average courier cost + 5%; at booking a lane costing more than the flat price is charged at its actual cost, so no shipment is at a loss.
              Forward + RTO (average system): every parcel pays {pctTxt(p.cover.coverBps)} × its RTO cost × {pctTxt(10_000 + p.cover.marginBps)} into the client&apos;s RTO cover balance, and Vishwaship pays the courier only for the parcels that really return, from that balance — the client gets no separate RTO bill.
              The balance may go short by at most one month of the client&apos;s contributions; beyond that a return is charged at the normal RTO rate. Every 30 days the % is set again from the client&apos;s real returns plus any shortfall, so over time the contributions always pay for the returns — no loss.
              Suggested RTO % for {p.orgName ?? "a new client"}: <b>{pctTxt(sug.coverBps)}</b> ({sug.ownBps != null ? `own returns ${pctTxt(sug.ownBps)} over ${sug.finished} shipments` : "no own shipments yet"}, platform {sug.platformBps != null ? pctTxt(sug.platformBps) : "15% (not enough data yet)"}{sug.recoveryBps ? `, ${sug.recoveryBps > 0 ? "+" : ""}${pctTxt(sug.recoveryBps)} to settle the balance` : ""}).
            </p>
          </section>

          {p.mode === "B2C" && sample?.c && (
            <section className="card mb16" style={{ padding: 18 }}>
              <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Forward + RTO — who gains (example: {sample.r.carrierName}, {chart.snap.slabs[0] / 1000} kg, zone D)</h2>
              <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Client&apos;s RTO rate</th><th>Normal: forward + RTO on each return (per 100 parcels)</th><th>Forward + RTO net rate (per 100 parcels)</th><th>Client saves</th><th>Vishwaship earns over cost</th></tr></thead>
                <tbody>{[500, 1000, p.cover.coverBps, ...(clientRto ? [clientRto.rateBps] : [])].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b).map((rate) => {
                  const c = sample.c!;
                  const normal = 100 * c.fwd + (c.rto * rate) / 100;
                  const net = 100 * c.net;
                  // covered returns: at most the cover %; above it the normal RTO price is charged
                  const extra = Math.max(0, rate - p.cover.coverBps);
                  const netPaid = net + (c.rto * extra) / 100;
                  const ourCost = 100 * c.fwdCost + (c.rtoCost * rate) / 100;
                  return (
                    <tr key={rate}>
                      <td className="small b">{pctTxt(rate)}{clientRto && rate === clientRto.rateBps ? " (this client)" : rate === p.cover.coverBps ? " (cover level)" : ""}</td>
                      <td className="small">{formatINR(Math.round(normal))}</td>
                      <td className="small">{formatINR(Math.round(netPaid))}{extra > 0 && <div className="tiny muted">incl. {pctTxt(extra)} extra returns at the normal RTO price</div>}</td>
                      <td className={`small b ${normal - netPaid >= 0 ? "t-credit" : "err"}`}>{formatINR(Math.round(normal - netPaid))}</td>
                      <td className={`small b ${netPaid - ourCost >= 0 ? "t-credit" : "err"}`}>{formatINR(Math.round(netPaid - ourCost))}</td>
                    </tr>
                  );
                })}</tbody></table></div>
              <p className="tiny muted mt8">With the RTO % set from the client&apos;s own returns, the client pays about the same for returns as before but with a smaller margin on them, one known price per parcel and no RTO bills; Vishwaship keeps its forward margin and the margin on the RTO part. If the client&apos;s returns change, the monthly review moves the % with them.</p>
            </section>
          )}

          <section className="card p0 mb16">
            <nav className="tabs" style={{ padding: "0 12px" }}>
              {VIEWS.filter((v) => v.b2b || p.mode === "B2C").map((v) => <Link key={v.key} href={q({ view: v.key })} className={view === v.key ? "on" : ""} aria-current={view === v.key ? "page" : undefined}>{v.label}</Link>)}
            </nav>
            <Preview chart={chart} kind={view} />
          </section>
        </>
      )}

      <section className="card p0 mb16">
        <h2 className="b small card-h" style={{ margin: 0 }}>Margins used {p.adjBps !== 0 && `(default ${p.adjBps > 0 ? "+" : "−"} ${Math.abs(p.adjBps / 100)} points)`}</h2>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Courier partner / service</th><th>Default</th><th>In this chart</th></tr></thead>
          <tbody>{[...CLIENT_MARGIN_PROVIDERS.map((x) => ({ key: x.key, label: x.label })), { key: GLOBAL_MARKUP_KEY, label: "Any other courier partner" }].map((x) => (
            <tr key={x.key}><td className="small b">{x.label}</td><td className="small">{pctTxt(defaults[x.key] ?? 0)}</td><td className="small b">{pctTxt(Math.max(0, (defaults[x.key] ?? 0) + p.adjBps))}</td></tr>
          ))}</tbody></table></div>
        <p className="tiny muted" style={{ padding: "6px 16px 12px" }}>Defaults are set in Admin → Pricing. Shypfy B2B adds its 10% safety uplift before the margin; Velocity has none (18% net default).</p>
      </section>

      {p.orgId && client && (
        <section className="card mb16" style={{ padding: 18 }} id="activate">
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Activate these rates for {p.orgName}</h2>
          {sp.activated && <p className="small t-credit" role="status">Activated. New quotes and bookings for {p.orgName} use these prices now; booked shipments keep their price.</p>}
          <div className="row wrap" style={{ gap: 24 }}>
            <div className="small"><div className="muted">Own margins now</div><b>{Object.keys(client[0].ownMargins).length ? Object.entries(client[0].ownMargins).map(([k, v]) => `${k === "*" ? "others" : k} ${pctTxt(v)}`).join(" · ") : "none (defaults / plan)"}</b></div>
            <div className="small"><div className="muted">Flat plan</div><b>{client[0].flat ? "On" : "Off"}</b></div>
            <div className="small"><div className="muted">Forward + RTO plan</div><b>{client[0].cover ? `On · cover ${pctTxt(client[0].cover.coverBps ?? 0)}` : "Off"}</b></div>
            <div className="small"><div className="muted">RTO rate, last 90 days</div><b>{clientRto ? `${pctTxt(clientRto.rateBps)} of ${clientRto.finished} finished` : "not enough shipments"}</b></div>
            <div className="small"><div className="muted">RTO cover balance</div><b>{formatINR(client[2].poolPaise)}</b><div className="tiny muted">{client[2].covered} returns covered</div></div>
          </div>
          {clientRto && clientRto.rateBps > p.cover.coverBps && <p className="small err mt8">This client&apos;s RTO rate ({pctTxt(clientRto.rateBps)}) is above the RTO % in this net rate: their balance will run short and some returns will be charged at the normal RTO rate until the monthly review raises the %. Use the suggested {pctTxt(sug.coverBps)} instead.</p>}
          {canWrite ? (
            <form action={activate} className="col mt12" style={{ gap: 8 }}>
              {Object.entries({ mode: p.mode, origin: p.origin, org: p.orgId, adj: String(p.adjBps / 100), cover: String(p.cover.coverBps / 100), cm: String(p.cover.marginBps / 100), for: p.preparedFor }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
              <p className="small" style={{ margin: 0 }}>Saves the margins above as {p.orgName}&apos;s own margins (zone-wise rates and RTO charges, B2C and B2B), replacing any earlier own %. Plans (Bronze … Platinum) stop for this client: they get one price.</p>
              <label className="check small"><input type="checkbox" name="flat" defaultChecked={client[0].flat} /> Flat plan — B2C parcels pay the all-India flat rate</label>
              <label className="check small"><input type="checkbox" name="cover_on" defaultChecked={!!client[0].cover} /> Forward + RTO plan — B2C parcels pay the net rate (RTO % {pctTxt(p.cover.coverBps)}, reviewed every 30 days); returns are included, no separate RTO bill</label>
              <label className="check small"><input type="checkbox" name="confirm" /> I checked the PDFs and the no-loss check above</label>
              <button className="btn btn-orange" style={{ alignSelf: "start" }} disabled={!chart}>Activate for {p.orgName}</button>
              {!chart && <p className="tiny muted">Load live rates first.</p>}
            </form>
          ) : <p className="small muted">You need pricing write access to activate rates.</p>}
        </section>
      )}
      <section className="card mb16" style={{ padding: 18 }} id="accounts">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Accounts not on the default rates</h2>
        <p className="small muted" style={{ marginTop: -4 }}>Every other account books and sees exactly the default chart&apos;s prices (the general PDF, the website and its own Rate Calculator). These have their own prices.</p>
        {sp.reset && <p className="small t-credit" role="status">Reset done: that account is on the default rates now.</p>}
        {offDefault.length === 0 ? <p className="small"><b>All accounts are on the default rates.</b></p> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Account</th><th>How it differs</th><th>Set by</th><th></th></tr></thead>
            <tbody>{offDefault.map((a) => (
              <tr key={a.orgId}>
                <td className="small b">{a.name}</td>
                <td className="small">{[Object.keys(a.own).length ? `own margins: ${Object.entries(a.own).map(([k, v]) => `${k === "*" ? "all" : k} ${pctTxt(v)}`).join(", ")}` : "", a.flat ? "Flat plan on" : "", a.cover ? "Forward + RTO plan on" : ""].filter(Boolean).join(" · ")}</td>
                <td className="small">{a.activated ? <>Rate Charts: default {a.activated.adjBps >= 0 ? "+" : "−"} {Math.abs(a.activated.adjBps / 100)} points<div className="tiny muted">{new Date(a.activated.at).toLocaleDateString("en-IN")}</div></> : <span className="err">Older setting (not from Rate Charts)</span>}</td>
                <td className="small"><div className="row" style={{ gap: 6 }}>
                  <Link className="btn btn-sm btn-outline" href={`/admin/rate-charts/?org=${a.orgId}`}>Open</Link>
                  {canWrite && <form action={resetAccount}><input type="hidden" name="orgId" value={a.orgId} /><button className="btn btn-sm btn-orange">Reset to default</button></form>}
                </div></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
    </>
  );
}
