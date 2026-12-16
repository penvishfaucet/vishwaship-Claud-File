"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { CalendarClock, House, Menu, Play, UserRound, Users } from "lucide-react";
import { Sheet } from "@/components/crm-app/ui";
import type { NavItem } from "@/components/sales360/S360Nav";

/** Phones: Home, Leads, Start Work, Follow-ups, Profile. Every other Sales360 module is under More. */
export function BottomNav() {
  const path = usePathname() ?? "";
  if (path.includes("/sales360/work")) return null; // the Save bar is there
  const it = (href: string, label: string, Icon: typeof House, on: boolean) => <Link href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}><Icon size={21} aria-hidden /><span>{label}</span></Link>;
  return (
    <nav className="c2-nav" aria-label="CRM">
      {it("/admin/sales360/", "Home", House, /\/sales360\/?$/.test(path))}
      {it("/admin/sales360/leads/", "Leads", Users, /\/sales360\/leads?\//.test(path))}
      <Link href="/admin/sales360/work/?cat=all" className="go"><i><Play size={24} aria-hidden fill="currentColor" /></i><span>Start Work</span></Link>
      {it("/admin/sales360/crm/followups/", "Follow-ups", CalendarClock, path.includes("/crm/followups"))}
      {it("/admin/sales360/crm/me/", "Profile", UserRound, path.includes("/crm/me"))}
    </nav>
  );
}
export function MoreMenu({ items }: { items: NavItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ca c2-more">
      <button type="button" className="s3-btn" onClick={() => setOpen(true)} aria-haspopup="dialog"><Menu size={18} aria-hidden /> More</button>
      {open && <Sheet title="All modules" onClose={() => setOpen(false)}><div className="c2-list">{items.filter((i) => !i.soon).map((i) => <Link key={i.href} className="c2-line" href={i.href} onClick={() => setOpen(false)}><span>{i.label}</span><b>›</b></Link>)}</div></Sheet>}
    </div>
  );
}
