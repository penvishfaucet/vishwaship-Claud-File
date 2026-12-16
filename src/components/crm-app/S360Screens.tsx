"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { useActiveTab } from "@/lib/use-active-tab";
import { S360_CRM } from "@/lib/crm-paths";
import { CrmLink, type Me, ToastHost, isAdmin } from "./ui";
import { LeadList } from "./Leads";
import { Attendance, LiveTeam, Profile, Timeline } from "./Team";
import { DailyReport, Leaderboard, ReportList, ReportView } from "./Reports";
import { FollowUpsScreen } from "@/components/crm2/FollowUpsScreen";
import { BellScreen, Commitments, Followups, Meetings, Negligence, Remarks, Settings } from "./More";

/** The newer CRM screens as Sales360 tabs: one row of step tabs (same look as Lead Workspace), then the screen. */
type Tab = { key: string; label: string };
const CONTROL_TABS: Tab[] = [
  { key: "team", label: "Live team" }, { key: "negligence", label: "Delays" }, { key: "leads", label: "Bulk assign" }, { key: "remarks", label: "Instructions" },
  { key: "attendance", label: "Attendance" }, { key: "timeline", label: "Activity" }, { key: "reports", label: "Team reports" },
];
const workTabs = (me: Me): Tab[] => [
  { key: "followups", label: "Follow-ups" }, { key: "meetings", label: "Meetings & demos" }, { key: "commitments", label: "Promises" },
  ...(isAdmin(me) ? [] : [{ key: "remarks", label: "Admin instructions" }, { key: "negligence", label: "My delays" }, { key: "reports", label: "My reports" }]),
  { key: "daily", label: "Daily report" }, { key: "leaderboard", label: "Leaderboard" }, { key: "me", label: "My performance" }, { key: "bell", label: "Notifications" }, { key: "settings", label: "App settings" },
];

export function S360Screens({ me }: { me: Me }) {
  const path = usePathname() ?? "";
  const sp = useSearchParams();
  const seg = path.slice(S360_CRM.length).split("/").filter(Boolean).map(decodeURIComponent);
  const admin = isAdmin(me);
  const q = (k: string) => sp?.get(k) ?? "";
  const control = admin && CONTROL_TABS.some((t) => t.key === seg[0]);
  const tabs = control ? CONTROL_TABS : workTabs(me);
  let screen: React.ReactNode;
  switch (seg[0]) {
    case "team": screen = seg[1] ? <Profile me={me} id={seg[1]} key={seg[1]} /> : admin ? <LiveTeam me={me} filter={q("f")} /> : <Profile me={me} id={me.id} />; break;
    case "negligence": screen = <Negligence me={me} />; break;
    case "leads": screen = <LeadList me={me} key={sp?.toString()} />; break;
    case "attendance": screen = <Attendance me={me} />; break;
    case "timeline": screen = <Timeline me={me} />; break;
    case "reports": screen = seg[1] ? <ReportView me={me} rkey={seg[1].replace(/-/g, "_")} key={path + sp?.toString()} /> : <ReportList me={me} />; break;
    case "meetings": screen = <Meetings me={me} />; break;
    case "commitments": screen = <Commitments me={me} />; break;
    case "remarks": screen = <Remarks me={me} />; break;
    case "daily": screen = <DailyReport me={me} />; break;
    case "leaderboard": screen = <Leaderboard me={me} />; break;
    case "me": screen = <Profile me={me} id={me.id} />; break;
    case "bell": screen = <BellScreen me={me} onRead={() => undefined} />; break;
    case "settings": screen = <Settings me={me} />; break;
    default: screen = ["missed", "rescheduled"].includes(q("tab")) ? <Followups me={me} tab={q("tab")} /> : <><FollowUpsScreen key={q("tab")} me={me} tab={q("tab")} /><p className="ca-muted"><CrmLink className="link" href="/crm/followups/?tab=missed">Missed</CrmLink> · <CrmLink className="link" href="/crm/followups/?tab=rescheduled">Rescheduled</CrmLink></p></>;
  }
  const on = tabs.some((t) => t.key === seg[0]) ? seg[0] : seg[0] === "team" ? "me" : seg[0] === "leads" ? "" : "followups";
  const row = useActiveTab<HTMLElement>(path);
  return (
    <ToastHost>
      <nav ref={row} className="s3w-tabs" aria-label={control ? "Live team and control" : "My work"}>
        {tabs.map((t) => <CrmLink key={t.key} href={t.key === "leads" ? "/crm/leads/?view=unassigned" : `/crm/${t.key}/`} className={`s3w-tab ${on === t.key ? "on" : ""}`} aria-current={on === t.key ? "page" : undefined}>{t.label}</CrmLink>)}
      </nav>
      <div className="ca">{screen}</div>
    </ToastHost>
  );
}
