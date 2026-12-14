import { VariantsBoard } from "@/components/portal/store/VariantsBoard";
import { requireStorePage } from "@/server/store/portal";
import { storeFeatures } from "@/server/store/features";
import { listVariants } from "@/server/store/variants";
import "@/styles/store.css";

export const metadata = { title: "Variants — Vishwaship" };
type SP = Promise<{ q?: string; status?: string; page?: string; sort?: string; product?: string }>;

export default async function Variants({ searchParams }: { searchParams: SP }) {
  const { ctx, store } = await requireStorePage();
  const sp = await searchParams;
  const f = await storeFeatures(store.id);
  if (!f.variants) {
    return <><div className="page-h"><h1>Variants</h1></div><div className="card" style={{ padding: 20 }}><p className="muted" style={{ margin: 0 }}>The bulk variant editor is switched off for this store. Contact Vishwaship support to switch it on.</p></div></>;
  }
  const status = (["active", "inactive", "low", "out"] as const).find((x) => x === sp.status) ?? "";
  const data = await listVariants(ctx.org.id, { q: sp.q, status, page: Number(sp.page) || 1, size: 50, sort: sp.sort, productId: sp.product });
  return (
    <>
      <div className="page-h"><div><p className="small muted" style={{ margin: 0 }}><a href="/portal/store/products/">Store products</a></p><h1>Variants</h1>
        <p className="small muted" style={{ margin: "4px 0 0" }}>Every size / colour / design of your products in one table. Change prices, stock, SKUs and box sizes for many at once, or edit them in Excel.</p></div></div>
      <VariantsBoard data={data} filters={{ q: sp.q ?? "", status, sort: sp.sort ?? "", product: sp.product ?? "" }} />
    </>
  );
}
