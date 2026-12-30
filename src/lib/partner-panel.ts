/**
 * Admin only: the courier partner (aggregator or direct account) an order was booked through, as staff call it,
 * e.g. "Shipmozo B2B", "Delhivery B2B", "Velocity B2C", "India Post". Never sent to the Customer Portal.
 */
export const PARTNER_LABEL: Record<string, string> = {
  shipmozo: "Shipmozo", shipmozo_plus: "Shipmozo Plus", delhivery_b2c: "Delhivery B2C", delhivery_b2b: "Delhivery B2B", shiporax: "Shipora X",
  shiprocket: "Shiprocket", velocity: "Velocity", shypfy: "Shypfy", quickpost: "QuickPost B2C", quickpost_b2b: "QuickPost B2B", blitzshipz: "BlitzShipz", fship: "Fship", indiapost: "India Post", ekart: "Ekart", dtdc: "DTDC Direct", tci: "TCI Express", bluedart: "Blue Dart Direct", demo: "Demo",
};

/** Partners that book both B2C and B2B under one name: say which. */
const BOTH = ["shipmozo", "shipmozo_plus", "shiporax", "shiprocket", "velocity", "shypfy", "bluedart"];

export function partnerLabel(adapter: string, service: string | null | undefined): string {
  const base = PARTNER_LABEL[adapter] ?? adapter;
  return BOTH.includes(adapter) && (service === "B2C" || service === "B2B") ? `${base} ${service}` : base;
}
