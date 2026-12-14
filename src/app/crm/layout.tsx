import type { Metadata, Viewport } from "next";
import "@/styles/crm-app.css";

/** Vishwaship CRM — the staff sales app (its own install, scope /crm/). */
export const metadata: Metadata = {
  title: "Vishwaship CRM",
  description: "Track Every Lead. Manage Every Action. Maximize Every Conversion.",
  manifest: "/crm/manifest.webmanifest",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Vishwaship CRM", statusBarStyle: "black-translucent" },
  icons: { icon: "/crm-icon-192.png", apple: "/crm-icon-192.png" },
};
export const viewport: Viewport = { themeColor: "#051C46", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function CrmLayout({ children }: { children: React.ReactNode }) {
  return children;
}
