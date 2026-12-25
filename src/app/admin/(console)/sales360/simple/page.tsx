import "@/styles/simple-crm.css";
import { redirect } from "next/navigation";
import { SimpleCrm } from "@/components/sales360/SimpleCrm";
import { pageActor } from "@/server/sales360/actor";
import { isMgr, salesPeople } from "@/server/sales360/core";
import { sheetStatus } from "@/server/sales360/live-sheet";
import { boxCounts, boxList } from "@/server/sales360/simple";
import { BOXES, isBox } from "@/lib/simple-crm";
import { SOURCE_LABEL, istShort } from "@/lib/crm";
import { s360Outcome } from "@/lib/sales360";

export const dynamic = "force-dynamic";
export const metadata = { title: "Simple CRM — Sales360" };

/** Sales360 → Simple CRM (owner 2026-12-18): nine boxes, the leads in the open box, assign / move, Excel. */
export default async function Page({ searchParams }: { searchParams: Promise<{ box?: string; q?: string; page?: string; owner?: string }> }) {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  const sp = await searchParams;
  const mgr = isMgr(a);
  const box = isBox(sp.box) ? sp.box : mgr ? "ready" : "first_call";
  const [counts, list, people, live] = await Promise.all([
    boxCounts(a), boxList(a, box, { q: sp.q, page: Number(sp.page) || 1, owner: sp.owner }), mgr ? salesPeople() : Promise.resolve([]),
    a.s360 === "owner" ? sheetStatus() : Promise.resolve(null),
  ]);
  const rows = list.rows.map((r) => {
    const digits = String(r.mobile ?? "").replace(/\D/g, "");
    return {
      id: r.id, ref: r.ref, name: r.name, company: r.company ?? "", mobile: r.mobile ?? "", city: r.city ?? "", account: !!r.orgId,
      tel: digits.length >= 10 ? `tel:+91${digits.slice(-10)}` : "", wa: digits.length >= 10 ? `https://wa.me/91${digits.slice(-10)}` : "",
      source: [SOURCE_LABEL[r.source] ?? r.source, r.campaign].filter(Boolean).join(" · "), came: istShort(r.createdAt), owner: r.owner, ownerId: r.assignedTo ?? "",
      next: r.nextFollowUpAt ? istShort(r.nextFollowUpAt) : "", calls: r.callAttempts,
      lastCall: r.lastCallAt ? `${{ info_sent: "Talked", callback: "Talked, call again", no_answer: "Not picked up", wrong_number: "Wrong number" }[r.lastCallOutcome ?? ""] ?? s360Outcome(r.lastCallOutcome)?.label ?? ""} · ${istShort(r.lastCallAt)}` : "",
      msgs: Number(r.msgs), lastMsg: r.lastMsgAt ? istShort(new Date(r.lastMsgAt)) : "", note: r.lastNote ?? "",
    };
  });
  return (
    <SimpleCrm
      boxes={BOXES.map((b) => ({ key: b.key, label: b.label, hint: b.hint, tone: b.tone, account: b.account, n: counts[b.key] }))}
      box={box} rows={rows} total={list.total} page={list.page} pages={list.pages} q={sp.q ?? ""} owner={sp.owner ?? ""}
      live={live && { on: live.on, last: live.lastSyncAt ? istShort(new Date(live.lastSyncAt)) : "" }}
      manager={mgr} people={people.map((p) => ({ id: p.id, name: p.name, open: p.openLeads }))}
    />
  );
}
