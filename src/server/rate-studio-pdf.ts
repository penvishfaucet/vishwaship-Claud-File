import "server-only";
import { type ChartModel, type ChartSection, renderRateChartPdf, rupees } from "@/server/rate-chart-pdf";
import { logoFor } from "@/server/rate-chart-pdf-models";
import { type CityZone, cityZoneLines } from "@/server/zone-check";
import { type CheapMetric, type CourierRow, type StudioChart, cheapestByCourier } from "@/server/rate-studio";

/** The four client PDFs of Admin → Rate Charts. */
export const STUDIO_PDFS = {
  rates: { title: "Shipping Rate Chart", file: "Rate-Chart", label: "Rate chart (zone-wise)" },
  flat: { title: "Flat Rate Chart - All India", file: "Flat-Rate-Chart", label: "Flat rate (all India)" },
  net: { title: "Forward + RTO Net Rate Chart", file: "Forward-RTO-Net-Rate", label: "Forward + RTO net rate" },
  rto: { title: "RTO Charges", file: "RTO-Charges", label: "RTO charges" },
  cost: { title: "Vishwaship Cost Sheet - INTERNAL", file: "Cost-Sheet-INTERNAL", label: "Admin cost sheet (no margin)" },
} as const;
export type StudioPdfKind = keyof typeof STUDIO_PDFS;
export const isStudioPdf = (k: string): k is StudioPdfKind => k in STUDIO_PDFS;

const kg = (g: number) => `${g / 1000} kg`;
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
/** "Rs.29.50 | 1.5%": the fixed COD charge or that % of the COD value, whichever is higher (courier rate-card style). */
const cod = (r: CourierRow) => (r.codFee != null ? `Rs.${rupees(r.codFee)}${r.codPct != null ? ` | ${r.codPct}%` : ""}` : "-");
const group = (r: CourierRow) => ({ name: r.carrierName, logo: logoFor(r.carrierName) });

/** Courier aggregator / account behind a cost, for the internal cost sheet. */
const SOURCE: Record<string, string> = { shipmozo: "Shipmozo", shipmozo_plus: "Shipmozo Plus", velocity: "Velocity", shypfy: "Shypfy", delhivery: "Delhivery direct", delhivery_b2b: "Delhivery B2B", shiprocket: "Shiprocket", shipora: "Shipora X" };
const source = (adapter: string) => SOURCE[adapter] ?? SOURCE[adapter.split(/[:_]/)[0]] ?? adapter;
const exGst = (paise: number, gstBps: number) => Math.round((paise * 10_000) / (10_000 + gstBps));

/** One row per courier, its lowest price per zone and weight for this chart's figure. */
function zoneSection(c: StudioChart, title: string, note: string, accent: ChartSection["accent"], metric: Exclude<CheapMetric, "flat">, withCod: boolean): ChartSection {
  // every figure to the paisa: exactly the price the website / booking shows (owner 2026-12-08)
  // the cost sheet shows the courier's cost before GST (as on the courier rate cards) and which account gives it
  const internal = metric === "fwdCost" || metric === "rtoCost";
  const value = (x: CourierRow["cells"][string][number]) => (metric === "rto" ? x.rto : metric === "net" ? x.net : metric === "fwdCost" ? exGst(x.fwdCost, c.snap.gstBps) : metric === "rtoCost" ? exGst(x.rtoCost, c.snap.gstBps) : x.fwd);
  return {
    title, note, accent, exact: true, firstLabel: "Weight up to", grouped: true, tailLabel: withCod ? "COD charges / COD%" : undefined,
    columns: c.snap.zones.map((z) => ({ head: `Zone ${z.zone}`, sub: z.label })),
    rows: cheapestByCourier(c.rows, metric, c.partnerPick).flatMap((r) => c.snap.slabs.map((g, i) => ({
      ...(i === 0 ? { group: group(r) } : {}),
      label: kg(g),
      cells: c.snap.zones.map((z) => { const x = r.cells[z.zone]?.[g]; return { v: x ? value(x) : null, ...(x && internal ? { sub: source(x.adapter) } : {}) }; }),
      ...(i === 0 && withCod ? { tail: cod(r) } : {}),
    }))),
  };
}

