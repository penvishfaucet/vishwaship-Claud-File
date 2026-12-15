import { type AccountRate, rateLabel } from "@/lib/account-rate";

/** The rates active on a customer account (owner 2026-12-15): customer list, profiles, lead cards. */
export function RateBadge({ rate }: { rate: Pick<AccountRate, "kind" | "label" | "extras"> }) {
  return <span className={`rate-badge rb-${rate.kind}`} title={["Active rates", ...rate.extras].join(" · ")}>₹ {rateLabel(rate)}</span>;
}
