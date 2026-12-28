/**
 * Customers must never see which aggregator Vishwaship books through (Shipmozo, Shipora X, Shiprocket, Velocity, Shypfy, QuickPost, BlitzShipz, Fship) — only Admin does.
 * Real carriers (Delhivery, Blue Dart, …) may be named. Applied to every message that reaches the customer
 * portal, the public calculator and the customer API.
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/(?:https?:\/\/)?[a-z0-9.-]*shiprocket\.(?:in|co|com)\S*/gi, "courier partner"], // links first, before the name
  [/(?:https?:\/\/)?[a-z0-9.-]*(?:velocity|velocityshipping|shipfastt)\.in\S*/gi, "courier partner"],
  [/\bvelocity(?:\s+shipping)?\b/gi, "courier partner"],
  [/(?:https?:\/\/)?[a-z0-9.-]*shypfy\.com\S*/gi, "courier partner"],
  [/\bshyp\s*fy\b/gi, "courier partner"],
  [/\bship\s*mozo(?:[\s_]*plus)?\b/gi, "courier partner"], [/\bshipora\s*x\b/gi, "courier partner"], [/\bshiporax\b/gi, "courier partner"], [/\bshipora\b/gi, "courier partner"], [/\bship\s*rocket\b/gi, "courier partner"],
  [/\b(shipping-api\.com|shiporax\.com)\S*/gi, "courier partner"],
  [/(?:https?:\/\/)?[a-z0-9.-]*(?:quickpost\.in|shipexindia\.com)\S*/gi, "courier partner"],
  [/(?:https?:\/\/)?[a-z0-9.-]*blitzshipz\.com\S*/gi, "courier partner"], [/\bblitz\s*shipz?\b/gi, "courier partner"],
  [/(?:https?:\/\/)?[a-z0-9.-]*\bfship\.in\S*/gi, "courier partner"], [/\bf[\s-]?ship\b/gi, "courier partner"],
  [/\bquick\s*post\b/gi, "courier partner"], [/\bship\s*ex(?:\s*india)?\b/gi, "courier partner"],
];
export function hideProviders(msg: string | null | undefined): string {
  let s = String(msg ?? "");
  for (const [re, to] of PATTERNS) s = s.replace(re, to);
  return s.replace(/(courier partner)(\s*[:·-]\s*courier partner)+/gi, "$1").replace(/^courier partner/, "Courier partner");
}
