/* eslint-disable @next/next/no-img-element */
/**
 * The page-change animations an online store can pick (Theme → Brand → Page loading animation).
 * Drawn in the store's own colour and logo, never with Vishwaship branding. Used by RouteTransition on storefronts
 * and as the small previews in the theme editor. Styles: .sl-* in src/styles/route-transition.css.
 */
export type StoreLoaderKind = "bar" | "spinner" | "dots" | "logo" | "none";

/** icon: the square favicon, preferred inside the spinner ring (a wide logo looks tiny there). */
export function StoreLoaderArt({ kind, color, logo, icon, name, small }: { kind: StoreLoaderKind; color: string; logo: string | null; icon?: string | null; name?: string; small?: boolean }) {
  const style = { "--sl": color } as React.CSSProperties;
  const cls = `sl${small ? " sl-sm" : ""}`;
  if (kind === "bar") return <span className={`${cls} sl-bar`} style={style} aria-hidden><i /></span>;
  if (kind === "spinner") return (
    <span className={`${cls} sl-spin`} style={style} aria-hidden>
      <svg viewBox="0 0 64 64"><circle className="trk" cx="32" cy="32" r="28" /><circle className="arc" cx="32" cy="32" r="28" /></svg>
      {(icon || logo) && <img src={(icon || logo)!} alt="" />}
    </span>
  );
  if (kind === "dots") return <span className={`${cls} sl-dots`} style={style} aria-hidden><i /><i /><i /></span>;
  if (kind === "logo") return (
    <span className={`${cls} sl-logo`} style={style} aria-hidden>
      {logo ? <img src={logo} alt="" /> : <b>{(name || "S").trim().charAt(0).toUpperCase()}</b>}
    </span>
  );
  return <span className={`${cls} sl-none`} aria-hidden>—</span>;
}
