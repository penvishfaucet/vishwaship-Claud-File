"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

export interface NavGroup { title: string; items: Array<{ href: string; label: string; count?: number }> }
/** Sidebar links with the current page marked (the only client component in the shell). */
export function NavLinks({ groups, menuLabel }: { groups: NavGroup[]; menuLabel: string }) {
  const path = usePathname() ?? "";
  const on = (href: string) => (href === "/team/" ? path === "/team" || path === "/team/" : path.startsWith(href.replace(/\/$/, "")));
  // Small screens: the menu starts closed and closes again after a page is chosen. Wide screens always show it (CSS).
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  return (
    <div className={open ? "tm-menu open" : "tm-menu"}>
      <button type="button" className="tm-menu-btn" aria-expanded={open} aria-controls="tm-menu-list" onClick={() => setOpen(!open)}>{menuLabel}<span aria-hidden="true">{open ? " ▲" : " ▼"}</span></button>
      <div id="tm-menu-list" className="tm-menu-list">
      {groups.map((g) => (
        <div key={g.title}>
          <h2>{g.title}</h2>
          {g.items.map((i) => <Link key={i.href} href={i.href} aria-current={on(i.href) ? "page" : undefined}>{i.label}{i.count ? <span className="tm-count" aria-label={`${i.count} waiting`}>{i.count}</span> : null}</Link>)}
        </div>
      ))}
      </div>
    </div>
  );
}
