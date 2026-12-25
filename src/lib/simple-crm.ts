/**
 * Simple CRM (owner 2026-12-18): every lead sits in exactly one box, so the owner sees the whole business at a glance.
 *
 * Boxes with a customer account are facts read from the portal (KYC, verified recharge, booked shipment) and can never
 * be set by hand. The other boxes follow the lead's Sales360 step and owner:
 *   no salesman → Ready to Assign · salesman, step New → First call pending · Follow-up → Need another call, or
 *   Called – not connected when the last call was not picked up, busy or switched off (owner 2026-12-26) ·
 *   Potential / Interested → Potential · Closed → Not interested / Junk (one box since 2026-12-26).
 * Need another call and Called – not connected open into four boxes by the number of calls made (SUB_BOXES).
 * No database here (unit-tested directly).
 */
import { UNANSWERED } from "./sales360-calls";

export const BOXES = [
  { key: "ready", label: "Ready to Assign", hint: "Contacted us, no salesman yet", tone: "blue", manual: true, account: false },
  { key: "first_call", label: "First call pending", hint: "Salesman given, no call saved yet", tone: "indigo", manual: true, account: false },
  { key: "need_call", label: "Need another call", hint: "Talked, asked to call again", tone: "orange", manual: true, account: false },
  { key: "not_connected", label: "Called – not connected", hint: "Not picked up, busy or switched off: try again", tone: "indigo", manual: true, account: false },
  { key: "potential", label: "Potential", hint: "Interested, may open an account", tone: "green", manual: true, account: false },
  { key: "junk", label: "Not interested / Junk", hint: "Said no, wrong number, duplicate", tone: "grey", manual: true, account: false },
  { key: "kyc_pending", label: "Account made – KYC pending", hint: "Signed up, KYC not complete", tone: "orange", manual: false, account: true },
  { key: "kyc_done", label: "KYC done – recharge / booking pending", hint: "KYC approved, not booking yet", tone: "indigo", manual: false, account: true },
  { key: "converted", label: "Converted", hint: "Account + KYC + recharge + booking started", tone: "green", manual: false, account: true },
] as const;
export type BoxKey = (typeof BOXES)[number]["key"];
export const isBox = (k: unknown): k is BoxKey => BOXES.some((b) => b.key === k);
export const boxLabel = (k: string | null | undefined) => BOXES.find((b) => b.key === k)?.label ?? "";
/** Boxes a person can move a lead into (Ready to Assign and First call pending: owner / manager only). */
export const MANUAL_BOXES = BOXES.filter((b) => b.manual).map((b) => b.key) as BoxKey[];
/** What a salesman picks after the first WhatsApp / call. */
export const AFTER_CALL: BoxKey[] = ["need_call", "not_connected", "potential", "junk"];
const RANK: Partial<Record<BoxKey, number>> = { ready: 0, first_call: 0, need_call: 1, not_connected: 1, potential: 2, junk: 3 };
/** Only the owner / a manager moves a lead back by hand (owner 2026-12-26); a salesman moves it forward or sideways. */
export const canMoveTo = (from: BoxKey | null, to: BoxKey, manager: boolean) =>
  manager || (to !== "ready" && to !== "first_call" && (RANK[to] ?? 9) >= (from ? RANK[from] ?? 9 : 0));
/** The four boxes inside a call box: step 1-4 = calls made so far (1 or none, 2, 3, 4 or more). */
export const SUB_BOXES: Partial<Record<BoxKey, string[]>> = {
  need_call: ["2nd call pending", "3rd call pending", "4th call pending", "5th call or more pending"],
  not_connected: ["1st call not connected", "2nd call not connected", "3rd call not connected", "4th call or more not connected"],
};
/**
 * What happened on a call (owner 2026-12-25): one tap saves the call, counts it and puts the lead in the right box.
 * talk = we spoke, so what was discussed must be written (owner 2026-12-26).
 * account = may be picked for a customer who has an account (their box follows KYC, recharge and booking).
 */
export const CALL_RESULTS = [
  { key: "no_answer", label: "📵 Not picked up / busy / off", outcome: "no_answer", box: "not_connected", account: true, time: true, talk: false },
  { key: "call_again", label: "📞 Talked, call again", outcome: "callback", box: "need_call", account: true, time: true, talk: true },
  { key: "potential", label: "⭐ Interested", outcome: "info_sent", box: "potential", account: false, time: true, talk: true },
  { key: "talked", label: "✅ Talked", outcome: "info_sent", box: null, account: true, time: true, talk: true },
  { key: "not_interested", label: "👎 Not interested / Junk", outcome: "info_sent", box: "junk", account: false, time: false, talk: true },
  { key: "wrong_number", label: "🚫 Wrong number", outcome: "wrong_number", box: "junk", account: false, time: false, talk: false },
] as const;
export type CallResult = (typeof CALL_RESULTS)[number]["key"];
/** "talked" is only for customers with an account; the others choose a box. */
export const callResultsFor = (account: boolean) => CALL_RESULTS.filter((r) => (account ? r.account : r.key !== "talked"));
export const nth = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** Box label (as typed in the Excel file, any case / spacing) → key. */
export function boxFromText(t: unknown): BoxKey | null {
  const s = String(t ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return null;
  if (s === "notinterested" || s === "junklead") return "junk"; // the two old boxes, in files downloaded before
  return BOXES.find((b) => b.label.toLowerCase().replace(/[^a-z]/g, "") === s || b.key.replace(/_/g, "") === s)?.key ?? null;
}

export type BoxFacts = {
  stage: string; assigned: boolean; lostReason: string | null;
  /** Result of the last call (crm_leads.last_call_outcome). */ lastCall?: string | null;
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
  if (f.stage === "closed") return "junk";
  if (!["new", "potential", "follow_up", "interested", "recharge_pending", "converted"].includes(f.stage)) return null;
  if (!f.assigned) return "ready";
  if (f.stage === "new") return "first_call";
  if (f.stage === "follow_up") return UNANSWERED.includes(f.lastCall ?? "") ? "not_connected" : "need_call";
  return "potential";
}
