"use client";
import { useEffect, useState } from "react";
import { Download, EllipsisVertical } from "lucide-react";
import { canPromptInstall, promptInstall } from "./app-client";

/**
 * Android without the APK: Chrome's own "Install app" (the installable Vishwaship web app). One tap when Chrome offers
 * it, otherwise the two menu steps.
 */
export function ChromeInstall({ onDone, big }: { onDone?: () => void; big?: boolean }) {
  const [can, setCan] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    setCan(canPromptInstall());
    const on = () => setCan(canPromptInstall());
    window.addEventListener("vs-install-ready", on);
    window.addEventListener("appinstalled", () => setDone(true));
    return () => window.removeEventListener("vs-install-ready", on);
  }, []);
  if (done) return <p className="abf-done" role="status"><b>Installed ✓</b><span>Open <b>Vishwaship</b> from your home screen and log in once.</span></p>;
  return (
    <div className="abp-ios">
      {can && <button type="button" className="abp-go abf-send" style={{ marginBottom: 10 }} onClick={async () => { if (await promptInstall()) { setDone(true); onDone?.(); } }}><Download size={18} aria-hidden /> Install app</button>}
      <b>{can ? "Or install from Chrome:" : "Install on Android (Chrome):"}</b>
      <ol style={big ? { fontSize: 15 } : undefined}>
        <li>Open <b>vishwaship.in</b> in <b>Chrome</b></li>
        <li>Tap <EllipsisVertical size={15} aria-label="menu" /> (top right) → <b>Install app</b> or <b>Add to Home screen</b> → <b>Install</b></li>
        <li>Open <b>Vishwaship</b> from your home screen and log in once</li>
      </ol>
    </div>
  );
}
