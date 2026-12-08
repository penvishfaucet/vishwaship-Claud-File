import { notFound } from "next/navigation";
import { CustomRatePage } from "@/components/franchise-rates/CustomRatePage";
import { getCustomerRateLink } from "@/server/customer-rate-links";

export const dynamic = "force-dynamic";

/** Customised rate list for one customer (Admin → Franchise Rate List → Customised rate links). Never indexed or linked. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const link = await getCustomerRateLink((await params).id);
  return {
    title: link ? `Customised rates for ${link.brand} — Vishwaship` : "Rates — Vishwaship",
    robots: { index: false, follow: false, nocache: true },
  };
}

export default async function CustomRateListPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ mode?: string; origin?: string; dest?: string }> }) {
  const link = await getCustomerRateLink((await params).id);
  if (!link) notFound();
  return <CustomRatePage link={link} sp={await searchParams} />;
}
