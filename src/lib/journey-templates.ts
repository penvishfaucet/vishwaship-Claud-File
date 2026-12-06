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
    en: "👋 Hello {{buyer_name}},\n🎉 Thank you for your order *{{order_id}}* from *{{merchant_name}}*!\n📦 It is booked with *{{carrier}}*\n🔢 AWB: {{awb}}\n\n📍 Track your order: {{tracking_link}}\n\nWe will keep you updated right here on WhatsApp 💬",
    hi: "👋 नमस्ते {{buyer_name}},\n🎉 *{{merchant_name}}* से आपके ऑर्डर *{{order_id}}* के लिए धन्यवाद!\n📦 यह *{{carrier}}* से बुक हो गया है\n🔢 AWB: {{awb}}\n\n📍 ऑर्डर ट्रैक करें: {{tracking_link}}\n\nहम आपको यहीं WhatsApp पर अपडेट देते रहेंगे 💬",
  },
  pickup_pending: {
    en: "👋 Hello {{buyer_name}},\n📦 Your order *{{order_id}}* from *{{merchant_name}}* is packed and ready!\n🕒 Courier pickup is scheduled.\n\n🚚 Courier: *{{carrier}}*\n🔢 AWB: {{awb}}\n📍 Track: {{tracking_link}}\n\nThank you for shopping with us 🙏",
    hi: "👋 नमस्ते {{buyer_name}},\n📦 *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* पैक होकर तैयार है!\n🕒 कूरियर पिकअप तय हो गया है।\n\n🚚 कूरियर: *{{carrier}}*\n🔢 AWB: {{awb}}\n📍 ट्रैक करें: {{tracking_link}}\n\nहमसे खरीदारी के लिए धन्यवाद 🙏",
  },
  picked_up: {
    en: "👋 Hello {{buyer_name}},\n🥳 Good news! Your order *{{order_id}}* from *{{merchant_name}}* has been picked up by *{{carrier}}*.\n🚚 It is on its way to you!\n\n🔢 AWB: {{awb}}\n📍 Track: {{tracking_link}}\n\nThank you! 🙏",
    hi: "👋 नमस्ते {{buyer_name}},\n🥳 खुशखबरी! *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* *{{carrier}}* ने उठा लिया है।\n🚚 यह आपकी ओर रवाना हो गया है!\n\n🔢 AWB: {{awb}}\n📍 ट्रैक करें: {{tracking_link}}\n\nधन्यवाद! 🙏",
  },
  in_transit: {
    en: "👋 Hello {{buyer_name}},\n🚚 Your order *{{order_id}}* from *{{merchant_name}}* is in transit with *{{carrier}}*.\n\n📍 Track it live: {{tracking_link}}\n\n🔔 We will tell you as soon as it is out for delivery.",
    hi: "👋 नमस्ते {{buyer_name}},\n🚚 *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* *{{carrier}}* के साथ रास्ते में है।\n\n📍 लाइव ट्रैक करें: {{tracking_link}}\n\n🔔 डिलीवरी के लिए निकलते ही हम आपको बताएँगे।",
  },
  delivered: {
    en: "👋 Hello {{buyer_name}},\n✅ Your order *{{order_id}}* from *{{merchant_name}}* has been delivered!\n🎁 We hope you love it 😊\n\n💬 Need help? Just reply to this message.\nThank you for shopping with us 🙏",
    hi: "👋 नमस्ते {{buyer_name}},\n✅ *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* डिलीवर हो गया है!\n🎁 उम्मीद है आपको पसंद आएगा 😊\n\n💬 कोई मदद चाहिए? इसी मैसेज का जवाब दें।\nहमसे खरीदारी के लिए धन्यवाद 🙏",
  },
  cancelled: {
    en: "👋 Hello {{buyer_name}},\n❌ Your order *{{order_id}}* from *{{merchant_name}}* has been cancelled.\n\n💬 If you did not ask for this, or have any question, please reply to this message.\nSorry for the trouble 🙏",
    hi: "👋 नमस्ते {{buyer_name}},\n❌ *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* कैंसिल कर दिया गया है।\n\n💬 अगर आपने यह नहीं माँगा था या कोई सवाल है, तो इसी मैसेज का जवाब दें।\nअसुविधा के लिए खेद है 🙏",
  },
  review_request: {
    en: "👋 Hello {{buyer_name}},\n😊 How was your order *{{order_id}}* from *{{merchant_name}}*?\n\n⭐ Please take 30 seconds to rate it, it helps us a lot:\n👉 {{review_link}}\n\nThank you! 🙏",
    hi: "👋 नमस्ते {{buyer_name}},\n😊 *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* कैसा लगा?\n\n⭐ कृपया 30 सेकंड में रेटिंग दें, इससे हमें बहुत मदद मिलती है:\n👉 {{review_link}}\n\nधन्यवाद! 🙏",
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
  en: "👋 Hello {{buyer_name}},\n🛵 Your order *{{order_id}}* from *{{merchant_name}}* is *out for delivery today* with *{{carrier}}*!\n🔢 AWB: {{awb}}\n\n📱 Please keep your phone reachable.\n💵 If it is Cash on Delivery, please keep the amount ready.\n\n📍 Track: {{tracking_link}}\nThank you! 🙏",
  hi: "👋 नमस्ते {{buyer_name}},\n🛵 *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* आज *{{carrier}}* से *डिलीवरी के लिए निकल गया है*!\n🔢 AWB: {{awb}}\n\n📱 कृपया अपना फ़ोन चालू रखें।\n💵 कैश ऑन डिलीवरी हो तो रकम तैयार रखें।\n\n📍 ट्रैक करें: {{tracking_link}}\nधन्यवाद! 🙏",
};
