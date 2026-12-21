import { notFound } from "next/navigation";
import { readExtras } from "@/lib/store-costs";
import { readAttributes, readDetails } from "@/lib/store-product-details";
import { ProductForm } from "@/components/portal/store/CatalogForms";
import { getProduct, listCategories, listProducts, productVariants } from "@/server/store/catalog";
import { requireStorePage } from "@/server/store/portal";
import { featureConfig } from "@/server/store/features";
import { readOptionStyles } from "@/lib/store-variants";
import "@/styles/store.css";

export const metadata = { title: "Edit product — Vishwaship" };

export default async function EditProduct({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, store } = await requireStorePage();
  const { id } = await params;
  const p = await getProduct(ctx.org.id, id);
  if (!p) notFound();
  const cats = await listCategories(ctx.org.id);
  const seo = (p.seo ?? {}) as { title?: string; description?: string };
  // rows from before an option was added or taken away do not fit the product any more
  const variants = (await productVariants(ctx.org.id, p.id, { withInactive: true })).filter((v) => (v.optionValues as string[]).length === (p.options as string[]).length);
  const { limits } = await featureConfig();
  const cm = (mm: number | null) => (mm ? String(mm / 10) : "");
  const catalog = (await listProducts(ctx.org.id, { limit: 2000 })).filter((x) => x.status !== "archived").map((x) => ({ id: x.id, title: x.title, sku: x.sku, status: x.status }));
  return (
    <>
      <div className="page-h">
        <div><p className="small muted" style={{ margin: 0 }}><a href="/portal/store/products/">Store products</a></p><h1>{p.title}</h1></div>
        {p.status === "active" && <a className="btn btn-outline" href={`/s/${store.slug}/products/${p.slug}/?preview=1`} target="_blank" rel="noopener">View in store</a>}
      </div>
      <ProductForm id={p.id} storeSlug={store.slug} limits={{ maxVariants: limits.maxVariants, maxImages: limits.maxImages }} categories={cats.map((c) => ({ id: c.id, name: c.name }))} catalog={catalog}
        initial={{
          title: p.title, slug: p.slug, description: p.description ?? "", price: String(p.pricePaise / 100), compare: p.comparePaise ? String(p.comparePaise / 100) : "",
          categoryId: p.categoryId ?? "", images: p.images as string[], stock: String(p.stock), weight: String(p.weightGrams),
          status: p.status as "draft" | "active" | "archived", featured: p.featured, seoTitle: seo.title ?? "", seoDescription: seo.description ?? "",
          sku: p.sku ?? "", hsn: p.hsn ?? "", taxPercent: String(p.taxBps / 100), lowStockAt: String(p.lowStockAt),
          costs: (() => { const x = readExtras(p.costExtras); const r = (v: number) => (v ? String(v / 100) : ""); return { product: p.unitCostPaise === null ? "" : String(p.unitCostPaise / 100), packaging: r(x.packagingPaise), labour: r(x.labourPaise), other: r(x.otherPaise), overhead: r(x.overheadPaise) }; })(), lengthCm: p.lengthMm ? String(p.lengthMm / 10) : "", breadthCm: p.breadthMm ? String(p.breadthMm / 10) : "", heightCm: p.heightMm ? String(p.heightMm / 10) : "",
          addonIds: (p.addonIds as string[] | null) ?? [],
          attributes: readAttributes(p.attributes), details: readDetails(p.details),
          options: p.options as string[], optionStyles: readOptionStyles(p.optionStyles), imageAlts: (p.imageAlts as Record<string, string> | null) ?? {}, brand: p.brand ?? "",
          variants: variants.map((v) => ({
            image: v.image ?? null, images: (v.images as string[] | null)?.length ? (v.images as string[]) : v.image ? [v.image] : [], id: v.id, values: v.optionValues as string[], sku: v.sku ?? "",
            price: String(v.pricePaise / 100), compare: v.comparePaise ? String(v.comparePaise / 100) : "", stock: String(v.stock), weight: v.weightGrams ? String(v.weightGrams) : "",
            barcode: v.barcode ?? "", cost: v.unitCostPaise === null ? "" : String(v.unitCostPaise / 100), lengthCm: cm(v.lengthMm), breadthCm: cm(v.breadthMm), heightCm: cm(v.heightMm),
            lowStockAt: v.lowStockAt === null ? "" : String(v.lowStockAt), active: !v.archived,
          })),
        }} />
    </>
  );
}
