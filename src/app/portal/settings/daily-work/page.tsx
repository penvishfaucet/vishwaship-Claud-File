import Link from "next/link";
import { notFound } from "next/navigation";
import { DailyWorkForm } from "@/components/portal/daily/DailyWorkForm";
import { portalContext } from "@/server/portal/context";
import { clientDailyWorkOn, dailyWorkSettings } from "@/server/portal/daily";

export default async function DailyWorkSettingsPage() {
  if (!(await clientDailyWorkOn())) notFound();
  const ctx = await portalContext();
  const s = await dailyWorkSettings(ctx.org.id);
  return (
    <>
      <div className="page-h">
        <div><h1>Daily work settings</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Small choices that make your daily shipping faster.</p></div>
        <div className="actions"><Link className="btn btn-outline" href="/portal/">Back to home</Link></div>
      </div>
      <DailyWorkForm initial={s} />
      <p className="small muted" style={{ marginTop: 12 }}>Want a fixed courier for certain orders? Use <Link className="link" href="/portal/settings/auto-assign/">Auto-Assign Rules</Link>. Those rules are followed first when you book with “My auto-assign rules”.</p>
    </>
  );
}
