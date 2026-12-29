/** Support tickets: categories, customer-facing statuses and attachment rules (shared by client and server). */

export const TICKET_CATEGORIES = [
  { key: "shipment", label: "Shipment Related Issue", needsRef: true },
  { key: "pickup", label: "Pickup Related Issue", needsRef: true },
  { key: "tech", label: "Tech Related Issue", needsRef: false },
  { key: "billing", label: "Billing & Remittance", needsRef: false },
  { key: "reattempt", label: "Reattempt shipment", needsRef: true },
  { key: "return", label: "Return shipment", needsRef: true },
  { key: "edit_order", label: "Edit Order Information", needsRef: true },
  { key: "pod", label: "Proof of Delivery", needsRef: true },
  { key: "recharge", label: "Recharge issue", needsRef: false },
  { key: "lost_damage", label: "Lost/Damage/Wrong", needsRef: true },
  { key: "secure_claim", label: "Vishwaship Secure claim (B2B)", needsRef: true },
  { key: "account", label: "Panel/Account Related", needsRef: false },
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number]["key"];
export const CATEGORY_KEYS = TICKET_CATEGORIES.map((c) => c.key) as [TicketCategory, ...TicketCategory[]];

/** Older tickets used other category keys — show them readably. */
const LEGACY: Record<string, string> = {
  chat: "Support Chat", wallet_recharge: "Recharge issue", pickup_issue: "Pickup Related Issue", delivery_delay: "Shipment Related Issue",
  ndr_rto: "Reattempt shipment", weight_dispute: "Billing & Remittance", damaged_lost: "Lost/Damage/Wrong", cod_remittance: "Billing & Remittance",
  kyc: "Panel/Account Related", other: "Other",
};
export const categoryLabel = (k: string) => TICKET_CATEGORIES.find((c) => c.key === k)?.label ?? LEGACY[k] ?? k.replace(/_/g, " ");
export const categoryNeedsRef = (k: string) => TICKET_CATEGORIES.find((c) => c.key === k)?.needsRef ?? false;

/** Customer tabs. Any status that is not resolved / closed counts as Open. */
export const TICKET_TABS = ["open", "resolved", "closed", "all"] as const;
export type TicketTab = (typeof TICKET_TABS)[number];
export const isTicketTab = (v: unknown): v is TicketTab => typeof v === "string" && (TICKET_TABS as readonly string[]).includes(v);
export const customerStatus = (s: string): "open" | "resolved" | "closed" => (s === "resolved" ? "resolved" : s === "closed" ? "closed" : "open");
export const STATUS_LABEL = { open: "Open", resolved: "Solved", closed: "Closed" } as const;

/** Why an open ticket is not closed yet (tickets.care, written by support-agent/carry.ts). Internal: never shown to the customer. */
export type TicketCare = { at: string; on: "customer" | "courier" | "team"; why: string; next: string; nudges: number; ship?: string | null; esc?: string | null };
export const WAITS_FOR = { team: "Our team", courier: "Courier", customer: "Customer", auto: "Just answered" } as const;
export type WaitsFor = keyof typeof WAITS_FOR;
/** The saved reason while nothing happened since; after a newer message, what the status says. */
export function whyOpen(t: { care: unknown; updatedAt: Date }, state: TicketState): { on: WaitsFor; why: string; next: string } | null {
  if (state === "resolved" || state === "closed") return null;
  const c = t.care as TicketCare | null;
  if (c?.why && (state !== "pending" || c.on === "team") && t.updatedAt.getTime() <= Date.parse(c.at) + 10 * 60_000) return { on: c.on, why: c.why, next: c.next };
  if (state === "pending") return { on: "team", why: "The customer is waiting for our reply", next: "The AI answers by itself; reply here if it has not" };
  if (state === "with_courier") return { on: "courier", why: "Waiting for the courier partner's reply", next: "They are asked again as set in Support Agent → Settings → Mails to courier partners" };
  if (state === "courier_replied") return { on: "courier", why: "The courier partner has replied; not confirmed as solved yet", next: "Checked again by itself with the latest tracking" };
  return { on: "auto", why: "We have replied; not confirmed as solved yet", next: "Checked again by itself after a quiet day" };
}

