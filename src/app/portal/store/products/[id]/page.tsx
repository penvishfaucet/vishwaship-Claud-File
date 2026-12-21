import { notFound } from "next/navigation";
import { ProductForm } from "@/components/portal/store/CatalogForms";
import { getProduct, listCategories } from "@/server/store/catalog";
import { catalogItems, productFormValue } from "@/server/store/product-form";
import { requireStorePage } from "@/server/store/portal";
import { featureConfig } from "@/server/store/features";
import "@/styles/store.css";

export const metadata = { title: "Edit product — Vishwaship" };

export default async function EditProduct({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, store } = await requireStorePage();
  const { id } = await params;
  const p = await getProduct(ctx.org.id, id);
  if (!p) notFound();
  const cats = await listCategories(ctx.org.id);
  const { limits } = await featureConfig();
  const [initial, catalog] = await Promise.all([productFormValue(ctx.org.id, p), catalogItems(ctx.org.id)]);
  return (
    <>
      <div className="page-h">
        <div><p className="small muted" style={{ margin: 0 }}><a href="/portal/store/products/">Store products</a></p><h1>{p.title}</h1></div>
        {p.status === "active" && <a className="btn btn-outline" href={`/s/${store.slug}/products/${p.slug}/?preview=1`} target="_blank" rel="noopener">View in store</a>}
      </div>
      <ProductForm id={p.id} storeSlug={store.slug} limits={{ maxVariants: limits.maxVariants, maxImages: limits.maxImages }} categories={cats.map((c) => ({ id: c.id, name: c.name }))} catalog={catalog}
        initial={initial} />
    </>
  );
}
