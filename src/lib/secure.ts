/**
 * Vishwaship Secure — carrier's-risk cover for B2B (heavy) shipments only (owner 2026-12-14).
 *
 * Owner's Risk (default): the courier's own FOV is charged at cost; on loss the courier pays only its small liability or a
 * Certificate of Facts. Vishwaship Secure (Carrier's Risk): the courier is booked at carrier's risk (its FOV passes through
 * at cost as before) and Vishwaship adds its own Secure fee — 2% of the invoice value, minimum ₹300, + GST — and settles a
 * valid claim to the wallet. Terms follow the market (Shiprocket Secure, Safexpress, Gati, Shipmozo B2B), see
 * memory b2b-insurance-plan. Shared by the order form (shown before booking) and the server (charged and enforced).
 * All money in paise.
 */

export const SECURE = {
  rateBps: 200, // 2% of the invoice value (owner 2026-12-14; was 1%)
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
export const SECURE_ADAPTERS = ["shipmozo", "shipmozo_plus", "delhivery_b2b", "demo"] as const;
export const secureAdapter = (adapter: string) => (SECURE_ADAPTERS as readonly string[]).includes(adapter);

export type RovType = "owner" | "carrier";

/** Secure fee before GST: 2% of the invoice value, minimum ₹300 (rounded up to the rupee). */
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
  `₹${(secureFeePaise(invoicePaise) / 100).toLocaleString("en-IN")} + GST (${SECURE.rateBps / 100}% of invoice value, minimum ₹300)`;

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

/**
 * Terms & conditions the customer accepts in the pop-up before a Secure booking (owner 2026-12-14). Change the version
 * whenever the text changes: an order accepted under an older version must accept again before it can be booked.
 */
export const SECURE_TERMS_VERSION = "2026-12-14";

/** The customer accepted the current terms on this order (orders.meta.secureTerms, saved by setOrderRefs). */
export const secureTermsAccepted = (meta: unknown) =>
  ((meta as { secureTerms?: { version?: string } } | null)?.secureTerms?.version ?? "") === SECURE_TERMS_VERSION;

const rs = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;

/** Full terms: the pop-up and the PDF (/api/public/secure-terms) are made from this one list. */
export const SECURE_TERMS_DOC: Array<{ h: string; items: string[] }> = [
  { h: "1. What Vishwaship Secure is", items: [
    `Vishwaship Secure (Carrier's Risk) is optional transit protection for B2B shipments booked on Vishwaship. It is a protection service of Vishwaship, not an insurance policy.`,
    `It can be chosen only at booking. It cannot be added after the shipment is booked or picked up.`,
    `Owner's Risk is the default. With Owner's Risk only the courier's own limited liability applies (usually up to ${rs(5_000_00)} per docket, or a Certificate of Facts for your own insurer).`,
  ] },
  { h: "2. Charge", items: [
    `${SECURE.rateBps / 100}% of the invoice value declared on the order, minimum ${rs(SECURE.minFeePaise)}, plus 18% GST. It is shown separately from the shipping charge and deducted from your wallet with the booking.`,
    `Invoice value up to ${rs(SECURE.maxInvoicePaise)} per docket. Higher values cannot be booked with Secure.`,
    `The charge is refunded only if the booking is cancelled before pickup. It is not refunded once the shipment is picked up.`,
  ] },
  { h: "3. What is covered", items: [
    "Loss of the complete shipment or of complete boxes in transit, and physical damage in transit, from pickup by the courier until delivery to the receiver.",
    "On RTO, until the shipment is delivered back to your pickup address.",
  ] },
  { h: "4. What is not covered", items: [
    "Poor, unsuitable or second-hand packing; goods not packed to the courier's packing guidelines.",
    "Glass, ceramic, marble, granite, tiles, sanitary ware, idols and other fragile goods, unless packed in a wooden crate.",
    "Liquids, oils, paints, chemicals, food and perishables, plants, live animals.",
    "Jewellery, gold, silver, precious stones, cash, cheques, documents, gift cards, mobile phones and laptops above the invoice value.",
    "Used, refurbished or second-hand goods; goods without a valid GST invoice.",
    "Hazardous, restricted or banned goods, and goods not declared correctly.",
    "Shortage from a box delivered with its seal and tape intact; internal or mechanical defects; scratches, dents or leakage that do not stop use.",
    "Delay, loss of market, loss of profit, or any indirect loss.",
    "Delivery at another address or to another person at your or the receiver's request; delivery accepted without remarks on the POD.",
    "Shipments held, seized or destroyed by government or tax authorities (including for a missing or wrong E-Way Bill).",
  ] },
  { h: "5. How a claim is made", items: [
    "Damage or shortage: the receiver must write a clear remark (for example \"box damaged\", \"2 of 5 boxes short\") on the courier's POD / delivery copy before signing, and take photos at the time of delivery.",
    `Raise the claim on the Vishwaship portal: Support → Raise a ticket → "Vishwaship Secure claim (B2B)", with the order number or AWB.`,
    `Damage or shortage: within ${SECURE.damageReportHours} hours of delivery. Lost: within ${SECURE.lostReportDays} days of the courier marking the shipment lost. No claim is accepted after ${SECURE.claimWindowDays} days from pickup.`,
    "Upload all documents listed in section 6 within 7 days of raising the claim. A claim with missing documents stays on hold and is closed after 30 days.",
    "Vishwaship takes up the claim with the courier and may ask for a survey, more photos, or the damaged goods to be inspected.",
  ] },
  { h: "6. Documents and proof required", items: [
    "Copy of the GST tax invoice of the goods (the invoice number and value must match the order).",
    "E-Way Bill for invoices of ₹50,000 and above.",
    "Photos or video of the goods and the packing before dispatch (at the time of packing).",
    "Photos of the outer box / packing as received, and of the damaged goods (damage claims).",
    "POD / delivery copy with the receiver's remark (damage and shortage claims).",
    "Receiver's written statement / letter on letterhead describing the loss or damage.",
    "Receiver's GSTIN and, where the receiver is not registered, a copy of their ID.",
    "Claim letter on your letterhead with the claimed amount and your bank or wallet details; a debit note or credit note if issued.",
    "Repair estimate or bill where the goods can be repaired; the damaged goods and packing must be kept until the claim is closed.",
    "For lost shipments: the courier's non-delivery / lost confirmation (Vishwaship obtains this from the courier).",
  ] },
  { h: "7. How much is paid", items: [
    "The value of the lost or damaged goods as shown on the invoice (without GST, freight or discount), never more than the invoice value declared at booking.",
    `Invoice value up to ${rs(SECURE.fullCoverUptoPaise)}: 100% of the assessed loss. Above ${rs(SECURE.fullCoverUptoPaise)}: ${SECURE.aboveShareBps / 100}% of the assessed loss.`,
    "Partial damage: the repair cost or the reduced value, whichever is lower. Salvage of damaged goods may be retained by Vishwaship or the courier.",
    `Settled within ${SECURE.settleDays} days of complete documents, as a credit to your Vishwaship wallet.`,
  ] },
  { h: "8. General", items: [
    "A wrong, higher or fake invoice value, false documents or a fraudulent claim voids the cover, and Vishwaship may recover any amount paid and suspend the account.",
    "Vishwaship's decision on a claim, made on the documents and the courier's findings, is final. One claim per docket.",
    "These terms apply together with Vishwaship's general terms of service. Disputes are subject to the courts of Haridwar, Uttarakhand.",
  ] },
];
