/**
 * Online Store buyer WhatsApp messages (owner 2026-12-07: "Online Store wale templates bhi bana dijiye"): order confirmed
 * by the seller, order dispatched, order cancelled. Variables are filled by src/server/store/notify.ts → sendEvent (store
 * name, totals, dates, payment / refund line, courier, AWB, tracking link); buyer_name and order_id by sendEvent itself.
 * Every template starts and ends with fixed text (Meta rejects a variable at either end). Category: Utility.
 */
export const STORE_WA_EVENTS = ["store_order_accepted", "store_order_dispatched", "store_order_cancelled"] as const;
export type StoreWaEvent = (typeof STORE_WA_EVENTS)[number];

export const STORE_WA_LABEL: Record<StoreWaEvent, string> = {
  store_order_accepted: "Online Store: order confirmed",
  store_order_dispatched: "Online Store: order dispatched",
  store_order_cancelled: "Online Store: order cancelled",
};

export const STORE_WA_SAMPLE: Record<string, string> = {
  buyer_name: "Ravi", order_id: "SO1001", store_name: "Your Store", order_total: "₹1,499", dispatch_by: "Tue, 08 Dec",
  expected_delivery: "Fri, 11 Dec", payment_line: "Please keep ₹1,499 ready to pay on delivery.", reason: "Item out of stock",
  refund_line: "You have not been charged.", courier_name: "Delhivery", awb_number: "1234567890123", tracking_link: "https://vishwaship.com/t/abc123",
};

export const STORE_WA_TEMPLATE: Record<StoreWaEvent, Record<"en" | "hi", string>> = {
  store_order_accepted: {
    en: "👋 Hello {{buyer_name}},\n🎉 *{{store_name}}* has confirmed your order *{{order_id}}*!\n\n💰 Order total: *{{order_total}}*\n📦 Dispatch by: {{dispatch_by}}\n🚚 Expected delivery: {{expected_delivery}}\n💳 {{payment_line}}\n\nWe will send the tracking link as soon as it ships 🔔",
    hi: "👋 नमस्ते {{buyer_name}},\n🎉 *{{store_name}}* ने आपका ऑर्डर *{{order_id}}* कन्फ़र्म कर दिया है!\n\n💰 ऑर्डर राशि: *{{order_total}}*\n📦 डिस्पैच: {{dispatch_by}} तक\n🚚 अनुमानित डिलीवरी: {{expected_delivery}}\n💳 {{payment_line}}\n\nशिप होते ही हम ट्रैकिंग लिंक भेजेंगे 🔔",
  },
  store_order_dispatched: {
    en: "👋 Hello {{buyer_name}},\n🚚 Your order *{{order_id}}* from *{{store_name}}* is on its way!\n\n📦 Courier: *{{courier_name}}*\n🔢 AWB: {{awb_number}}\n📅 Expected delivery: {{expected_delivery}}\n📍 Track: {{tracking_link}}\n\nThank you for shopping with us 🙏",
    hi: "👋 नमस्ते {{buyer_name}},\n🚚 *{{store_name}}* से आपका ऑर्डर *{{order_id}}* रवाना हो गया है!\n\n📦 कूरियर: *{{courier_name}}*\n🔢 AWB: {{awb_number}}\n📅 अनुमानित डिलीवरी: {{expected_delivery}}\n📍 ट्रैक करें: {{tracking_link}}\n\nहमसे खरीदारी के लिए धन्यवाद 🙏",
  },
  store_order_cancelled: {
    en: "👋 Hello {{buyer_name}},\n😔 Sorry, *{{store_name}}* could not fulfil your order *{{order_id}}* and has cancelled it.\n\n📋 Reason: {{reason}}\n💳 {{refund_line}}\n\n💬 Any question? Just reply to this message.\nSorry for the trouble 🙏",
    hi: "👋 नमस्ते {{buyer_name}},\n😔 माफ़ कीजिए, *{{store_name}}* आपका ऑर्डर *{{order_id}}* पूरा नहीं कर पाया और उसे कैंसिल कर दिया गया है।\n\n📋 कारण: {{reason}}\n💳 {{refund_line}}\n\n💬 कोई सवाल? इसी मैसेज का जवाब दें।\nअसुविधा के लिए खेद है 🙏",
  },
};
