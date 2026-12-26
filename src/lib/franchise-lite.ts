import { z } from "zod";
import { fromInclusive, gstinProblem, gstinState, placeOfSupply, splitGst, stateCodeOf } from "@/lib/gst";

/**
 * Franchise Lite (owner 2026-12-26): an account adds its own margin to our rates and bills its own customers.
 * Our price (what the wallet pays) never changes; the margin only changes what is shown and what the receipt says.
 */
export type LiteMargin = { bps: number; flatPaise: number };
export const NO_MARGIN: LiteMargin = { bps: 0, flatPaise: 0 };

/** The account's margin on one of our prices, GST included. Nothing on a free booking. */
export const marginOn = (paise: number, m: LiteMargin) => (paise > 0 ? Math.round((paise * m.bps) / 10_000) + m.flatPaise : 0);

export const LiteMarginInput = z.object({
  percent: z.coerce.number().min(0, "Margin cannot be below 0").max(300, "Margin can be up to 300%"),
  rupees: z.coerce.number().min(0, "Margin cannot be below 0").max(100_000, "Margin can be up to ₹1,00,000"),
});
export const toMargin = (v: z.output<typeof LiteMarginInput>): LiteMargin => ({ bps: Math.round(v.percent * 100), flatPaise: Math.round(v.rupees * 100) });

/** The bill's font has English letters only: other scripts would silently disappear from the PDF, so they are refused. */
export const printText = (s: string) => s.replace(/₹/g, "Rs. ").replace(/[—–]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\r/g, "").replace(/[\u200b-\u200f\ufeff]/g, "").replace(/\t/g, " ");
const line = (max: number) => z.string().trim().max(max, `Keep it within ${max} characters`).transform(printText).pipe(z.string().regex(/^[\n\x20-\x7E\xA0-\xFF]*$/, "Write in English letters: the bill cannot print other scripts"));
const gstin = z.string().trim().toUpperCase().superRefine((v, ctx) => { const p = gstinProblem(v); if (p) ctx.addIssue({ code: "custom", message: p }); });

export const LiteSellerInput = z.object({
  name: line(120).refine((v) => v.length > 1, "Enter your business name"), gstin, address: line(300), state: line(60), phone: line(20), email: line(120),
  /** Receipt numbers look like FL/26-27/0001; GST allows 16 characters in all. */
  prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,5}$/, "Receipt prefix: 1 to 5 letters or numbers"),
  terms: line(600),
}).superRefine((v, ctx) => {
  if (v.gstin && v.address.length < 5) ctx.addIssue({ code: "custom", path: ["address"], message: "Enter your business address: a GST bill must show it" });
});
export type LiteSeller = z.output<typeof LiteSellerInput>;

export const LiteReceiptInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the bill date").refine((d) => !Number.isNaN(Date.parse(d)), "Enter a valid bill date"),
  name: line(120).refine((v) => v.length > 1, "Enter the customer's name"), gstin, address: line(300), state: line(60), phone: line(20),
  description: line(200).refine((v) => v.length > 1, "Enter what the bill is for"), sac: line(8),
  /** What the customer pays, GST included. */
  amountRupees: z.coerce.number().min(1, "Enter the bill amount").max(10_000_000, "The amount is too high"),
  gstPercent: z.coerce.number().min(0).max(28, "GST can be up to 28%"),
  payment: z.enum(["Paid - Cash", "Paid - UPI", "Paid - Bank transfer", "Not paid yet"]),
  note: line(300),
});
export type LiteReceiptData = z.output<typeof LiteReceiptInput>;
export const PAYMENTS = LiteReceiptInput.shape.payment.options;

/** GST is shown only by a seller with a GSTIN: an unregistered seller may not charge it, its bill carries the total alone. */
export function receiptTax(d: Pick<LiteReceiptData, "amountRupees" | "gstPercent" | "gstin" | "state">, seller: Pick<LiteSeller, "gstin" | "state">) {
  const totalPaise = Math.round(d.amountRupees * 100);
  if (!seller.gstin) return { registered: false as const, totalPaise };
  const rateBps = Math.round(d.gstPercent * 100);
  const { taxablePaise, gstPaise } = fromInclusive(totalPaise, rateBps);
  const from = gstinState(seller.gstin) ?? stateCodeOf(seller.state);
  const pos = placeOfSupply({ recipientGstin: d.gstin, recipientState: d.state, supplierState: from });
  return { registered: true as const, totalPaise, taxablePaise, gstPaise, rateBps, pos, ...splitGst(gstPaise, from, pos) };
}

/** "26-27" for a bill date (financial year April to March). */
export function fyOf(date: string) {
  const [y, m] = date.split("-").map(Number);
  const a = m >= 4 ? y : y - 1;
  return `${String(a % 100).padStart(2, "0")}-${String((a + 1) % 100).padStart(2, "0")}`;
}
export const receiptNumber = (prefix: string, fy: string, seq: number) => `${prefix}/${fy}/${String(seq).padStart(4, "0")}`;
