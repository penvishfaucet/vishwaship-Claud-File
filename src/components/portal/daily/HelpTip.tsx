import "@/styles/client-daily.css";
import { HELP_TIPS, type HelpTipKey } from "@/lib/client-help";
import { clientDailyWorkOn } from "@/server/portal/daily";

/** A short "how this screen works" note the client can open. Text lives in one place: src/lib/client-help.ts. */
export async function HelpTip({ screen }: { screen: HelpTipKey }) {
  if (!(await clientDailyWorkOn())) return null;
  const tip = HELP_TIPS[screen];
  return (
    <details className="cd-tip">
      <summary>{tip.title}</summary>
      <ul>{tip.points.map((p, i) => <li key={i}>{p}</li>)}</ul>
    </details>
  );
}
