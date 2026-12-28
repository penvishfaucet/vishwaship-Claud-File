"use client";
import { createContext, useContext } from "react";

/**
 * The same CRM screens serve Admin → Sales360 and a customer account's own CRM (owner 2026-12-29). This says which one
 * is open: its addresses, and client = the customer's version. Without a provider everything is Admin's, as before.
 */
export type CrmEnv = { client: boolean; /** One-tap calls, moves, Excel. */ simpleApi: string; /** Assign, notes, follow-ups. */ api: string; /** The boxes. */ home: string; /** + lead id + "/" */ leadBase: string };
const ADMIN: CrmEnv = { client: false, simpleApi: "/api/admin/sales360/simple/", api: "/api/admin/sales360", home: "/admin/sales360/simple/", leadBase: "/admin/sales360/lead/" };
const Ctx = createContext<CrmEnv>(ADMIN);
export const useCrmEnv = () => useContext(Ctx);
export function CrmEnvProvider({ value, children }: { value: CrmEnv; children: React.ReactNode }) { return <Ctx.Provider value={value}>{children}</Ctx.Provider>; }
