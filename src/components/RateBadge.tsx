import { Crown } from "lucide-react";
import { type AccountRate, ratePlanName, rateTone } from "@/lib/account-rate";

/** The rates active on a customer account (owner 2026-12-15): customer list, profiles, lead cards. */
export function RateBadge({ rate }: { rate: Pick<AccountRate, "kind" | "label" | "extras" | "base"> }) {
  return <span className={`rate-badge rt-${rateTone(rate)}`} title={["Active rates", ...rate.extras].join(" · ")}><Crown size={12} aria-hidden /> {ratePlanName(rate)}</span>;
}
