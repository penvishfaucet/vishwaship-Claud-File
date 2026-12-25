"use client";
import { startTransition, useActionState } from "react";
import type { HrState } from "@/server/staff-hr-actions";

/** A small form with its result under it. What was typed stays when something has to be corrected. */
export function HrForm({ action, children, className = "hr-form" }: { action: (s: HrState, fd: FormData) => Promise<HrState>; children: React.ReactNode; className?: string }) {
  const [state, run, busy] = useActionState(action, undefined);
  return (
    <form className={className} aria-busy={busy} onSubmit={(e) => { e.preventDefault(); if (busy) return; const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter); startTransition(() => run(fd)); }}>
      {children}
      {busy && <p className="small muted hr-msg">Saving…</p>}
      {!busy && state?.error && <p className="err small hr-msg" role="alert">{state.error}</p>}
      {!busy && state?.ok && <p className="small hr-msg hr-ok" role="status">{state.ok}</p>}
    </form>
  );
}
