import { NextResponse } from "next/server";
import { hasFeature } from "@/server/features";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { apiError, parseJson } from "@/server/http";
import { encryptJson, maskSecret } from "@/server/security/crypto";
import { AMAZON_IN, amazon, cscart, flipkart, normalizeStoreUrl, shopify, woo } from "@/server/stores/clients";
import { newId } from "@/server/util/ids";

const Connect = z.discriminatedUnion("platform", [
  z.object({ platform: z.literal("shopify"), storeUrl: z.string().min(4).max(200), token: z.string().trim().max(200).optional(), clientId: z.string().trim().max(200).optional(), clientSecret: z.string().trim().max(300).optional(), warehouseId: z.string() }),
  /** Amazon with the seller's own private SP-API app (self-authorised). One-click OAuth uses /api/portal/stores/amazon/authorize instead. */
  z.object({ platform: z.literal("amazon"), sellerId: z.string().trim().regex(/^[A-Z0-9]{8,20}$/, "Seller ID (Merchant Token) looks like A1B2C3D4E5F6G7"), clientId: z.string().trim().regex(/^amzn1\.application-oa2-client\.[a-z0-9]+$/i, "LWA Client ID starts with amzn1.application-oa2-client."), clientSecret: z.string().trim().min(20).max(200), refreshToken: z.string().trim().regex(/^Atzr\|/,"Refresh token starts with Atzr|").max(2000), warehouseId: z.string() }),
  z.object({ platform: z.literal("cscart"), storeUrl: z.string().min(4).max(200), key: z.string().trim().email("Enter the admin email used for the API"), secret: z.string().trim().min(10, "Paste the API key from the administrator profile").max(200), warehouseId: z.string() }),
  z.object({ platform: z.literal("flipkart"), key: z.string().trim().min(6, "Paste the Application ID").max(120), secret: z.string().trim().min(6, "Paste the Application secret").max(200), warehouseId: z.string() }),
  z.object({ platform: z.literal("woocommerce"), storeUrl: z.string().min(4).max(200), key: z.string().regex(/^ck_[a-f0-9]{20,}$/i, "Consumer key starts with ck_"), secret: z.string().regex(/^cs_[a-f0-9]{20,}$/i, "Consumer secret starts with cs_"), warehouseId: z.string() }),
]);

/** Connect: validates the URL, tests the credentials against the store, then stores them encrypted. */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await hasFeature(s.orgId, "store_channels"))) return apiError(403, "forbidden", "Store channels is not enabled for your account");
  const p = await parseJson(req, Connect);
  if (!p.ok) return p.res;
  const db = await getDb();
  const [wh] = await db.select().from(schema.warehouses).where(and(eq(schema.warehouses.id, p.data.warehouseId), eq(schema.warehouses.orgId, s.orgId)));
  if (!wh) return apiError(422, "validation_error", "Choose a pickup address");
  const d = p.data;
  if (d.platform === "shopify" && !((d.token && d.token.length >= 10) || (d.clientId && d.clientSecret))) return apiError(422, "validation_error", "Paste the Client ID and Client secret (new apps) or the Admin API access token shpat_… (older apps)");
  let base: string;
  try { base = d.platform === "amazon" ? `${AMAZON_IN.sellerCentral}/seller/${d.sellerId}` : d.platform === "flipkart" ? `https://seller.flipkart.com/app/${encodeURIComponent(d.key)}` : normalizeStoreUrl(d.platform, d.storeUrl); } catch (e) { return apiError(422, "validation_error", (e as Error).message); }
  const creds = d.platform === "shopify" ? (d.token ? { token: d.token } : { clientId: d.clientId, clientSecret: d.clientSecret }) : d.platform === "amazon" ? { sellerId: d.sellerId, clientId: d.clientId, clientSecret: d.clientSecret, refreshToken: d.refreshToken } : { key: d.key, secret: d.secret };
  let message: string;
  try { message = d.platform === "shopify" ? await shopify.test(base, creds) : d.platform === "amazon" ? await amazon.test(creds) : d.platform === "cscart" ? await cscart.test(base, creds) : d.platform === "flipkart" ? await flipkart.test(creds) : await woo.test(base, creds); }
  catch (e) { return apiError(422, "provider_error", `Connection test failed: ${(e as Error).message}`); }
  const hint = d.platform === "shopify" ? maskSecret(d.token || d.clientId || "") : d.platform === "amazon" ? `Seller ${d.sellerId}` : d.platform === "flipkart" ? `App ${maskSecret(d.key)}` : d.platform === "cscart" ? d.key.replace(/^(.).*(@.*)$/, "$1***$2") : maskSecret(d.key);
  const [existing] = await db.select().from(schema.storeConnections).where(and(eq(schema.storeConnections.orgId, s.orgId), eq(schema.storeConnections.storeUrl, base)));
  const id = existing?.id ?? newId("store");
  if (existing) await db.update(schema.storeConnections).set({ credentialsEnc: encryptJson(creds), credentialsHint: hint, status: "connected", warehouseId: wh.id, lastError: null }).where(eq(schema.storeConnections.id, id));
  else await db.insert(schema.storeConnections).values({ id, orgId: s.orgId, platform: p.data.platform, storeUrl: base, credentialsEnc: encryptJson(creds), credentialsHint: hint, warehouseId: wh.id });
  await audit({ actorUserId: s.userId, actorKind: "customer", orgId: s.orgId, action: "store.connect", targetType: "store_connection", targetId: id, details: { platform: p.data.platform, host: new URL(base).host } });
  return NextResponse.json({ id, message }, { status: 201 });
}

const Settings = z.object({ id: z.string(), warehouseId: z.string().optional(), autoSync: z.boolean().optional(), pushTracking: z.boolean().optional(),
  defaultPackage: z.object({ lengthCm: z.number().positive().max(300), breadthCm: z.number().positive().max(300), heightCm: z.number().positive().max(300), weightKg: z.number().positive().max(100) }).optional() });

export async function PATCH(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await hasFeature(s.orgId, "store_channels"))) return apiError(403, "forbidden", "Store channels is not enabled for your account");
  const p = await parseJson(req, Settings);
  if (!p.ok) return p.res;
  const db = await getDb();
  if (p.data.warehouseId) {
    const [wh] = await db.select().from(schema.warehouses).where(and(eq(schema.warehouses.id, p.data.warehouseId), eq(schema.warehouses.orgId, s.orgId)));
    if (!wh) return apiError(422, "validation_error", "Unknown pickup address");
  }
  const { id, ...set } = p.data;
  const r = await db.update(schema.storeConnections).set(set).where(and(eq(schema.storeConnections.id, id), eq(schema.storeConnections.orgId, s.orgId))).returning({ id: schema.storeConnections.id });
  if (!r.length) return apiError(404, "not_found", "Store not found");
  return NextResponse.json({ ok: true });
}

/** Disconnect: deletes stored credentials; imported orders and history stay. */
export async function DELETE(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const db = await getDb();
  const r = await db.update(schema.storeConnections).set({ status: "disconnected", credentialsEnc: encryptJson({}), autoSync: false })
    .where(and(eq(schema.storeConnections.id, id), eq(schema.storeConnections.orgId, s.orgId))).returning({ id: schema.storeConnections.id });
  if (!r.length) return apiError(404, "not_found", "Store not found");
  await audit({ actorUserId: s.userId, actorKind: "customer", orgId: s.orgId, action: "store.disconnect", targetType: "store_connection", targetId: id });
  return NextResponse.json({ ok: true });
}
