/**
 * Customer care phone line (owner 2026-12-27): people call one number, hear a welcome and a short menu, wait with music
 * and are passed to the team's own mobiles one after another. Pure rules shared by the server, the page and the tests.
 */
export const CARE_TOPICS = [
  { key: "track", digit: "1", label: "पार्सल की जानकारी" },
  { key: "booking", digit: "2", label: "नई बुकिंग या रेट" },
  { key: "payment", digit: "3", label: "पेमेंट या वॉलेट" },
] as const;
export type CareTopic = (typeof CARE_TOPICS)[number]["key"];
export const careTopicLabel = (k: string | null) => CARE_TOPICS.find((t) => t.key === k)?.label ?? "बटन नहीं दबाया";
export const topicForDigit = (d: string): CareTopic | null => CARE_TOPICS.find((t) => t.digit === d.trim())?.key ?? null;

/** topics empty = takes every call. */
export type CareAgent = { name: string; mobile: string; topics: CareTopic[] };
export const CARE_PHRASES = [
  { key: "welcome", label: "स्वागत", text: "नमस्ते। विश्वाशिप में कॉल करने के लिए धन्यवाद।" },
  { key: "recorded", label: "रिकॉर्डिंग की सूचना", text: "बेहतर सेवा के लिए यह कॉल रिकॉर्ड की जा सकती है।" },
  { key: "menu", label: "मेन्यू", text: "पार्सल की जानकारी के लिए 1 दबाएँ। नई बुकिंग या रेट के लिए 2 दबाएँ। पेमेंट या वॉलेट के लिए 3 दबाएँ।" },
  { key: "hold", label: "इंतज़ार", text: "कृपया लाइन पर बने रहें। हमारे प्रतिनिधि जल्द ही आपसे बात करेंगे।" },
  { key: "missed", label: "किसी ने नहीं उठाया", text: "माफ़ कीजिए, अभी हमारे सभी प्रतिनिधि व्यस्त हैं। आपका नंबर हमारे पास आ गया है। हम आपको जल्द ही कॉल करेंगे। धन्यवाद।" },
  { key: "closed", label: "ऑफिस बंद", text: "अभी हमारा ऑफिस बंद है। आपका नंबर हमारे पास आ गया है। ऑफिस खुलते ही हम आपको कॉल करेंगे। धन्यवाद।" },
] as const;
export type CarePhrase = (typeof CARE_PHRASES)[number]["key"];

export type CareSettings = {
  agents: CareAgent[]; from: string; to: string; /** 0 = Sunday */ days: number[];
  ringSeconds: number; record: boolean; phrases: Record<CarePhrase, string>;
};
export const MAX_AGENTS = 6;
export const CARE_DEFAULTS: CareSettings = {
  agents: [], from: "10:00", to: "19:00", days: [1, 2, 3, 4, 5, 6], ringSeconds: 20, record: true,
  phrases: Object.fromEntries(CARE_PHRASES.map((p) => [p.key, p.text])) as Record<CarePhrase, string>,
};

/** "+91 98765 43210", "0987…" → 10 digits; "" when it is not an Indian number we can call back. */
export function careMobile(v: string): string {
  const d = v.replace(/\D/g, "").replace(/^0+/, "");
  const n = d.length === 12 && d.startsWith("91") ? d.slice(2) : d;
  return /^[1-9]\d{9}$/.test(n) ? n : "";
}

const time = (v: unknown, d: string) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
export function cleanCareSettings(v: Partial<CareSettings> | null | undefined): CareSettings {
  const D = CARE_DEFAULTS;
  const seen = new Set<string>();
  const agents = (v?.agents ?? []).flatMap((a) => {
    const mobile = careMobile(String(a?.mobile ?? ""));
    if (!/^[6-9]/.test(mobile) || seen.has(mobile)) return [];
    seen.add(mobile);
    return [{ name: String(a.name ?? "").trim().slice(0, 40) || mobile, mobile, topics: CARE_TOPICS.map((t) => t.key).filter((k) => a.topics?.includes(k)) }];
  }).slice(0, MAX_AGENTS);
  const ring = Math.round(Number(v?.ringSeconds ?? D.ringSeconds));
  return {
    agents, from: time(v?.from, D.from), to: time(v?.to, D.to),
    days: [...new Set((v?.days ?? D.days).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort(),
    ringSeconds: Number.isFinite(ring) ? Math.min(45, Math.max(10, ring)) : D.ringSeconds,
    record: v?.record ?? D.record,
    phrases: Object.fromEntries(CARE_PHRASES.map((p) => [p.key, String(v?.phrases?.[p.key] ?? "").replace(/\s+/g, " ").trim().slice(0, 500) || p.text])) as Record<CarePhrase, string>,
  };
}

/** Indian clock time. */
export function careOpen(s: Pick<CareSettings, "from" | "to" | "days">, now: Date): boolean {
  const t = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(11, 16);
  return s.days.includes(new Date(now.getTime() + 5.5 * 3600_000).getUTCDay()) && t >= s.from && t < s.to;
}

/** Who is rung, in order: first the people for this topic, then everybody else, so nobody waits in vain. */
export function ringOrder(agents: CareAgent[], topic: CareTopic | null): CareAgent[] {
  const fits = (a: CareAgent) => !a.topics.length || (!!topic && a.topics.includes(topic));
  return [...agents.filter(fits), ...agents.filter((a) => !fits(a))];
}

export const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const vobizXml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
