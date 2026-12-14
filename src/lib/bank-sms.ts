/**
 * Reads an Indian bank "money received" SMS (UPI / IMPS credit alert) and pulls out the amount and the UTR / UPI
 * reference. Pure (no server code) so it can be unit-tested and used by the Admin "paste SMS" box.
 *
 * Examples it understands:
 *   HDFC  "Money Received - INR 995.00 in your A/c XX1234 on 14-12-26 from VPA abc@okaxis (UPI 434512345678)"
 *   SBI   "Dear UPI user A/C X1234 credited by Rs995.00 on 14Dec26 trf from ASHA Refno 434512345678 -SBI"
 *   ICICI "ICICI Bank Account XX123 credited:Rs. 995.00 on 14-Dec-26. Info UPI-434512345678-ASHA. Available Balance is Rs. 12,000.00"
 *   Axis  "INR 995.00 credited to A/c no. XX1234 on 14-12-26 at 10:20:11 IST. Info- UPI/P2A/434512345678/ASHA"
 *   Kotak "Received Rs.995.00 in your Kotak Bank a/c X1234 from abc@ybl on 14-12-26.UPI Ref:434512345678."
 */

export type BankSmsResult =
  | { ok: true; amountPaise: number; utr: string }
  | { ok: false; reason: string };

const CREDIT = /\b(credited|received|deposited|credit(?:ed)?\s+(?:to|in)|cr\b)/i;
const DEBIT = /\b(debited|withdrawn|spent|sent|paid\s+to|debit(?:ed)?\s+(?:from|to)|transferred\s+to)\b/i;
const NOT_A_PAYMENT = /\b(request(?:ed|s)?\s+(?:money|rs|inr|₹)|collect\s+request|otp|one\s+time\s+password|will\s+be\s+(?:credited|debited)|failed|reversed|declined)\b/i;
const AMOUNT = /(?:rs\.?|inr|₹)\s*:?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;

/** A sender that is a plain phone number cannot be a bank (banks send from IDs like "AD-HDFCBK"). */
export function looksLikeBankSender(sender: string) {
  const s = sender.trim();
  if (!s) return true; // unknown sender: the secret key already proves it came from the owner's phone
  return /[A-Za-z]/.test(s) && !/^\+?\d[\d\s-]*$/.test(s);
}

export function parseBankSms(text: string): BankSmsResult {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length < 20) return { ok: false, reason: "Too short to be a bank SMS" };
  if (NOT_A_PAYMENT.test(t)) return { ok: false, reason: "Not a completed credit (request / OTP / failed / reversed)" };
  const c = t.search(CREDIT);
  if (c < 0) return { ok: false, reason: "No 'credited / received' in the message" };
  const d = t.search(DEBIT);
  if (d >= 0 && d < c) return { ok: false, reason: "This is a debit message" };

  // First amount that is not a balance ("Avl Bal Rs 12,000").
  let amountPaise = 0;
  for (const m of t.matchAll(AMOUNT)) {
    const before = t.slice(Math.max(0, m.index - 24), m.index).toLowerCase();
    if (/(bal(ance)?|limit)[\s.:-]*(is|of)?[\s.:-]*$/.test(before)) continue;
    const n = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) { amountPaise = Math.round(n * 100); break; }
  }
  if (!amountPaise) return { ok: false, reason: "No amount found" };

  // UTR: a 12-digit UPI / IMPS reference, preferably right after UPI / Ref / RRN / UTR.
  const near = t.match(/(?:upi|ref(?:erence)?|rrn|utr|txn|transaction)[^0-9]{0,20}(\d{12})(?!\d)/i);
  const any = near ?? t.match(/(?<![\dA-Za-z])(\d{12})(?!\d)/);
  let utr = any?.[1] ?? "";
  if (!utr) {
    const alnum = t.match(/\b(?:utr|ref(?:erence)?\s*no)[\s.:#-]*([A-Z0-9]{10,22})\b/i);
    utr = alnum?.[1] ?? "";
  }
  if (!utr) return { ok: false, reason: "No UTR / UPI reference number found" };
  return { ok: true, amountPaise, utr: utr.toUpperCase() };
}
