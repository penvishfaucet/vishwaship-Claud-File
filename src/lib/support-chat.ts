import type { TicketState } from "@/lib/support";
/** Support Chat (WhatsApp-style, owner 2026-12-06): quick replies and the bot's answers, shared by client and server. */

export const CHAT_CATEGORY = "chat";
export const CHAT_BOT_USER = "system:chat-bot";

export const CHAT_TOPICS = [
  { key: "delay", label: "Delay / not delivered", reply: "Parcel late hai? Kitne din se same status dikh raha hai, bas itna bata dijiye. Tracking hum check kar lete hain." },
  { key: "weight", label: "Wrong weight charge", reply: "Weight zyada laga hai? Aapka actual weight aur box size (L×B×H cm) bata dijiye. Packed box ki photo ho to wo bhi bhej dijiye." },
  { key: "ndr", label: "NDR / reattempt", reply: "Delivery nahi ho payi? Kab dobara bhejna hai bata dijiye, aur address ya phone number badalna ho to wo bhi likh dijiye." },
  { key: "cod", label: "COD", reply: "COD mein kya dikkat aa rahi hai, amount ya date? Waise courier se payment aane ke baad COD Wednesday aur Saturday ko bheja jata hai." },
  { key: "pickup", label: "Pickup not done", reply: "Pickup nahi hua? Parcel ready hai na, aur pickup address sahi hai? Bata dijiye, hum courier se follow-up karte hain." },
  { key: "rto", label: "RTO / return", reply: "RTO mein kya dikkat hai? Parcel wapas mangwana hai, ya wapas aana tha aur abhi tak nahi aaya? Bata dijiye." },
  { key: "wrong_transit", label: "Delivered, but shows In Transit", reply: "Parcel receiver ko mil gaya hai par yahan status update nahi hua? Kis din mila tha, bas itna bata dijiye." },
  { key: "not_received", label: "Shows Delivered, not received", reply: "Status Delivered dikh raha hai par parcel mila nahi? Receiver se ek baar confirm karke bata dijiye ki ghar ya guard ke paas to nahi hai." },
  { key: "account", label: "Account / KYC / recharge", reply: "Account mein kya dikkat hai: login, KYC, recharge ya kuch aur? Likh dijiye, screenshot ho to wo bhi bhej dijiye." },
  { key: "other", label: "Other / talk to a person", reply: "Haan ji, bataiye kya help chahiye? Yahin likh dijiye." },
] as const;
export type ChatTopic = (typeof CHAT_TOPICS)[number]["key"];
export const isChatTopic = (v: unknown): v is ChatTopic => typeof v === "string" && CHAT_TOPICS.some((t) => t.key === v);
export const chatTopic = (k: string | null | undefined) => CHAT_TOPICS.find((t) => t.key === k) ?? null;

export const CHAT_GREETING = "Namaste 👋 Bataiye, kya help chahiye? Neeche se chun lijiye ya seedha likh dijiye.";
export const CHAT_GREETING_AWB = (awb: string) => `Namaste 👋 AWB ${awb} mein kya dikkat aa rahi hai? Neeche se chun lijiye ya seedha likh dijiye.`;

export const CHAT_MAX = 2000;

/**
 * Our reply as chat bubbles (owner 2026-12-18): thoughts separated by an empty line show as 2 or 3 short messages. It stays
 * one saved message (one email, one unread). Longer texts and letters with a signature stay in one bubble.
 */
export function chatBubbles(body: string): string[] {
  const parts = body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return parts.length < 2 || parts.length > 3 || /regards|सादर|Support Team/i.test(parts.at(-1)!) ? [body] : parts;
}
/** How long "typing…" shows before the next bubble of a reply that has just come in. */
export const bubbleDelay = (text: string) => Math.min(2400, 700 + text.length * 18);

/** One chat message as both sides see it. */
export type ChatMessage = {
  id: string;
  from: "customer" | "support" | "bot";
  body: string;
  at: string;
  /** Support's own messages: the name of the staff member (Admin only). */
  by?: string | null;
  /** Customer's messages (portal) / our messages (admin): read by the other side → blue ✓✓. */
  read: boolean;
  attachments: Array<{ name: string; kind: string; mime?: string }>;
};

export type ChatSummary = {
  id: string;
  number: string;
  shipmentId: string | null;
  status: "open" | "resolved" | "closed";
  /** Pending / In progress / With courier … shown on the chat. */
  state: TicketState;
  awb: string | null;
  orderNumber: string | null;
  topic: string | null;
  /** Support box (lib/support-boxes.ts). */
  box: string;
  last: { body: string; from: ChatMessage["from"]; at: string } | null;
  unread: number;
};
