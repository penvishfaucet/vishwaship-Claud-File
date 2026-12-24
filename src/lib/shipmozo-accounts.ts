/**
 * Two Shipmozo accounts (owner 2026-12-24): the first one ("shipmozo", codes VISW001B2C / VISW002B2B) and a second one with
 * better rates ("shipmozo_plus" = Shipmozo Plus, codes VPLUS01B2C / VPLUS02B2B). Same API, but separate keys, margin,
 * warehouses, wallet and panel login, so each is a partner of its own everywhere.
 */
export const SHIPMOZO_ADAPTERS = ["shipmozo", "shipmozo_plus"] as const;
export type ShipmozoAccount = (typeof SHIPMOZO_ADAPTERS)[number];
export const SHIPMOZO_NAME: Record<ShipmozoAccount, string> = { shipmozo: "Shipmozo", shipmozo_plus: "Shipmozo Plus" };
export const isShipmozo = (adapter: string | null | undefined): adapter is ShipmozoAccount => (SHIPMOZO_ADAPTERS as readonly string[]).includes(adapter ?? "");
