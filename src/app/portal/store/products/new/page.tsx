import { ProductForm } from "@/components/portal/store/CatalogForms";
import { getProduct, listCategories } from "@/server/store/catalog";
import { catalogItems, copyForNewColour, productFormValue } from "@/server/store/product-form";
import { requireStorePage } from "@/server/store/portal";
import { featureConfig } from "@/server/store/features";
import "@/styles/store.css";

export const metadata = { title: "Add product — Vishwaship" };

export default async function NewProduct({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { ctx, store } = await requireStorePage();
  const cats = await listCategories(ctx.org.id);
  const { limits } = await featureConfig();
  // ?from=<product>: the same product in another colour, already linked to that listing
  const { from } = await searchParams;
  const src = typeof from === "string" ? await getProduct(ctx.org.id, from) : null;
  const [copy, catalog] = await Promise.all([src ? productFormValue(ctx.org.id, src).then((v) => copyForNewColour(src, v)) : null, catalogItems(ctx.org.id)]);
  return (
    <>
      <div className="page-h"><div><p className="small muted" style={{ margin: 0 }}><a href="/portal/store/products/">Store products</a></p><h1>{src ? "New listing in another colour" : "Add product"}</h1>{src && <p className="small muted" style={{ margin: 0 }}>Copied from {src.title}. Change the name, write the colour under Linked listings, and add photos and stock.</p>}</div></div>
      <ProductForm storeSlug={store.slug} categories={cats.map((c) => ({ id: c.id, name: c.name }))} catalog={catalog}
        initial={copy ?? { title: "", slug: "", description: "", price: "", compare: "", categoryId: "", images: [], stock: "10", weight: "500", status: "active", featured: false, seoTitle: "", seoDescription: "", sku: "", hsn: "", taxPercent: "0", lowStockAt: "5", lengthCm: "", breadthCm: "", heightCm: "", options: [], variants: [], optionStyles: {}, imageAlts: {}, brand: "", linked: { option: "Colour", value: "", items: [] } }} limits={{ maxVariants: limits.maxVariants, maxImages: limits.maxImages }} />
    </>
  );
}
