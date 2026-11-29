import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { FranchiseError } from "./service";
import type { FrContext } from "./team";

/**
 * Franchise branding (owner 2026-11-29): the franchise's name, logo and contact shown to ITS OWN customers in their
 * Vishwaship portal ("Your local partner"), so customers know whom to call. Vishwaship's own brand stays on the site,
 * invoices from Vishwaship and labels. Admin allows it per franchise (permission "branding.edit").
 */
export const BrandingInput = z.object({
  name: z.string().trim().min(2, "Enter the name your customers know you by").max(60),
  phone: z.string().trim().max(20).regex(/^$|^[+\d][\d\s-]{6,19}$/, "Enter a phone number").default(""),
  whatsapp: z.string().trim().max(20).regex(/^$|^[+\d][\d\s-]{6,19}$/, "Enter a WhatsApp number").default(""),
  email: z.string().trim().max(160).email("Enter a valid email").or(z.literal("")).default(""),
  logo: z.string().max(210_000, "Logo too large (max 150 KB)").regex(/^$|^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, "Logo must be PNG, JPG or WebP").default(""),
  show: z.boolean().default(true),
});
export type Branding = z.output<typeof BrandingInput>;

export async function saveBranding(ctx: FrContext, input: z.input<typeof BrandingInput>) {
  if (!ctx.owner || !ctx.perms.has("branding.edit")) throw new FranchiseError("Only the franchise owner can change branding (and Vishwaship must allow it)");
  const p = BrandingInput.safeParse(input);
  if (!p.success) throw new FranchiseError(p.error.issues[0].message);
  const db = await getDb();
  await db.update(schema.franchises).set({ branding: p.data, updatedAt: new Date() }).where(eq(schema.franchises.id, ctx.franchise.id));
  await audit({ actorUserId: ctx.franchise.userId, actorKind: "franchise", action: "franchise.branding", targetType: "franchise", targetId: ctx.franchise.id, details: { name: p.data.name, show: p.data.show, logo: !!p.data.logo } });
}

/** The partner card a customer sees, or null (no franchise, not allowed, switched off, franchise not active). */
export async function partnerFor(orgId: string): Promise<(Branding & { code: string }) | null> {
  const db = await getDb();
  const [r] = await db.select({ f: schema.franchises }).from(schema.orgs).innerJoin(schema.franchises, eq(schema.franchises.id, schema.orgs.franchiseId)).where(eq(schema.orgs.id, orgId));
  if (!r || r.f.status !== "active" || !r.f.branding) return null;
  const { franchiseAllowed } = await import("@/lib/franchise-perms");
  if (!franchiseAllowed(r.f.permissions).includes("branding.edit")) return null;
  const b = BrandingInput.safeParse(r.f.branding);
  return b.success && b.data.show ? { ...b.data, code: r.f.code } : null;
}
