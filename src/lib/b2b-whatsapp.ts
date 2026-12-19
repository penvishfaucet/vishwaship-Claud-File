import { startWhatsAppText } from "@/lib/lead-start";

/**
 * /b2b-whatsapp/ (owner 2026-12-19): the B2B cargo ad opens the short form there; its last tap saves the lead in CRM and
 * opens the owner's own WhatsApp with every answer typed. 99974 04427 is a phone-app number, so its chats never reach
 * the site by themselves: the form is the only way such a lead gets into CRM.
 */
export const B2B_WHATSAPP = "919997404427";
export const B2B_PATH = "/b2b-whatsapp/";

export const b2bWhatsAppLink = (v: Parameters<typeof startWhatsAppText>[0] & { mobile: string }) =>
  `https://wa.me/${B2B_WHATSAPP}?text=${encodeURIComponent(startWhatsAppText(v))}`;
