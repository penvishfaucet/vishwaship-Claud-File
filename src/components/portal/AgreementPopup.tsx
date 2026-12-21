"use client";
import "@/styles/agreement.css";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { Party } from "@/lib/client-agreement";

const AgreementForm = dynamic(() => import("./AgreementForm").then((m) => m.AgreementForm), { loading: () => <p className="muted">Opening the agreement…</p> });
/** Pages where the customer is already doing something that must not be covered. */
const QUIET = ["/portal/agreement", "/portal/kyc", "/portal/onboarding"];

/**
 * Owner 2026-12-22: the agreement opens as a popup in the portal, to be read, accepted and signed there.
 * Until it is signed it comes back once a day and after every new login; "Later" closes it for that day.
 */
export function AgreementPopup({ version, init, must, updated, sessionKey }: { version: string; init: Party; must: boolean; updated: boolean; sessionKey: string }) {
  const path = usePathname() ?? "", router = useRouter();
  const quiet = QUIET.some((p) => path.startsWith(p));
  const [open, setOpen] = useState(false);
  const [signed, setSigned] = useState<{ id: string; number: string } | null>(null);
  const ref = useRef<HTMLDialogElement>(null), head = useRef<HTMLHeadingElement>(null);
  const key = `vs:agreement:${sessionKey}`;
  const today = () => new Date().toLocaleDateString("en-CA");

  useEffect(() => {
    if (quiet) return;
    let seen = false;
    try { seen = localStorage.getItem(key) === today(); } catch { /* storage blocked: show once per page load */ }
    if (seen) return;
    const t = setTimeout(() => setOpen(true), 700);
    return () => clearTimeout(t);
  }, [key, quiet]);
  useEffect(() => {
    const d = ref.current;
    if (!open || !d) return;
    if (!d.open) d.showModal();
    head.current?.focus();
    // Escape closes only this popup, not another reminder behind it
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") e.stopPropagation(); };
    d.addEventListener("keydown", esc);
    return () => d.removeEventListener("keydown", esc);
  }, [open]);
  useEffect(() => { if (signed) { ref.current?.scrollTo({ top: 0 }); head.current?.focus(); } }, [signed]);

  function closed() {
    try { localStorage.setItem(key, today()); } catch { /* ignore */ }
    setOpen(false);
    if (signed) router.refresh();
  }
  if (!open) return null;
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} className="agr agr-pop" aria-labelledby="agr-pop-h" onClose={closed}>
      <header>
        <h2 id="agr-pop-h" tabIndex={-1} ref={head}>{signed ? "Agreement signed" : updated ? "Your Vishwaship agreement has been updated" : "Your agreement with Vishwaship"}</h2>
        <button type="button" className="agr-pop-x" aria-label="Close" onClick={close}><X size={20} /></button>
      </header>
      <div className="agr-pop-body">
        {signed ? (
          <div className="card agr-card">
            <p>Thank you. Your agreement number is <b>{signed.number}</b>. Your copy is saved in Profile, and Vishwaship has the same copy.</p>
            <div className="row wrap" style={{ gap: 8 }}>
              <a className="btn btn-orange" href={`/api/portal/agreement/${signed.id}/?download=1`} download>Download PDF</a>
              <button type="button" className="btn btn-outline" onClick={close}>Close</button>
            </div>
          </div>
        ) : (
          <>
            <div className="row between mb12" style={{ gap: 12 }}>
              <p className="small" style={{ margin: 0 }}>Check your details, read the agreement to the end, then accept and sign. {must ? "You can book shipments after you sign it." : "You get a PDF copy."}</p>
              <button type="button" className="btn btn-outline btn-sm" onClick={close}>Later</button>
            </div>
            <AgreementForm version={version} init={init} onSigned={setSigned} />
          </>
        )}
      </div>
    </dialog>
  );
}
