"use client";
/**
 * Installed-app helpers for the browser (owner 2026-12-14): install prompt, app mode, push notifications on/off.
 * The service worker itself is /sw.js (src/app/sw.js/route.ts); the server side is src/server/push/web-push.ts.
 */

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
declare global { interface Window { __vsInstall?: InstallEvent | null } }

export const isAppMode = () => {
  if (typeof document === "undefined") return false;
  if (document.documentElement.classList.contains("app-mode")) return true;
  try { return sessionStorage.getItem("vs-app") === "1"; } catch { return false; }
};
export const isIos = () => typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);
export const isAndroid = () => typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);

/** Chrome / Edge / Android: the browser's own "Install app" dialog, when it is offered. */
export const canPromptInstall = () => typeof window !== "undefined" && !!window.__vsInstall;
export async function promptInstall(): Promise<boolean> {
  const e = window.__vsInstall;
  if (!e) return false;
  window.__vsInstall = null;
  await e.prompt();
  return (await e.userChoice).outcome === "accepted";
}

export type PushState = "unsupported" | "needs-install" | "denied" | "off" | "on";

const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isAppMode() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

function keyBytes(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Asks the phone for permission, subscribes and tells the server. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return pushState();
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return perm === "denied" ? "denied" : "off";
  const reg = (await navigator.serviceWorker.getRegistration("/")) ?? (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));
  await navigator.serviceWorker.ready;
  const r = await fetch("/api/portal/push/", { credentials: "include" });
  if (!r.ok) throw new Error("Could not reach Vishwaship. Please try again.");
  const { publicKey } = (await r.json()) as { publicKey: string };
  let sub = await reg.pushManager.getSubscription();
  // a subscription made with another key (e.g. an old test) cannot receive our pushes: replace it
  if (sub && sub.options.applicationServerKey) {
    const cur = new Uint8Array(sub.options.applicationServerKey);
    const want = keyBytes(publicKey);
    if (cur.length !== want.length || cur.some((b, i) => b !== want[i])) { await sub.unsubscribe(); sub = null; }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  const save = await fetch("/api/portal/push/", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
  if (!save.ok) {
    const j = (await save.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(j.error?.message ?? "Could not turn notifications on. Please try again.");
  }
  try { localStorage.setItem("vs-push", "on"); } catch { /* ignore */ }
  return "on";
}

export async function disablePush(): Promise<PushState> {
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await fetch("/api/portal/push/", { method: "DELETE", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  try { localStorage.setItem("vs-push", "off"); } catch { /* ignore */ }
  return "off";
}

/** Stay signed in: extend the customer's sign-in while they use the portal (at most every 6 hours). */
export function keepSignedIn() {
  try {
    const last = Number(localStorage.getItem("vs-keepalive") || 0);
    if (Date.now() - last < 6 * 3600_000) return;
    localStorage.setItem("vs-keepalive", String(Date.now()));
  } catch { /* storage blocked: still extend */ }
  fetch("/api/portal/app/keepalive/", { method: "POST", credentials: "include" }).catch(() => {});
}
