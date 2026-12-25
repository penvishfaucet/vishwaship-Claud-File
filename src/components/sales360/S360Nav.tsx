"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useActiveTab } from "@/lib/use-active-tab";

export type NavItem = { href: string; label: string; soon?: string; /** opens in a new browser tab, next to the work */ blank?: boolean; /** /crm/ screens shown under this item */ group?: string[] };
/** Sales360 module bar: live modules link, later-phase modules are shown greyed with their phase (nothing faked). */
export function S360Nav({ items }: { items: NavItem[] }) {
  const path = usePathname() ?? "";
  const on = (h: string) => (h === "/admin/sales360/" ? path === h || path === "/admin/sales360" : path.startsWith(h.split("?")[0]) && !h.includes("?"));
  const crm = path.match(/\/sales360\/crm\/([^/]+)/)?.[1] ?? "";
  const bar = useActiveTab<HTMLElement>(path);
  return (
    <nav ref={bar} className="s3-bar" aria-label="Sales360 modules">
      {items.map((i) => i.soon
        ? <span key={i.label} className="soon" title={`Coming in ${i.soon}`}>{i.label} · {i.soon}</span>
        : i.blank ? <a key={i.href} href={i.href} target="_blank" rel="noreferrer" className={on(i.href) ? "on" : ""}>{i.label} ↗</a>
        : <Link key={i.href} href={i.href} className={(i.group ? i.group.includes(crm) : on(i.href)) ? "on" : ""}>{i.label}</Link>)}
    </nav>
  );
}
