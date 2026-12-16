import type { TicketState } from "@/lib/support";
/** Support Chat (WhatsApp-style, owner 2026-12-06): quick replies and the bot's answers, shared by client and server. */

export const CHAT_CATEGORY = "chat";
export const CHAT_BOT_USER = "system:chat-bot";

export const CHAT_TOPICS = [
  { key: "delay", label: "Delay / not delivered", reply: "Samajh gaye 🙏 Aapka parcel late hai ya deliver nahi hua. Please batayein kya problem hai (jaise: kitne din se same status hai). Hamari team AWB check karke yahin reply karegi." },
  { key: "weight", label: "Wrong weight charge", reply: "Weight charge galat laga hai? Please batayein aapka actual weight aur box size (L×B×H cm). Packed parcel ki photo ho to Weight Discrepancy page par dispute bhi kar sakte hain." },
  { key: "ndr", label: "NDR / reattempt", reply: "Delivery attempt fail hua hai? Batayein kab deliver karwana hai, aur address / phone number sahi hai ya badalna hai. Hum courier se reattempt karwayenge." },
  { key: "cod", label: "COD", reply: "COD ke baare mein sawal hai? Batayein kya problem hai — COD amount, remittance date ya payment nahi mila. COD Wednesday / Saturday ko bheja jata hai, jab courier humein pay kar de." },
  { key: "pickup", label: "Pickup not done", reply: "Pickup nahi hua? Please batayein pickup address aur parcel ready hai ya nahi. Hum courier ko follow-up karke yahin update denge." },
  { key: "other", label: "Other / talk to a person", reply: "Bilkul! Apni problem yahan type karein — hamari support team ka ek member jaldi reply karega." },
] as const;
export type ChatTopic = (typeof CHAT_TOPICS)[number]["key"];
export const isChatTopic = (v: unknown): v is ChatTopic => typeof v === "string" && CHAT_TOPICS.some((t) => t.key === v);
export const chatTopic = (k: string | null | undefined) => CHAT_TOPICS.find((t) => t.key === k) ?? null;

export const CHAT_GREETING = "Namaste 👋 Vishwaship Support mein aapka swagat hai. Aapko kis cheez mein help chahiye? Neeche se ek option chunein.";
export const CHAT_GREETING_AWB = (awb: string) => `Namaste 👋 Vishwaship Support mein aapka swagat hai. AWB ${awb} ke baare mein kya problem hai? Neeche se ek option chunein.`;

export const CHAT_MAX = 2000;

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
  last: { body: string; from: ChatMessage["from"]; at: string } | null;
  unread: number;
};
