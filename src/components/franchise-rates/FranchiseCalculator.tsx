"use client";
import { RateCalcV3 } from "@/components/site/RateCalcV3";

/** Franchise Rate List calculator: the website Rate Calculator's form and results (owner 2026-12-04), priced at courier cost + franchise margin; 4 rates first. */
export function FranchiseCalculator({ link, logos, signedIn = false, loginHref = "/login/" }: { link?: string; logos: Record<string, string>; signedIn?: boolean; loginHref?: string }) {
  return (
    <RateCalcV3
      logos={logos}
      signedIn={signedIn}
      loginHref={loginHref}
      endpoint={`/api/franchise-rate-list/rates/${link ? `?link=${encodeURIComponent(link)}` : ""}`}
      limit={4}
      storeKey="vs-franchise-rate-calc"
    />
  );
}
