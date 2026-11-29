import { BrandingInput } from "@/server/franchise/branding";
import { saveBrandingAction } from "@/server/franchise/franchise-actions";
import { requireFranchise } from "@/server/franchise/session";
import { LogoField } from "./LogoField";

export const dynamic = "force-dynamic";

/** Franchise → Branding: name, logo and contact its own customers see in their Vishwaship portal. */
export default async function FranchiseBrand({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const { franchise: f, perms } = await requireFranchise("owner");
  const sp = await searchParams;
  const b = BrandingInput.safeParse(f.branding ?? {}).data ?? { name: f.businessName, phone: f.mobile, whatsapp: f.mobile, email: f.email, logo: "", show: true };
  const allowed = perms.has("branding.edit");
  return (
    <>
      <div className="page-h"><div><h1>Branding</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Your customers see this card on their Vishwaship dashboard and support page, so they know whom to call. Vishwaship&apos;s own brand stays on the website, labels and Vishwaship invoices.</p></div></div>
      {sp.ok && <p className="ok-box small mb12" role="status">{sp.ok}</p>}
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}
      {!allowed ? <p className="note small">Vishwaship has not turned on branding for your franchise. Ask your Vishwaship manager.</p> : (
        <form action={saveBrandingAction} className="card col" style={{ padding: 16, gap: 10, maxWidth: 620 }}>
          <div className="field"><label htmlFor="bn">Name shown to customers</label><input id="bn" name="name" className="input" maxLength={60} defaultValue={b.name || f.businessName} required /></div>
          <LogoField initial={b.logo} />
          <div className="row wrap" style={{ gap: 10 }}>
            <div className="field" style={{ flex: "1 1 160px" }}><label htmlFor="bp">Phone</label><input id="bp" name="phone" className="input" maxLength={20} defaultValue={b.phone} /></div>
            <div className="field" style={{ flex: "1 1 160px" }}><label htmlFor="bw">WhatsApp</label><input id="bw" name="whatsapp" className="input" maxLength={20} defaultValue={b.whatsapp} /></div>
            <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor="be">Email</label><input id="be" name="email" type="email" className="input" maxLength={160} defaultValue={b.email} /></div>
          </div>
          <label className="check small"><input type="checkbox" name="show" defaultChecked={b.show} /> Show this card to my customers</label>
          <button className="btn btn-orange" style={{ alignSelf: "flex-start" }}>Save</button>
        </form>
      )}
    </>
  );
}
