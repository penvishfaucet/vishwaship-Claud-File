import type { Metadata, Viewport } from "next";
import "@/styles/vs-site.css";
import "@/styles/app.css";
import "@/styles/support.css";
import "@/styles/brand.css";
import "@/styles/tracking.css";
import "@/styles/order-summary.css";
import "@/styles/order-panels.css";
import "@/styles/parcel-photos.css";
import "@/styles/cod-remittance.css";
import "@/styles/mobile.css";
import "@/styles/route-transition.css";
import "@/styles/app-mode.css";
import "@/styles/parcel-size.css";
import "@/styles/rahul.css";
import "@/styles/hr.css";
import "@/styles/full-width.css";
import { Suspense } from "react";
import { TableScroll } from "@/components/TableScroll";
import { RouteTransition } from "@/components/RouteTransition";
import { AppModeMark } from "@/components/app/AppModeMark";
import { AppUpdate } from "@/components/app/AppPanel";
import { BRAND, DEFAULT_DESCRIPTION, TAGLINE, siteUrl } from "@/lib/seo";
/*
 * Archivo (the site font, owner reference 2026-11-23) is loaded with a plain Google Fonts stylesheet link instead of
 * next/font/google, so builds never need to download fonts (that step failed under Turbopack and can
 * fail on hosting build servers). --font-roboto is set in app.css.
 */
/**
 * Site-wide search and link-preview tags. metadataBase = APP_URL (vishwaship.com) so canonical, og:url and the share
 * image are absolute links on the main domain even when the page is opened on vishwaship.in. Verification codes for
 * Google Search Console / Bing Webmaster Tools can be set as GOOGLE_SITE_VERIFICATION / BING_SITE_VERIFICATION
 * (only needed when the domain is not verified through DNS).
 */
export function generateMetadata(): Metadata {
  const title = `${BRAND} — ${TAGLINE}`;
  const google = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  const bing = process.env.BING_SITE_VERIFICATION?.trim();
  return {
    metadataBase: new URL(siteUrl()),
    title,
    description: DEFAULT_DESCRIPTION,
    applicationName: BRAND,
    authors: [{ name: BRAND }],
    publisher: BRAND,
    category: "logistics",
    icons: { icon: [{ url: "/favicon.ico", sizes: "any" }, { url: "/favicon.png", type: "image/png" }], apple: "/icon-192.png" },
    // installed app on iPhone (Add to Home Screen): full screen, Vishwaship name, dark status bar text area
    appleWebApp: { capable: true, title: "Vishwaship", statusBarStyle: "default" },
    formatDetection: { telephone: false },
    // Open Graph / X tags are set per page (pageMeta in src/lib/seo.ts), so online stores under /s/ keep their own previews.
    robots: { index: true, follow: true, googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 } },
    verification: { ...(google ? { google } : {}), ...(bing ? { other: { "msvalidate.01": bing } } : {}) },
  };
}

// viewportFit cover: the installed app uses the whole screen (notch / home bar areas are padded in CSS with safe-area insets)
export const viewport: Viewport = { themeColor: "#13214a", width: "device-width", initialScale: 1, viewportFit: "cover" };

/**
 * Installed app (owner 2026-12-14): an older Android app that opens the home page goes straight to the portal, and so
 * does an iPhone Home Screen icon added from the home page or /download-app (owner 2026-12-15, iPhone install).
 * Marks <html class="app-mode"> before the first paint when the site runs as the
 * installed app (Android app, Add to Home Screen, desktop app window), so app-only styles never flash; then registers
 * the service worker (/sw.js: install, offline page, notifications).
 * Also remembers the Android app's version: app 2.2.1+ opens /api/app/open/?appv=<code>, which sets the vs_appv cookie;
 * 2.2.0 opened /portal/?source=app&appv=12 (vs-appv here); app 2.1.0
 * (code 11) sent no appv, so an Android-app visit without one counts as 11. AppUpdate compares it with the APK on the site.
 */
const APP_MODE = `(function(){try{var sa=window.matchMedia&&matchMedia("(display-mode: standalone)").matches||navigator.standalone===true;if((document.referrer.indexOf("android-app://in.vishwaship.app")===0||sa)&&(location.pathname==="/"||location.pathname.indexOf("/download-app")===0)){location.replace("/portal/?source=app");return}}catch(e){}try{var m=window.matchMedia&&(matchMedia("(display-mode: standalone)").matches||matchMedia("(display-mode: minimal-ui)").matches)||navigator.standalone===true||document.referrer.indexOf("android-app://")===0||/[?&]source=app\\b/.test(location.search);
if(m){try{sessionStorage.setItem("vs-app","1")}catch(e){}}try{var av=(location.search.match(/[?&]appv=(\\d+)/)||[])[1];if(av)localStorage.setItem("vs-appv",av);else if(document.referrer.indexOf("android-app://in.vishwaship.app")===0&&!localStorage.getItem("vs-appv"))localStorage.setItem("vs-appv","11")}catch(e){}if(m||sessionStorage.getItem("vs-app")==="1")document.documentElement.classList.add("app-mode")}catch(e){}
addEventListener("beforeinstallprompt",function(e){if(location.pathname.indexOf("/portal")!==0&&location.pathname.indexOf("/download-app")!==0)return;e.preventDefault();window.__vsInstall=e;dispatchEvent(new Event("vs-install-ready"))});
if("serviceWorker" in navigator&&location.protocol==="https:"||location.hostname==="localhost"){window.addEventListener("load",function(){navigator.serviceWorker&&navigator.serviceWorker.register("/sw.js",{scope:"/"}).catch(function(){})})}})();`;

/**
 * A tab opened before a deploy still points at the old /_next/static files, which the new build no longer has: the
 * page shows but nothing can be typed or clicked (owner 2026-12-12, rate calculator). When such a file fails to load,
 * reload the page once so it gets the new build; at most once a minute, so a real outage never loops.
 */
const STALE_RELOAD = `(function(){var K="vs-stale-reload";function go(){try{var t=+sessionStorage.getItem(K)||0;if(Date.now()-t<60000)return;sessionStorage.setItem(K,String(Date.now()))}catch(e){}location.reload()}
window.addEventListener("error",function(e){var t=e&&e.target;var u=t&&(t.src||t.href)||"";if(u.indexOf("/_next/static/")>-1&&(t.tagName==="SCRIPT"||t.tagName==="LINK"))go()},true);
window.addEventListener("unhandledrejection",function(e){var r=e&&e.reason;var m=(r&&(r.name+" "+r.message))||"";if(/ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(m))go()})})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: STALE_RELOAD }} />
        <script dangerouslySetInnerHTML={{ __html: APP_MODE }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wght@300;400;500;600;700;800;900&display=swap" />
      </head>
      <body>{children}<AppModeMark />
        <AppUpdate /><TableScroll /><Suspense fallback={null}><RouteTransition /></Suspense></body>
    </html>
  );
}
