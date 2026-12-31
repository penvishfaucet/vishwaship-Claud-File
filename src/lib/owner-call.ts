/**
 * "Please talk to this customer" mails to the owner (owner 2026-12-28): only when a person has to step in, with Call,
 * WhatsApp and Support Chat buttons. All texts he reads, mail and phone alert, are in
 * Hinglish: Hindi in Latin letters, never Devanagari and never English sentences (owner 2026-12-28).
 */
export const OWNER_CALL_REASONS = {
  upset: { title: "Grahak bahut pareshan hai", next: "Grahak ko call karke baat kar lijiye." },
  person: { title: "Grahak kisi insaan se baat karna chahta hai", next: "Call ya WhatsApp karke baat kar lijiye." },
  team: { title: "Yeh kaam hamari team hi kar sakti hai", next: "Support chat kholkar dekhiye aur grahak ko bata dijiye." },
  voice: { title: "Grahak ne voice message bheja hai", next: "Support chat mein message sunkar jawab dijiye." },
  waiting: { title: "Grahak 1 ghante se jawab ka intezaar kar raha hai", next: "Support chat mein jawab dijiye ya call kar lijiye." },
  rating: { title: "Grahak ne kharab rating di hai", next: "Call karke poochhiye ki kya kami rahi." },
  missed_call: { title: "Grahak ki call miss ho gayi", next: "Grahak ko wapas call kar lijiye." },
  callback: { title: "Grahak ne call maangi hai", next: "Grahak ko call kar lijiye." },
  callback_late: { title: "Grahak ab bhi hamari call ka intezaar kar raha hai", next: "Samay nikal chuka hai, abhi call kar lijiye." },
  promise: { title: "Grahak ko bola hai ki hamari team batayegi", next: "Grahak ko abhi jawab dijiye: support chat kholkar likhiye ya call kar lijiye." },
} as const;
export type OwnerCallReason = keyof typeof OWNER_CALL_REASONS;
/**
 * OWNER RULE 2026-12-29: too many mails confused him. He hears only what cannot go on without him: "our team will tell
 * you", a person or a call was asked for, or no answer reached the customer. An upset customer or a bad rating alone is no mail.
 */
export const OWNER_CALL_MUTED: OwnerCallReason[] = ["upset", "rating"];

/** One mail per ticket / caller in this time, however often they write or call. */
export const OWNER_CALL_QUIET_H = 6;
/** These go out although another mail about the same customer has just gone. */
export const OWNER_CALL_STRONG: OwnerCallReason[] = ["upset", "person", "rating", "callback", "callback_late"];

/**
 * Does this answer leave the customer waiting for our people ("our team is checking and will tell you")? Our signature
 * and the courier's team do not count. When unsure: yes, a mail too many is better than a forgotten customer.
 */
