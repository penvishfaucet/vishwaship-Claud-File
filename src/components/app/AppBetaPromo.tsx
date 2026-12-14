"use client";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { BellRing, Download, LogIn, MessageSquareHeart, Share, ShieldCheck, Smartphone, SquarePlus, X, Zap } from "lucide-react";
import { isAndroid, isAppMode } from "./app-client";
import { ChromeInstall } from "./ChromeInstall";
import { IosInstallButton, isAppleMobile } from "./IosInstall";

const KEY = "vs-app-beta-popup";
const EVERY_MS = 3 * 86400_000;

type Props = { apk: string; version: string; sizeMb: number; qr: string; where: "site" | "portal"; apkReady: boolean };

/**
 * "Download App — Beta" (owner 2026-12-14): a side button on every page plus a popup (once every 3 days) on the
 * website and in the customer portal. Explains that this is a test version before the Play Store / App Store launch
 * and asks for feedback. Hidden inside the installed app and on the Download App page itself.
 */
export function AppBetaPromo({ apk, version, sizeMb, qr, where, apkReady }: Props) {
  const path = usePathname() ?? "";
  const [os, setOs] = useState<"android" | "ios" | "other" | null>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    if (isAppMode()) return;
    setOs(isAppleMobile() ? "ios" : isAndroid() ? "android" : "other");
    setHidden(false);
    let last = 0;
    try { last = Number(localStorage.getItem(KEY) || 0); } catch { /* ignore */ }
    if (Date.now() - last < EVERY_MS) return;
    const t = setTimeout(() => setOpen(true), where === "portal" ? 8_000 : 6_000);
    return () => clearTimeout(t);
  }, [where]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  });
  const close = () => { setOpen(false); try { localStorage.setItem(KEY, String(Date.now())); } catch { /* ignore */ } };
  if (hidden || !os || path.startsWith("/download-app")) return null;

  return (
    <>
      <button type="button" className={`abp-side abp-${where}`} onClick={() => setOpen(true)} aria-haspopup="dialog">
        <Smartphone size={16} aria-hidden /><span>Download App</span><i>BETA</i>
      </button>
      {open && (
        <div className="abp-bd" onClick={close}>
          <section className="abp" role="dialog" aria-modal="true" aria-labelledby="abp-h" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="abp-x" aria-label="Close" onClick={close}><X size={20} /></button>
            <div className="abp-top">
              <img src="/icon-192.png" alt="" width={64} height={64} />
              <div>
                <span className="abp-badge">TEST VERSION · BETA</span>
                <h2 id="abp-h">The Vishwaship App is here</h2>
              </div>
            </div>
            <p className="abp-lead">
              This is a <b>test version</b> of our app, before we launch it on the <b>Google Play Store</b> and <b>Apple App Store</b>.
              Please download it, <b>use it for a few days</b> and share your feedback. Our team will then launch it properly on the stores.
            </p>
            <ul className="abp-pts">
              <li><LogIn size={16} aria-hidden /> Sign in once — stay signed in</li>
              <li><BellRing size={16} aria-hidden /> Instant delivery, NDR, COD &amp; wallet alerts</li>
              <li><Zap size={16} aria-hidden /> Book, print &amp; track faster</li>
              <li><ShieldCheck size={16} aria-hidden /> Same account &amp; wallet as the website</li>
            </ul>

            {os === "android" && !apkReady && <ChromeInstall onDone={close} />}
            {os === "android" && apkReady && (
              <a className="abp-go" href={apk} download onClick={close}><Download size={18} aria-hidden /> Download for Android <small>v{version} · {sizeMb} MB</small></a>
            )}
            {os === "ios" && (
              <div className="abp-ios">
                <IosInstallButton className="abp-go ios-g-go"><Smartphone size={18} aria-hidden /> Install on iPhone</IosInstallButton>
                <b style={{ display: "block", marginTop: 10 }}>In 2 steps (Safari):</b>
                <ol>
                  <li>Tap <Share size={15} aria-label="Share" /> <b>Share</b> at the bottom</li>
                  <li>Tap <SquarePlus size={15} aria-hidden /> <b>Add to Home Screen</b> → <b>Add</b></li>
                  <li>Open <b>Vishwaship</b> from your Home Screen and log in</li>
                </ol>
              </div>
            )}
            {os === "other" && (
              <div className="abp-qr">
                <img src={qr} alt="QR code: open vishwaship.in/download-app on your phone" width={132} height={132} />
                <div><b>Scan with your phone camera</b><span>Opens the download page on your phone — Android or iPhone.</span></div>
              </div>
            )}

            <p className="abp-trust"><ShieldCheck size={14} aria-hidden /> Official app by Vishwaship · safe &amp; verified · no ads. Download it only from vishwaship.in.</p>
            <div className="abp-row">
              <a href="/download-app/#feedback" onClick={close}><MessageSquareHeart size={15} aria-hidden /> Give feedback</a>
              <a href="/download-app/" onClick={close}>How to install</a>
              <button type="button" onClick={close}>Not now</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
