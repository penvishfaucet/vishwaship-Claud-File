"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, MessageCircle, Play } from "lucide-react";

/** Phones (owner 2026-12-26, only the Simple CRM): the boxes, Start Work and the WhatsApp chats. */
export function BottomNav() {
  const path = usePathname() ?? "";
  if (path.includes("/sales360/work")) return null; // the Save bar is there
  const it = (href: string, label: string, Icon: typeof LayoutGrid, on: boolean) => <Link href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}><Icon size={21} aria-hidden /><span>{label}</span></Link>;
  return (
    <nav className="c2-nav" aria-label="CRM">
      {it("/admin/sales360/simple/", "Simple CRM", LayoutGrid, path.includes("/sales360/"))}
      <Link href="/admin/sales360/simple/?work=1" className="go"><i><Play size={24} aria-hidden fill="currentColor" /></i><span>Start Work</span></Link>
      {it("/admin/chats/", "WhatsApp", MessageCircle, false)}
    </nav>
  );
}
