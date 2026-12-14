"use client";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, Share, SquarePlus, X } from "lucide-react";

/** Any iPhone / iPad browser (iPadOS reports itself as a Mac with touch). */
export function isAppleMobile(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

type Browser = "safari" | "chrome" | "inapp";
function iosBrowser(): Browser {
  const ua = navigator.userAgent;
  // apps that open links inside themselves (no "Add to Home Screen" there)
  if (/FBAN|FBAV|FB_IAB|Instagram|Line\/|WhatsApp|Snapchat|LinkedInApp|GSA\/|Twitter|MicroMessenger/i.test(ua)) return "inapp";
  if (/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return "chrome";
  return "safari";
}

/**
 * iPhone install (owner 2026-12-15: "the iPhone button does not download the app"). An iPhone cannot install an APK and
 * the app is not on the App Store yet, so the app is installed from the browser: Share → Add to Home Screen. This button
 * opens a full-screen guide with an arrow pointing at the Share button of the browser in use; inside WhatsApp /
 * Instagram / Facebook (no "Add to Home Screen" there) it asks to open the page in Safari first.
 * The installed icon opens the customer portal (the root layout's APP_MODE script sends it there).
 */
export function IosInstallButton({ className, children }: { className?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>{children}</button>
      {open && <IosInstallGuide onClose={() => setOpen(false)} />}
    </>
  );
}

export function IosInstallGuide({ onClose }: { onClose: () => void }) {
  const [browser, setBrowser] = useState<Browser>("safari");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setBrowser(iosBrowser());
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);
  const copy = async () => {
    try { await navigator.clipboard.writeText("https://vishwaship.in/download-app/"); setCopied(true); } catch { /* shown as text */ }
  };
  return (
    <div className="ios-g" role="dialog" aria-modal="true" aria-labelledby="ios-g-h">
      <button type="button" className="ios-g-x" aria-label="Close" onClick={onClose}><X size={22} /></button>
      <img src="/icon-192.png" alt="" width={72} height={72} className="ios-g-logo" />
      <h2 id="ios-g-h">Install Vishwaship on iPhone</h2>
      {browser === "inapp" ? (
        <>
          <p className="ios-g-sub">This page is open inside another app (WhatsApp / Instagram / Facebook). iPhone allows installing only from <b>Safari</b>.</p>
          <ol className="ios-g-steps">
            <li><span>1</span><div>Tap <b>Copy link</b> below</div></li>
            <li><span>2</span><div>Open <b>Safari</b>, paste the link in the address bar and open it</div></li>
            <li><span>3</span><div>Tap <b>Install on iPhone</b> there and follow the 2 steps</div></li>
          </ol>
          <button type="button" className="abp-go ios-g-go" onClick={copy}>{copied ? <><Check size={18} aria-hidden /> Link copied</> : <><Copy size={18} aria-hidden /> Copy link</>}</button>
          <p className="ios-g-hi">यह पेज WhatsApp / Instagram के अंदर खुला है। लिंक कॉपी करें → <b>Safari</b> में खोलें → वहाँ <b>Install on iPhone</b> दबाएँ।</p>
        </>
      ) : (
        <>
          <p className="ios-g-sub">iPhone installs the Vishwaship app straight from {browser === "chrome" ? "the browser" : "Safari"} — no App Store needed, takes 10 seconds.</p>
          <ol className="ios-g-steps">
            <li><span>1</span><div>Tap the <b>Share</b> button <Share size={17} aria-label="Share" /> {browser === "chrome" ? <>at the <b>top right</b> (next to the address)</> : <>at the <b>bottom</b> of the screen</>}</div></li>
            <li><span>2</span><div>Scroll down and tap <b>Add to Home Screen</b> <SquarePlus size={17} aria-hidden /></div></li>
            <li><span>3</span><div>Tap <b>Add</b>. Open <b>Vishwaship</b> from your Home Screen and log in once</div></li>
          </ol>
          <p className="ios-g-hi">हिंदी: {browser === "chrome" ? "ऊपर दाईं ओर" : "नीचे"} <b>Share</b> बटन दबाएँ → <b>Add to Home Screen</b> → <b>Add</b> → Home Screen से Vishwaship खोलें और एक बार लॉगिन करें।</p>
          <p className="ios-g-safe">Official Vishwaship app · safe · no ads · same account as the website</p>
          <div className={`ios-g-arrow ${browser === "chrome" ? "top" : "bottom"}`} aria-hidden>
            {browser === "chrome" ? <ArrowUp size={34} /> : <ArrowDown size={34} />}
            <small>Share</small>
          </div>
        </>
      )}
    </div>
  );
}
