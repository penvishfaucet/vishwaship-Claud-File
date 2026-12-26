"use client";
import "@/styles/apology.css";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

/** Owner 2026-12-26: a personal message from Vishwaship to this customer account; stays until it is closed. */
export function CustomerPopup({ p }: { p: { id: string; title: string; body: string } | null }) {
  const ref = useRef<HTMLDialogElement>(null), head = useRef<HTMLHeadingElement>(null);
  const [done, setDone] = useState<string | null>(null);
  const router = useRouter();
  const show = !!p && done !== p.id;
  useEffect(() => {
    if (!show || !ref.current || ref.current.open) return;
    ref.current.showModal();
    head.current?.focus();
  }, [show]);
  if (!p || !show) return null;
  async function closed() {
    setDone(p!.id);
    const ok = await fetch("/api/portal/popup/", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: p!.id }) }).then((r) => r.ok).catch(() => false);
    if (ok) router.refresh(); // the page's other messages may show now
  }
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} className="apo" aria-labelledby="cpop-h" onClose={closed}>
      <button type="button" className="apo-x" aria-label="Close" onClick={close}><X size={20} /></button>
      <div className="apo-body" style={{ paddingTop: 30 }}>
        <h2 id="cpop-h" tabIndex={-1} ref={head} style={{ padding: "0 34px" }}>{p.title}</h2>
        {p.body.split(/\n{2,}/).map((x, i) => <p key={i} style={{ whiteSpace: "pre-line", textAlign: "left" }}>{x}</p>)}
        <p className="apo-ty">Team Vishwaship</p>
        <div className="apo-btns"><button type="button" className="btn btn-orange" onClick={close}>OK</button></div>
      </div>
    </dialog>
  );
}
