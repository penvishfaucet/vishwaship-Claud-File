import { PLAN_LABEL, type PlanKey } from "@/lib/plans";

/** Medal with a star (Platinum: a diamond); the disc takes the badge's icon colour (currentColor). */
function Medal({ plan }: { plan: PlanKey }) {
  return (
    <svg className="pb-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M7.2 1.5h3.3l2.1 5.2-2.6 1.6zM16.8 1.5h-3.3l-2.1 5.2 2.6 1.6z" className="pb-rib" />
      <circle cx="12" cy="14.5" r="7.6" fill="currentColor" />
      <circle cx="12" cy="14.5" r="5.9" fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth="1" />
      {plan === "platinum"
        ? <><path d="M9.3 12.2l1.3-1.6h2.8l1.3 1.6L12 18z" fill="#fff" /><path d="M9.3 12.2h5.4M10.6 10.6l1.4 1.6 1.4-1.6M12 12.2V18" fill="none" stroke="currentColor" strokeWidth=".6" strokeOpacity=".55" /></>
        : <path d="M12 10.4l1.27 2.6 2.86.4-2.07 2 .49 2.85L12 16.9l-2.55 1.35.49-2.85-2.07-2 2.86-.4z" fill="#fff" />}
    </svg>
  );
}

/**
 * The account's plan badge (owner 2026-12-04): Bronze, Silver, Gold or Platinum with a medal, so the customer sees at
 * a glance which plan the account is on. sm: inline in text and menus; md: headers; lg: the profile and My Plan hero.
 */
export function PlanBadge({ plan, size = "md", suffix = true, title }: { plan: PlanKey; size?: "sm" | "md" | "lg"; suffix?: boolean; title?: string }) {
  return (
    <span className={`pb pb-${plan} pb-${size}`} title={title ?? `${PLAN_LABEL[plan]} plan`}>
      <Medal plan={plan} />
      <span className="pb-t">{PLAN_LABEL[plan]}{suffix && <span className="pb-s"> Plan</span>}</span>
    </span>
  );
}
