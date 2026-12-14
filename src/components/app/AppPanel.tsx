"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BellOff, BellRing, Check, Download, Share, Smartphone, SquarePlus, X } from "lucide-react";
import { ANDROID_RELEASE } from "@/lib/android-release";
import { type PushState, canPromptInstall, disablePush, enablePush, isAndroid, isAppMode, isIos, keepSignedIn, promptInstall, pushState } from "./app-client";

/** APK for phones without the Play Store listing (src/lib/android-release.ts). */
const APK_PAGE = "/download-app/";

function useAppStatus() {
  const [app, setApp] = useState(false);
  const [canInstall, setCanInstall] = useState(false);
  const [push, setPush] = useState<PushState | null>(null);
  // phone type is known only in the browser (after the first render), so server and phone render the same HTML
  const [os, setOs] = useState<"ios" | "android" | "other" | null>(null);
  const refresh = useCallback(() => {
    setOs(isIos() ? "ios" : isAndroid() ? "android" : "other");
    setApp(isAppMode());
    setCanInstall(canPromptInstall());
    pushState().then(setPush).catch(() => setPush("unsupported"));
  }, []);
  useEffect(() => {
    refresh();
    const on = () => setCanInstall(canPromptInstall());
    const installed = () => { setCanInstall(false); };
    window.addEventListener("vs-install-ready", on);
    window.addEventListener("appinstalled", installed);
    return () => { window.removeEventListener("vs-install-ready", on); window.removeEventListener("appinstalled", installed); };
  }, [refresh]);
  return { app, canInstall, push, setPush, refresh, os };
}

