/** Install manifest of the Vishwaship CRM app (separate from the customer app: own id and icon; it opens Sales360). */
export const dynamic = "force-static";
export function GET() {
  const m = {
    id: "/crm/", name: "Vishwaship CRM", short_name: "VS CRM", description: "Track Every Lead. Manage Every Action. Maximize Every Conversion.",
    start_url: "/crm/?source=app", scope: "/", display: "standalone", orientation: "portrait", background_color: "#FFFFFF", theme_color: "#FFFFFF",
    icons: [
      { src: "/crm-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/crm-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/crm-icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Start my work", url: "/crm/work/" }, { name: "Follow-ups", url: "/crm/followups/" }, { name: "Leads", url: "/crm/leads/" },
    ],
  };
  return new Response(JSON.stringify(m), { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=3600" } });
}