/** The status shown on every ticket, to us and to the customer. "Open" is split by what is happening now (server: support/state.ts). */
export const TICKET_STATES = ["pending", "in_progress", "with_courier", "courier_replied", "resolved", "closed"] as const;
export type TicketState = (typeof TICKET_STATES)[number];
export const STATE_LABEL: Record<TicketState, string> = {
  pending: "Pending", in_progress: "In progress", with_courier: "With courier", courier_replied: "Courier replied", resolved: "Solved", closed: "Closed",
};
/** One line under the badge: what the status means, for the customer and for our team. */
export const STATE_HINT: Record<TicketState, { customer: string; staff: string }> = {
  pending: { customer: "We have received your message. Our team will reply here.", staff: "The customer is waiting for our reply." },
  in_progress: { customer: "Our team has replied and is working on this ticket. It is not marked solved yet.", staff: "We have replied. Not solved yet: set it to Solved when the issue is over." },
  with_courier: { customer: "We have raised this with the courier and are waiting for their reply.", staff: "Complaint sent to the courier partner, waiting for their reply." },
  courier_replied: { customer: "The courier has replied. Our team is following it up.", staff: "The courier partner has replied. Check whether the issue is solved." },
  resolved: { customer: "This ticket is solved. If anything is still pending, reply here and it opens again.", staff: "Solved. It opens again if the customer replies." },
  closed: { customer: "This ticket is closed.", staff: "Closed. The customer raises a new ticket for further help." },
};
/** A customer who is waiting for our answer comes first, then the courier, then "we have replied". */
export function ticketState(a: { status: string; lastFrom: "customer" | "us" | null; courier: "waiting" | "replied" | null }): TicketState {
  if (a.status === "resolved" || a.status === "closed") return a.status;
  if (a.lastFrom !== "us") return "pending";
  return a.courier === "waiting" ? "with_courier" : a.courier === "replied" ? "courier_replied" : "in_progress";
}

export const COMMENT_MAX = 500;
export const MESSAGE_MAX = 2000;

export type FileKind = "image" | "audio" | "video" | "document";
export const FILE_LIMITS: Record<FileKind, number> = { image: 2 * 1024 * 1024, audio: 5 * 1024 * 1024, video: 5 * 1024 * 1024, document: 5 * 1024 * 1024 };
export const FILE_HINT = "Max file size: Image - 2MB, Audio - 5MB, Video - 5MB, Document - 5MB";
export const FILE_ACCEPT = "image/*,audio/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt";

/** Client-side pre-check (the server checks again by content). */
export function kindFromName(name: string, type = ""): FileKind | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (type.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "gif"].includes(ext)) return "image";
  if (type.startsWith("audio/") || ["mp3", "m4a", "wav", "ogg", "aac", "opus"].includes(ext) || VOICE_NAME.test(name)) return "audio";
  if (type.startsWith("video/") || ["mp4", "webm", "mov", "3gp", "mkv"].includes(ext)) return "video";
  if (["pdf", "doc", "docx", "xls", "xlsx", "csv", "txt"].includes(ext)) return "document";
  return null;
}
export function checkFileClient(f: File): string | null {
  const k = kindFromName(f.name, f.type);
  if (!k) return "This file type is not allowed. Use an image, audio, video, PDF, Word, Excel, CSV or text file.";
  if (f.size > FILE_LIMITS[k]) return `${k[0].toUpperCase()}${k.slice(1)} files can be up to ${FILE_LIMITS[k] / 1024 / 1024} MB.`;
  return null;
}

/** Voice messages recorded in the chat are ordinary audio files known by their name, which also carries the length. */
export const VOICE_MAX_SECONDS = 300;
const VOICE_NAME = /^voice-message-(\d+)m(\d{2})s\.[a-z0-9]+$/;
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export const voiceFileName = (seconds: number, mime: string) =>
  `voice-message-${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s.${mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm"}`;
export const isVoiceNote = (a: { name: string; kind: string }) => a.kind === "audio" && VOICE_NAME.test(a.name);
/** "Voice message 0:12" for a recorded message, else the file's own name. */
export function fileLabel(a: { name: string; kind: string }) {
  const m = VOICE_NAME.exec(a.name);
  return m && a.kind === "audio" ? `Voice message ${clock(Number(m[1]) * 60 + Number(m[2]))}` : a.name;
}

export type TicketAttachment = { key: string; name: string; mime: string; size: number; kind: FileKind };
