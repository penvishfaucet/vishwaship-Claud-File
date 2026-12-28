/**
 * Client CRM (owner 2026-12-29): the Simple CRM for a customer account's own leads. Same boxes, call results and move
 * rules as Admin's Simple CRM (lib/simple-crm.ts); the three Vishwaship account boxes (KYC, recharge, booking) become
 * one: Customers, for a lead that ordered. No database here.
 */
import { BOXES, type BoxKey, CALL_RESULTS, boxFromText } from "./simple-crm";

const WORDS: Partial<Record<BoxKey, { label?: string; hint: string }>> = {
  ready: { hint: "New lead, no salesman yet" },
  potential: { hint: "Interested, may order" },
  converted: { label: "Customer – order received", hint: "Moves here by itself when you book their order" },
};
export const CLIENT_BOXES = BOXES.filter((b) => b.key !== "kyc_pending" && b.key !== "kyc_done")
  .map((b) => ({ ...b, account: false, manual: true, label: WORDS[b.key]?.label ?? (b.label as string), hint: WORDS[b.key]?.hint ?? (b.hint as string) }));
export const isClientBox = (k: unknown): k is BoxKey => CLIENT_BOXES.some((b) => b.key === k);
export const clientBoxLabel = (k: string | null | undefined) => CLIENT_BOXES.find((b) => b.key === k)?.label ?? "";
export function clientBoxFromText(t: string): BoxKey | null {
  const s = t.toLowerCase().replace(/[^a-z]/g, "");
  const k = CLIENT_BOXES.find((b) => b.label.toLowerCase().replace(/[^a-z]/g, "") === s)?.key ?? boxFromText(t);
  return isClientBox(k) ? k : null;
}
/** What happened on a call: Admin's results, plus "ordered". */
export const CLIENT_CALL_RESULTS = [
  ...CALL_RESULTS.filter((r) => r.key !== "talked"),
  { key: "won", label: "🎉 Order received", outcome: "info_sent", box: "converted", account: false, time: false, talk: true },
] as const;
export const CLIENT_SOURCE: Record<string, string> = { meta_form: "Meta ad form", whatsapp: "WhatsApp", website: "Website", call: "Phone call", referral: "Referral", import: "Excel", manual: "Added by hand" };
export const CLIENT_STAGES = ["new", "follow_up", "potential", "won", "closed"] as const;
export const clientRef = (n: number) => `#L-${n}`;
export const DEFAULT_MESSAGES = [
  { key: "intro", label: "First message", text: "Hello {name} 👋\nThank you for contacting {business}!\n\nHow can we help you? Please share what you are looking for and we will send you the details 😊" },
  { key: "followup", label: "Follow-up", text: "Hello {name} 👋\nThis is a follow-up from {business} 🙏 Could we have a quick call today? Please tell us a time that suits you 📞" },
  { key: "price", label: "Price sent", text: "Hello {name} 👋\nHope you have seen the price we shared. Shall we go ahead with your order? 😊\n\n{business}" },
];
export type ClientMessage = { key: string; label: string; text: string };
export type CrmRole = "owner" | "manager" | "executive";
export const ROLE_NAME: Record<CrmRole, string> = { owner: "Owner", manager: "Sales manager", executive: "Salesman" };
