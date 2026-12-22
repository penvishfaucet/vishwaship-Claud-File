import { splitGst } from "@/lib/gst";
import type { DocLine } from "./posting";

/**
 * Invoice sections (owner 2026-12-12): a tax invoice shows one entry per service — courier shipping (all AWBs of the
 * period), WhatsApp / SMS notifications, Online Store & other services — while every AWB's charges stay on the
 * stored lines and in the AWB annexure (Excel). Each section is the exact sum of its lines, per GST rate, so the
 * invoice GST equals the GST charged line by line. Pure: used by the on-screen invoice, the PDF and the Excel.
 */
export type Service = "shipping" | "same_day" | "notifications" | "store" | "subscription" | "early_cod" | "other";
export function serviceOf(l: Pick<DocLine, "chargeType" | "service" | "description">): Service {
  if (l.chargeType !== "non_shipment") return "shipping";
  if (l.service && l.service in SECTION) return l.service as Service;
  return /credit|notification|whatsapp|sms/i.test(l.description ?? "") ? "notifications" : "store"; // lines posted before "service" existed
}

export const SECTION: Record<Service, { title: string; note: string }> = {
  shipping: { title: "Courier & shipping services", note: "Freight, fuel surcharge, COD fee, RTO and other shipment charges" },
  notifications: { title: "WhatsApp / SMS notification services", note: "Notification credits used for your buyers' order updates" },
  store: { title: "Online Store & other services", note: "Online Store plan, store fees and other Vishwaship services" },
  same_day: { title: "Same Day delivery", note: "Local same-day deliveries" },
  subscription: { title: "Online Store plan", note: "Software subscription for the plan period" },
  early_cod: { title: "Early COD service", note: "Fee for paying your COD earlier (deducted from the COD payout)" },
  other: { title: "Marketing & other services", note: "Other Vishwaship services" },
};

export type SplitLine = DocLine & { cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number; rate: number };
export type Section = { service: Service; title: string; note: string; rate: number; sac: string | null; awbs: number; items: number; taxablePaise: number; gstPaise: number; cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number };

/** Every line with its CGST / SGST / UTGST / IGST (the posted split, else worked out from the supply states) and rate. */
export function splitLines(lines: DocLine[], fallback: { supplierState: string | null; pos: string | null; rateBps: number | null }): SplitLine[] {
  return lines.map((l) => {
    const sp = l.cgstPaise != null || l.igstPaise != null
      ? { cgstPaise: l.cgstPaise ?? 0, sgstPaise: l.sgstPaise ?? 0, utgstPaise: l.utgstPaise ?? 0, igstPaise: l.igstPaise ?? 0 }
      : splitGst(l.gstPaise, fallback.supplierState, fallback.pos);
    return { ...l, ...sp, rate: l.rateBps ?? fallback.rateBps ?? (l.taxablePaise ? Math.round((l.gstPaise * 10_000) / l.taxablePaise) : 0) };
  });
}

export function sections(lines: SplitLine[]): Section[] {
  const out = new Map<string, Section & { awbSet: Set<string> }>();
  for (const l of lines) {
    const service = serviceOf(l);
    const k = `${service}:${l.rate}:${l.sac ?? ""}`;
    let s = out.get(k);
    if (!s) { s = { service, ...SECTION[service], rate: l.rate, sac: l.sac ?? null, awbs: 0, items: 0, taxablePaise: 0, gstPaise: 0, cgstPaise: 0, sgstPaise: 0, utgstPaise: 0, igstPaise: 0, awbSet: new Set() }; out.set(k, s); }
    s.items++;
    s.taxablePaise += l.taxablePaise; s.gstPaise += l.gstPaise;
    s.cgstPaise += l.cgstPaise; s.sgstPaise += l.sgstPaise; s.utgstPaise += l.utgstPaise; s.igstPaise += l.igstPaise;
    const ship = l.shipmentId ?? l.awb ?? (service === "shipping" ? l.ref : null);
    if (ship) s.awbSet.add(ship);
  }
  const order: Service[] = ["shipping", "same_day", "notifications", "store", "subscription", "early_cod", "other"];
  return [...out.values()].sort((a, b) => order.indexOf(a.service) - order.indexOf(b.service) || a.rate - b.rate)
    .map(({ awbSet, ...s }) => ({ ...s, awbs: awbSet.size }));
}
