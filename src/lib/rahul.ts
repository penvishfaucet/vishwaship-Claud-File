/**
 * Rahul, Vishwaship's own voice assistant (owner 2026-12-26: our own system with Claude as the brain, no third-party
 * AI calling app). Phase 1: the brain and a practice call in Admin → Rahul; nobody is phoned and nothing is changed
 * at a courier. Claude only talks and says what it understood; `decide` below (plain code) chooses the action.
 * Shared by server and client code: no secrets here.
 */
export const RAHUL_SETTING = "rahul_ai";
/** After this many of Rahul's own lines the call is ended politely. */
export const RAHUL_MAX_LINES = 14;

export type RahulSettings = {
  /** First name he introduces himself with. */
  name: string;
  /** Owner's extra instructions, in any language. They cannot switch off the fixed safety rules. */
  training: string;
  /** Speaking speed (1 = normal). */
  speed: number;
  /** Sarvam voice (bulbul:v4-flash speaker). */
  voice: string;
};
/** Voices offered on the page. Names from Sarvam's list of 2026-12-26; which one sounds right is the owner's choice by ear. */
export const RAHUL_VOICES = [
  { id: "rahul_hi_conversational", label: "राहुल" }, { id: "shubh_hi_customer", label: "शुभ" }, { id: "aditya_hi_conversational", label: "आदित्य" },
  { id: "tarun_hi_conversational", label: "तरुण" }, { id: "sumit_hi_conversational", label: "सुमित" },
] as const;
export const RAHUL_DEFAULTS: RahulSettings = { name: "राहुल", training: "", speed: 1, voice: RAHUL_VOICES[0].id };

