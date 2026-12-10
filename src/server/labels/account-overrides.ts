/**
 * Account-specific label layouts, keyed by the account's internal ID (never its name).
 *
 * Courier-service-provider accounts: the account is itself a courier booking office, and each of its pickup
 * locations is one of its own sellers. On the Full details label for these accounts:
 *   - "Seller"                   = the pickup location chosen for that shipment (name, address, contact number)
 *   - "Courier Service Provider" = the account's business name + its default pickup warehouse (in place of the
 *                                  "Pickup / Return Address" block)
 * Only these two printed blocks change. Barcodes, AWB, the booking, and the pickup / return address the courier
 * works with are untouched. Every other account keeps the standard label.
 */
export const COURIER_PROVIDER_LABEL_ORGS = new Set<string>([
  "org_mxf45tu9ucxd20e1yckeaqdt", // AK SUPERFAST COURIER SERVICE (owner 2026-12-10)
]);
