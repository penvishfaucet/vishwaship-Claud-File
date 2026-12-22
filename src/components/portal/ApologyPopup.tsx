"use client";
import "@/styles/apology.css";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

/** A panda with folded hands, bowing. Drawn here, no outside image. */
function SorryPanda() {
  const ink = "#1F2430";
  return (
    <svg viewBox="0 0 260 214" role="img" aria-label="A panda with folded hands, saying sorry">
      <ellipse cx="130" cy="208" rx="82" ry="6" fill="#F0CDB8" />
      <g className="apo-bow">
        {/* feet and body */}
        <ellipse cx="86" cy="196" rx="25" ry="14" fill={ink} /><ellipse cx="174" cy="196" rx="25" ry="14" fill={ink} />
        <path d="M70 196 Q62 128 130 124 Q198 128 190 196 Q130 212 70 196Z" fill="#fff" stroke="#E3D8D0" strokeWidth="2" />
        <path d="M74 158 Q80 124 130 121 Q180 124 186 158 Q160 138 130 138 Q100 138 74 158Z" fill={ink} />
        {/* ears and head */}
        <circle cx="76" cy="32" r="21" fill={ink} /><circle cx="184" cy="32" r="21" fill={ink} />
        <circle cx="76" cy="34" r="10" fill="#4A5060" /><circle cx="184" cy="34" r="10" fill="#4A5060" />
        <ellipse cx="130" cy="76" rx="74" ry="62" fill="#fff" stroke="#E3D8D0" strokeWidth="2" />
        {/* eyes: big, looking up, worried brows */}
        <ellipse cx="99" cy="78" rx="20" ry="24" fill={ink} transform="rotate(22 99 78)" /><ellipse cx="161" cy="78" rx="20" ry="24" fill={ink} transform="rotate(-22 161 78)" />
        <circle cx="103" cy="77" r="11" fill="#fff" /><circle cx="157" cy="77" r="11" fill="#fff" />
        <circle cx="104" cy="76" r="8" fill="#3A2418" /><circle cx="156" cy="76" r="8" fill="#3A2418" />
        <circle cx="107" cy="72" r="3.2" fill="#fff" /><circle cx="159" cy="72" r="3.2" fill="#fff" />
        <circle cx="101" cy="80" r="1.6" fill="#fff" /><circle cx="153" cy="80" r="1.6" fill="#fff" />
        <path d="M84 48 Q96 38 110 40" stroke={ink} strokeWidth="4" strokeLinecap="round" fill="none" /><path d="M176 48 Q164 38 150 40" stroke={ink} strokeWidth="4" strokeLinecap="round" fill="none" />
        <path className="apo-tear" d="M80 101 q-6 9 0 12 q6 -3 0 -12Z" fill="#5BB8F0" />
        {/* cheeks, nose, small sad mouth */}
        <ellipse cx="80" cy="108" rx="9" ry="5" fill="#FFC2B3" opacity=".8" /><ellipse cx="180" cy="108" rx="9" ry="5" fill="#FFC2B3" opacity=".8" />
        <path d="M121 97 Q130 92 139 97 Q137 106 130 107 Q123 106 121 97Z" fill={ink} />
        <path d="M119 119 Q130 109 141 119" stroke={ink} strokeWidth="3.5" strokeLinecap="round" fill="none" />
        {/* arms and folded hands in front */}
        <path d="M80 150 Q82 186 122 178" stroke={ink} strokeWidth="23" strokeLinecap="round" fill="none" />
        <path d="M180 150 Q178 186 138 178" stroke={ink} strokeWidth="23" strokeLinecap="round" fill="none" />
        <path d="M129 184 Q112 184 114 166 Q117 146 129 134Z" fill={ink} stroke="#6A7183" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M131 184 Q148 184 146 166 Q143 146 131 134Z" fill={ink} stroke="#6A7183" strokeWidth="1.8" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

/**
 * One time per customer account. Saved on the server the moment it is on the screen, and noted in this browser too, so a
 * lost connection cannot bring it back. Always mounted: a page refresh while it is being read does not take it away.
 */
export function ApologyPopup({ show, name, orgId }: { show: boolean; name: string; orgId: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null), head = useRef<HTMLHeadingElement>(null);
  const saved = useRef<Promise<boolean> | null>(null);
  const router = useRouter();
  const key = `vs:apology:${orgId}`;
  const save = () => fetch("/api/portal/apology/", { method: "POST", keepalive: true }).then((r) => r.ok).catch(() => false);
  useEffect(() => {
    if (!show || saved.current) return;
    let shown = false;
    try { shown = !!localStorage.getItem(key); } catch { /* storage blocked: the server decides */ }
    if (shown) {
      // shown before but not saved on the server (no connection then): save now, show nothing
      saved.current = save();
      void saved.current.then((ok) => { if (ok) router.refresh(); });
      return;
    }
    const t = setTimeout(() => {
      setOpen(true);
      try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
      saved.current = save();
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);
  useEffect(() => {
    if (!open || !ref.current || ref.current.open) return;
    ref.current.showModal();
    head.current?.focus();
  }, [open]);

  async function closed() {
    setOpen(false);
    // saved, then the page's other messages (agreement, KYC) may show
    if ((await saved.current) || (await save())) router.refresh();
  }
  if (!open) return null;
  const close = () => ref.current?.close();
  const first = name.trim().split(/\s+/)[0];
  return (
    <dialog ref={ref} className="apo" aria-labelledby="apo-h" onClose={closed}>
      <div className="apo-top">
        <button type="button" className="apo-x" aria-label="Close" onClick={close}><X size={20} /></button>
        <SorryPanda />
      </div>
      <div className="apo-body">
        <h2 id="apo-h" tabIndex={-1} ref={head}>We are sorry{first ? `, ${first}` : ""}</h2>
        <p>Some of your parcels were showing an old status on Vishwaship, even after the courier had moved them ahead. This was a <b>technical bug on our side</b>.</p>
        <p><b>It is fixed now.</b> Your orders show the courier&apos;s current status again, and we have added automatic checks so that you do not face this problem in future.</p>
        <p className="apo-ty">Thank you for your trust in Vishwaship.</p>
        <div className="apo-btns">
          <button type="button" className="btn btn-orange" onClick={() => { close(); router.push("/portal/orders/"); }}>See my orders</button>
          <button type="button" className="btn btn-outline" onClick={close}>OK</button>
        </div>
      </div>
    </dialog>
  );
}
