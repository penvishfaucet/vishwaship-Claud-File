"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * A GET filter form that searches by itself (owner 2026-12-10): results update while the user types (after a short pause)
 * and at once when a dropdown changes. No Search button press is needed; Enter still works.
 */
export function LiveFilterForm({ action, className, children }: { action: string; className?: string; children: React.ReactNode }) {
  const router = useRouter();
  const ref = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const go = (delay: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!ref.current) return;
      const p = new URLSearchParams();
      for (const [k, v] of new FormData(ref.current)) if (typeof v === "string" && v.trim()) p.set(k, v.trim());
      const qs = p.toString();
      router.replace(qs ? `${action}?${qs}` : action, { scroll: false });
    }, delay);
  };
  return (
    <form ref={ref} action={action} className={className} role="search"
      onInput={(e) => go((e.target as HTMLElement).tagName === "SELECT" ? 0 : 250)}
      onSubmit={(e) => { e.preventDefault(); go(0); }}>
      {children}
    </form>
  );
}
