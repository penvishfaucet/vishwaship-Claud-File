"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWork } from "@/components/sales360/work-session";
import { Calculator, LayoutGrid, MessageCircle, Play, Users } from "lucide-react";

/** Phones (owner 2026-12-26, only the Simple CRM): the boxes, customers + plan links, Start Work, rate calculator and the WhatsApp chats. */
export function BottomNav({ uid }: { uid: string }) {
  const w = useWork(uid);
  const path = usePathname() ?? "";
  if (path.includes("/sales360/work")) return null; // the Save bar is there
  const it = (href: string, label: string, Icon: typeof LayoutGrid, on: boolean) => <Link href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}><Icon size={21} aria-hidden /><span>{label}</span></Link>;
  return (
    <nav className="c2-nav" aria-label="CRM">
      {it("/admin/sales360/simple/", "Simple CRM", LayoutGrid, path.includes("/sales360/") && !path.includes("/accounts/") && !path.includes("/calculator/"))}
      {it("/admin/sales360/accounts/", "Customers", Users, path.includes("/accounts/"))}
      <Link href={w?.href ?? "/admin/sales360/simple/?work=1"} className="go"><i><Play size={24} aria-hidden fill="currentColor" /></i><span>{w ? "Continue" : "Start Work"}</span></Link>
      {it("/admin/sales360/calculator/", "Rates", Calculator, path.includes("/calculator/"))}
      {it("/admin/chats/", "WhatsApp", MessageCircle, false)}
    </nav>
  );
}
