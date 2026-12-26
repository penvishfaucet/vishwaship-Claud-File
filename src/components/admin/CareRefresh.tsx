"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** New calls appear by themselves; not while somebody is typing on the page. */
export function CareRefresh() {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible" && !document.activeElement?.matches("input,textarea,select,audio")) router.refresh();
    }, 15_000);
    return () => clearInterval(t);
  }, [router]);
  return null;
}
