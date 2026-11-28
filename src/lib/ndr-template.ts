/**
 * WhatsApp NDR (failed delivery) message: asks the buyer whether the courier called them and whether they still
 * want the parcel. Two quick-reply buttons decide the NDR case:
 *   "Deliver again"    → re-attempt request to the courier (the buyer says no call came / still wants it)
 *   "Return the order" → return to origin (RTO)
 * Button texts differ from the COD buttons so a reply can never be read as the other kind.
 * Meta rejects a template that starts or ends with a variable — keep a fixed first and last line.
 */
export const NDR_VARS = ["buyer_name", "store_name", "order_id", "ndr_reason", "support_phone"] as const;

export const NDR_BUTTONS = { reattempt: "Deliver again", rto: "Return the order" } as const;

export const NDR_TEMPLATE: Record<"en" | "hi", string> = {
  en: [
    "Hello {{buyer_name}},",
    "Our courier could not deliver your order {{order_id}} from {{store_name}}.",
    "Reason given by the courier: {{ndr_reason}}",
    "",
    "Did the delivery person call you? If you did not get a call, or you still want the order, tap Deliver again and we will ask the courier to try again.",
    "If you do not want the order, tap Return the order.",
    "Help: {{support_phone}}",
    "Thank you!",
  ].join("\n"),
  hi: [
    "नमस्ते {{buyer_name}},",
    "हमारा कूरियर {{store_name}} से आपका ऑर्डर {{order_id}} डिलीवर नहीं कर पाया।",
    "कूरियर ने कारण बताया: {{ndr_reason}}",
    "",
    "क्या डिलीवरी वाले ने आपको कॉल किया था? अगर कोई कॉल नहीं आई, या आपको ऑर्डर अभी भी चाहिए, तो Deliver again दबाएँ — हम कूरियर से दोबारा डिलीवरी करवाएँगे।",
    "अगर ऑर्डर नहीं चाहिए, तो Return the order दबाएँ।",
    "मदद: {{support_phone}}",
    "धन्यवाद!",
  ].join("\n"),
};

/** Sample values (Meta needs an example for each variable when the template is submitted). */
export const NDR_SAMPLE: Record<(typeof NDR_VARS)[number], string> = {
  buyer_name: "Ravi", store_name: "Your Store", order_id: "VS1001", ndr_reason: "Customer not reachable", support_phone: "+91 90000 00000",
};

/** The buyer's button press (or typed answer) → the NDR decision, else null. */
export function ndrDecisionFromReply(text: string): "reattempt" | "rto" | null {
  const t = text.trim().toLowerCase();
  if (t === NDR_BUTTONS.reattempt.toLowerCase() || /^(deliver|deliver again|re-?attempt)$/.test(t)) return "reattempt";
  if (t === NDR_BUTTONS.rto.toLowerCase() || /^(return|return order|rto)$/.test(t)) return "rto";
  return null;
}
