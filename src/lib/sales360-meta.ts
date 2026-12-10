/**
 * Sales360 phase 2: which Meta Instant Form question fills which CRM field (design p.17). Admin-editable; a question
 * with no saved mapping falls back to the built-in guess by its key (full_name, phone_number, …). Every answer is
 * still kept on the lead as asked, mapped or not.
 */
export const CRM_FIELDS = [
  { key: "name", label: "Customer name" },
  { key: "first_name", label: "First name" },
  { key: "last_name", label: "Last name" },
  { key: "mobile", label: "Contact number" },
  { key: "email", label: "Email" },
  { key: "company", label: "Business name" },
  { key: "businessType", label: "Business type (Manufacturer, D2C …)" },
  { key: "city", label: "City" },
  { key: "volume", label: "Shipment volume (monthly orders)" },
  { key: "dailyOrders", label: "Daily orders" },
  { key: "salesChannel", label: "Sales channels" },
  { key: "segment", label: "B2B / B2C" },
  { key: "interest", label: "What they ship / pain point" },
  { key: "currentCourier", label: "Current courier" },
  { key: "ignore", label: "Keep as answer only" },
] as const;
export type CrmField = (typeof CRM_FIELDS)[number]["key"];
export const isCrmField = (k: unknown): k is CrmField => CRM_FIELDS.some((f) => f.key === k);
export type MetaMapping = Record<string, CrmField>;
export const META_MAPPING_SETTING = "sales360_meta_mapping";

/** Built-in guess for a Meta question key (the behaviour before the mapping screen existed). */
export function guessField(rawKey: string): CrmField {
  const k = rawKey.toLowerCase();
  if (k === "full_name" || k === "name") return "name";
  if (k === "first_name") return "first_name";
  if (k === "last_name") return "last_name";
  if (k === "phone_number" || k === "phone" || /whatsapp|mobile/.test(k)) return "mobile";
  if (k === "email") return "email";
  if (k === "city") return "city";
  if (/business_type|type_of_business|business_category|nature_of_business|you_are|aap_kya/.test(k)) return "businessType";
  if (/company|business|firm|brand/.test(k)) return "company";
  if (/daily|per_day/.test(k)) return "dailyOrders";
  if (/monthly|volume|orders|kitne/.test(k)) return "volume";
  if (/channel|platform_sell|where.*sell|marketplace/.test(k)) return "salesChannel";
  if (/b2b|b2c|service_type|shipping_service|requirement/.test(k)) return "segment";
  if (/sell|ship|product|bech|challenge/.test(k)) return "interest";
  if (/courier/.test(k)) return "currentCourier";
  return "ignore";
}
export const fieldFor = (rawKey: string, m: MetaMapping | null | undefined): CrmField => (m && isCrmField(m[rawKey]) ? m[rawKey] : guessField(rawKey));

/** "B2B cargo" → b2b, "B2C shipping" → b2c, both mentioned → both; else null (never guessed). */
export function segmentFrom(answer: string): "b2b" | "b2c" | "both" | null {
  const a = answer.toLowerCase();
  const b2b = /b2b|cargo|bulk|business to business/.test(a), b2c = /b2c|d2c|parcel|customer|ecommerce|e-commerce/.test(a);
  return b2b && b2c ? "both" : b2b ? "b2b" : b2c ? "b2c" : null;
}

/** Meta platform code → label. */
export const platformLabel = (p: string | null | undefined) => (p === "ig" ? "Instagram" : p === "fb" ? "Facebook" : p === "msg" ? "Messenger" : p === "wa" ? "WhatsApp" : p || "");
