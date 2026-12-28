import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { LABEL_BRAND_STYLE, LABEL_PRINT_OPTIONS } from "@/lib/org-settings";
import { apiError, parseJson } from "@/server/http";
import { renderSampleLabel } from "@/server/labels/render";
import { whiteLabelBrand } from "@/server/labels/account-overrides";
import { getDb, schema } from "@/server/db/client";
import { eq } from "drizzle-orm";
import { rateLimit } from "@/server/security/rate-limit";

const Body = z.object({
  format: z.enum(["a4_4up", "thermal_4x6", "full_a4_4up", "full_4x6"]).default("thermal_4x6"),
  logo: z.string().max(400_000).regex(/^$|^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/, "Logo must be PNG or JPG").default(""),
  brandMode: z.enum(["logo", "text"]).default("logo"),
  brandText: z.string().trim().max(40).default(""),
  logoSize: z.enum(["s", "m", "l"]).default("l"),
  ...LABEL_BRAND_STYLE,
  ...LABEL_PRINT_OPTIONS,
});

/** POST /api/portal/labels/preview — a sample label (made-up order) with the logo / brand name being set up, before it is saved. */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const rl = await rateLimit(`label-preview:${s.orgId}`, 60, 300);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many previews - try again in a few minutes");
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const { format, ...brand } = p.data;
  const [org] = await (await getDb()).select({ merchantId: schema.orgs.merchantId }).from(schema.orgs).where(eq(schema.orgs.id, s.orgId));
  const pdf = await renderSampleLabel(format, { ...brand, showLogo: true }, whiteLabelBrand(org?.merchantId));
  return new Response(Buffer.from(pdf), { headers: { "content-type": "application/pdf", "content-disposition": 'inline; filename="sample-label.pdf"', "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}
