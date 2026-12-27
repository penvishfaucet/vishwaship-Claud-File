/**
 * "Please talk to this customer" mails to the owner (owner 2026-12-28): only when a person has to step in, with Call,
 * WhatsApp and Support Chat buttons. All texts he reads are in Hindi.
 */
export const OWNER_CALL_REASONS = {
  upset: { title: "ग्राहक बहुत परेशान है", next: "ग्राहक को कॉल करके बात कर लीजिए।" },
  person: { title: "ग्राहक किसी इंसान से बात करना चाहता है", next: "कॉल या WhatsApp करके बात कर लीजिए।" },
  team: { title: "यह काम हमारी टीम ही कर सकती है", next: "सपोर्ट चैट खोलकर देखिए और ग्राहक को बता दीजिए।" },
  voice: { title: "ग्राहक ने आवाज़ वाला मैसेज भेजा है", next: "सपोर्ट चैट में मैसेज सुनकर जवाब दीजिए।" },
  waiting: { title: "ग्राहक 1 घंटे से जवाब का इंतज़ार कर रहा है", next: "सपोर्ट चैट में जवाब दीजिए या कॉल कर लीजिए।" },
  rating: { title: "ग्राहक ने खराब रेटिंग दी है", next: "कॉल करके पूछिए कि क्या कमी रही।" },
  missed_call: { title: "ग्राहक की कॉल छूट गई", next: "ग्राहक को वापस कॉल कर लीजिए।" },
  callback: { title: "ग्राहक ने कॉल माँगी है", next: "ग्राहक को कॉल कर लीजिए।" },
  callback_late: { title: "ग्राहक अब भी हमारी कॉल का इंतज़ार कर रहा है", next: "समय निकल चुका है, अभी कॉल कर लीजिए।" },
} as const;
export type OwnerCallReason = keyof typeof OWNER_CALL_REASONS;

/** One mail per ticket / caller in this time, however often they write or call. */
export const OWNER_CALL_QUIET_H = 6;
/** These go out although another mail about the same customer has just gone. */
export const OWNER_CALL_STRONG: OwnerCallReason[] = ["upset", "person", "rating", "callback", "callback_late"];

/** 10-digit Indian mobile, or "" (a landline or a foreign number gets no WhatsApp / call button). */
export const ownerCallMobile = (raw: string | null | undefined) => {
  const d = String(raw ?? "").replace(/\D/g, "").slice(-10);
  return /^[6-9]\d{9}$/.test(d) ? d : "";
};
/** No name in the address: WhatsApp links travel through other servers. */
export const ownerCallWhatsApp = (mobile: string, ref: string) =>
  `https://wa.me/91${mobile}?text=${encodeURIComponent(`नमस्ते जी, Vishwaship की टीम से।${ref ? ` आपके ${ref} के बारे में बात करनी थी।` : " आपसे बात करनी थी।"} क्या अभी कॉल कर सकते हैं?`)}`;
