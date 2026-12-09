import { BrandLogo } from "@/components/BrandLogo";
import "@/styles/team.css";
import { T } from "@/lib/team/strings";

/** Frame for candidate-facing pages (apply, candidate portal, offer link). */
export function PublicShell({ children, mock, right }: { children: React.ReactNode; mock?: boolean; right?: React.ReactNode }) {
  return (
    <div className="tm">
      <a className="tm-skip" href="#tm-main">Skip to content</a>
      <header className="tm-top"><span className="tm-brand" aria-label="Vishwaship Careers"><BrandLogo height={30} onDark /><span className="tm-brand-label">Careers</span></span><div className="tm-who">{right}</div></header>
      {mock ? <div className="tm-banner sim" role="status">{T.simulatedBanner}</div> : null}
      <main className="tm-pub" id="tm-main">{children}</main>
    </div>
  );
}
