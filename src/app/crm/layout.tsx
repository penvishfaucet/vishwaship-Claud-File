import type { Metadata, Viewport } from "next";
import "@/styles/crm-app.css";

/** Vishwaship CRM — the staff sales app (sign-in pages; every other screen is Sales360). */
export const metadata: Metadata = {
  title: "Vishwaship CRM",
  description: "Track Every Lead. Manage Every Action. Maximize Every Conversion.",
  manifest: "/crm/manifest.webmanifest",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Vishwaship CRM", statusBarStyle: "default" },
  icons: { icon: "/crm-icon-192.png", apple: "/crm-icon-192.png" },
};
export const viewport: Viewport = { themeColor: "#FFFFFF", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function CrmLayout({ children }: { children: React.ReactNode }) {
  return children;
}