/** Notifications on / off switch with the right help for each phone. */
function PushRow({ push, setPush }: { push: PushState | null; setPush: (s: PushState) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toggle = async () => {
    setBusy(true); setErr(null);
    try { setPush(push === "on" ? await disablePush() : await enablePush()); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  if (push === null) return null;
  const on = push === "on";
  return (
    <div className="appc-row">
      <span className={`appc-ic${on ? " ok" : ""}`}>{on ? <BellRing size={20} aria-hidden /> : push === "denied" ? <BellOff size={20} aria-hidden /> : <Bell size={20} aria-hidden />}</span>
      <div className="appc-tx">
        <b>Notifications</b>
        <small>
          {on && "On — you'll get shipment, wallet, COD and support updates on this phone."}
          {push === "off" && "Get delivery, NDR, wallet and COD updates instantly on this phone."}
          {push === "denied" && "Blocked on this phone. Open phone Settings → Apps → Vishwaship (or Chrome) → Notifications → Allow, then come back."}
          {push === "needs-install" && "On iPhone, first add the app to your Home Screen (steps below), then open it from there and turn notifications on."}
          {push === "unsupported" && "This browser can't show notifications. Please use the Vishwaship app or Chrome."}
        </small>
        {err && <small className="t-debit" role="alert">{err}</small>}
      </div>
      {(push === "on" || push === "off") && (
        <button type="button" role="switch" aria-checked={on} aria-label="Notifications" className={`appc-sw${on ? " on" : ""}`} disabled={busy} onClick={toggle}><i /></button>
      )}
    </div>
  );
}

/** Install steps: browser dialog (Android / desktop), APK download, or iPhone Share → Add to Home Screen. */
function InstallRow({ canInstall, onInstalled, os }: { canInstall: boolean; onInstalled: () => void; os: "ios" | "android" | "other" }) {
  const ios = os === "ios";
  return (
    <div className="appc-row">
      <span className="appc-ic"><Smartphone size={20} aria-hidden /></span>
      <div className="appc-tx">
        <b>Install the Vishwaship app</b>
        <small>Opens straight to your account — no login again and again, faster, full screen, with notifications.</small>
        {ios && (
          <ol className="appc-steps">
            <li>Tap <Share size={14} aria-label="Share" /> <b>Share</b> at the bottom of Safari</li>
            <li>Choose <SquarePlus size={14} aria-hidden /> <b>Add to Home Screen</b>, then <b>Add</b></li>
            <li>Open <b>Vishwaship</b> from your Home Screen</li>
          </ol>
        )}
      </div>
      {!ios && (canInstall
        ? <button type="button" className="btn btn-sm btn-orange" onClick={async () => { if (await promptInstall()) onInstalled(); }}><Download size={15} aria-hidden /> Install</button>
        : os === "android" ? <a className="btn btn-sm btn-orange" href={APK_PAGE}><Download size={15} aria-hidden /> Get app</a> : null)}
    </div>
  );
}

/** "Vishwaship App" card: More page and Settings. */
export function AppCard() {
  const { app, canInstall, push, setPush, refresh, os } = useAppStatus();
  if (!os) return null;
  return (
    <section className="appc" aria-label="Vishwaship app">
      {!app && <InstallRow canInstall={canInstall} onInstalled={refresh} os={os} />}
      <PushRow push={push} setPush={setPush} />
      {app && <div className="appc-row appc-ok"><Check size={16} aria-hidden /> <small>You're using the Vishwaship app. You stay signed in on this phone.</small></div>}
    </section>
  );
}

const NUDGE_KEY = "vs-app-nudge";
const NUDGE_EVERY_MS = 5 * 86400_000;

/**
 * One gentle bottom sheet on phones: "Install the app" in the browser, or "Turn on notifications" inside the app.
 * Shows after a short delay, at most once every 5 days, never once done.
 */
export function AppNudge() {
  const { app, canInstall, push, setPush } = useAppStatus();
  const [show, setShow] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (push === null) return;
    if (!window.matchMedia("(max-width: 900px)").matches) return;
    try { if (Date.now() - Number(localStorage.getItem(NUDGE_KEY) || 0) < NUDGE_EVERY_MS) return; } catch { return; }
    // in the browser the "Download App — Beta" popup (AppBetaPromo) invites the install; this sheet is for the app
    const want = app && push === "off";
    if (!want) return;
    timer.current = setTimeout(() => setShow(true), 12_000);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [app, canInstall, push]);
  const close = () => { setShow(false); try { localStorage.setItem(NUDGE_KEY, String(Date.now())); } catch { /* ignore */ } };
  if (!show) return null;
  return (
    <div className="sc-backdrop appn-bd" onClick={close}>
      <section className="sc-sheet appn" role="dialog" aria-modal="true" aria-labelledby="appn-h" onClick={(e) => e.stopPropagation()}>
        <span className="sc-grip" aria-hidden />
        <button type="button" className="appn-x" aria-label="Close" onClick={close}><X size={20} /></button>
        <img src="/icon-192.png" alt="" width={64} height={64} className="appn-logo" />
        {app ? (
          <>
            <h2 id="appn-h">Turn on notifications</h2>
            <p>Know the moment a parcel is picked up, delivered or stuck — plus wallet, COD and support replies.</p>
            <button type="button" className="btn btn-orange appn-go" onClick={async () => { try { setPush(await enablePush()); } catch { /* shown on More page */ } close(); }}><BellRing size={18} aria-hidden /> Turn on</button>
          </>
        ) : (
          <>
            <h2 id="appn-h">Get the Vishwaship app</h2>
            <p>Book and track faster, stay signed in, and get instant updates on your phone.</p>
            {isIos() ? (
              <ol className="appc-steps big">
                <li>Tap <Share size={16} aria-label="Share" /> <b>Share</b> below</li>
                <li>Tap <SquarePlus size={16} aria-hidden /> <b>Add to Home Screen</b></li>
              </ol>
            ) : canInstall ? (
              <button type="button" className="btn btn-orange appn-go" onClick={async () => { await promptInstall(); close(); }}><Download size={18} aria-hidden /> Install app</button>
            ) : (
              <a className="btn btn-orange appn-go" href={APK_PAGE} onClick={close}><Download size={18} aria-hidden /> Download app</a>
            )}
          </>
        )}
        <button type="button" className="appn-later" onClick={close}>Not now</button>
      </section>
    </div>
  );
}

const UPDATE_SNOOZE_KEY = "vs-app-update-later";

/**
 * Android app only: "A new version of the Vishwaship app is available" with an Update button (downloads the new APK,
 * which installs over the old one). Shows when the app's version (vs-appv, see the APP_MODE script in the root layout)
 * is older than the APK on the site; "Later" hides it for a day.
 */
export function AppUpdate() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!ANDROID_RELEASE.apkReady || !isAppMode() || !isAndroid()) return;
    let have = 0;
    try {
      // the cookie is set by /api/app/open/ (the app's start address), so it is known even before login
      const cookie = /(?:^|; )vs_appv=(\d+)/.exec(document.cookie)?.[1];
      have = Number(cookie || localStorage.getItem("vs-appv") || 0);
      if (Date.now() - Number(localStorage.getItem(UPDATE_SNOOZE_KEY) || 0) < 86400_000) return;
    } catch { return; }
    if (!have || have >= ANDROID_RELEASE.versionCode) return;
    const t = setTimeout(() => setShow(true), 2500);
    return () => clearTimeout(t);
  }, []);
  const later = () => { setShow(false); try { localStorage.setItem(UPDATE_SNOOZE_KEY, String(Date.now())); } catch { /* ignore */ } };
  if (!show) return null;
  return (
    <div className="sc-backdrop appn-bd" onClick={later}>
      <section className="sc-sheet appn" role="dialog" aria-modal="true" aria-labelledby="appu-h" onClick={(e) => e.stopPropagation()}>
        <span className="sc-grip" aria-hidden />
        <button type="button" className="appn-x" aria-label="Close" onClick={later}><X size={20} /></button>
        <img src="/icon-192.png" alt="" width={64} height={64} className="appn-logo" />
        <h2 id="appu-h">New version available</h2>
        <p>Vishwaship app <b>v{ANDROID_RELEASE.versionName}</b> is ready. Update in one tap: it installs over this app, your login and data stay as they are.</p>
        <p className="appu-hi">नया वर्ज़न आ गया है। <b>Update</b> दबाएँ, फिर <b>Install / Update</b> — लॉगिन वैसे ही रहेगा।</p>
        <a className="btn btn-orange appn-go" href={ANDROID_RELEASE.file} download onClick={() => setShow(false)}><Download size={18} aria-hidden /> Update ({ANDROID_RELEASE.sizeMb} MB)</a>
        <button type="button" className="appn-later" onClick={later}>Later</button>
      </section>
    </div>
  );
}

