import Link from "next/link";
import { Board } from "@/components/sales360/S360Client";
import { quickMessages } from "@/server/crm/leads";
import { pageActor } from "@/server/sales360/actor";
import { isMgr, listLeads, namesOf, salesPeople } from "@/server/sales360/core";
import { links, ordersText, toneOf } from "@/server/sales360/view";
import { BOARD_STAGES, CLOSE_REASONS as LOST_REASONS, STAGES, SYSTEM_STAGES, qualityLabel, stageLabel } from "@/lib/sales360";

export const dynamic = "force-dynamic";

/** Sales360 → Pipeline (Kanban). Drag a card, or use "Move to…" on a phone (design p.5). */
export default async function Pipeline({ searchParams }: { searchParams: Promise<{ owner?: string; quality?: string }> }) {
  const sp = await searchParams;
  const a = await pageActor();
  const mgr = isMgr(a);
  const [{ rows, total }, people, msgs] = await Promise.all([
    listLeads(a, { view: "all", owner: sp.owner, quality: sp.quality, sort: "score" }, 600).then(async (r) => ({ ...r, rows: r.rows.filter((l) => l.stage !== "closed") })),
    mgr ? salesPeople() : Promise.resolve([]), quickMessages(),
  ]);
  const names = await namesOf(rows.map((r) => r.assignedTo));
  const intro = msgs.find((m) => m.key === "intro")?.text ?? "";
  const count = (s: string) => rows.filter((r) => r.stage === s).length;
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>Sales pipeline</h2><p className="s3-sub">{mgr ? (sp.owner ? names.get(sp.owner) ?? "One executive" : "All executives") : "My leads"} · active opportunities (best score first{total > 600 ? ", top 600" : ""})</p></div>
        <div className="row" style={{ gap: 8 }}>
          {mgr && (
            <form className="row" style={{ gap: 6 }}>
              <select className="select" name="owner" defaultValue={sp.owner ?? ""} aria-label="Owner"><option value="">All executives</option><option value="none">Unassigned</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <button className="s3-btn sm">Show</button>
            </form>
          )}
          <Link className="s3-btn" href="/admin/sales360/leads/">Table view</Link>
        </div>
      </div>
      <Board
        columns={BOARD_STAGES.map((s) => ({ key: s, label: stageLabel(s), count: count(s), system: SYSTEM_STAGES.includes(s) }))}
        cards={rows.map((l) => ({ id: l.id, name: l.name, company: l.company ?? "", orders: `${ordersText(l)} / mo`, quality: qualityLabel(l.quality), qualityTone: toneOf(l.quality), owner: l.assignedTo ? names.get(l.assignedTo) ?? "—" : "Unassigned", stage: l.stage, ...links(l, intro) }))}
        movable={STAGES.filter((s) => !SYSTEM_STAGES.includes(s.key)).map((s) => ({ key: s.key, label: s.label }))}
        lostReasons={LOST_REASONS.map((r) => ({ key: r.key, label: r.label }))}
      />
      <p className="s3-muted">Closed leads are not on the board — see <Link className="link" href="/admin/sales360/leads/?stage=closed">Closed</Link>. Interested → Recharge Pending → Converted also move by themselves from the customerRegistered → Converted move by themselves from the customer&apos;s signup, KYC and first verified recharge.apos;s signup, KYC approval and first verified recharge.</p>
    </>
  );
}