export async function studioPdf(c: StudioChart, kind: StudioPdfKind, preparedFor: string, cities: CityZone[] | null = null): Promise<Uint8Array> {
  const { snap, cover } = c;
  const mode = snap.mode;
  const date = new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const facts = [`Pickup PIN ${snap.origin}`, mode, "GST included", `Valid from ${date}`];
  const weightNote = "Prices are per parcel in Rupees, including GST, for the weight shown (the higher of actual and volumetric weight; volumetric = L x B x H in cm / 5000), exactly as your account shows at booking.";
  const surcharges = "Surcharges such as ODA (out-of-delivery-area), docket, appointment delivery or insurance are added at booking when they apply. '-' means the courier does not serve that zone or weight from this pickup PIN.";
  const lowest = "Each courier shows its lowest price for every zone and weight; at booking, pick that courier's lowest-priced service to get this price.";
  const live = "Prices follow live courier rates on the date above; your account always books at the latest price, shown before you pay.";
  const mix = snap.zones.map((z) => `${z.zone} ${snap.mix[z.zone as keyof typeof snap.mix] ?? 0}%`).join(", ");
  let sections: ChartSection[] = [], notes: string[] = [], zones = snap.zones.map((z) => ({ code: z.zone, label: z.label }));

  if (kind === "rates") {
    // owner 2026-12-08: one complete chart — forward with COD, and the RTO charges, every zone A to E
    sections = [
      zoneSection(c, `${mode} · Forward charges`, "Delivery to the buyer, prepaid", "navy", "fwd", true),
      zoneSection(c, `${mode} · RTO (return) charges`, "When a delivery fails and the parcel returns to you", "orange", "rto", false),
    ];
    notes = [weightNote, "COD charges / COD%: before GST, the fixed amount or that percentage of the COD value, whichever is higher - e.g. Rs.29.50 | 1.5% on a Rs.3,000 COD order = Rs.45. Not charged again on RTO.",
      "RTO (return to origin) is charged only when a delivery fails and the parcel comes back: the return freight shown in the RTO table. The final RTO charge follows the courier's return invoice for the charged weight. Prefer no RTO bills? Ask for the Forward + RTO net rate.",
      "Zones: A within city (all of Delhi NCR - Delhi, Gurugram, Noida, Faridabad - counts as one city), B within state / nearby region (couriers count nearby states here too, e.g. Haridwar to Delhi, Chandigarh or Punjab), C metro to metro, D rest of India, E North-East, J&K & special areas. The city list below shows which zone each big city falls in from this pickup PIN.", surcharges, live];
  } else if (kind === "rto") {
    sections = [zoneSection(c, `${mode} · RTO (return) charges`, "When a delivery fails and the parcel returns to you", "orange", "rto", false)];
    notes = [weightNote, "RTO is charged only when a parcel comes back to you. It is the return freight; the COD charge is not charged on a return.",
      "The final RTO charge follows the courier's return invoice for the parcel's charged weight; this chart is the standard estimate.",
      "Prefer no RTO bills? Ask for the Forward + RTO net rate: one price per parcel with returns included.", surcharges, live];
  } else if (kind === "flat") {
    facts.push("One price for every zone");
    zones = [];
    sections = [{
      title: `${mode} · Flat rate (All India)`, note: "One price for every zone in India", accent: "teal",
      columns: [{ head: "All India", sub: "every zone" }], firstLabel: "Weight up to", grouped: true, tailLabel: "COD charges / COD%",
      rows: cheapestByCourier(c.rows, "flat", c.partnerPick).flatMap((r) => snap.slabs.map((g, i) => ({ ...(i === 0 ? { group: group(r), tail: cod(r) } : {}), label: kg(g), cells: [{ v: r.flat[g]?.flat ?? null }] }))),
    }];
    notes = [weightNote, `Flat rate: one price for all of India, worked out from where the orders go (${mix}${snap.mixFromOrders ? ", from the last 90 days of orders" : ", typical mix"}).`,
      "Within city, within state, metro, rest of India and North-East / J&K all pay the same price for the same courier and weight.",
      "A lane on which the courier's own cost is above the flat price (rare, e.g. remote areas) is charged at that lane's actual cost, never more.",
      "COD charges are before GST and are added to COD orders. RTO is charged separately when a delivery fails.", surcharges, live];
  } else if (kind === "cost") {
    facts.length = 0;
    facts.push(`Pickup PIN ${snap.origin}`, mode, "Courier cost - NO margin", "Before GST", `Live rates of ${date}`);
    sections = [
      zoneSection(c, `${mode} · Our forward cost (cheapest account)`, "INTERNAL - do not share with clients", "navy", "fwdCost", false),
      zoneSection(c, `${mode} · Our RTO cost (cheapest account)`, "What the courier charges us on a return", "orange", "rtoCost", false),
    ];
    notes = [
      "INTERNAL: Vishwaship's own cost - the lowest live courier rate across every connected account (Shipmozo, Velocity, Shypfy, Delhivery direct ...), before GST, with no margin. Do not share with clients.",
      "Under each figure: the account that gives that lowest cost. Compare with the account's own rate card to check the rates the system books at.",
      "The cost includes the courier's fuel surcharge and other per-parcel charges in the live quote; GST (18%) is added on top. COD charges are not included.",
      "Client prices = this cost x (1 + that account's margin) + GST. Velocity and Shypfy B2B first add their 10% safety uplift. The client chart shows each courier's lowest client price, which can come from a different account when margins differ.",
      surcharges,
    ];
  } else {
    facts.push("Returns included - no RTO bills");
    sections = [zoneSection(c, `${mode} · Forward + RTO net rate`, "One price per parcel - returns included", "purple", "net", true)];
    notes = [weightNote,
      `Net rate = forward delivery + RTO share. When a parcel returns, you pay nothing more - the return is already in the price. The RTO share is set from a return rate of ${pct(cover.coverBps)}, based on your shipments (our platform average for a new account).`,
      "How it works: every shipment adds a small RTO share to your RTO cover balance, and each return is paid from it. You only ever pay the average, never a full RTO bill on one parcel.",
      "Fair every month: the RTO share is reviewed every 30 days from your real returns - fewer returns, lower net rate. If returns in a month go far above your usual level, the extra returns are charged at the normal RTO rate (see the RTO Charges chart).",
      "Why it helps you: one known price per parcel, a smaller margin on returns than the normal RTO price, and no surprise return bills.",
      "COD charges are before GST and are added to COD orders; they are never charged on a return.", surcharges, live];
  }
  if (kind !== "cost") notes = [lowest, ...notes];
  // owner 2026-12-08: which zone each big city is in from this pickup, as the couriers charge it
  if (cities?.length && kind !== "flat" && kind !== "cost") notes.push(`Which zone is your city? From pickup PIN ${snap.origin}, as the couriers charge it:`, ...cityZoneLines(cities), "Any other PIN: check it in Zone Search on your Vishwaship account.");
  const model: ChartModel = { title: STUDIO_PDFS[kind].title, preparedFor: kind === "cost" ? "Vishwaship admin (internal)" : preparedFor, facts, zones, sections, notes, generatedAt: new Date(), showcase: kind !== "cost" };
  return renderRateChartPdf(model);
}
