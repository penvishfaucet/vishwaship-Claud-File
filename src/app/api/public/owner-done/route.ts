import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { promiseLinkOk, stopPromise } from "@/server/owner-promise";

export const dynamic = "force-dynamic";
/**
 * "Ho gaya" in the owner's reminder mail. Opening the link only asks: mail programs open links by themselves, and that must
 * never stop a reminder. The signature belongs to one ticket and can do nothing but stop its reminders.
 */
const page = (title: string, text: string, form = "", status = 200) => new Response(`<!doctype html><html lang="hi-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
<body style="margin:0;font-family:system-ui,Arial,sans-serif;background:#f4f6fa;color:#051C46"><main style="max-width:420px;margin:12vh auto;background:#fff;border-radius:16px;padding:28px"><h1 style="font-size:21px;margin:0 0 10px">${title}</h1><p style="line-height:1.5;margin:0 0 20px">${text}</p>${form}</main></body></html>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
const bad = () => page("Link sahi nahi hai", "Mail se button dobara dabaiye.", "", 404);
async function read(req: Request) {
  const u = new URL(req.url), t = (u.searchParams.get("t") ?? "").slice(0, 64), s = (u.searchParams.get("s") ?? "").slice(0, 64);
  return t && promiseLinkOk(t, s) ? t : null;
}

export async function GET(req: Request) {
  const id = await read(req);
  if (!id) return bad();
  const [t] = await (await getDb()).select({ number: schema.tickets.number }).from(schema.tickets).where(eq(schema.tickets.id, id));
  if (!t) return bad();
  return page(`Ticket ${t.number.replace(/[^\w-]/g, "")}`, "Kya grahak ko jawab mil gaya hai? Haan dabane par is ticket ke reminder band ho jayenge.",
    `<form method="post"><button style="width:100%;border:0;border-radius:999px;background:#C94A0A;color:#fff;font-size:17px;font-weight:700;padding:14px">Haan, reminder band karein</button></form>`);
}
export async function POST(req: Request) {
  const id = await read(req);
  const n = id ? await stopPromise(id) : null;
  return n ? page("Ho gaya", `Ticket ${n.replace(/[^\w-]/g, "")} ke reminder band kar diye.`) : bad();
}
