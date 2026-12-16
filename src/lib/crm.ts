/** CRM Leads: labels and helpers shared by the admin pages, the API and the server. */

export const LEAD_STATUSES = ["new", "contacted", "follow_up", "interested", "signed_up", "not_interested", "lost"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export const CLOSED_STATUSES = ["signed_up", "not_interested", "lost"] as const;
export const STATUS_LABEL: Record<LeadStatus, string> = {
  new: "New", contacted: "Contacted", follow_up: "Follow-up", interested: "Interested", signed_up: "Signed up", not_interested: "Not interested", lost: "Lost",
};
export const isLeadStatus = (s: unknown): s is LeadStatus => LEAD_STATUSES.includes(s as LeadStatus);

export const LEAD_SOURCES = ["meta_form", "whatsapp", "instagram", "website", "call", "referral", "import", "manual"] as const;
export const SOURCE_LABEL: Record<string, string> = {
  meta_form: "Meta ad form", whatsapp: "WhatsApp", instagram: "Instagram DM", website: "Website", call: "Phone call", referral: "Referral", import: "Imported list", manual: "Other",
};

export const ACTIVITY_LABEL: Record<string, string> = {
  created: "Lead added", note: "Note", call: "Call", whatsapp: "WhatsApp", status: "Status", assign: "Assigned", follow_up: "Follow-up", form: "Ad form",
  wa_out: "WhatsApp sent", wa_in: "WhatsApp reply", ai_draft: "🤖 AI suggestion", call_dial: "Dialer opened", wa_open: "WhatsApp opened", work_skip: "Skipped in work", demo_status: "Demo",
};

/**
 * What happened on a call. `status` moves the lead (only forward from New / Contacted / Follow-up);
 * `retryDays` sets the next follow-up when none was given (no answer → try again tomorrow).
 */
export const CALL_OUTCOMES = [
  { key: "interested", label: "Baat hui — interested", status: "interested", retryDays: 0 },
  { key: "callback", label: "Baat hui — baad me call karo", status: "follow_up", retryDays: 1 },
  { key: "info_sent", label: "Baat hui — details bhejni hain", status: "contacted", retryDays: 1 },
  { key: "no_answer", label: "Phone nahi uthaya", status: "contacted", retryDays: 1 },
  { key: "busy", label: "Busy / call cut", status: "contacted", retryDays: 1 },
  { key: "switched_off", label: "Switched off / not reachable", status: "contacted", retryDays: 1 },
  { key: "not_interested", label: "Not interested", status: "not_interested", retryDays: 0 },
  { key: "wrong_number", label: "Wrong number", status: "lost", retryDays: 0 },
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number]["key"];
export const callOutcome = (k: string | null | undefined) => CALL_OUTCOMES.find((o) => o.key === k);

/** 10-digit Indian mobile when it is one (drops +91 / 91 / 0), else just the digits. */
export function normMobile(raw: string): string {
  const d = String(raw).replace(/\D/g, "");
  const m = d.replace(/^(91|0)(?=[6-9]\d{9}$)/, "");
  return /^[6-9]\d{9}$/.test(m) ? m : d;
}

/**
 * WhatsApp chat link with the message typed in: opens the WhatsApp on this phone / laptop (app, Web or Desktop).
 * Not wa.me: its redirect turns every emoji (👋 🚚 1️⃣) into "�" (checked 2026-11-29); api.whatsapp.com keeps them.
 */
export function waSendLink(phone: string | null, text = "") {
  const q = new URLSearchParams();
  if (phone) q.set("phone", phone);
  if (text) q.set("text", text);
  q.set("type", "phone_number");
  q.set("app_absent", "0");
  return `https://api.whatsapp.com/send/?${q.toString().replace(/\+/g, "%20")}`;
}
export function waLink(mobile: string, text = "") {
  const m = normMobile(mobile);
  const num = /^[6-9]\d{9}$/.test(m) ? `91${m}` : m;
  return waSendLink(num, text);
}
export const telLink = (mobile: string) => { const m = normMobile(mobile); return `tel:${/^[6-9]\d{9}$/.test(m) ? `+91${m}` : m}`; };

/** Ready WhatsApp messages; {name} becomes the lead's first name. Formal English since 2026-12-14 (owner). */
export const WA_TEMPLATES: Array<{ key: string; label: string; text: string }> = [
  { key: "intro", label: "Pehla message", text: "Hello {name} 👋\nThank you for contacting Vishwaship! 🚚\nWe provide fast and affordable courier services across India.\n\nTo share our best rates with you, please let us know:\n\n1️⃣ Is your parcel weight below or above 10 kg?\n2️⃣ What is your pickup PIN code?\n3️⃣ How many parcels do you ship per day?\n\nAs soon as we have these details, we will send you our best rates 😊" },
  { key: "b2b", label: "B2B cargo", text: "Hello {name} 👋\nThis is Vishwaship. Thank you for your B2B cargo enquiry 🚛\nOur cargo rates start from ₹8/kg*, across India, with pickup from your warehouse.\n\nPlease share your pickup PIN code, approximate weight and delivery city, and I will send you the exact rate 📋" },
  { key: "signup", label: "Signup link", text: "Hello {name} 👋\nYou can create your free Vishwaship account in just 2 minutes here 👉 https://vishwaship.in/signup/\n\nIf you face any difficulty, simply message us on this number and we will be happy to help 🙏" },
  { key: "followup", label: "Follow-up", text: "Hello {name} 👋\nThis is a follow-up from Vishwaship 🙏 We spoke earlier about your shipping needs. Could we have a quick 5-minute call today? Please let us know a time that suits you 📞" },
  { key: "blank", label: "Khaali (apna message)", text: "" },
];
/** The Hinglish texts these had before 2026-12-14: a saved list that still holds one gets the English text instead. */
export const OLD_WA_TEMPLATE_TEXT: Record<string, string> = {
  intro: "Hi {name}! 👋\nVishwaShip se contact karne ke liye thank you so much 🚚\nHum poore India mein fast aur affordable courier service dete hain.\n\nBest rates share karne ke liye bas ye batayein:\n\n1️⃣ Aapke parcel ka weight 10 kg se kam hai ya 10 kg se zyada?\n2️⃣ Aapka pickup pincode kya hai?\n3️⃣ Aap daily kitne parcels ship karte hain?\n\nDetails milte hi hum aapko jaldi se best rates bhej denge! 😊",
  b2b: "Namaste {name} ji 🙏\nVishwaship se — aapne B2B cargo ke liye enquiry ki thi. Cargo ₹8/kg se* shuru hota hai, poore India me, godown se pickup.\nPickup PIN code, approx weight aur delivery city bata dijiye, main aapko exact rate bhejta hoon.",
  signup: "{name} ji, free account yahan 2 minute me ban jayega 👉 https://vishwaship.in/signup/\nKoi dikkat aaye to isi number pe message kar dijiye, hum help karenge.",
  followup: "Namaste {name} ji, Vishwaship se follow-up 🙏 Aapse shipping ke baare me baat hui thi — kya aaj 5 minute baat ho sakti hai? Aapke liye sahi time bata dijiye.",
};
/** Saved quick messages, with any built-in one still on its old Hinglish text moved to the English text. */
export function upgradeQuickMessages<T extends { key: string; text: string }>(list: T[]): T[] {
  return list.map((m) => {
    const old = OLD_WA_TEMPLATE_TEXT[m.key];
    const now = WA_TEMPLATES.find((t) => t.key === m.key);
    return old && now && m.text.trim() === old.trim() ? { ...m, text: now.text } : m;
  });
}
export const fillTemplate = (t: string, name: string) => t.replace(/\{name\}/g, (name || "").trim().split(/\s+/)[0] || "");

/** "28 Nov, 7:30 PM" in IST. */
export const istShort = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
/** Value for <input type="datetime-local"> in IST. */
export const istInput = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16);
/** "2026-11-28T19:30" typed in IST → Date. */
export const fromIstInput = (s: string) => { const d = new Date(`${s}:00+05:30`); return isNaN(+d) ? null : d; };

