/**
 * Vishwaship Secure — carrier's-risk cover for B2B (heavy) shipments only (owner 2026-12-14).
 *
 * Owner's Risk (default): the courier's own FOV is charged at cost; on loss the courier pays only its small liability or a
 * Certificate of Facts. Vishwaship Secure (Carrier's Risk): the courier is booked at carrier's risk (its FOV passes through
 * at cost as before) and Vishwaship adds its own Secure fee — 1% of the invoice value, minimum ₹300, + GST — and settles a
 * valid claim to the wallet. Terms follow the market (Shiprocket Secure, Safexpress, Gati, Shipmozo B2B), see
 * memory b2b-insurance-plan. Shared by the order form (shown before booking) and the server (charged and enforced).
 * All money in paise.
 */

export const SECURE = {
  rateBps: 100, // 1% of the invoice value
  minFeePaise: 300_00, // ₹300
  maxInvoicePaise: 5_00_000_00, // ₹5,00,000 per docket
  fullCoverUptoPaise: 25_000_00, // 100% of the loss up to ₹25,000 …
  aboveShareBps: 8_000, // … 80% of the loss above that invoice value
  damageReportHours: 48, // damage / short: report within 48 hours of delivery
  lostReportDays: 7, // lost: report within 7 days of the courier marking it lost (or of the last update)
  claimWindowDays: 60, // no claim after 60 days from pickup
  settleDays: 30, // settled within 30 days of complete documents
} as const;

/** Couriers that book at carrier's risk through our integration (rov_type / rov_insurance). Others are not offered Secure. */
export const SECURE_ADAPTERS = ["shipmozo", "delhivery_b2b", "demo"] as const;
export const secureAdapter = (adapter: string) => (SECURE_ADAPTERS as readonly string[]).includes(adapter);

export type RovType = "owner" | "carrier";

/** Secure fee before GST: 1% of the invoice value, minimum ₹300 (rounded up to the rupee). */
export function secureFeePaise(invoicePaise: number): number {
  const pct = Math.ceil((Math.max(0, invoicePaise) * SECURE.rateBps) / 10_000 / 100) * 100;
  return Math.max(SECURE.minFeePaise, pct);
}

/** Invoice value Secure can cover (a docket above ₹5 lakh cannot be booked with Secure). */
export const secureAllowed = (invoicePaise: number) => invoicePaise > 0 && invoicePaise <= SECURE.maxInvoicePaise;

/**
 * Most a claim can pay: the loss (product value, no GST / freight), never above the insured invoice value; 100% when the
 * invoice is up to ₹25,000, otherwise 80% of the loss.
 */
export function secureMaxPayoutPaise(lossPaise: number, invoicePaise: number): number {
  const loss = Math.max(0, Math.min(Math.round(lossPaise), invoicePaise, SECURE.maxInvoicePaise));
  return invoicePaise <= SECURE.fullCoverUptoPaise ? loss : Math.floor((loss * SECURE.aboveShareBps) / 10_000);
}

/** Stamped on a priced quote (quotes.priced.secure) and so on the booked shipment's quote. Pre-tax paise. */
export interface SecureStamp { feePrePaise: number; invoicePaise: number; rateBps: number }

export const SECURE_LABEL = "Vishwaship Secure (Carrier's Risk)";
export const OWNER_LABEL = "Owner's Risk";

/** Short line under the choice on the order form. */
export const secureFeeText = (invoicePaise: number) =>
  `₹${(secureFeePaise(invoicePaise) / 100).toLocaleString("en-IN")} + GST (1% of invoice value, minimum ₹300)`;

/** Claim terms, shown on the order form and on the claim ticket. */
export const SECURE_TERMS: string[] = [
  "Only for B2B (heavy) shipments booked with Vishwaship Secure, invoice value up to ₹5,00,000 per docket.",
  "Covers loss and transit damage from pickup until delivery (and until it returns to you on RTO).",
  "Payout: the product value on your invoice (no GST, freight or discount) — 100% for invoices up to ₹25,000, 80% above that.",
  "Damage or shortage: write the remark on the courier's POD at delivery and raise the claim within 48 hours of delivery.",
  "Lost: raise the claim within 7 days of the shipment being marked lost; no claim is taken after 60 days from pickup.",
  "Documents: GST invoice, E-Way Bill (₹50,000 and above), packing photos or video, photos of the damage, POD with remarks, and the receiver's GSTIN for B2B.",
  "Not covered: poor or unsuitable packing, fragile glass/ceramic, liquids, food/perishables, jewellery or precious metals, cash and documents, used or refurbished goods, hazardous or banned goods, wrong address or delivery at another place on request, delay, and shortage from an intact, sealed box.",
  "A wrong or higher invoice value, or a fraudulent claim, voids the cover. Keep the damaged goods and packing until the claim is closed.",
  "Settled within 30 days of complete documents, as a credit to your Vishwaship wallet. The Secure fee is not refunded once the shipment is picked up.",
  "Owner's Risk (default): only the courier's own liability applies (usually up to ₹5,000 per docket or a Certificate of Facts for your own insurer).",
];

type Priced = { lines: Array<{ code: string; label: string; costPreTax: number; sellPreTax: number; markupEligible: boolean }>; sellingSubtotal: number; gst: number; total: number; gstBps: number };

/**
 * Add the Secure fee as its own line (no cost to Vishwaship at booking: the courier's carrier-risk FOV is already in the
 * courier lines at cost), GST once on the new subtotal. Mirrors applyRtoCover.
 */
export function applySecure<T extends Priced>(p: T, invoicePaise: number): T & { secure: SecureStamp } {
  const fee = secureFeePaise(invoicePaise);
  const subtotal = p.sellingSubtotal + fee;
  const gst = Math.round((subtotal * p.gstBps) / 10_000);
  return {
    ...p,
    lines: [...p.lines, { code: "other", label: SECURE_LABEL, costPreTax: 0, sellPreTax: fee, markupEligible: false } as T["lines"][number]] as T["lines"],
    sellingSubtotal: subtotal, gst, total: subtotal + gst,
    secure: { feePrePaise: fee, invoicePaise, rateBps: SECURE.rateBps },
  };
}

/** The ROV the saved order asks for: "carrier" only for a B2B order whose form chose Vishwaship Secure. */
export function orderRov(o: { mode: string; meta?: unknown }): RovType | undefined {
  return o.mode === "B2B" && (o.meta as { rovType?: string } | null | undefined)?.rovType === "carrier" ? "carrier" : undefined;
}
