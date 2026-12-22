"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { StoreLoaderArt, type StoreLoaderKind } from "./StoreLoaderArt";

/**
 * Branded "buffering" transition between pages / tabs (owner request 2026-12-07).
 * Click any internal link (e.g. Orders → COD Remittance) → an orange progress bar runs along the top at once and,
 * if the next page is not ready within ~half a second, a Vishwaship buffering card covers the page area (#main), so the
 * sidebar and header stay in place. When the new page arrives it fades/slides in. Mounted once in the root layout.
 */
// Speed (2026-12-17): the card used to appear after 120 ms and then stay at least 450 ms + fade, so pages that were ready
// in 0.2-0.4 s were only seen after ~0.9 s. Now it is for slow pages only and never holds back a page that is ready.
const SHOW_OVERLAY_AFTER = 500; // ms — normal navigations only show the bar
const GIVE_UP = 15000; // ms — never leave the overlay stuck

type Rect = { top: number; left: number; width: number; height: number };
/** On an online store page: the merchant's chosen animation, colour and logo (from <span data-sf-loader> in StoreShell). */
type StoreLook = { kind: StoreLoaderKind; color: string; logo: string | null; icon: string | null; name: string };

function storeLook(): StoreLook | null {
  const el = document.querySelector<HTMLElement>("[data-sf-loader]");
  if (!el) return null;
  const k = el.dataset.sfLoader as StoreLoaderKind;
  return { kind: ["bar", "spinner", "dots", "logo", "none"].includes(k) ? k : "bar", color: el.dataset.sfColor || "#333", logo: el.dataset.sfLogo || null, icon: el.dataset.sfIcon || null, name: el.dataset.sfName || "" };
}

function isInternalNav(e: MouseEvent): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || a.hasAttribute("download") || a.dataset.noTransition !== undefined) return null;
  // a button inside a link (a cross, a copy icon) does its own thing and opens no page
  const b = (e.target as Element).closest("button,[role=button]");
  if (b && b !== a && a.contains(b)) return null;
  if (a.target && a.target !== "_self") return null;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin) return null;
  if (url.pathname === location.pathname && url.search === location.search) return null; // same page / hash link
  if (/\.(pdf|csv|xlsx?|zip|png|jpe?g|webp)$/i.test(url.pathname) || url.pathname.startsWith("/api/")) return null;
  return url.pathname + url.search;
}

function mainRect(): Rect | null {
  const m = document.getElementById("main");
  if (!m) return null;
  const r = m.getBoundingClientRect();
  const top = Math.max(r.top, 0);
  const height = Math.min(r.bottom, innerHeight) - top;
  if (r.width < 200 || height < 160) return null;
  return { top, left: r.left, width: r.width, height };
}

export function RouteTransition() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [bar, setBar] = useState<"idle" | "run" | "done">("idle");
  const [overlay, setOverlay] = useState<{ rect: Rect | null; leaving: boolean } | null>(null);
  const [store, setStore] = useState<StoreLook | null>(null);
  const t = useRef({ show: 0, give: 0, hide: 0, bar: 0, active: false });
  /** the page on screen (path + query), to tell a real back/forward from a hash link */
  const here = useRef("");

  useEffect(() => {
    const clear = () => { clearTimeout(t.current.show); clearTimeout(t.current.give); clearTimeout(t.current.hide); clearTimeout(t.current.bar); };
    const start = () => {
      clear();
      t.current.active = true;
      const look = storeLook();
      setStore(look);
      setOverlay(null);
      if (look?.kind === "none") { t.current.give = window.setTimeout(() => finish(false), GIVE_UP); return; }
      setBar("run");
      // the "Top line" store animation is the bar alone
      if (look?.kind !== "bar") t.current.show = window.setTimeout(() => setOverlay({ rect: mainRect(), leaving: false }), SHOW_OVERLAY_AFTER);
      t.current.give = window.setTimeout(() => finish(false), GIVE_UP);
    };
    const onClick = (e: MouseEvent) => { if (isInternalNav(e)) start(); };
    // a hash link (#calculator) fires popstate too, without a new page: only a change of page starts the transition,
    // else the buffering card covered the page until GIVE_UP (seen on /signup/ 2026-12-14)
    const onPop = () => { if (location.pathname + location.search !== here.current) start(); };
    // capture phase: Next's <Link> calls preventDefault() in its own onClick (it navigates client-side), so a bubble
    // listener would see every Link click as cancelled. Links that open something in place (a drawer, a modal) instead
    // of navigating carry data-no-transition.
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPop);
    (window as unknown as { __vsFinish?: (animate: boolean) => void }).__vsFinish = finish;
    function finish(animate: boolean) {
      if (!t.current.active) return;
      t.current.active = false;
      clearTimeout(t.current.show); clearTimeout(t.current.give);
      setBar("done");
      t.current.bar = window.setTimeout(() => setBar("idle"), 450);
      setOverlay((o) => (o ? { ...o, leaving: true } : null));
      t.current.hide = window.setTimeout(() => setOverlay(null), 130);
      if (animate) enterAnimation();
    }
    return () => { document.removeEventListener("click", onClick, true);window.removeEventListener("popstate", onPop); clear(); };
  }, []);

  // new page committed → finish
  useEffect(() => {
    here.current = location.pathname + location.search;
    (window as unknown as { __vsFinish?: (animate: boolean) => void }).__vsFinish?.(true);
  }, [pathname, search]);

  return (
    <>
      <div className={`vs-rt-bar ${bar}${store ? " sfl" : ""}`} style={store ? ({ "--sl": store.color } as React.CSSProperties) : undefined} aria-hidden />
      {overlay && store && (
        <div className={`vs-rt-overlay sfl${overlay.leaving ? " leaving" : ""}${overlay.rect ? "" : " full"}`} style={overlay.rect ?? undefined} role="status" aria-label="Loading">
          <StoreLoaderArt kind={store.kind} color={store.color} logo={store.logo} icon={store.icon} name={store.name} />
        </div>
      )}
      {overlay && !store && (
        <div className={`vs-rt-overlay${overlay.leaving ? " leaving" : ""}${overlay.rect ? "" : " full"}`} style={overlay.rect ?? undefined} role="status" aria-live="polite">
          <div className="vs-rt-card">
            <div className="vs-rt-spin">
              <svg viewBox="0 0 64 64" aria-hidden><circle className="trk" cx="32" cy="32" r="28" /><circle className="arc" cx="32" cy="32" r="28" /></svg>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/logo-icon.png" alt="" width={34} height={34} />
            </div>
            <div className="vs-rt-txt">Loading<span className="vs-rt-dots"><i>.</i><i>.</i><i>.</i></span></div>
            <div className="vs-rt-sk" aria-hidden><span /><span /><span /></div>
          </div>
        </div>
      )}
    </>
  );
}

function enterAnimation() {
  const m = document.getElementById("main");
  if (!m || !m.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  m.animate([{ opacity: .4, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 160, easing: "cubic-bezier(.2,.7,.2,1)" });
}