// ---------------- follow-up system (owner 2026-11-29) ----------------
/**
 * Priority from what the lead told us: 3 hot (big shipper), 2 warm, 1 normal, 0 cold (just starting).
 * Reads the volume / form answers loosely: "1000+ orders", "200 - 1000", "50 – 200 parcels" (per day), "10 - 50 carton".
 */
export function leadPriority(l: { volume?: string | null; source?: string | null; answers?: unknown }): 0 | 1 | 2 | 3 {
  const text = `${l.volume ?? ""} ${((l.answers as Array<{ a?: string }> | null) ?? []).map((x) => x.a ?? "").join(" ")}`.toLowerCase().replace(/[–—]/g, "-");
  const perDay = /parcels?|per day|daily/.test(l.volume ?? "") && !/order/.test(l.volume ?? "");
  if (/1000\+|2000\+|200\s*-\s*1000|200\s*-\s*500|500\s*-\s*1000|1000\s*-\s*2000|50 se zyada carton|10\s*-\s*50 carton|200\+/.test(text) || (perDay && /50\s*-\s*200/.test(text))) return 3;
  if (/50\s*-\s*200|1\s*-\s*10 carton/.test(text) || (perDay && /10\s*-\s*50/.test(text))) return 2;
  if (/just starting|0\s*-\s*1\b/.test(text)) return 0;
  return 1;
}
export const PRIORITY_LABEL = ["Cold", "Normal", "Warm", "Hot"] as const;

