import { FranchiseRatePage } from "@/components/franchise-rates/FranchiseRatePage";

export const dynamic = "force-dynamic";

// "Check Shipping Rates" — the Meta-ads landing page (owner 2026-12-05; was the Franchise Rate List, same URL so
// existing links keep working). Hidden from search so Google never shows these prices next to the standard calculator.
export const metadata = {
  title: "Check Shipping Rates — Vishwaship",
  description: "Enter pickup and delivery pincode and weight to compare live rates from 100+ courier partners. COD paid twice a week, 24x7 WhatsApp support.",
  robots: { index: false, follow: true },
};

export default function FranchiseRateListPage() {
  return <FranchiseRatePage />;
}
