"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import NextLink from "next/link";
import { crmHref } from "@/lib/crm-paths";

/** Every in-app link, opened on its Sales360 screen. */
export function CrmLink({ href, ...p }: Omit<React.ComponentProps<typeof NextLink>, "href"> & { href: string }) { return <NextLink href={crmHref(href)} {...p} />; }
const Link = CrmLink;

/** Small shared pieces of the CRM app: API calls, data hook, sheet, tiles, formatting. */
export type Me = { id: string; name: string; role: "owner" | "manager" | "executive" | "finance" };
export const isAdmin = (m: Me) => m.role === "owner" || m.role === "manager";

export class ApiErr extends Error {}
export async function get<T = any>(view: string, params: Record<string, string | number | undefined | null> = {}): Promise<T> {
  const q = new URLSearchParams({ v: view });
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, String(v));
  const r = await fetch(`/api/crm/?${q}`, { credentials: "include", cache: "no-store" });
  if (r.status === 401) { location.href = `/crm/login/?next=${encodeURIComponent(location.pathname + location.search)}`; throw new ApiErr("Please sign in"); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiErr(j?.error?.message ?? "Could not load. Check your internet and try again.");
  return j as T;
}
export async function post<T = any>(body: Record<string, unknown>): Promise<T> {
  let r: Response;
  try { r = await fetch("/api/crm/", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); }
  catch { throw new ApiErr("No internet connection — nothing was saved. Please try again."); }
  if (r.status === 401) { location.href = `/crm/login/?next=${encodeURIComponent(location.pathname + location.search)}`; throw new ApiErr("Please sign in"); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiErr(j?.error?.message ?? "Could not save. Please try again.");
  return j as T;
}

export function useView<T = any>(view: string | null, params: Record<string, string | number | undefined | null> = {}, every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!view);
  const key = view ? `${view}?${JSON.stringify(params)}` : "";
  const seq = useRef(0);
  const load = useCallback(async (quiet = false) => {
    if (!view) return;
    const n = ++seq.current;
    if (!quiet) setLoading(true);
    try { const d = await get<T>(view, params); if (n === seq.current) { setData(d); setErr(null); } }
    catch (e) { if (n === seq.current) setErr((e as Error).message); }
    finally { if (n === seq.current) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { setData(null); void load(); }, [load]);
  useEffect(() => {
    if (!every) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(true); }, every);
    return () => clearInterval(t);
  }, [load, every]);
  return { data, err, loading, reload: () => load(true) };
}

// ---------------- toast ----------------
const ToastCtx = createContext<(m: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastHost({ children }: { children: React.ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null);
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = useCallback((m: string) => { setMsg(m); clearTimeout(t.current); t.current = setTimeout(() => setMsg(null), 3200); }, []);
  return <ToastCtx.Provider value={show}>{children}{msg && <div className="ca-toast" role="status">{msg}</div>}</ToastCtx.Provider>;
}

/** Runs an action with a busy flag; errors become a toast (nothing is half-saved: the server rejects the whole call). */
export function useAct() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
    setBusy(true);
    try { const r = await fn(); if (ok) toast(ok); return r; }
    catch (e) { toast((e as Error).message); return undefined; }
    finally { setBusy(false); }
  }, [toast]);
  return { busy, run };
}

// ---------------- pieces ----------------
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="ca-sheet-bg" onClick={onClose}>
      <div className="ca-sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="ca-row sp"><h2>{title}</h2><button className="ca-btn l sm" onClick={onClose} aria-label="Close">✕</button></div>
        {children}
      </div>
    </div>
  );
}
export function Tile({ c }: { c: { label: string; value: string; href?: string; tone?: string; hint?: string } }) {
  const body = (<><div className="v">{c.value}</div><div className="l">{c.label}</div>{c.hint && <div className="h">{c.hint}</div>}</>);
  return c.href ? <Link href={c.href} className={`ca-tile ${c.tone ?? ""}`}>{body}</Link> : <div className={`ca-tile ${c.tone ?? ""}`}>{body}</div>;
}
export function Tag({ tone, children, title }: { tone?: string; children: React.ReactNode; title?: string }) {
  return <span className={`ca-tag ${tone ?? ""}`} title={title}>{children}</span>;
}
export function Loading({ err, reload }: { err?: string | null; reload?: () => void }) {
  if (err) return <div className="ca-err">{err} {reload && <button className="ca-btn l sm" onClick={reload}>Retry</button>}</div>;
  return <div className="ca-empty">Loading…</div>;
}
export function Empty({ children }: { children: React.ReactNode }) { return <div className="ca-empty">{children}</div>; }
export function Chips<T extends string>({ items, value, onChange }: { items: ReadonlyArray<{ key: T; label: string; n?: number }>; value: T | string; onChange: (k: T) => void }) {
  return (
    <div className="ca-chips">
      {items.map((x) => <button key={x.key} className={`ca-chip ${value === x.key ? "on" : ""}`} onClick={() => onChange(x.key)}>{x.label}{x.n != null ? ` · ${x.n}` : ""}</button>)}
    </div>
  );
}
export const SOURCE_TAG: Record<string, { label: string; tone: string; title: string }> = {
  verified: { label: "Verified", tone: "green", title: "Recorded by WhatsApp / the system — not typed by staff" },
  manual: { label: "Staff reported", tone: "orange", title: "Entered by the salesperson" },
  system: { label: "System", tone: "blue", title: "Created automatically by the CRM" },
  ai: { label: "AI", tone: "grey", title: "AI suggestion" },
};
export function Source({ s }: { s: string }) { const x = SOURCE_TAG[s] ?? SOURCE_TAG.manual; return <Tag tone={x.tone} title={x.title}>{x.label}</Tag>; }

// ---------------- formatting (IST) ----------------
const TZ = "Asia/Kolkata";
export const fmtT = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) : "—");
export const fmtD = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleDateString("en-IN", { timeZone: TZ, day: "2-digit", month: "short", year: "numeric" }) : "—");
export const fmtTime = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleTimeString("en-IN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: true }) : "—");
export function ago(d: string | Date | null | undefined, now = Date.now()) {
  if (!d) return "never";
  const m = Math.round((now - new Date(d).getTime()) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ${m % 60} min ago`;
  return `${Math.floor(m / 1440)} d ago`;
}
export const until = (d: string | Date | null | undefined, now = Date.now()) => {
  if (!d) return "";
  const m = Math.round((new Date(d).getTime() - now) / 60_000);
  if (m < 0) return `overdue ${ago(d, now).replace(" ago", "")}`;
  if (m < 60) return `in ${m} min`;
  if (m < 1440) return `in ${Math.floor(m / 60)} h`;
  return `in ${Math.floor(m / 1440)} d`;
};
export const mins = (m: number | null | undefined) => (m == null ? "—" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);
export const rupees = (paise: number | null | undefined) => `₹${Math.round(Number(paise ?? 0) / 100).toLocaleString("en-IN")}`;
export const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((x) => x[0]?.toUpperCase() ?? "").join("") || "?";
/** datetime-local value in IST for an input. */
export function istInputValue(d: Date) { return new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16); }
/** datetime-local (IST) → ISO. */
export function fromIstInputValue(v: string) { return v ? new Date(`${v}:00+05:30`).toISOString() : ""; }

export const QUALITY_TONE: Record<string, string> = { hot: "red", warm: "orange", cold: "blue" };
export const STAGE_TONE: Record<string, string> = { new: "blue", potential: "grey", follow_up: "orange", interested: "green", recharge_pending: "orange", converted: "green", closed: "grey" };