/** Calls before a lead that never picks up is closed as "not reachable". */
export const MAX_CALL_ATTEMPTS = 5;
/** Outcomes where we actually spoke to the person. */
export const CONNECTED_OUTCOMES = ["interested", "callback", "info_sent", "not_interested"];

/**
 * When to try again after a call nobody answered (attempt = calls made so far, incl. this one):
 * 1 → in 3 hours (or tomorrow 11 AM if that is after 7 PM) · 2 → next day 11 AM · 3 → 2 days later 11 AM · 4 → 4 days later 11 AM.
 * All in IST.
 */
export function nextAttemptAt(attempt: number, now = new Date()): Date {
  const at11 = (days: number) => fromIstInput(`${istInput(new Date(now.getTime() + days * 86400_000)).slice(0, 10)}T11:00`)!;
  if (attempt <= 1) {
    const later = new Date(now.getTime() + 3 * 3600_000);
    const istHour = new Date(later.getTime() + 5.5 * 3600_000).getUTCHours();
    return istHour >= 10 && istHour < 19 ? later : at11(istHour >= 19 ? 1 : 0);
  }
  return at11(attempt === 2 ? 1 : attempt === 3 ? 2 : 4);
}

/** How long a lead has waited, for the screen: "12 min", "3 h", "2 days". */
export function waited(since: Date, now = new Date()) {
  const m = Math.max(0, Math.round((now.getTime() - since.getTime()) / 60_000));
  return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
}

/** Editable quick WhatsApp messages (Admin → CRM → Messages); the built-in ones are the default. */
export type QuickMessage = { key: string; label: string; text: string };
export const QUICK_MESSAGES_SETTING = "crm_quick_messages";

/** Hot / Potential / Cold: what staff set, else from the volume the lead gave. */
export const TEMPS = ["hot", "potential", "cold"] as const;
export type Temp = (typeof TEMPS)[number];
export const TEMP_LABEL: Record<Temp, string> = { hot: "Hot 🔥", potential: "Potential", cold: "Cold ❄️" };
export const autoTemp = (priority: number): Temp => (priority >= 3 ? "hot" : priority <= 0 ? "cold" : "potential");
export const leadTemp = (l: { temperature?: string | null; priority?: number | null }): Temp =>
  (TEMPS as readonly string[]).includes(l.temperature ?? "") ? (l.temperature as Temp) : autoTemp(l.priority ?? 1);

/**
 * New = nobody has messaged or called yet · Not connected = we messaged / called but have not spoken or got a reply ·
 * Connected = we spoke on a call, or they replied on WhatsApp.
 */
export type Connection = "new" | "not_connected" | "connected";
export const CONNECTION_LABEL: Record<Connection, string> = { new: "New", not_connected: "Not connected", connected: "Connected ✅" };
export function leadConnection(l: { connectedAt?: Date | null; lastWaInAt?: Date | null; firstMessagedAt?: Date | null; lastWaOutAt?: Date | null; callAttempts?: number }): Connection {
  if (l.connectedAt || l.lastWaInAt) return "connected";
  if (l.firstMessagedAt || l.lastWaOutAt || (l.callAttempts ?? 0) > 0) return "not_connected";
  return "new";
}
/** The ready message for the WhatsApp button: the first message for a lead never messaged, else the follow-up. */
export const messageKeyFor = (l: { firstMessagedAt?: Date | null; lastWaOutAt?: Date | null }) => (l.firstMessagedAt || l.lastWaOutAt ? "followup" : "intro");