/**
 * Runs inside the portal: keeps the customer signed in while they use it, and (iPhone app only, which has no
 * pull-to-refresh of its own) pull down at the top of a page to refresh it.
 */
export function AppRuntime({ onRefresh }: { onRefresh: () => void }) {
  useEffect(() => {
    keepSignedIn();
    const vis = () => { if (document.visibilityState === "visible") keepSignedIn(); };
    document.addEventListener("visibilitychange", vis);
    return () => document.removeEventListener("visibilitychange", vis);
  }, []);
  const [pull, setPull] = useState(0);
  useEffect(() => {
    if (!(isIos() && isAppMode())) return;
    let y0: number | null = null; let d = 0;
    const start = (e: TouchEvent) => { y0 = window.scrollY <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null; d = 0; };
    const move = (e: TouchEvent) => { if (y0 === null) return; d = Math.max(0, Math.min(110, (e.touches[0].clientY - y0) * 0.5)); setPull(d); };
    const end = () => { if (y0 !== null && d >= 70) onRefresh(); y0 = null; d = 0; setPull(0); };
    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", end);
    return () => { window.removeEventListener("touchstart", start); window.removeEventListener("touchmove", move); window.removeEventListener("touchend", end); };
  }, [onRefresh]);
  if (!pull) return null;
  return <div className="app-ptr" style={{ transform: `translate(-50%, ${pull}px)`, opacity: Math.min(1, pull / 70) }} aria-hidden><span className={pull >= 70 ? "ready" : ""}>↻</span></div>;
}
