import "@/styles/simple-crm.css";
import { redirect } from "next/navigation";
import { SimpleCrm } from "@/components/sales360/SimpleCrm";
import { quickMessages } from "@/server/crm/leads";
import { pageActor } from "@/server/sales360/actor";
import { cadenceSettings, isMgr, namesOf, salesPeople } from "@/server/sales360/core";
import { sheetStatus } from "@/server/sales360/live-sheet";
import { boxCounts, boxList, boxTalks, stepCounts } from "@/server/sales360/simple";
import { workCards } from "@/server/sales360/work";
import { BOXES, type BoxKey, SUB_BOXES, isBox } from "@/lib/simple-crm";
import { SOURCE_LABEL, istShort } from "@/lib/crm";
import { CLOSE_REASONS, FOLLOW_UP_PRESETS, QUALITIES, STAGES, leadRef, s360Outcome } from "@/lib/sales360";
import { UNANSWERED } from "@/lib/sales360-calls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Simple CRM — Sales360" };

/** Where Start Work begins when no box was picked: new leads, then the ones to call again, then customers to help. */
const WORK_ORDER: BoxKey[] = ["first_call", "need_call", "not_connected", "potential", "kyc_pending", "kyc_done"];

/** Sales360 → Simple CRM (owner 2026-12-18, the only CRM screen since 2026-12-26): nine boxes, the open box as cards, Start Working. */
export default async function Page({ searchParams }: { searchParams: Promise<{ box?: string; q?: string; page?: string; owner?: string; work?: string; step?: string; leads?: string }> }) {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  const sp = await searchParams;
  const mgr = isMgr(a), work = sp.work === "1";
  const q = (sp.q ?? "").trim(), owner = mgr ? sp.owner ?? "" : "";
  // giving out leads is the owner's and managers' work: a salesman has no "Ready to Assign" box (owner 2026-12-26)
  const boxes = BOXES.filter((b) => mgr || b.key !== "ready");
  const counts = await boxCounts(a, { q, owner });
  const start: BoxKey = mgr ? "ready" : "first_call";
  // a search opens the first box that has a match; an empty first box gives way to the next one with leads
  const box = isBox(sp.box) && boxes.some((b) => b.key === sp.box) ? sp.box : work ? WORK_ORDER.find((k) => counts[k]) ?? start : [start, ...boxes.map((b) => b.key)].find((k) => counts[k]) ?? start;
  const subs = SUB_BOXES[box], step = subs && /^[1-4]$/.test(sp.step ?? "") ? Number(sp.step) : 0; // the four boxes inside a call box
  const ids = work ? (sp.leads ?? "").split(",").filter((x) => /^[\w-]{3,40}$/.test(x)) : []; // the running work: its own leads, in its own order
  const [list, people, live, msgs, plan, stepN] = await Promise.all([
    boxList(a, box, { q, page: Number(sp.page) || 1, owner, step, ids }), mgr ? salesPeople() : Promise.resolve([]), a.s360 === "owner" ? sheetStatus() : Promise.resolve(null), quickMessages(), cadenceSettings(), subs ? stepCounts(a, box, { q, owner }) : Promise.resolve([]),
  ]);
  const [names, talks] = await Promise.all([namesOf(list.rows.map((r) => r.assignedTo)), boxTalks(list.rows.map((r) => r.id))]);
  const base = await workCards(a, list.rows, names, msgs.find((m) => m.key === "intro")?.text ?? "");
  const cards = list.rows.map((r, i) => ({
    ...base[i], ref: leadRef(r.leadNo), city: r.city ?? "", source: [SOURCE_LABEL[r.source] ?? r.source, r.campaign].filter(Boolean).join(" · "), came: istShort(r.createdAt),
    callN: r.callAttempts, missed: UNANSWERED.includes(r.lastCallOutcome ?? ""),
    lastCall: r.lastCallAt ? `${{ info_sent: "Talked", callback: "Talked, call again", no_answer: "Not picked up", wrong_number: "Wrong number" }[r.lastCallOutcome ?? ""] ?? s360Outcome(r.lastCallOutcome)?.label ?? ""} · ${istShort(r.lastCallAt)}` : "",
    msgN: Number(r.msgs), lastMsg: r.lastMsgAt ? istShort(new Date(r.lastMsgAt)) : "",
    talks: (talks.get(r.id) ?? []).map((t) => ({ ...t, at: istShort(t.at) })),
  }));
  const opt = (x: { key: string; label: string }) => ({ key: x.key, label: x.label });
  return (
    <SimpleCrm key={`${box}|${step}|${work}|${list.page}|${q}|${owner}`}
      boxes={boxes.map((b) => ({ key: b.key, label: b.label, hint: b.hint, tone: b.tone, account: b.account, n: counts[b.key] }))}
      steps={(subs ?? []).map((label, i) => ({ n: i + 1, label, count: stepN[i] ?? 0 }))} step={step}
      box={box} cards={cards} total={list.total} page={list.page} pages={list.pages} q={q} owner={owner} work={work}
      live={live && { on: live.on, last: live.lastSyncAt ? istShort(new Date(live.lastSyncAt)) : "" }}
      uid={a.userId} manager={mgr} people={people.map((p) => ({ id: p.id, name: p.name, open: p.openLeads }))}
      shared={{
        stages: STAGES.map(opt), closeReasons: CLOSE_REASONS.map(opt), outcomes: [], presets: FOLLOW_UP_PRESETS.map(opt), priorities: QUALITIES.map(opt),
        messages: msgs.filter((m) => m.text.trim()).slice(0, 6), planMessages: plan.messages.map((m) => m.text), me: (a.name ?? "").trim().split(/\s+/)[0] || "Vishwaship team",
      }}
    />
  );
}
