/**
 * GET /sw.js — the service worker for the installable Vishwaship app (owner 2026-12-14).
 * - Makes the site installable (Android "Install app", iPhone "Add to Home Screen", desktop Chrome / Edge).
 * - Shows push notifications (src/server/push/web-push.ts) and opens the right page when one is tapped.
 * - Speeds the app up: the build's hashed files (/_next/static/) are kept on the phone; pages are always loaded fresh
 *   from the server (never stale prices, wallet or orders) and a friendly "You're offline" page shows without internet.
 * Served from a route (not /public) so it is never cached by the host's CDN: phones pick up a new version at once.
 */
// dynamic, so the host never puts a long CDN cache on it (static routes get s-maxage = 1 year there)
export const dynamic = "force-dynamic";

const VERSION = new Date().toISOString();

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline — Vishwaship</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f8fc;color:#13214a;text-align:center;padding:24px;box-sizing:border-box}
.c{max-width:340px}img{width:84px;height:84px;border-radius:20px;box-shadow:0 8px 24px rgba(19,33,74,.15)}h1{font-size:22px;margin:18px 0 8px}p{color:#56607a;line-height:1.5;margin:0 0 20px}
button{background:#C94A0A;color:#fff;border:0;border-radius:12px;padding:14px 22px;font-size:16px;font-weight:600;width:100%}</style></head>
<body><div class="c"><img src="/icon-192.png" alt=""><h1>You're offline</h1><p>Please check your internet connection. Your orders and wallet are safe — the app will reload as soon as you are back online.</p>
<button onclick="location.reload()">Try again</button></div><script>addEventListener("online",function(){location.reload()})</script></body></html>`;

const SW = `/* Vishwaship app service worker ${VERSION} */
const STATIC = "vs-static-v1";
const ASSETS = "vs-assets-v1";
const OFFLINE = "vs-offline-v1";
const OFFLINE_HTML = ${JSON.stringify(OFFLINE_HTML)};

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(OFFLINE).then((c) => Promise.all([
    c.put("/__offline", new Response(OFFLINE_HTML, { headers: { "content-type": "text/html; charset=utf-8" } })),
    c.add("/icon-192.png").catch(() => {}),
  ])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keep = [STATIC, ASSETS, OFFLINE];
    for (const k of await caches.keys()) if (!keep.includes(k)) await caches.delete(k);
    // keep the build cache small: drop the oldest files beyond 400
    const c = await caches.open(STATIC); const ks = await c.keys();
    for (const r of ks.slice(0, Math.max(0, ks.length - 400))) await c.delete(r);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // pages: always from the server; offline page when there is no internet
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => caches.match("/__offline")));
    return;
  }
  // the build's files never change (their names carry a hash): phone copy first
  if (url.pathname.startsWith("/_next/static/") && location.hostname !== "localhost") {
    e.respondWith(caches.open(STATIC).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
    return;
  }
  // icons, logos, courier logos: phone copy at once, refreshed in the background
  if (/^\\/(brand|couriers)\\//.test(url.pathname) || /^\\/(icon-|badge-|favicon)/.test(url.pathname)) {
    e.respondWith(caches.open(ASSETS).then(async (c) => {
      const hit = await c.match(req);
      const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
  }
});

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : "" }; }
  const title = d.title || "Vishwaship";
  // Vishwaship CRM app: tag "crm:<category>:<id>" — open CRM windows also play the category's sound
  const crm = typeof d.tag === "string" && d.tag.indexOf("crm:") === 0;
  // the owner's "talk to this customer now" alert: stays until touched, long vibration (the Android app adds its own ring)
  const owner = typeof d.tag === "string" && d.tag.indexOf("owner:alert:") === 0;
  e.waitUntil((async () => {
    if (crm) {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of wins) { try { if (/^\\/(crm|admin)\\//.test(new URL(w.url).pathname)) w.postMessage({ type: "crm-push", category: d.tag.split(":")[1] || "", title, body: d.body || "", url: d.url || "/crm/" }); } catch (_) {} }
    }
    // the test on Admin → App Notifications waits for this: the push did reach the phone
    if (owner) for (const w of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) { try { w.postMessage({ type: "owner-push", tag: d.tag }); } catch (_) {} }
    await self.registration.showNotification(title, {
      body: d.body || "", icon: crm ? "/crm-icon-192.png" : "/icon-192.png", badge: "/badge-96.png", tag: d.tag || undefined,
      ...(owner ? { requireInteraction: true, renotify: true } : {}),
      data: { url: d.url || (crm ? "/crm/" : "/portal/alerts/") }, vibrate: owner ? [700, 300, 700, 300, 700, 1000, 700, 300, 700, 300, 700] : crm && /:(escalation|instruction|overdue):/.test(d.tag) ? [200, 80, 200, 80, 200] : [120, 60, 120],
    });
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  let target = "/portal/alerts/";
  try { const u = new URL((e.notification.data && e.notification.data.url) || target, location.origin); if (u.origin === location.origin) target = u.pathname + u.search + u.hash; } catch (_) {}
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === location.origin && "focus" in w) { await w.focus(); if ("navigate" in w) return w.navigate(target); return; }
    }
    return self.clients.openWindow(target);
  })());
});

// a new browser subscription (the old one expired): tell the server
self.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil((async () => {
    // customer portal and the staff CRM app share this worker: re-register with whichever is signed in
    for (const api of ["/api/portal/push/", "/api/crm/push/"]) {
      try {
        const r = await fetch(api, { credentials: "include" }); if (!r.ok) continue;
        const { publicKey } = await r.json();
        const pad = "=".repeat((4 - publicKey.length % 4) % 4); const raw = atob((publicKey + pad).replace(/-/g, "+").replace(/_/g, "/"));
        const key = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
        const sub = (await self.registration.pushManager.getSubscription()) || (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
        await fetch(api, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
      } catch (_) {}
    }
  })());
});
`;

export function GET() {
  return new Response(SW, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-cache, no-store, must-revalidate",
      "service-worker-allowed": "/",
    },
  });
}
