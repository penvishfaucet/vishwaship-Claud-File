/**
 * /b2b-whatsapp/ (owner 2026-12-19): the B2B cargo ad opens this one-screen page, which saves the lead in CRM and opens
 * the owner's own WhatsApp. 99974 04427 is a phone-app number, so its chats never reach the site by themselves:
 * the name and number asked here are the only way such a lead gets into CRM.
 */
export const B2B_WHATSAPP = "919997404427";
export const B2B_PATH = "/b2b-whatsapp/";

export const b2bWhatsAppLink = (name: string) =>
  `https://wa.me/${B2B_WHATSAPP}?text=${encodeURIComponent(`Hello Vishwaship, I am ${name.trim()}. I want to know your B2B cargo rates. Please share the details.`)}`;
