import { LabelSettings } from "@/components/portal/LabelSettings";
import { ORG_SETTING_SCHEMAS } from "@/lib/org-settings";
import { orgSetting } from "@/server/couriers";
import { whiteLabelBrand } from "@/server/labels/account-overrides";
import { portalContext } from "@/server/portal/context";

export default async function LabelSettingPage() {
  const ctx = await portalContext();
  const saved = await orgSetting<Record<string, unknown>>(ctx.org.id, "label_settings");
  const parsed = ORG_SETTING_SCHEMAS.label_settings.safeParse(saved ?? {});
  const v = parsed.success ? parsed.data : ORG_SETTING_SCHEMAS.label_settings.parse({ ...(saved ?? {}), logo: "" });
  const invoice = await orgSetting<{ logo?: string; businessName?: string }>(ctx.org.id, "invoice_settings");
  return (
    <>
      <div className="page-h"><div><h1>Label Setting</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Put your own logo or brand name on your shipping labels, choose what prints on them and your default label format.</p></div></div>
      <LabelSettings initial={v as never} invoiceLogo={invoice?.logo ?? ""} businessName={(invoice?.businessName || ctx.org.businessName || "").slice(0, 40)} whiteLabel={whiteLabelBrand(ctx.org.merchantId)} />
    </>
  );
}
