"use client";
import { useSyncExternalStore } from "react";

/**
 * The running Start Work (owner 2026-12-26): it goes on until the person presses Pause. Kept on the phone, so another
 * screen, a lost connection or a closed app changes nothing: the work opens again at the same lead.
 */
export type WorkSession = {
  /** Box, inner box, search … the leads were taken from. */ from: string;
  /** Opens the same leads in the same order. */ href: string;
  /** The lead that is open now. */ id: string; name: string; n: number; total: number; label: string; paused: boolean;
};
const key = (uid: string) => `s3-work:${uid}`;
const EV = "s3-work";
/** Admin's CRM, and a customer account's own CRM (owner and staff). */
const HOMES = ["/admin/sales360/simple/", "/portal/crm/", "/client-crm/"];
const has = () => typeof window !== "undefined";

function raw(uid: string) { try { return has() ? localStorage.getItem(key(uid)) : null; } catch { return null; } }
function parse(s: string | null): WorkSession | null {
  try { const w = s ? (JSON.parse(s) as WorkSession) : null; return w && typeof w.id === "string" && HOMES.some((h) => w.href?.startsWith(`${h}?`)) ? w : null; } catch { return null; }
}
export const readWork = (uid: string) => parse(raw(uid));
export function saveWork(uid: string, w: WorkSession | null) {
  try { if (w) localStorage.setItem(key(uid), JSON.stringify(w)); else localStorage.removeItem(key(uid)); } catch { /* private mode */ }
  window.dispatchEvent(new Event(EV));
}
function subscribe(f: () => void) {
  window.addEventListener(EV, f); window.addEventListener("storage", f); // storage = another tab
  return () => { window.removeEventListener(EV, f); window.removeEventListener("storage", f); };
}
export function useWork(uid: string): WorkSession | null {
  return parse(useSyncExternalStore(subscribe, () => raw(uid), () => null));
}
/** Where to go on after a break: the open lead, else the next one of the old order that is still in the list. */
export function placeOf(order: string[], id: string, have: string[]): number {
  for (let i = Math.max(0, order.indexOf(id)); i < order.length; i++) { const at = have.indexOf(order[i]); if (at >= 0) return at; }
  return 0;
}
