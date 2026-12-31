import type { IssueType } from "./support-agent";
/**
 * Support boxes (owner 2026-12-31): every ticket sits in exactly one box, like the Simple CRM, so our team and the customer
 * see at once what kind of problem it is. The AI that reads each message chooses the box; the word rules below work at once
 * and when the AI is off; a person can always move a ticket, and then nothing moves it back.
 * No database here (unit-tested directly). Server: server/support/boxes.ts.
 */
export const SUPPORT_BOXES = [
  { key: "pickup", label: "Pickup issues", hint: "Parcel not picked up yet", tone: "orange", customer: "Pickup", ai: "the courier has not picked the parcel up, or a pickup question" },
  { key: "delivery", label: "Delivery issues", hint: "Late, stuck, no movement", tone: "blue", customer: "Delivery", ai: "on the way but late, stuck, no movement, 'where is my parcel', proof of delivery asked" },
  { key: "ndr", label: "NDR issues", hint: "Delivery failed, send again", tone: "orange", customer: "NDR / Reattempt", ai: "a delivery attempt failed or was falsely reported, re-attempt, new address or phone for the delivery" },
  { key: "rto", label: "RTO issues", hint: "Return to seller", tone: "indigo", customer: "RTO / Return", ai: "return to the seller: asked for, not wanted, late, not received back, RTO charge" },
  { key: "wrong_transit", label: "Delivered, but shows In Transit", hint: "Our status is behind", tone: "green", customer: "Delivered, but shows In Transit", ai: "the parcel HAS reached the receiver, but Vishwaship still shows it as in transit or undelivered" },
  { key: "not_received", label: "Shows Delivered, not received", hint: "The receiver did not get it", tone: "red", customer: "Shows Delivered, not received", ai: "the status says delivered, but the receiver did NOT get the parcel" },
  { key: "cod", label: "COD remittance", hint: "COD money not received", tone: "green", customer: "COD remittance", ai: "COD money: payout date, amount, not received" },
  { key: "weight", label: "Weight / charges", hint: "Extra weight, wrong charge", tone: "indigo", customer: "Weight & charges", ai: "weight discrepancy, wrong or extra shipping charge, invoice, refund of a charge" },
  { key: "lost_damage", label: "Lost / damaged", hint: "Damage, short, wrong item, claim", tone: "red", customer: "Lost / Damaged", ai: "parcel lost, damaged, opened, item missing or exchanged, insurance claim" },
  { key: "account", label: "Account issues", hint: "Login, KYC, wallet, recharge, panel", tone: "blue", customer: "Account", ai: "login, KYC, wallet, recharge, bank details, panel or app problem, integration, order entry" },
  { key: "other", label: "Other", hint: "Fits no other box", tone: "grey", customer: "Other", ai: "only when none of the others fits" },
] as const;
/** Two more boxes on the first screen, across all kinds of problems (owner 2026-12-31). A ticket stays in its own box too. */
export const CALL_BOX = { key: "call", label: "Urgent call", hint: "Our team promised to talk to them", tone: "red" } as const;
export const SOLVED_BOX = { key: "solved", label: "Solved", hint: "Solved and closed tickets", tone: "green" } as const;
/** The agent's notes that a person was asked for (support-agent/agent.ts). */
export const WANTS_PERSON = "The customer asked to talk to a person", VOICE_ONLY = "The customer sent a voice message without text";
export const CALL_REASONS: string[] = [WANTS_PERSON, VOICE_ONLY];
export type TeamBox = SupportBox | "call";
export type SupportBox = (typeof SUPPORT_BOXES)[number]["key"];
export const SUPPORT_BOX_KEYS = SUPPORT_BOXES.map((b) => b.key) as [SupportBox, ...SupportBox[]];
export const isSupportBox = (v: unknown): v is SupportBox => typeof v === "string" && (SUPPORT_BOX_KEYS as string[]).includes(v);
export const supportBox = (k: string | null | undefined) => SUPPORT_BOXES.find((b) => b.key === k) ?? SUPPORT_BOXES.at(-1)!;

