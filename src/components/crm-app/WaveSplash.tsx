"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * Opening screen of the installed CRM (iPhone / browser install): the Vishwaship logo runs in like a wave, then "CRM"
 * and "Customer Relationship Management"; then the CRM (or the sign-in page) opens. The next page loads meanwhile.
 * The Android app plays the same animation itself, so it never comes here.
 */
const STRIPS = 36;
export function WaveSplash({ to }: { to: string }) {
  const router = useRouter();
  const gone = useRef(false);
  const open = () => { if (!gone.current) { gone.current = true; router.replace(to); } };
  useEffect(() => {
    router.prefetch(to);
    const t = setTimeout(() => { if (!gone.current) { gone.current = true; router.replace(to); } }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 900 : 2300);
    return () => clearTimeout(t);
  }, [router, to]);
  return (
    <div className="ca-splash" role="img" aria-label="Vishwaship CRM — Customer Relationship Management" onClick={open}>
      <div className="logo" aria-hidden>{Array.from({ length: STRIPS }, (_, i) => <i key={i} style={{ backgroundPosition: `${(i / (STRIPS - 1)) * 100}% 0`, animationDelay: `${i * 28}ms` }} />)}</div>
      <div className="line" aria-hidden />
      <b aria-hidden>CRM</b>
      <span aria-hidden>Customer Relationship Management</span>
    </div>
  );
}
