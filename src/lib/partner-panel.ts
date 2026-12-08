/**
 * Admin only: open a shipment in the courier partner's own panel (Shipmozo, Velocity, Delhivery One …).
 * Each courier account keeps a link in Admin → Courier Integrations → account → "Partner panel link"; {awb},
 * {order} (the partner's order / reference id) and {lr} are filled in. Without a saved link the partner's
 * known panel home opens. Never sent to the Customer Portal (provider names stay hidden from customers).
 */
export const PANEL_HOME: Record<string, string> = {
  delhivery_b2b: "https://one.delhivery.com/",
  delhivery_b2c: "https://one.delhivery.com/",
  shypfy: "https://app.shypfy.com/",
  shiprocket: "https://app.shiprocket.in/seller/orders/new",
};

export function panelLink(template: string | null | undefined, adapter: string, v: { awb?: string | null; order?: string | null; lr?: string | null }): string | null {
  const t = (template ?? "").trim() || PANEL_HOME[adapter] || "";
  if (!/^https:\/\//i.test(t)) return null;
  const enc = (x?: string | null) => encodeURIComponent(x ?? "");
  return t.replace(/\{awb\}/gi, enc(v.awb)).replace(/\{order\}/gi, enc(v.order)).replace(/\{lr\}/gi, enc(v.lr ?? v.awb));
}