const FROM_ISSUE: Partial<Record<IssueType, SupportBox>> = {
  pickup_delayed: "pickup", in_transit_delayed: "delivery", delivery_delayed: "delivery", pod_request: "delivery", fake_attempt: "ndr", reattempt: "ndr",
  delivered_not_received: "not_received", rto_delayed: "rto", rto_request: "rto", damaged: "lost_damage", lost: "lost_damage", weight_dispute: "weight", cod_remittance: "cod",
};
export const boxOfIssue = (issue: string): SupportBox | null => FROM_ISSUE[issue as IssueType] ?? null;

/** What the customer picked (ticket form, chat quick reply), when it names one kind of problem. */
const FROM_TOPIC: Record<string, SupportBox> = { delay: "delivery", weight: "weight", ndr: "ndr", cod: "cod", pickup: "pickup", rto: "rto", wrong_transit: "wrong_transit", not_received: "not_received", account: "account" };
const FROM_CATEGORY: Record<string, SupportBox> = {
  pickup: "pickup", pickup_issue: "pickup", reattempt: "ndr", ndr_rto: "ndr", return: "rto", pod: "delivery", delivery_delay: "delivery", lost_damage: "lost_damage", damaged_lost: "lost_damage",
  secure_claim: "lost_damage", weight_dispute: "weight", cod_remittance: "cod", recharge: "account", wallet_recharge: "account", kyc: "account", account: "account", tech: "account", edit_order: "ndr",
};

/** Not received: "delivered dikha raha hai par customer ko mila nahi", "marked delivered but not received". */
const NO_PARCEL = /not\s+(yet\s+)?(received|recieved|got|delivered)|did\s?n[o']?t\s+(receive|get)|has\s?n[o']?t\s+(received|got)|(nahi|nahin|nhi|nai)\s+(mila|mili|pahuncha|pahucha|pohcha|aaya|receive)|(mila|mili|pahuncha|pahucha|receive\s+(hua|kiya))\s+(hi\s+)?(nahi|nahin|nhi|nai)|(नहीं|नही)\s*(मिला|मिली|पहुंचा|पहुँचा|आया)|(मिला|मिली|पहुंचा|पहुँचा)\s*(ही\s*)?(नहीं|नही)/i;
const SAYS_DELIVERED = /deliver(ed|y)?\s*(ho\s*(gaya|gya|chuka|chuki|gayi)|hua|dikha|show|bata|likha|mark)|(show|mark|status|dikha|bata)[^.!?\n]{0,30}delivered|delivered|डिलीवर|डिलिवर/i;
const IS_DELIVERED = /already\s+(been\s+)?(delivered|received)|(has|have|is|was|got)\s+(been\s+)?(delivered|received)|deliver(ed)?\s+(ho\s*(gaya|gya|chuka|chuki|gayi)|hua|kar\s*di)|(mil|pahunch|pahuch)\s+(gaya|gya|chuka|gayi)|(डिलीवर|डिलिवर)\s*(हो\s*(गया|चुका|गई)|हुआ)|(मिल|पहुंच|पहुँच)\s*(गया|चुका)/i;
const SHOWS_MOVING = /in[\s-]?transit|out\s+for\s+delivery|(status|tracking|panel|portal|app)[^.!?\n]{0,40}(update|change|same|wrong|galat|pending|nahi|nhi|not)|not\s+updated|update\s+(nahi|nhi|nahin)|ट्रांजिट|ट्रांज़िट|स्टेटस|अपडेट\s*(नहीं|नही)/i;

