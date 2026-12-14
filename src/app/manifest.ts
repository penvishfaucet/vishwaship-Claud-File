import type { MetadataRoute } from "next";

/**
 * Web app manifest: makes Vishwaship installable as an app (Android "Install app", iPhone "Add to Home Screen",
 * desktop Chrome / Edge). The installed app opens straight into the customer portal (login page when signed out),
 * full screen without a browser bar; long-press the icon for the shortcuts below. Owner 2026-12-14.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/portal/",
    name: "Vishwaship — Courier & Cargo Across India",
    short_name: "Vishwaship",
    description: "Compare courier rates, book parcels and cargo, schedule pickups and track shipments across India.",
    start_url: "/portal/?source=app",
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    orientation: "portrait",
    background_color: "#ffffff",
    theme_color: "#051C46",
    lang: "en-IN",
    categories: ["business", "productivity", "shopping"],
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Create Order", short_name: "New order", url: "/portal/orders/new/?source=app", icons: [{ src: "/icon-192.png", sizes: "192x192" }] },
      { name: "My Orders", short_name: "Orders", url: "/portal/orders/?source=app", icons: [{ src: "/icon-192.png", sizes: "192x192" }] },
      { name: "Wallet & Recharge", short_name: "Wallet", url: "/portal/billing/passbook/?source=app", icons: [{ src: "/icon-192.png", sizes: "192x192" }] },
      { name: "Rate Calculator", short_name: "Rates", url: "/portal/rates/?source=app", icons: [{ src: "/icon-192.png", sizes: "192x192" }] },
    ],
  };
}
