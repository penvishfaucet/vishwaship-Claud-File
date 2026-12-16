"use client";
import Link from "next/link";
import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Sheet } from "@/components/crm-app/ui";

type Item = { key: string; label: string; group: string; n: number };
const QUICK = ["unassigned", "new", "overdue", "today", "reattempt", "potential", "kyc_pending", "recharge_pending", "first_booking"];
/** Ready lists with their counts: the most used as chips, all of them in a bottom sheet. */
export function ListPicker({ lists, on, keep }: { lists: Item[]; on: string; keep: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const href = (k: string) => `/admin/sales360/leads/?${new URLSearchParams({ ...keep, list: k })}`;
  const chips = lists.filter((x) => QUICK.includes(x.key) || x.key === on).sort((x, y) => Number(y.key === on) - Number(x.key === on));
  return (
    <div className="ca c2 c2-pick">
      <div className="c2-chips scroll">
        <button type="button" className="c2-chip" onClick={() => setOpen(true)} aria-haspopup="dialog"><SlidersHorizontal size={15} aria-hidden /> Lists</button>
        {on && <Link className="c2-chip" href="/admin/sales360/leads/?stage=all">✕ Clear</Link>}
        {chips.map((x) => <Link key={x.key} className={`c2-chip ${x.key === on ? "on" : ""}`} aria-current={x.key === on ? "page" : undefined} href={href(x.key)}>{x.label} ({x.n})</Link>)}
      </div>
      {open && <Sheet title="Lead lists" onClose={() => setOpen(false)}>{[...new Set(lists.map((x) => x.group))].map((g) => <div key={g}><p className="c2-lab">{g}</p><div className="c2-chips">{lists.filter((x) => x.group === g).map((x) => <Link key={x.key} className={`c2-chip ${x.key === on ? "on" : ""}`} href={href(x.key)} onClick={() => setOpen(false)}>{x.label} ({x.n})</Link>)}</div></div>)}</Sheet>}
    </div>
  );
}
