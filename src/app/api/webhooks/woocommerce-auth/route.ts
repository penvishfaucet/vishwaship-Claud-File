import { NextResponse } from "next/server";
import { saveWooKey } from "@/server/stores/woo-connect";

/** WooCommerce posts the approved REST key here (server to server). A non-200 makes WooCommerce show an error to the merchant. */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.length > 10_000) return NextResponse.json({ error: "too large" }, { status: 413 });
    body = req.headers.get("content-type")?.includes("json") || raw.trim().startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
  } catch { return NextResponse.json({ error: "bad body" }, { status: 400 }); }
  const r = await saveWooKey(body);
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
}
