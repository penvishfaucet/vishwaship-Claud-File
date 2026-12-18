/**
 * Simple CRM (owner 2026-12-18): every lead sits in exactly one box, so the owner sees the whole business at a glance.
 *
 * Boxes with a customer account are facts read from the portal (KYC, verified recharge, booked shipment) and can never
 * be set by hand. The other boxes follow the lead's Sales360 step and owner:
 *   no salesman → Ready to Assign · salesman, step New → First call pending · Follow-up → Need another call ·
 *   Potential / Interested → Potential · Closed → Not interested or Junk.
 * No database here (unit-tested directly).
 */
export const BOXES = [
  { key: "ready", label: "Ready to Assign", hint: "Contacted us, no salesman yet", tone: "blue", manual: true, account: false },
  { key: "first_call", label: "First call pending", hint: "Salesman given, first WhatsApp / call not done", tone: "indigo", manual: false, account: false },
  { key: "need_call", label: "Need another call", hint: "Spoke once, call again", tone: "orange", manual: true, account: false },
  { key: "potential", label: "Potential", hint: "Interested, may open an account", tone: "green", manual: true, account: false },
  { key: "not_interested", label: "Not interested", hint: "Said no", tone: "grey", manual: true, account: false },
  { key: "junk", label: "Junk lead", hint: "Wrong number, duplicate, not a business", tone: "grey", manual: true, account: false },
  { key: "kyc_pending", label: "Account made – KYC pending", hint: "Signed up, KYC not complete", tone: "orange", manual: false, account: true },
  { key: "kyc_done", label: "KYC done – recharge / booking pending", hint: "KYC approved, not booking yet", tone: "indigo", manual: false, account: true },
  { key: "converted", label: "Converted", hint: "Account + KYC + recharge + booking started", tone: "green", manual: false, account: true },
] as const;
export type BoxKey = (typeof BOXES)[number]["key"];
export const isBox = (k: unknown): k is BoxKey => BOXES.some((b) => b.key === k);
export const boxLabel = (k: string | null | undefined) => BOXES.find((b) => b.key === k)?.label ?? "";
/** Boxes a person can move a lead into (Ready to Assign: owner / manager only). */
export const MANUAL_BOXES = BOXES.filter((b) => b.manual).map((b) => b.key) as BoxKey[];
/** What a salesman picks after the first WhatsApp / call. */
export const AFTER_CALL: BoxKey[] = ["need_call", "potential", "not_interested", "junk"];
/** Box label (as typed in the Excel file, any case / spacing) → key. */
export function boxFromText(t: unknown): BoxKey | null {
  const s = String(t ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return null;
  return BOXES.find((b) => b.label.toLowerCase().replace(/[^a-z]/g, "") === s || b.key.replace(/_/g, "") === s)?.key ?? null;
}

export type BoxFacts = {
  stage: string; assigned: boolean; lostReason: string | null;
  /** null = no customer account linked */
  account: null | { kycApproved: boolean; recharged: boolean; booked: boolean };
};
/** The one box a lead is in. Same rules as the SQL in server/sales360/simple.ts (tested against each other). */
export function boxOf(f: BoxFacts): BoxKey | null {
  const a = f.account;
  if (a) {
    if (a.kycApproved && a.recharged && a.booked) return "converted";
    return a.kycApproved ? "kyc_done" : "kyc_pending";
  }
  if (f.stage === "closed") return f.lostReason === "not_interested" ? "not_interested" : "junk";
  if (!["new", "potential", "follow_up", "interested", "recharge_pending", "converted"].includes(f.stage)) return null;
  if (!f.assigned) return "ready";
  if (f.stage === "new") return "first_call";
  if (f.stage === "follow_up") return "need_call";
  return "potential";
}
