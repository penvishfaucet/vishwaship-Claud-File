import "server-only";
import type { CatalogItem, ProductFormValue } from "@/components/portal/store/CatalogForms";
import { readExtras } from "@/lib/store-costs";
import { readLinkInfo } from "@/lib/store-links";
import { readAttributes, readDetails } from "@/lib/store-product-details";
import { guessValue } from "@/lib/store-links";
import { readOptionStyles } from "@/lib/store-variants";
import { getProduct, linkedFamily, listProducts, productVariants } from "./catalog";

type Product = NonNullable<Awaited<ReturnType<typeof getProduct>>>;

/** A saved product as the values of the product form. */
export async function productFormValue(orgId: string, p: Product): Promise<ProductFormValue> {
  const seo = (p.seo ?? {}) as { title?: string; description?: string };
  // rows from before an option was added or taken away do not fit the product any more
  const variants = (await productVariants(orgId, p.id, { withInactive: true })).filter((v) => (v.optionValues as string[]).length === (p.options as string[]).length);
  const family = await linkedFamily(orgId, p.linkGroup);
  const own = readLinkInfo(p.linkInfo);
  const cm = (mm: number | null) => (mm ? String(mm / 10) : "");
  const x = readExtras(p.costExtras);
  const r = (v: number) => (v ? String(v / 100) : "");
  return {
    title: p.title, slug: p.slug, description: p.description ?? "", price: String(p.pricePaise / 100), compare: p.comparePaise ? String(p.comparePaise / 100) : "",
    categoryId: p.categoryId ?? "", images: p.images as string[], stock: String(p.stock), weight: String(p.weightGrams),
    status: p.status as "draft" | "active" | "archived", featured: p.featured, seoTitle: seo.title ?? "", seoDescription: seo.description ?? "",
    sku: p.sku ?? "", hsn: p.hsn ?? "", taxPercent: String(p.taxBps / 100), lowStockAt: String(p.lowStockAt),
    costs: { product: p.unitCostPaise === null ? "" : String(p.unitCostPaise / 100), packaging: r(x.packagingPaise), labour: r(x.labourPaise), other: r(x.otherPaise), overhead: r(x.overheadPaise) },
    lengthCm: cm(p.lengthMm), breadthCm: cm(p.breadthMm), heightCm: cm(p.heightMm),
    addonIds: (p.addonIds as string[] | null) ?? [],
    attributes: readAttributes(p.attributes), details: readDetails(p.details),
    options: p.options as string[], optionStyles: readOptionStyles(p.optionStyles), imageAlts: (p.imageAlts as Record<string, string> | null) ?? {}, brand: p.brand ?? "",
    variants: variants.map((v) => ({
      image: v.image ?? null, images: (v.images as string[] | null)?.length ? (v.images as string[]) : v.image ? [v.image] : [], id: v.id, values: v.optionValues as string[], sku: v.sku ?? "",
      price: String(v.pricePaise / 100), compare: v.comparePaise ? String(v.comparePaise / 100) : "", stock: String(v.stock), weight: v.weightGrams ? String(v.weightGrams) : "",
      barcode: v.barcode ?? "", cost: v.unitCostPaise === null ? "" : String(v.unitCostPaise / 100), lengthCm: cm(v.lengthMm), breadthCm: cm(v.breadthMm), heightCm: cm(v.heightMm),
      lowStockAt: v.lowStockAt === null ? "" : String(v.lowStockAt), active: !v.archived,
    })),
    linked: { option: own?.option ?? defaultLinkOption(p.options as string[]), value: own?.value ?? "", items: family.filter((f) => f.id !== p.id).map((f) => ({ id: f.id, value: f.value })) },
  };
}

export const defaultLinkOption = (own: string[]) => ["Colour", "Design", "Model"].find((o) => !own.some((x) => x.trim().toLowerCase() === o.toLowerCase())) ?? "Style";

/**
 * "New listing in another colour": the same product as a new form, linked to the one it came from. Photos, stock, SKU, barcode and
 * page link belong to the old colour, so they start empty.
 */
export function copyForNewColour(p: Product, v: ProductFormValue): ProductFormValue {
  const link = v.linked ?? { option: "Colour", value: "", items: [] };
  const items = [...link.items];
  items.splice(readLinkInfo(p.linkInfo)?.sort ?? 0, 0, { id: p.id, value: link.value || guessValue(p.title, link.option) });
  return {
    ...v, slug: "", images: [], imageAlts: {}, sku: "", stock: "0", status: "active", featured: false, seoTitle: "", seoDescription: "",
    variants: v.variants.map((x) => ({ ...x, id: null, image: null, images: [], sku: "", barcode: "", stock: "0" })),
    linked: { option: link.option, value: "", items },
  };
}

/** Every listing the editor can pick from (add-ons, linked listings). Archived ones only when already linked, so saving keeps them. */
export async function catalogItems(orgId: string): Promise<CatalogItem[]> {
  return (await listProducts(orgId, { limit: 2000 })).filter((x) => x.status !== "archived" || x.linkGroup).map((x) => {
    const l = readLinkInfo(x.linkInfo);
    return { id: x.id, title: x.title, sku: x.sku, status: x.status, image: (x.images as string[])[0] ?? null, ...(x.linkGroup && l ? { linkGroup: x.linkGroup, linkOption: l.option, linkValue: l.value } : {}) };
  });
}
