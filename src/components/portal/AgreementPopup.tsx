"use client";
import "@/styles/agreement.css";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { onAgreementNeeded } from "@/lib/booking-fetch";
import type { AskField, Party } from "@/lib/client-agreement";

const AgreementForm = dynamic(() => import("./AgreementForm").then((m) => m.AgreementForm), { loading: () => <p className="muted">Opening the agreement…</p> });
/** Pages where the customer is already doing something that must not be covered. */
const QUIET = ["/portal/agreement", "/portal/kyc", "/portal/onboarding"];
const BOOKING = ["/portal/orders", "/portal/same-day", "/portal/store/orders", "/portal/store/dispatch"];

/**
 * Owner 2026-12-22: the agreement opens as a popup in the portal, to be read, accepted and signed there.
 * Until it is accepted it comes back once a day and after every new login. When bookings wait for it (`must`), it opens on
 * every visit and each time the customer goes to a booking page. Closing it only lets the customer use the rest of the portal.
 *
 * Owner 2026-12-23: a booking that needs the agreement opens it at that moment (bookingFetch). Accepting it sends the same
 * booking again by itself. So it stays on every portal page, also when nothing is due (`init` null).
 */
type Init = { party: Party; ask: AskField[] };
export function AgreementPopup({ version, init, auto, must, updated, sessionKey }: { version: string; init: Init | null; /** may open by itself */ auto: boolean; must: boolean; updated: boolean; sessionKey: string }) {
  const path = usePathname() ?? "", router = useRouter();
  const quiet = QUIET.some((p) => path.startsWith(p));
  const booking = must && BOOKING.some((p) => path.startsWith(p));
  const [open, setOpen] = useState(false);
  /** opened by a booking: the details read at that moment, and who waits for the answer */
  const [asked, setAsked] = useState<{ version: string; init: Init; updated: boolean } | null>(null);
  const waiter = useRef<((ok: boolean) => void) | null>(null);
  const [signed, setSigned] = useState<{ id: string; number: string } | null>(null);
  const ref = useRef<HTMLDialogElement>(null), head = useRef<HTMLHeadingElement>(null);
  const visited = useRef(false);
  const key = `vs:agreement:${sessionKey}`;
  const today = () => new Date().toLocaleDateString("en-CA");

  const due = auto && !!init && !signed;
  useEffect(() => {
    if (!due || quiet || (visited.current && !booking)) return; // later pages of the same visit: only the booking pages
    let seen = false;
    if (!must) try { seen = localStorage.getItem(key) === today(); } catch { /* storage blocked: show once per page load */ }
    if (seen) return;
    const t = setTimeout(() => { visited.current = true; setOpen(true); }, 700);
    return () => clearTimeout(t);
  }, [key, due, quiet, must, booking]);
  useEffect(() => onAgreementNeeded(async () => {
    const r = await fetch("/api/portal/agreement/", { cache: "no-store" }).catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    if (!j) return false;
    if (!j.ask) return true; // accepted meanwhile, for example in another tab
    waiter.current?.(false);
    return new Promise<boolean>((done) => {
      waiter.current = done;
      setSigned(null); setAsked({ version: j.version, init: j.init, updated: j.updated }); setOpen(true);
    });
  }), []);
  const answer = (ok: boolean) => { waiter.current?.(ok); waiter.current = null; };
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
    setOpen(false); setAsked(null);
    answer(false); // closed without accepting; after accepting nobody waits any more
    if (signed) router.refresh();
  }
  const show = asked ?? (init ? { version, init, updated } : null);
  if (!open || (!show && !signed)) return null;
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} className="agr agr-pop" aria-labelledby="agr-pop-h" onClose={closed}>
      <header>
        <h2 id="agr-pop-h" tabIndex={-1} ref={head}>{signed ? "Agreement accepted" : show?.updated ? "Your Vishwaship agreement has been updated" : "Your agreement with Vishwaship"}</h2>
        <button type="button" className="agr-pop-x" aria-label="Close" onClick={close}><X size={20} /></button>
      </header>
      <div className="agr-pop-body">
        {signed ? (
          <div className="card agr-card">
            {asked && <p role="status"><b>Your booking is going ahead now.</b> Close this box to see it.</p>}
            <p>Thank you. Your agreement number is <b>{signed.number}</b>. Your copy is saved in Profile, and Vishwaship has the same copy.</p>
            <div className="row wrap" style={{ gap: 8 }}>
              <a className="btn btn-orange" href={`/api/portal/agreement/${signed.id}/?download=1`} download>Download PDF</a>
              <button type="button" className="btn btn-outline" onClick={close}>Close</button>
            </div>
          </div>
        ) : show && (
          <>
            <p className="small agr-pop-note">{asked ? "Accept it once and your shipment is booked right away." : must ? "Accept it once to book shipments." : "You accept it only once."} Your account details are already filled in.</p>
            <AgreementForm version={show.version} party={show.init.party} ask={show.init.ask} onSigned={(a) => { setSigned(a); answer(true); }} />
          </>
        )}
      </div>
    </dialog>
  );
}
