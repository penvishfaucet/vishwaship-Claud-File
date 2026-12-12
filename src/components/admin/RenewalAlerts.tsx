"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { AlertTriangle, X } from "lucide-react";

type Alert = { id: string; name: string; renewsOn: string; days: number; url?: string; level: "popup" | "banner" };

const when = (d: number) => (d < 0 ? `ran out ${-d} day${d === -1 ? "" : "s"} ago` : d === 0 ? "runs out TODAY" : d === 1 ? "runs out TOMORROW" : `runs out in ${d} days`);
const HIDE_KEY = "vs-renewals-popup-hidden-until";

/**
 * Admin: plan / renewal warnings (src/server/admin/renewals.ts). From 7 days before: a red strip on top of every admin page.
 * From 2 days before (and after the date): a popup in the middle of the screen on every page. "Remind me in 1 hour" hides
 * it for one hour only, so it keeps coming back until the service is renewed and its date is updated.
 */
export function RenewalAlerts({ alerts }: { alerts: Alert[] }) {
  const path = usePathname();
  const [popupHidden, setPopupHidden] = useState(true);
  const urgent = alerts.filter((a) => a.level === "popup");
  useEffect(() => {
    setPopupHidden(Number(localStorage.getItem(HIDE_KEY) ?? 0) > Date.now());
  }, [path]);
  if (!alerts.length) return null;
  const onPage = path?.startsWith("/admin/renewals");
  return (
    <>
      <div role="alert" style={{ position: "sticky", top: 0, zIndex: 55, margin: "-4px 0 12px", padding: "10px 14px", borderRadius: 10, background: urgent.length ? "#b42318" : "#fff4e5", color: urgent.length ? "#fff" : "#7a4100", border: urgent.length ? 0 : "1px solid #f5c26b", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <AlertTriangle size={18} aria-hidden />
        <b>{alerts.map((a) => `${a.name} ${when(a.days)}`).join(" · ")}</b>
        {!onPage && <Link href="/admin/renewals/" style={{ color: "inherit", textDecoration: "underline", fontWeight: 700 }}>Renew / update date →</Link>}
      </div>
      {urgent.length > 0 && !popupHidden && !onPage && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="ren-h" style={{ position: "fixed", inset: 0, zIndex: 2147481000, background: "rgba(5,28,70,.45)", display: "grid", placeItems: "center", padding: 16 }}>
          <div className="card" style={{ maxWidth: 480, width: "100%", padding: 22, borderTop: "6px solid #b42318", position: "relative" }}>
            <button type="button" aria-label="Remind me in 1 hour" onClick={() => { localStorage.setItem(HIDE_KEY, String(Date.now() + 3600_000)); setPopupHidden(true); }} style={{ position: "absolute", top: 10, right: 10, background: "none", border: 0, cursor: "pointer" }}><X size={18} aria-hidden /></button>
            <h2 id="ren-h" style={{ margin: "0 0 8px", display: "flex", gap: 8, alignItems: "center", color: "#b42318" }}><AlertTriangle size={22} aria-hidden /> Renew now or the site may stop</h2>
            <ul style={{ margin: "0 0 12px", paddingLeft: 18 }}>
              {urgent.map((a) => (
                <li key={a.id} style={{ marginBottom: 6 }}>
                  <b>{a.name}</b> {when(a.days)} ({a.renewsOn}).
                  {a.url && <> <a className="link" href={a.url} target="_blank" rel="noopener">Open renewal page</a></>}
                </li>
              ))}
            </ul>
            <p className="small muted" style={{ marginTop: 0 }}>After renewing, update the date on Plans &amp; Renewals (domain and SSL dates update by themselves).</p>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Link href="/admin/renewals/" className="btn btn-orange">Open Plans &amp; Renewals</Link>
              <button type="button" className="btn" onClick={() => { localStorage.setItem(HIDE_KEY, String(Date.now() + 3600_000)); setPopupHidden(true); }}>Remind me in 1 hour</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
