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
  `https://wa.me/91${mobile}?text=${encodeURIComponent(`Namaste ji, Vishwaship ki team se.${ref ? ` Aapke ${ref} ke baare mein baat karni thi.` : " Aapse baat karni thi."} Kya abhi call kar sakte hain?`)}`;
