import { PLAN_LABEL, type PlanKey } from "@/lib/plans";

/** Metal colours per plan: highlight, body, shadow, engraving. */
const METAL: Record<PlanKey, { hi: string; mid: string; lo: string; ink: string }> = {
  bronze: { hi: "#f6cfa8", mid: "#c9824c", lo: "#7a4320", ink: "#5a2c0f" },
  silver: { hi: "#ffffff", mid: "#c7ccd4", lo: "#7c8592", ink: "#3c4552" },
  gold: { hi: "#fff4b8", mid: "#e9b828", lo: "#9a6a00", ink: "#6b4800" },
  platinum: { hi: "#f2f5ff", mid: "#a9b4d6", lo: "#46527e", ink: "#1d2647" },
};

/** Laurel leaves along one side of the medal (side -1 = left, 1 = right). */
function laurel(side: -1 | 1) {
  const out: Array<{ x: number; y: number; r: number }> = [];
  for (let i = 0; i < 6; i++) {
    const deg = 122 + i * 20; // from low on the side up to the top, clear of the name
    const a = (deg * Math.PI) / 180;
    const x = 50 + side * -Math.cos(a) * 29, y = 50 + Math.sin(a) * 29;
    out.push({ x, y, r: side * (deg - 90 + 30) });
  }
  return out;
}
const LEAVES = [...laurel(-1), ...laurel(1)];

/**
 * A round medal (owner 2026-12-04, "medal with ribbon" style): metal disc with a bevelled rim, laurel wreath, a star
 * (Platinum: a diamond), the plan name engraved, and two red ribbon tails. Our own drawing, one per plan colour.
 */
export function PlanMedal({ plan, size = 72, text = true }: { plan: PlanKey; size?: number; text?: boolean }) {
  // same plan + size = the same drawing, so a repeated gradient id is harmless (no hook: works in Server Components)
  const id = `${plan}${Math.round(size)}${text ? "t" : "n"}`;
  const m = METAL[plan];
  const g = (n: string) => `pm${id}${n}`;
  return (
    <svg className="pm" width={size} height={size * 1.2} viewBox="0 0 100 120" role="img" aria-label={`${PLAN_LABEL[plan]} medal`}>
      <defs>
        <linearGradient id={g("rim")} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={m.hi} /><stop offset=".5" stopColor={m.mid} /><stop offset="1" stopColor={m.lo} /></linearGradient>
        <linearGradient id={g("face")} x1="1" y1="1" x2="0" y2="0"><stop offset="0" stopColor={m.hi} /><stop offset=".55" stopColor={m.mid} /><stop offset="1" stopColor={m.lo} /></linearGradient>
        <radialGradient id={g("gl")} cx=".35" cy=".3" r=".6"><stop offset="0" stopColor="#fff" stopOpacity=".75" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
        <linearGradient id={g("rib")} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#e23b3b" /><stop offset="1" stopColor="#9e1717" /></linearGradient>
      </defs>
      {/* ribbon tails behind the medal */}
      <path d="M30 78 L46 84 L38 118 L31 110 L22 115 Z" fill={`url(#${g("rib")})`} />
      <path d="M70 78 L54 84 L62 118 L69 110 L78 115 Z" fill={`url(#${g("rib")})`} />
      <path d="M33 86 L41 89 L36 110" fill="none" stroke="#fff" strokeOpacity=".25" strokeWidth="1.2" />
      <path d="M67 86 L59 89 L64 110" fill="none" stroke="#fff" strokeOpacity=".25" strokeWidth="1.2" />
      {/* disc: rim, bevelled face, inner line */}
      <circle cx="50" cy="50" r="44" fill={`url(#${g("rim")})`} stroke={m.lo} strokeWidth="1" />
      <circle cx="50" cy="50" r="37" fill={`url(#${g("face")})`} />
      <circle cx="50" cy="50" r="34" fill="none" stroke={m.hi} strokeOpacity=".7" strokeWidth="1" />
      {/* laurel wreath */}
      <g fill={m.ink} fillOpacity=".6" stroke={m.hi} strokeOpacity=".6" strokeWidth=".5">
        {LEAVES.map((l, i) => <ellipse key={i} cx={l.x} cy={l.y} rx="2" ry="4.4" transform={`rotate(${l.r} ${l.x} ${l.y})`} />)}
      </g>
      {/* star, or a diamond for Platinum */}
      {plan === "platinum"
        ? <g transform={text ? "translate(0 -4)" : "translate(0 2)"}><path d="M40 42 L44.5 36 H55.5 L60 42 L50 56 Z" fill={m.lo} /><path d="M40 42 H60 M44.5 36 L50 42 L55.5 36 M50 42 V56" fill="none" stroke={m.hi} strokeWidth="1" strokeOpacity=".8" /></g>
        : <path transform={text ? "translate(0 -4)" : "translate(0 3)"} d="M50 33 L53.5 41.5 L62.5 42.2 L55.6 48 L57.8 56.8 L50 52 L42.2 56.8 L44.4 48 L37.5 42.2 L46.5 41.5 Z" fill={m.lo} stroke={m.hi} strokeWidth="1" />}
      {text && <text x="50" y="66" textAnchor="middle" fontSize={plan === "platinum" ? 7.6 : 9} fontWeight="800" letterSpacing={plan === "platinum" ? ".3" : ".9"} fill={m.ink} stroke={m.hi} strokeWidth=".35" fontFamily="inherit">{PLAN_LABEL[plan].toUpperCase()}</text>}
      {/* shine */}
      <circle cx="50" cy="50" r="43" fill={`url(#${g("gl")})`} />
    </svg>
  );
}

/**
 * The account's plan badge (owner 2026-12-04): a small medal and the plan name in a pill (sm: menus and text, md:
 * headers), or the full medal with ribbon (lg: profile and My Plan).
 */
export function PlanBadge({ plan, size = "md", suffix = true, title }: { plan: PlanKey; size?: "sm" | "md" | "lg"; suffix?: boolean; title?: string }) {
  if (size === "lg") {
    return (
      <span className="pb-medal" title={title ?? `${PLAN_LABEL[plan]} plan`}>
        <PlanMedal plan={plan} size={96} />
      </span>
    );
  }
  return (
    <span className={`pb pb-${plan} pb-${size}`} title={title ?? `${PLAN_LABEL[plan]} plan`}>
      <PlanMedal plan={plan} size={size === "sm" ? 15 : 19} text={false} />
      <span className="pb-t">{PLAN_LABEL[plan]}{suffix && <span className="pb-s"> Plan</span>}</span>
    </span>
  );
}
