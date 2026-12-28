import { BrandLogo } from "@/components/BrandLogo";
import { ClientStaffLoginForm } from "@/components/client-crm/LoginForm";
export const metadata = { title: "CRM login for sales staff", robots: { index: false, follow: false } };
export default function Page() {
  return <div className="vs" style={{ minHeight: "100dvh" }}><main style={{ maxWidth: 400, margin: "0 auto", padding: "40px 20px" }}><BrandLogo height={52} /><div style={{ marginTop: 24 }}><ClientStaffLoginForm /></div></main></div>;
}
