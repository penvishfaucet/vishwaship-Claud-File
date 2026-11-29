/**
 * Buyer journey WhatsApp messages (owner 2026-11-29): one per shipment step, plus a review request a few days after
 * delivery. Named variables are filled by the server (src/server/whatsapp/service.ts → sendEvent). Every template starts
 * and ends with fixed text — Meta rejects a template that starts or ends with a variable. Category: Utility.
 */
export const JOURNEY_EVENTS = ["order_placed", "pickup_pending", "picked_up", "in_transit", "delivered", "cancelled", "review_request"] as const;
export type JourneyEvent = (typeof JOURNEY_EVENTS)[number];

export const JOURNEY_LABEL: Record<JourneyEvent, string> = {
  order_placed: "Order placed (booked)",
  pickup_pending: "Pickup scheduled",
  picked_up: "Picked up",
  in_transit: "In transit",
  delivered: "Delivered",
  cancelled: "Order cancelled",
  review_request: "Review request (after delivery)",
};

export const JOURNEY_SAMPLE: Record<string, string> = {
  buyer_name: "Ravi", order_id: "VS1001", merchant_name: "Your Store", carrier: "Delhivery", awb: "1234567890123",
  tracking_link: "https://vishwaship.in/t/abc123", review_link: "https://vishwaship.in/s/your-store/products/cotton-kurta/#reviews",
};

export const JOURNEY_TEMPLATE: Record<JourneyEvent, Record<"en" | "hi", string>> = {
  order_placed: {
    en: ["Hello {{buyer_name}},", "Thank you for your order {{order_id}} from {{merchant_name}}! It is booked with {{carrier}} (AWB {{awb}}).", "Track your order: {{tracking_link}}", "We will keep you updated here on WhatsApp."].join("\n"),
    hi: ["नमस्ते {{buyer_name}},", "{{merchant_name}} से आपके ऑर्डर {{order_id}} के लिए धन्यवाद! यह {{carrier}} से बुक हो गया है (AWB {{awb}})।", "ऑर्डर ट्रैक करें: {{tracking_link}}", "हम आपको यहीं WhatsApp पर अपडेट देते रहेंगे।"].join("\n"),
  },
  pickup_pending: {
    en: ["Hello {{buyer_name}},", "Your order {{order_id}} from {{merchant_name}} is packed and the courier pickup is scheduled.", "Courier: {{carrier}}, AWB {{awb}}", "Track: {{tracking_link}}", "Thank you for shopping with us."].join("\n"),
    hi: ["नमस्ते {{buyer_name}},", "{{merchant_name}} से आपका ऑर्डर {{order_id}} पैक हो गया है और कूरियर पिकअप तय हो गया है।", "कूरियर: {{carrier}}, AWB {{awb}}", "ट्रैक करें: {{tracking_link}}", "हमसे खरीदारी के लिए धन्यवाद।"].join("\n"),
  },
  picked_up: {
    en: ["Hello {{buyer_name}},", "Good news! Your order {{order_id}} from {{merchant_name}} has been picked up by {{carrier}} and is on its way.", "AWB {{awb}} - Track: {{tracking_link}}", "Thank you!"].join("\n"),
    hi: ["नमस्ते {{buyer_name}},", "खुशखबरी! {{merchant_name}} से आपका ऑर्डर {{order_id}} {{carrier}} ने उठा लिया है और रास्ते में है।", "AWB {{awb}} - ट्रैक करें: {{tracking_link}}", "धन्यवाद!"].join("\n"),
  },
  in_transit: {
    en: ["Hello {{buyer_name}},", "Your order {{order_id}} from {{merchant_name}} is in transit with {{carrier}}.", "Track it live: {{tracking_link}}", "We will tell you when it is out for delivery."].join("\n"),
    hi: ["नमस्ते {{buyer_name}},", "{{merchant_name}} से आपका ऑर्डर {{order_id}} {{carrier}} के साथ रास्ते में है।", "लाइव ट्रैक करें: {{tracking_link}}", "डिलीवरी के लिए निकलते ही हम आपको बताएँगे।"].join("\n"),
  },
  delivered: {
    en: ["Hello {{buyer_name}},", "Your order {{order_id}} from {{merchant_name}} has been delivered. We hope you love it!", "Need help? Just reply to this message.", "Thank you for shopping with us."].join("\n"),
    hi: ["नमस्ते {{buyer_name}},", "{{merchant_name}} से आपका ऑर्डर {{order_id}} डिलीवर हो गया है। उम्मीद है आपको पसंद आएगा!", "कोई मदद चाहिए? इसी मैसेज का जवाब दें।", "हमसे खरीदारी के लिए धन्यवाद।"].join("\n"),
  },
  cancelled: {
    en: ["Hello {{buyer_name}},", "Your order {{order_id}} from {{merchant_name}} has been cancelled.", "If you did not ask for this, or have any question, please reply to this message.", "Sorry for the trouble."].join("\n"),
    hi: ["नमस्ते {{buyer_name}},", "{{merchant_name}} से आपका ऑर्डर {{order_id}} कैंसिल कर दिया गया है।", "अगर आपने यह नहीं माँगा था या कोई सवाल है, तो इसी मैसेज का जवाब दें।", "असुविधा के लिए खेद है।"].join("\n"),
  },
  review_request: {
    en: ["Hello {{buyer_name}},", "How was your order {{order_id}} from {{merchant_name}}?", "Please take 30 seconds to rate it - it helps us a lot:", "{{review_link}}", "Thank you!"].join("\n"),
    hi: ["नमस्ते {{buyer_name}},", "{{merchant_name}} से आपका ऑर्डर {{order_id}} कैसा लगा?", "कृपया 30 सेकंड में रेटिंग दें - इससे हमें बहुत मदद मिलती है:", "{{review_link}}", "धन्यवाद!"].join("\n"),
  },
};

/** Shipment status → the journey message it sends (out for delivery has its own, older message). */
export const STATUS_TO_JOURNEY: Partial<Record<string, JourneyEvent>> = {
  pickup_pending: "pickup_pending", picked_up: "picked_up", in_transit: "in_transit", delivered: "delivered", cancelled: "cancelled",
};

/** Online Store orders already get their own confirmed / cancelled / dispatched messages — these would repeat them. */
export const STORE_SKIPS: JourneyEvent[] = ["order_placed", "cancelled", "picked_up"];

/**
 * Out for Delivery (sent when the courier marks the shipment out for delivery; switched on per client in
 * Notifications → WhatsApp). Same variables as the journey messages; starts and ends with fixed text. Category: Utility.
 */
export const OFD_TEMPLATE: Record<"en" | "hi", string> = {
  en: ["Hello {{buyer_name}},", "Your order {{order_id}} from {{merchant_name}} is out for delivery today with {{carrier}} (AWB {{awb}}).", "Please keep your phone reachable. If it is Cash on Delivery, please keep the amount ready.", "Track: {{tracking_link}}", "Thank you!"].join("\n"),
  hi: ["नमस्ते {{buyer_name}},", "{{merchant_name}} से आपका ऑर्डर {{order_id}} आज {{carrier}} से डिलीवरी के लिए निकल गया है (AWB {{awb}})।", "कृपया अपना फ़ोन चालू रखें। कैश ऑन डिलीवरी हो तो रकम तैयार रखें।", "ट्रैक करें: {{tracking_link}}", "धन्यवाद!"].join("\n"),
};
