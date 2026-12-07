import "server-only";
import { type ChartModel, type ChartSection, renderRateChartPdf, rupees } from "@/server/rate-chart-pdf";
import { logoFor } from "@/server/rate-chart-pdf-models";
import { type CheapMetric, type CourierRow, type StudioChart, cheapestByCourier } from "@/server/rate-studio";

/** The four client PDFs of Admin → Rate Charts. */
export const STUDIO_PDFS = {
  rates: { title: "Shipping Rate Chart", file: "Rate-Chart", label: "Rate chart (zone-wise)" },
  flat: { title: "Flat Rate Chart - All India", file: "Flat-Rate-Chart", label: "Flat rate (all India)" },
  net: { title: "Forward + RTO Net Rate Chart", file: "Forward-RTO-Net-Rate", label: "Forward + RTO net rate" },
  rto: { title: "RTO Charges", file: "RTO-Charges", label: "RTO charges" },
} as const;
export type StudioPdfKind = keyof typeof STUDIO_PDFS;
export const isStudioPdf = (k: string): k is StudioPdfKind => k in STUDIO_PDFS;

const kg = (g: number) => `${g / 1000} kg`;
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
const cod = (r: CourierRow) => (r.codFee != null ? `Rs.${rupees(r.codFee)}${r.codPct != null ? ` or ${r.codPct}%` : ""}` : "-");
const group = (r: CourierRow) => ({ name: r.carrierName, logo: logoFor(r.carrierName) });

/** One row per courier, its lowest price per zone and weight for this chart's figure. */
function zoneSection(c: StudioChart, title: string, note: string, accent: ChartSection["accent"], metric: Exclude<CheapMetric, "flat">, withCod: boolean): ChartSection {
  const value = (x: CourierRow["cells"][string][number]) => (metric === "rto" ? x.rto : metric === "net" ? x.net : x.fwd);
  return {
    title, note, accent, firstLabel: "Weight up to", grouped: true, tailLabel: withCod ? "COD charges" : undefined,
    columns: c.snap.zones.map((z) => ({ head: `Zone ${z.zone}`, sub: z.label })),
    rows: cheapestByCourier(c.rows, metric).flatMap((r) => c.snap.slabs.map((g, i) => ({
      ...(i === 0 ? { group: group(r) } : {}),
      label: kg(g),
      cells: c.snap.zones.map((z) => { const x = r.cells[z.zone]?.[g]; return { v: x ? value(x) : null }; }),
      ...(i === 0 && withCod ? { tail: cod(r) } : {}),
    }))),
  };
}

export async function studioPdf(c: StudioChart, kind: StudioPdfKind, preparedFor: string): Promise<Uint8Array> {
  const { snap, cover } = c;
  const mode = snap.mode;
  const date = new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const facts = [`Pickup PIN ${snap.origin}`, mode, "GST included", `Valid from ${date}`];
  const weightNote = "Prices are per parcel in Rupees, including GST, for the weight shown (the higher of actual and volumetric weight; volumetric = L x B x H in cm / 5000). Rounded up to the next rupee.";
  const surcharges = "Surcharges such as ODA (out-of-delivery-area), docket, appointment delivery or insurance are added at booking when they apply. '-' means the courier does not serve that zone or weight from this pickup PIN.";
  const lowest = "Each courier shows its lowest price for every zone and weight; at booking, pick that courier's lowest-priced service to get this price.";
  const live = "Prices follow live courier rates on the date above; your account always books at the latest price, shown before you pay.";
  const mix = snap.zones.map((z) => `${z.zone} ${snap.mix[z.zone as keyof typeof snap.mix] ?? 0}%`).join(", ");
  let sections: ChartSection[] = [], notes: string[] = [], zones = snap.zones.map((z) => ({ code: z.zone, label: z.label }));

  if (kind === "rates") {
    sections = [zoneSection(c, `${mode} · Forward charges`, "Delivery to the buyer, prepaid", "navy", "fwd", true)];
    notes = [weightNote, "COD charges are before GST: the fixed amount or the percentage of the COD value, whichever is higher. They are not charged again on RTO.",
      "RTO (return to origin) is charged separately when a delivery fails - see the RTO Charges chart - or choose the Forward + RTO net rate.", surcharges, live];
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
      columns: [{ head: "All India", sub: "every zone" }], firstLabel: "Weight up to", grouped: true, tailLabel: "COD charges",
      rows: cheapestByCourier(c.rows, "flat").flatMap((r) => snap.slabs.map((g, i) => ({ ...(i === 0 ? { group: group(r), tail: cod(r) } : {}), label: kg(g), cells: [{ v: r.flat[g]?.flat ?? null }] }))),
    }];
    notes = [weightNote, `Flat rate: one price for all of India, worked out from where the orders go (${mix}${snap.mixFromOrders ? ", from the last 90 days of orders" : ", typical mix"}).`,
      "Within city, within state, metro, rest of India and North-East / J&K all pay the same price for the same courier and weight.",
      "A lane on which the courier's own cost is above the flat price (rare, e.g. remote areas) is charged at that lane's actual cost, never more.",
      "COD charges are before GST and are added to COD orders. RTO is charged separately when a delivery fails.", surcharges, live];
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
  notes = [lowest, ...notes];
  const model: ChartModel = { title: STUDIO_PDFS[kind].title, preparedFor, facts, zones, sections, notes, generatedAt: new Date(), showcase: true };
  return renderRateChartPdf(model);
}
