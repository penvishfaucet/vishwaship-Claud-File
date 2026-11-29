/** Lightweight text wordmarks for sales channels (no third-party image files). */
export type ChannelKey = "shopify" | "woocommerce" | "cscart" | "opencart" | "amazon" | "flipkart" | "meesho" | "custom";

export function ChannelLogo({ k, size = "lg" }: { k: ChannelKey | string; size?: "lg" | "sm" }) {
  const big = size === "lg";
  const base: React.CSSProperties = { fontWeight: 800, letterSpacing: "-0.02em", lineHeight: 1, fontSize: big ? 34 : 15, whiteSpace: "nowrap" };
  switch (k) {
    case "shopify":
      return <span style={{ ...base, color: "#5E8E3E", fontStyle: "italic" }}><Badge bg="#95BF47" big={big}>S</Badge> shopify</span>;
    case "woocommerce":
      return <span style={{ ...base, fontSize: big ? 21 : 13 }}><span style={{ background: "#7F54B3", color: "#fff", borderRadius: 8, padding: big ? "3px 7px" : "1px 4px" }}>Woo</span><span style={{ color: "#1d2327" }}>COMMERCE</span></span>;
    case "cscart":
      return <span style={{ ...base, color: "#1F2937", fontWeight: 600 }}><Badge bg="linear-gradient(135deg,#4F8CF7,#7B6CF6)" big={big}>&nbsp;</Badge> cs cart</span>;
    case "opencart":
      return <span style={{ ...base, color: "#23A1D1", fontWeight: 700 }}>opencart <span style={{ color: "#23A1D1", fontSize: big ? 22 : 11 }}>⟶</span></span>;
    case "amazon":
      return <span style={{ ...base, color: "#111", display: "inline-flex", flexDirection: "column", alignItems: "center" }}>amazon<span aria-hidden style={{ display: "block", width: "70%", height: big ? 5 : 2, marginTop: big ? 4 : 2, borderRadius: "0 0 50% 50%", background: "#FF9900" }} /></span>;
    case "flipkart":
      return <span style={{ ...base, color: "#2874F0", fontStyle: "italic" }}><Badge bg="#FFE11B" color="#2874F0" big={big}>f</Badge> Flipkart</span>;
    case "meesho":
      return <span style={{ ...base, color: "#9F2089", fontWeight: 800, textTransform: "lowercase" }}>meesho</span>;
    default:
      return <span style={{ ...base, color: "#0B3C5D", fontSize: big ? 26 : 14 }}>{"</>"} API</span>;
  }
}

function Badge({ bg, color = "#fff", big, children }: { bg: string; color?: string; big: boolean; children: React.ReactNode }) {
  const s = big ? 34 : 16;
  return <span aria-hidden style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: s, height: s, borderRadius: big ? 8 : 4, background: bg, color, fontSize: big ? 22 : 11, fontStyle: "normal", verticalAlign: "middle", marginRight: 2 }}>{children}</span>;
}
