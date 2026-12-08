import "server-only";
import { CARRIER_LOGOS, type LabelLogo } from "@/server/labels/logos.generated";
import { type ChartModel, type ChartSection, renderRateChartPdf, rupees } from "@/server/rate-chart-pdf";
import { type ChartMode, type Cell, type PriceList, priceList } from "@/server/price-list";
import { cityZoneLines, cityZones, readCityZones } from "@/server/zone-check";
import { DEFAULT_FRANCHISE_MARGIN_BPS, FRANCHISE_ZONES, cardWithMargin } from "@/lib/franchise-rates";
import { LIVE_ORIGIN, LIVE_WEIGHTS, getLivePriceList } from "@/server/franchise-rates/live-list";
import { getFranchiseRateSettings } from "@/server/franchise-rates/settings";
import { type RateLink, linkMargin } from "@/server/franchise-rates/links";

/** Courier logo by name ("Delhivery Surface" → delhivery), else none (the name is printed). */
export function logoFor(name: string): LabelLogo | null {
  const n = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const keys = Object.keys(CARRIER_LOGOS).sort((a, b) => b.length - a.length);
  const k = keys.find((x) => n.startsWith(x.replace(/[^a-z0-9]/g, ""))) ?? keys.find((x) => n.includes(x.replace(/[^a-z0-9]/g, "")));
  return k ? CARRIER_LOGOS[k] : null;
}
const kg = (g: number) => `${g / 1000} kg`;

const VIEWS = [
  { key: "fwd", title: "Forward charges", note: "Delivery to the buyer, prepaid", accent: "navy" as const, value: (c: Cell) => c.fwd, cod: true },
  { key: "rto", title: "RTO (return) charges", note: "When a delivery fails and the parcel returns to you", accent: "orange" as const, value: (c: Cell) => c.rto, cod: false },
  { key: "both", title: "Forward + RTO", note: "Total if a parcel goes out and comes back", accent: "purple" as const, value: (c: Cell) => c.fwd + c.rto, cod: true },
];

function sectionsFor(pl: PriceList): ChartSection[] {
  const label = pl.mode === "B2C" ? "B2C" : "B2B";
  const cod = (r: PriceList["rows"][number]) => (r.codFee != null ? `Rs.${rupees(r.codFee)}${r.codPct != null ? ` or ${r.codPct}%` : ""}` : "-");
  const zoneCols = pl.zones.map((z) => ({ head: `Zone ${z.zone}`, sub: z.label }));
  const out: ChartSection[] = VIEWS.map((v) => ({
    title: `${label} · ${v.title}`, note: v.note, accent: v.accent, columns: zoneCols, firstLabel: "Weight up to", grouped: true, tailLabel: v.cod ? "COD charges" : undefined,
    rows: pl.rows.flatMap((r) => pl.slabs.map((g, i) => ({
      ...(i === 0 ? { group: { name: r.carrierName, sub: r.serviceName !== r.carrierName ? r.serviceName : undefined, logo: logoFor(r.carrierName) } } : {}),
      label: kg(g),
      cells: pl.zones.map((z) => { const c = r.zones[z.zone]?.[g]; return { v: c ? v.value(c) : null }; }),
      ...(i === 0 && v.cod ? { tail: cod(r) } : {}),
    }))),
  }));
  out.push({
    title: `${label} · Flat rate (All India)`, note: "One price for every zone: your average over your own order mix, never below courier cost", accent: "teal",
    columns: [{ head: "All India", sub: "every zone" }], firstLabel: "Weight up to", grouped: true, tailLabel: "COD charges",
    rows: pl.rows.flatMap((r) => pl.slabs.map((g, i) => ({
      ...(i === 0 ? { group: { name: r.carrierName, sub: r.serviceName !== r.carrierName ? r.serviceName : undefined, logo: logoFor(r.carrierName) } } : {}),
      label: kg(g), cells: [{ v: r.flat[g]?.flat ?? null }], ...(i === 0 ? { tail: cod(r) } : {}),
    }))),
  });
  return out;
}