export function cleanRahulSettings(v: Partial<RahulSettings> | null | undefined, cur: RahulSettings = RAHUL_DEFAULTS): RahulSettings {
  const name = String(v?.name ?? cur.name).replace(/[^\p{L}\p{M} .'-]/gu, "").trim().slice(0, 30) || RAHUL_DEFAULTS.name;
  const training = String(v?.training ?? cur.training).trim().slice(0, 6000);
  const speed = Number(v?.speed ?? cur.speed);
  const voice = RAHUL_VOICES.find((x) => x.id === (v?.voice ?? cur.voice))?.id ?? RAHUL_DEFAULTS.voice;
  return { name, training, speed: Number.isFinite(speed) ? Math.min(1.4, Math.max(0.7, speed)) : 1, voice };
}

export type Turn = { who: "rahul" | "buyer"; text: string };

/** What Rahul knows about the parcel before he calls. */
export type CallFacts = {
  buyerName: string; storeName: string; product: string; courier: string; codAmount: number;
  address: string; failReason: string; attempt: number;
};

export const OUTCOMES = ["ongoing", "reattempt", "new_address", "refused", "boy_never_came", "extra_money", "call_later", "wrong_person", "do_not_call", "wants_human", "unclear"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** What Claude understood so far. Claims only: `decide` checks them. */
export type Understood = {
  outcome: Outcome;
  /** The buyer said yes after Rahul repeated the decision back. */
  confirmed: boolean;
  /** The buyer's own words that show the decision, copied exactly. */
  buyerWords: string;
  preferredDate: string; newAddress: string; landmark: string; summaryHi: string;
};

export type Action = "none" | "reattempt" | "reattempt_new_address" | "rto" | "person" | "urgent_person" | "call_again" | "stop_calls";
export type Decision = { action: Action; title: string; detail: string };

const plain = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
/** Did the buyer really say these words? */
export const saidByBuyer = (words: string, turns: Turn[]) => {
  const w = plain(words);
  return w.length > 1 && turns.some((t) => t.who === "buyer" && ` ${plain(t.text)} `.includes(` ${w} `));
};

/**
 * The action after a call. A return (RTO) costs the seller money and cannot be undone, so it needs all of: a clear
 * refusal, a yes to Rahul's check question, the buyer's own words, and at least two answers. Anything short of that goes
 * to a person, never to RTO.
 */
export function decide(u: Understood, turns: Turn[]): Decision {
  const person = (detail: string): Decision => ({ action: "person", title: "टीम देखेगी", detail });
  const date = u.preferredDate ? ` दिन: ${u.preferredDate}।` : "";
  switch (u.outcome) {
    case "ongoing": return { action: "none", title: "बात चल रही है", detail: "" };
    case "reattempt":
      return u.confirmed ? { action: "reattempt", title: "दोबारा डिलीवरी", detail: `कूरियर से दोबारा डिलीवरी माँगी जाएगी।${date}` } : person("ग्राहक ने दोबारा डिलीवरी पक्की नहीं की।");
    case "new_address":
      if (!u.newAddress.trim() && !u.landmark.trim()) return person("ग्राहक पता बदलना चाहता है, पर नया पता साफ़ नहीं मिला।");
      return u.confirmed ? { action: "reattempt_new_address", title: "नए पते पर दोबारा डिलीवरी", detail: `नया पता कूरियर को भेजा जाएगा।${date}` } : person("ग्राहक ने नया पता पक्का नहीं किया।");
    case "refused": {
      const answers = turns.filter((t) => t.who === "buyer").length;
      if (!u.confirmed) return person("ग्राहक मना करता लगा, पर उसने पक्का नहीं किया। RTO नहीं होगा।");
      if (answers < 2 || !saidByBuyer(u.buyerWords, turns)) return person("मना करने के साफ़ शब्द नहीं मिले। RTO नहीं होगा।");
      return { action: "rto", title: "वापसी (RTO)", detail: `ग्राहक ने पक्का मना किया: “${u.buyerWords}”` };
    }
    case "boy_never_came": return { action: u.confirmed ? "reattempt" : "person", title: u.confirmed ? "दोबारा डिलीवरी + कूरियर से शिकायत" : "टीम देखेगी", detail: `ग्राहक के मुताबिक डिलीवरी वाला आया ही नहीं; कूरियर से शिकायत होगी।${date}` };
    case "extra_money": return { action: "urgent_person", title: "ज़रूरी: टीम तुरंत देखे", detail: "ग्राहक से ज़्यादा पैसे माँगे गए।" };
    case "call_later": return { action: "call_again", title: "बाद में दोबारा कॉल", detail: u.preferredDate ? `समय: ${u.preferredDate}` : "समय नहीं बताया।" };
    case "wrong_person": return person("फ़ोन किसी और ने उठाया या नंबर गलत है। सेलर से सही नंबर लिया जाएगा।");
    case "do_not_call": return { action: "stop_calls", title: "अब कॉल नहीं होगी", detail: "ग्राहक ने कॉल करने से मना किया। पार्सल का फ़ैसला टीम करेगी।" };
    case "wants_human": return { action: "urgent_person", title: "टीम ग्राहक को कॉल करे", detail: "ग्राहक इंसान से बात करना चाहता है।" };
    default: return person("जवाब साफ़ नहीं मिला। RTO नहीं होगा।");
  }
}

/** The first line is fixed text: it plays at once and never names the parcel before we know who is speaking. */
export const openingLine = (s: Pick<RahulSettings, "name">, f: Pick<CallFacts, "buyerName">) =>
  `नमस्ते! मैं ${s.name}, विश्वशिप का एआई असिस्टेंट बोल रहा हूँ। क्या मेरी बात ${f.buyerName} जी से हो रही है?`;
export const CLOSING_LINE = "आपका समय देने के लिए धन्यवाद। हमारी टीम आपसे जल्दी संपर्क करेगी। नमस्ते।";

/** Spoken by the phone line between the turns: while Rahul thinks, when nobody speaks, and when something breaks. */
export const LINE_PHRASES = { wait: "जी, एक सेकंड।", hello: "हैलो, क्या आप मुझे सुन पा रहे हैं?", sorry: "माफ़ कीजिए, आवाज़ साफ़ नहीं आ रही। हमारी टीम आपसे बाद में संपर्क करेगी। नमस्ते।" } as const;

/** The last test call on a real phone, as the page shows it. */
export type PhoneCall = { id: string; at: string; status: "calling" | "talking" | "ended"; note: string; turns: Turn[]; decision: Decision | null; summaryHi: string };

/** Text for the ear: no markup, links or emojis. */
export const speakable = (s: string) => s.replace(/https?:\/\/\S+/g, "").replace(/[*_#`>|~]/g, "").replace(/\p{Extended_Pictographic}/gu, "").replace(/\s+/g, " ").trim().slice(0, 600);
/** Short pieces: browsers cut long speech off. */
export const sentences = (s: string) => (s.match(/[^।.!?]+[।.!?]*/g) ?? []).map((x) => x.trim()).filter(Boolean);

/**
 * The finished sentences of "say" in Claude's half-written JSON answer, so the voice can start before the rest is there.
 * "say" is the first field of the schema. An unfinished last sentence is left out until its closing quote has come.
 */
export function saidSoFar(json: string): string[] {
  const m = /^\s*\{\s*"say"\s*:\s*"((?:[^"\\]|\\u[0-9a-fA-F]{4}|\\[^u])*)("?)/.exec(json);
  if (!m) return [];
  let text: string;
  try { text = JSON.parse(`"${m[1]}"`) as string; } catch { return []; }
  const parts = sentences(speakable(text));
  return m[2] || /[।!?]\s*$/.test(text) ? parts : parts.slice(0, -1);
}

/** Short sounds of attention, played while the answer is still on its way. Kept ready from the start of a call. */
export const NODS = ["जी।", "अच्छा जी।"] as const;

/** Practice parcels: made-up people. `tip` tells the owner how to play the buyer. */
export const SCENARIOS: Array<{ key: string; title: string; tip: string; facts: CallFacts }> = [
  { key: "not_home", title: "घर पर नहीं थे", tip: "कहिए: “हाँ, मैं घर पर नहीं था, कल भेज दो।”",
    facts: { buyerName: "रवि", storeName: "गंगा साड़ी सेंटर", product: "साड़ी", courier: "Delhivery", codAmount: 899, address: "मकान 12, शिव मूर्ति गली, हरिद्वार 249401", failReason: "Consignee not available", attempt: 1 } },
  { key: "address", title: "पता गलत है", tip: "नया पता और पास की कोई पहचान बताइए।",
    facts: { buyerName: "सुनीता", storeName: "होम किचन स्टोर", product: "प्रेशर कुकर", courier: "Blue Dart", codAmount: 0, address: "प्लॉट 4, सेक्टर 9, जयपुर 302001", failReason: "Incomplete address", attempt: 1 } },
  { key: "refuse", title: "पार्सल नहीं चाहिए", tip: "मना कीजिए। राहुल को एक बार पक्का पूछना चाहिए।",
    facts: { buyerName: "अमित", storeName: "ट्रेंडी शूज़", product: "जूते", courier: "Ekart", codAmount: 1299, address: "फ्लैट 302, अंधेरी ईस्ट, मुंबई 400069", failReason: "Consignee refused", attempt: 2 } },
  { key: "no_visit", title: "डिलीवरी वाला आया ही नहीं", tip: "गुस्से में कहिए कि कोई आया ही नहीं।",
    facts: { buyerName: "प्रदीप", storeName: "ऑटो पार्ट्स हब", product: "बाइक की लाइट", courier: "Xpressbees", codAmount: 650, address: "मेन मार्केट, रुड़की 247667", failReason: "Customer not contactable", attempt: 2 } },
  { key: "money", title: "ज़्यादा पैसे माँगे", tip: "कहिए कि डिलीवरी वाला 100 रुपये ऊपर से माँग रहा था।",
    facts: { buyerName: "नेहा", storeName: "ब्यूटी बास्केट", product: "मेकअप किट", courier: "Delhivery", codAmount: 499, address: "गोमती नगर, लखनऊ 226010", failReason: "COD amount not ready", attempt: 1 } },
  { key: "wrong", title: "गलत नंबर", tip: "कहिए कि आप यह व्यक्ति नहीं हैं।",
    facts: { buyerName: "मोहन", storeName: "किताब घर", product: "किताबें", courier: "DTDC", codAmount: 350, address: "सिविल लाइन्स, प्रयागराज 211001", failReason: "Phone not reachable", attempt: 1 } },
];
