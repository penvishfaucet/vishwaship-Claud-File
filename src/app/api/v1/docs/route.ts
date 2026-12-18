import { apiDocsPdf } from "@/server/api/docs-pdf";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

/** GET /api/v1/docs/ — "Vishwaship API Documentation" PDF (public, holds no secrets). */
export async function GET(req: Request) {
  const rl = await rateLimit(`api-docs:${clientIp(req)}`, 30, 600);
  if (!rl.ok) return new Response("Too many downloads, try again later", { status: 429, headers: { "retry-after": String(rl.retryAfter) } });
  const base = (process.env.APP_URL ?? "https://vishwaship.com").replace(/\/$/, "");
  const pdf = await apiDocsPdf(base);
  return new Response(Buffer.from(pdf), {
    headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Vishwaship-API-Documentation.pdf"', "cache-control": "private, max-age=600", "x-content-type-options": "nosniff" },
  });
}