/** The account's Rate Chart as a PDF: its own prices (its margin), B2C and B2B, every view. */
export async function customerRateChartPdf(orgId: string, preparedFor: string, previewPlan?: import("@/lib/plans").PlanKey): Promise<Uint8Array | { error: string }> {
  const lists: PriceList[] = [];
  for (const mode of ["B2C", "B2B"] as ChartMode[]) {
    const pl = await priceList(orgId, false, mode, previewPlan);
    if ("error" in pl) { if (mode === "B2C") return pl; continue; }
    if (pl.rows.length) lists.push(pl);
  }
  if (!lists.length) return { error: "No courier is serviceable for the sample routes right now — try again later." };
  const first = lists[0];
  const mix = first.zones.map((z) => `${z.zone} ${first.zoneMix[z.zone as keyof typeof first.zoneMix] ?? 0}%`).join(", ");
  // which zone each big city is in from this pickup, as the couriers charge it (owner 2026-12-08); worked out once per
  // pickup PIN and saved 12 h — when not ready yet it is started now and the next download has it
  const cities = await readCityZones("B2C", first.origin);
  if (!cities) void cityZones("B2C", first.origin).catch((e) => console.error("[rate-chart] city zones", (e as Error).message));
  const model: ChartModel = {
    title: "Shipping Rate Chart", preparedFor, generatedAt: new Date(),
    facts: [`Pickup PIN ${first.origin}`, lists.map((l) => l.mode).join(" + "), `GST ${first.gstPct}% included`, first.personalized ? "Personalised rates" : first.planLabel ? `${first.planLabel} plan` : "Standard rates", `Valid from ${new Date(first.generatedAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" })}`],
    zones: first.zones.map((z) => ({ code: z.zone, label: z.label })),
    sections: lists.flatMap(sectionsFor),
    notes: [
      "Prices are per parcel in Rupees, including GST, for the weight shown (the higher of actual and volumetric weight; volumetric = L x B x H in cm / 5000).",
      "COD charges are before GST: the fixed amount or the percentage of the COD value, whichever is higher. They are not charged again on RTO.",
      "RTO is an estimate from the forward freight; the final RTO charge follows the courier's invoice.",
      `Flat rate: one price for all of India, worked out from where your orders go (${mix}${first.mixFromOrders ? ", from your last 90 days" : ", typical mix"}) A lane on which the courier's own cost is above the flat price is charged at that lane's actual cost, never more.`,
      "Surcharges such as ODA (out-of-delivery-area), docket or appointment delivery are added at booking when they apply. '-' means the courier does not serve that zone or weight from your pickup PIN.",
      "These are your live account prices on the date above; booking always uses the latest price, shown before you pay.",
      "Zones: A within city (all of Delhi NCR counts as one city), B within state / nearby region (couriers count nearby states here too), C metro to metro (only from a metro pickup), D rest of India, E North-East, J&K & special areas.",
      ...(cities?.length ? [`Which zone is your city? From pickup PIN ${first.origin}, as the couriers charge it:`, ...cityZoneLines(cities), "Any other PIN: check it in Zone Search on your Vishwaship account."] : ["Which zone is a PIN in? Check it in Zone Search on your Vishwaship account."]),
    ],
  };
  return renderRateChartPdf(model);
}

/** The Franchise Rate List (standard page or one personal link) as a PDF, at that page's / link's margin. */
export async function franchiseRateChartPdf(link: RateLink | null): Promise<Uint8Array> {
  const s = await getFranchiseRateSettings();
  const margin = linkMargin(link, s.marginBps);
  const live = await getLivePriceList(!!link?.shipora, margin == null || margin === s.marginBps ? undefined : margin);
  const hasLive = !!live && Object.values(live.cells).some((r) => r.some(Boolean)) && (live.marginBps ?? margin) === margin;
  const zones = FRANCHISE_ZONES.map((z) => ({ code: z.code, label: z.hint }));
  const cols = FRANCHISE_ZONES.map((z) => ({ head: `Zone ${z.code}`, sub: z.label }));
  const sections: ChartSection[] = hasLive
    ? [{
      title: "Best price per zone", note: `Cheapest courier for each weight, from ${LIVE_ORIGIN.city} (${LIVE_ORIGIN.pin}), prepaid, incl. GST`, accent: "navy",
      columns: cols, firstLabel: "Weight up to", grouped: false,
      rows: LIVE_WEIGHTS.map((wk, wi) => ({ label: `${wk} kg`, cells: FRANCHISE_ZONES.map((z) => { const c = live!.cells[z.code]?.[wi]; return c ? { v: Math.round(c.total / 100) * 100, sub: c.carrierName } : { v: null }; }) })),
    }]
    : s.card.map((svc, si) => ({
      title: `${svc.name} · ${svc.eta} delivery`, note: "Indicative rates before GST, until live courier rates load", accent: si % 2 ? "orange" as const : "navy" as const,
      columns: cols, firstLabel: "Weight up to", grouped: false,
      rows: [
        ...LIVE_WEIGHTS.map((wk) => ({ label: `${wk} kg`, cells: FRANCHISE_ZONES.map((_, zi) => ({ v: cardWithMargin(svc.first500Paise[zi] + Math.max(0, Math.ceil((wk * 1000 - 500) / 500)) * svc.addl500Paise[zi], margin ?? DEFAULT_FRANCHISE_MARGIN_BPS) })) })),
        { label: "Each extra 500 g", cells: FRANCHISE_ZONES.map((_, zi) => ({ v: cardWithMargin(svc.addl500Paise[zi], margin ?? DEFAULT_FRANCHISE_MARGIN_BPS) })) },
      ],
    }));
  return renderRateChartPdf({
    title: "Partner Rate List", preparedFor: link?.firm ?? "Franchise & business partners", generatedAt: new Date(),
    facts: [`From ${LIVE_ORIGIN.city} (${LIVE_ORIGIN.pin})`, "B2C parcels", hasLive ? "Live courier rates" : "Indicative rates", hasLive ? "GST included" : "Before GST", "Prepaid"],
    zones, sections,
    notes: [
      "Prices are per parcel in Rupees for the weight shown (the higher of actual and volumetric weight; volumetric = L x B x H in cm / 5000).",
      "Your exact price depends on the pickup and delivery PIN codes, box size and payment mode. COD orders add the courier's COD charge.",
      "Check any shipment instantly in the rate calculator on the same page, then sign up to book with these rates.",
      "Rates follow live courier prices and are refreshed daily.",
    ],
  });
}
