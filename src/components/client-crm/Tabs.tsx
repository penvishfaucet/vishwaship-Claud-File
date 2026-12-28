"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
export function CrmTabs({ items }: { items: Array<{ href: string; label: string }> }) {
  const path = `${(usePathname() ?? "").replace(/\/$/, "")}/`;
  const on = items.filter((i) => path.startsWith(i.href)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return <nav className="s3-bar" aria-label="CRM">{items.map((i) => <Link key={i.href} href={i.href} className={i.href === on ? "on" : undefined} aria-current={i.href === on ? "page" : undefined} prefetch={false}>{i.label}</Link>)}</nav>;
}
