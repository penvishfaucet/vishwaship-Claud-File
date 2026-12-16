"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/** Calls to the guided-work API. A save is only "saved" when the server says so; a lost connection is shown as that. */
export class FlowErr extends Error { constructor(m: string, readonly offline = false, readonly code = "") { super(m); } }
const signIn = () => { location.href = `/crm/login/?next=${encodeURIComponent(location.pathname + location.search)}`; };

async function read<T>(r: Response, fallback: string): Promise<T> {
  if (r.status === 401) { signIn(); throw new FlowErr("Please sign in again. What you typed is kept on this phone"); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new FlowErr(j?.error?.message ?? fallback, r.status >= 502, j?.error?.code ?? "");
  if (!j) throw new FlowErr(fallback, true);
  return j as T;
}
export async function flowGet<T>(v: string, params: Record<string, string | undefined> = {}): Promise<T> {
  const q = new URLSearchParams({ v });
  for (const [k, x] of Object.entries(params)) if (x) q.set(k, x);
  let r: Response;
  try { r = await fetch(`/api/crm/flow/?${q}`, { credentials: "include", cache: "no-store" }); } catch { throw new FlowErr("No internet connection", true); }
  return read<T>(r, "Could not load. Please try again");
}
export async function flowPost<T = { ok: true }>(body: Record<string, unknown> | FormData, keepalive = false): Promise<T> {
  const form = body instanceof FormData;
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), form ? 120_000 : 30_000);
  let r: Response;
  try {
    r = await fetch("/api/crm/flow/", { method: "POST", credentials: "include", keepalive, signal: stop.signal, ...(form ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  } catch { throw new FlowErr("No internet connection. Not saved yet", true); } finally { clearTimeout(t); }
  return read<T>(r, "Not saved. Please try again");
}

export function useFlow<T>(v: string | null, params: Record<string, string | undefined> = {}, every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const key = v ? `${v}?${JSON.stringify(params)}` : "";
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!v) return;
    const n = ++seq.current;
    try { const d = await flowGet<T>(v, params); if (n === seq.current) { setData(d); setErr(null); } } catch (e) { if (n === seq.current) setErr((e as Error).message); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { setData(null); setErr(null); void load(); }, [load]);
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible") void load(); };
    const t = every ? setInterval(tick, every) : undefined;
    window.addEventListener("online", tick);
    return () => { clearInterval(t); window.removeEventListener("online", tick); };
  }, [load, every]);
  return { data, err, reload: load };
}

// ---------------- drafts (kept on this phone until saved; cleared on logout) ----------------
const PRE = "crm2-draft:";
/** What is filled in but not saved yet. `key` makes pressing Save twice, or retrying after lost internet, count once. */
export type Draft = { key: string; result: string; said: string; remark: string; voice: boolean; preset: string; at: string; quality: string; asked: string; dialed: boolean; t: number };
export const newKey = () => `${Date.now().toString(36)}-${Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, "0")).join("")}`;
export const emptyDraft = (): Draft => ({ key: newKey(), result: "", said: "", remark: "", voice: false, preset: "", at: "", quality: "", asked: "", dialed: false, t: Date.now() });
export function loadDraft(user: string, lead: string): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(`${PRE}${user}:${lead}`) ?? "null") as Draft | null;
    if (d?.key && Date.now() - d.t < 7 * 86400_000) return { ...emptyDraft(), ...d };
  } catch { /* private mode */ }
  return emptyDraft();
}
export function keepDraft(user: string, lead: string, d: Draft | null) {
  try { if (d) localStorage.setItem(`${PRE}${user}:${lead}`, JSON.stringify({ ...d, t: Date.now() })); else localStorage.removeItem(`${PRE}${user}:${lead}`); } catch { /* private mode */ }
}
/** Logout: no customer information stays on the phone. */
export function clearDrafts() {
  try {
    for (const s of [localStorage, sessionStorage]) for (const k of Object.keys(s)) if (k.startsWith(PRE) || k.startsWith("s3-draft:")) s.removeItem(k);
  } catch { /* private mode */ }
}
export const hasText = (d: Draft) => !!(d.result || d.remark.trim() || d.said || d.preset || d.at);
