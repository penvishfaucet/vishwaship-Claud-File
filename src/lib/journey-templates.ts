/**
 * Buyer journey WhatsApp messages (owner 2026-11-29): one per shipment step, plus a review request a few days after
 * delivery. Named variables are filled by the server (src/server/whatsapp/service.ts → sendEvent). Every template starts
 * and ends with fixed text — Meta rejects a template that starts or ends with a variable. Category: Utility.
 */
export const JOURNEY_EVENTS = ["order_placed", "pickup_pending", "picked_up", "in_transit", "delivered", "cancelled", "review_request"] as const;
export type JourneyEvent = (typeof JOURNEY_EVENTS)[number];

export const JOURNEY_LABEL: Record<JourneyEvent, string> = {
  order_placed: "Order placed",
  pickup_pending: "Pickup scheduled",
  picked_up: "Picked up",
  in_transit: "In transit",
  delivered: "Delivered",
  cancelled: "Order cancelled",
  review_request: "Review request (after delivery)",
};

export const JOURNEY_SAMPLE: Record<string, string> = {
  buyer_name: "Ravi", order_id: "VS1001", merchant_name: "Your Store", carrier: "Delhivery", awb: "1234567890123",
  order_total: "₹1,299", payment_line: "Cash on Delivery: please keep ₹1,299 ready and pay the delivery person in cash or online (UPI).",
  tracking_link: "https://vishwaship.in/t/abc123", review_link: "https://vishwaship.in/s/your-store/products/cotton-kurta/#reviews",
};

export const JOURNEY_TEMPLATE: Record<JourneyEvent, Record<"en" | "hi", string>> = {
  order_placed: {
    en: "👋 Hello {{buyer_name}},\n🎉 Thank you for your order from *{{merchant_name}}*!\n\n🧾 *Order ID:* {{order_id}}\n💰 *Amount:* {{order_total}}\n💳 {{payment_line}}\n\n📍 Track your order: {{tracking_link}}\n\nWe will keep you updated right here on WhatsApp 💬",
    hi: "👋 नमस्ते {{buyer_name}},\n🎉 *{{merchant_name}}* से ऑर्डर करने के लिए धन्यवाद!\n\n🧾 *ऑर्डर ID:* {{order_id}}\n💰 *रकम:* {{order_total}}\n💳 {{payment_line}}\n\n📍 ऑर्डर ट्रैक करें: {{tracking_link}}\n\nहम आपको यहीं WhatsApp पर अपडेट देते रहेंगे 💬",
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
    en: "👋 Hello {{buyer_name}},\n✅ Your order *{{order_id}}* from *{{merchant_name}}* has been delivered!\n🎁 We hope you love it 😊\n\n📍 Order details: {{tracking_link}}\n\n💬 Need help? Just reply to this message.\nThank you for shopping with us 🙏",
    hi: "👋 नमस्ते {{buyer_name}},\n✅ *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* डिलीवर हो गया है!\n🎁 उम्मीद है आपको पसंद आएगा 😊\n\n📍 ऑर्डर की जानकारी: {{tracking_link}}\n\n💬 कोई मदद चाहिए? इसी मैसेज का जवाब दें।\nहमसे खरीदारी के लिए धन्यवाद 🙏",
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

/**
 * Online Store orders use the same journey (order placed, picked up, out for delivery, delivered — owner 2026-12-08);
 * only "cancelled" is the store's own message (it carries the refund line and can go before any shipment exists).
 */
export const STORE_SKIPS: JourneyEvent[] = ["cancelled"];

/**
 * On for every account unless the account switches it off (owner 2026-12-08: "सभी पे एक्टिवेट होना चाहिए").
 * The other journey steps (pickup scheduled, in transit, cancelled, review request) stay opt-in.
 */
export const DEFAULT_ON_WA = ["order_placed", "picked_up", "out_for_delivery", "delivered"] as const;

/** COD orders: the "order placed" message goes this long after the buyer confirms the COD order. */
export const ORDER_PLACED_AFTER_COD_MS = 10 * 60_000;

/** One line about payment for the order placed / out for delivery messages (a template variable: no line breaks). */
export function paymentLine(a: { cod: boolean; amount: string; language: string; when: "placed" | "ofd" }) {
  if (a.language === "hi") {
    if (!a.cod) return a.when === "ofd" ? "भुगतान हो चुका है: डिलीवरी पर कुछ नहीं देना है।" : "भुगतान ऑनलाइन मिल गया है, धन्यवाद।";
    return a.when === "ofd"
      ? `कैश ऑन डिलीवरी: कृपया ${a.amount} तैयार रखें। डिलीवरी बॉय को कैश या ऑनलाइन (UPI) से भुगतान कर दीजिएगा।`
      : `कैश ऑन डिलीवरी: डिलीवरी के समय ${a.amount} कैश या ऑनलाइन (UPI) से भुगतान करें।`;
  }
  if (!a.cod) return a.when === "ofd" ? "Already paid online: nothing to pay at delivery." : "Payment received online, thank you.";
  return a.when === "ofd"
    ? `Cash on Delivery: please keep ${a.amount} ready and pay our delivery person in cash or online (UPI).`
    : `Cash on Delivery: pay ${a.amount} at delivery, in cash or online (UPI).`;
}

/**
 * Out for Delivery (sent when the courier marks the shipment out for delivery; switched on per client in
 * Notifications → WhatsApp). Same variables as the journey messages; starts and ends with fixed text. Category: Utility.
 */
export const OFD_TEMPLATE: Record<"en" | "hi", string> = {
  en: "👋 Hello {{buyer_name}},\n🛵 Your order *{{order_id}}* from *{{merchant_name}}* is *out for delivery today* with *{{carrier}}*!\n🔢 AWB: {{awb}}\n\n💵 {{payment_line}}\n📱 Please keep your phone reachable.\n\n📍 Track: {{tracking_link}}\nThank you! 🙏",
  hi: "👋 नमस्ते {{buyer_name}},\n🛵 *{{merchant_name}}* से आपका ऑर्डर *{{order_id}}* आज *{{carrier}}* से *डिलीवरी के लिए निकल गया है*!\n🔢 AWB: {{awb}}\n\n💵 {{payment_line}}\n📱 कृपया अपना फ़ोन चालू रखें।\n\n📍 ट्रैक करें: {{tracking_link}}\nधन्यवाद! 🙏",
};

/**
 * Meta template names cannot be reused, so a changed text gets a new version: the order placed (order ID + tracking
 * link, no courier yet), out for delivery (COD amount) and delivered (tracking link) messages are _v3 (2026-12-08).
 */
export const WA_TEMPLATE_VERSION: Partial<Record<string, number>> = { order_placed: 3, out_for_delivery: 3, delivered: 3 };