export function teamPromise(text: string): boolean {
  const s = text.replace(/vishwaship (support )?team\b(?!\s+(will|is|aap|check|dekh|ko|jald))/gi, " ")
    .replace(/(courier|delhivery|partner|hub|blue ?dart|ekart|dtdc|shadowfax|xpressbees|amazon|कूरियर|हब)(['’]s)?\s*(ki|ke|की|के|support|delivery|local|pickup)?\s*(team|टीम)/gi, " ");
  return s.split(/[.!?।\n]+/).some((x) =>
    (/\bteam\b|टीम/i.test(x) && /\b(check\w*|look\w*|review\w*|verif\w*|contact\w*|call|reply|respond|update|inform\w*|told|tell|alert\w*|notified|forward\w*|shar\w+|will|working|dekh\w*|bata\w*|bol\w*|jawab|sampark|sun\w*|kar(egi|enge|ega| rahi| raha)|bhej\w*|de ?di|jald\w*)\b|देख|बता|जवाब|जाँच|जांच|चेक|संपर्क|सम्पर्क|कॉल|सुन|करेगी|करेंगे|कर रही|भेज|जल्द/i.test(x))
    || /\b(check|pata|confirm|dekh|verify)\s*(kar\s*)?(ke|kar)\b.{0,40}\b(bata|update|inform|jawab)/i.test(x)
    || /(चेक|पता|जाँच|जांच|देख)\s*(कर\s*)?(के|कर).{0,40}(बता|जवाब|जानकारी)/.test(x)
    || /\b(we|i)('ll| will| are| am)\b.{0,60}\b(check|checking|look into|looking into|get back|let you know|find out)\b/i.test(x));
}

/** "Our team will call you / talk to you / be in touch with you": a call is owed, whoever has the parcel's problem. */
export function callPromise(text: string): boolean {
  return text.split(/[.!?।\n]+/).some((x) => {
    if (/\b(courier|delhivery|blue ?dart|ekart|dtdc|shadowfax|xpressbees|amazon|delivery (boy|partner|agent|person|executive)|rider|hub)\b|कूरियर|हब/i.test(x) && !/\b(we|our team|hum|hamari)\b|हम/i.test(x)) return false;
    return /\b(will|shall|promised)\b.{0,40}\b(call|contact|reach out to|speak (to|with)|talk (to|with)|touch with)\b.{0,12}\byou\b/i.test(x)
      || /['’]ll\b.{0,40}\b(call|contact|speak (to|with)|talk (to|with))\b.{0,12}\byou\b/i.test(x)
      || /\b(give you a call|call you back|you will (get|receive) a call)\b/i.test(x) || /\bcall\b.{0,30}\bpromised\b.{0,30}\bpending\b/i.test(x)
      || /\baap(ko|se|ke saath)\b.{0,40}\b(call|phone|baat|sampark|contact)\b.{0,20}\b(kar(ega|egi|enge)|ho(gi|ga)|aa?yeg[ai])\b/i.test(x)
      || /(आपको|आपसे).{0,40}(कॉल|फ़ोन|फोन|बात|संपर्क|सम्पर्क).{0,20}(करेगी|करेगा|करेंगे|होगी|आएगा|आएगी)/.test(x);
  });
}

/**
 * For the Urgent call box: is it the customer our team owes an answer? "Our team is asking Blue Dart to start the return"
 * or "please send the copy our team asked for" is our work with the courier, not a word to the customer.
 */
export function owesCustomer(text: string): boolean {
  if (callPromise(text)) return true;
  const COURIER = /\b(courier|delhivery|blue ?dart|ekart|dtdc|shadowfax|xpressbees|amazon|movin|gati|rivigo|india post)\b|कूरियर/i;
  const WITH = /\b(ask(ing|ed)?|escalat\w*|tak(e|en|ing) (this|it|the matter) up|follow\w*|chas\w*|push\w*|press\w*|rais\w*|in touch with|contact\w*|baat kar|poo?ch\w*)\b|पूछ|बात कर/i;
  return text.split(/[.!?।\n]+/).some((x) => teamPromise(x) && !(COURIER.test(x) && WITH.test(x)) && !/\bour team (has )?(asked|requested) (you )?(for|to)\b/i.test(x));
}

/** Reminders 2, 3 and 4 hours after the first mail, then every 2 hours; at night (10 pm to 8 am) they wait for the morning. */
export function nextReminder(start: Date, step: number, now: Date): Date {
  const h = step <= 3 ? step + 1 : 4 + (step - 3) * 2;
  let at = Math.max(start.getTime() + h * 3600_000, now.getTime() + 55 * 60_000); // after a night: one, not all the missed ones
  const ist = new Date(at + 330 * 60_000), hour = ist.getUTCHours();
  if (hour >= 22 || hour < 8) {
    ist.setUTCDate(ist.getUTCDate() + (hour >= 22 ? 1 : 0)); ist.setUTCHours(8, 0, 0, 0);
    at = ist.getTime() - 330 * 60_000;
  }
  return new Date(at);
}

/** 10-digit Indian mobile, or "" (a landline or a foreign number gets no WhatsApp / call button). */
export const ownerCallMobile = (raw: string | null | undefined) => {
  const d = String(raw ?? "").replace(/\D/g, "").slice(-10);
  return /^[6-9]\d{9}$/.test(d) ? d : "";
};
/** No name in the address: WhatsApp links travel through other servers. */
export const ownerCallWhatsApp = (mobile: string, ref: string) =>
  `https://wa.me/91${mobile}?text=${encodeURIComponent(`Namaste ji, Vishwaship ki team se.${ref ? ` Aapke ${ref} ke baare mein baat karni thi.` : " Aapse baat karni thi."} Kya abhi call kar sakte hain?`)}`;
