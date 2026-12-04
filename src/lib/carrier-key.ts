/**
 * One key per courier, whichever courier partner it was booked through: the adapters prefix couriers they do not know
 * by name ("sm-", "sr-", "vl-", "sx-"); known couriers already share a code (e.g. "delhivery", "blue-dart").
 */
export const carrierKey = (code: string) => String(code ?? "").replace(/^(sm|sr|vl|sx)-/, "");
