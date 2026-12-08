import { NextResponse } from "next/server";
import { readSession } from "@/server/auth/session";
import { readFileByLink } from "@/server/team/files";
import { portalSwitchOn } from "@/server/team/session";

export const dynamic = "force-dynamic";
/**
 * Serves one private portal file (CV, offer PDF, KYC document). There is no public URL: the link must be unexpired
 * (5 minutes), correctly signed, and opened by the same signed-in person it was issued to. The permission check and
 * the access log entry happen when the link is issued (issueFileLink and its callers).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await portalSwitchOn())) return new NextResponse("Not found", { status: 404 });
  const { id } = await params;
  const u = new URL(req.url);
  const viewer = (await readSession("staff")) ?? (await readSession("candidate"));
  if (!viewer) return new NextResponse("Please sign in again.", { status: 401 });
  const f = await readFileByLink({ fileId: id, viewerId: viewer.userId, exp: u.searchParams.get("exp") ?? "", sig: u.searchParams.get("sig") ?? "" });
  if (!f) return new NextResponse("This link has expired or is not yours. Go back and open the file again.", { status: 403 });
  return new NextResponse(new Uint8Array(f.buf), { headers: { "content-type": f.mime, "content-disposition": `inline; filename="${f.fileName}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" } });
}
