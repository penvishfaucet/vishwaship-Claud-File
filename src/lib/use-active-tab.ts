"use client";
import { useEffect, useRef } from "react";

/** Phone: a side-scrolling tab row moves (only sideways) so the selected tab is on screen. */
export function useActiveTab<T extends HTMLElement>(key: string) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const row = ref.current, on = row?.querySelector<HTMLElement>(".on");
    if (!row || !on || row.scrollWidth <= row.clientWidth) return;
    const r = row.getBoundingClientRect(), o = on.getBoundingClientRect();
    row.scrollLeft += o.left - r.left - (r.width - o.width) / 2;
  }, [key]);
  return ref;
}
