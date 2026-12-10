"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export type NavItem = { href: string; label: string; soon?: string };
/** Sales360 module bar: live modules link, later-phase modules are shown greyed with their phase (nothing faked). */
export function S360Nav({ items }: { items: NavItem[] }) {
  const path = usePathname() ?? "";
  const on = (h: string) => (h === "/admin/sales360/" ? path === h || path === "/admin/sales360" : path.startsWith(h.split("?")[0]) && !h.includes("?"));
  return (
    <nav className="s3-bar" aria-label="Sales360 modules">
      {items.map((i) => i.soon
        ? <span key={i.label} className="soon" title={`Coming in ${i.soon}`}>{i.label} · {i.soon}</span>
        : <Link key={i.href} href={i.href} className={on(i.href) ? "on" : ""}>{i.label}</Link>)}
    </nav>
  );
}