const WORDS: Array<[SupportBox, RegExp]> = [
  ["cod", /\bcod\b|remit|cash on delivery|सीओडी|रेमिट/i],
  ["weight", /weight|\bwajan\b|\bvajan\b|\bwazan\b|extra charge|zyada (charge|paise|kat)|overcharg|वजन|वज़न|वेट/i],
  ["rto", /\brto\b|return to (origin|seller)|\bwapas\b|\bvapas\b|\breturn\b|आरटीओ|वापस|रिटर्न/i],
  ["ndr", /\bndr\b|re-?\s?attempt|reattempt|fake (attempt|remark|delivery)|dobara (bhej|deliver)|(address|number|phone) (change|update|badal)|एनडीआर|दोबारा/i],
  ["pickup", /pick\s?-?up|\bpickup\b|पिकअप|पिक अप/i],
  ["lost_damage", /damage|broken|\btoot|tuta hua|\blost\b|missing|\bkho gaya|tampered|\bgum\b|टूट|डैमेज|खो गया/i],
  ["account", /\bkyc\b|log\s?in|password|\botp\b|recharge|wallet|bank (detail|account)|\baccount\b|\bpanel\b|integration|shopify|केवाईसी|रिचार्ज|वॉलेट|लॉगिन|अकाउंट/i],
  ["delivery", /deliver|delay|\blate\b|stuck|\bkab (tak|milega|aayega|pahuch)|kaha(n)? (hai|pahuch|hain)|where is|track|transit|movement|डिलीवर|डिलिवर|लेट|कब तक|कहां|कहाँ/i],
];
/** Money, weight or a return "not received" is not a parcel the receiver did not get. */
export const NOT_THE_PARCEL = /remit|\bpais[ae]\b|payment|amount|refund|weight|charge|wallet|\bpod\b|\brto\b|\b[wv]apas\b|\bcod\b(?![^.!?\n]*(parcel|order|customer|receiver))|पैस[ाे]|भुगतान|रेमिट|वजन|वज़न|आरटीओ|वापस/i;
const PRE_PICKUP = ["booked", "pickup_pending", "pickup_scheduled", "manifested"];

/** Box by rules alone: the two "status is wrong" boxes first, then what the customer picked, their words, the parcel's status. */
export function boxByRules(t: { category: string; topic?: string | null; text: string; status?: string | null }): SupportBox {
  const s = t.text.replace(/\s+/g, " ").slice(0, 4000), st = t.status ?? "";
  const fixed = FROM_CATEGORY[t.category];
  if (t.topic === "wrong_transit" || t.topic === "not_received") return t.topic;
  const parcel = !["cod", "account", "weight"].includes(fixed ?? "") && !NOT_THE_PARCEL.test(s);
  if (parcel && NO_PARCEL.test(s) && (st === "delivered" || (SAYS_DELIVERED.test(s) && !/not\s+(yet\s+)?delivered|deliver(ed|y)?\s+(nahi|nhi|nahin)|डिल[ीि]वर\s*(नहीं|नही)/i.test(s)))) return "not_received";
  if (parcel && st !== "delivered" && !NO_PARCEL.test(s) && IS_DELIVERED.test(s) && SHOWS_MOVING.test(s)) return "wrong_transit";
  const picked = FROM_TOPIC[t.topic ?? ""] ?? fixed;
  if (picked) return picked;
  const word = WORDS.find(([, re]) => re.test(s))?.[0];
  if (word) return word;
  if (t.category === "billing") return "cod";
  if (PRE_PICKUP.includes(st)) return "pickup";
  if (st === "ndr") return "ndr";
  if (st.startsWith("rto")) return "rto";
  return st || t.category === "shipment" ? "delivery" : "other";
}
/** Boxes somebody can be chosen for. */
export const TEAM_BOX_KEYS = [...SUPPORT_BOXES.map((b) => b.key), CALL_BOX.key] as [TeamBox, ...TeamBox[]];
export const isTeamBox = (v: unknown): v is TeamBox => typeof v === "string" && (TEAM_BOX_KEYS as string[]).includes(v);
