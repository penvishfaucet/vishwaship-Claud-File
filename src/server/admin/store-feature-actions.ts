"use server";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { FEATURE_KEYS, FeatureConfigInput, type StoreFeature, featureConfig, saveFeatureConfig, setStoreFeature } from "@/server/store/features";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const back = (q: string): never => redirect(`/admin/online-stores/?tab=features&${q}`);

/** Admin → Online Stores → Store features: switch features on / off for every store and set the limits. Owner / pricing staff only. */
export async function saveStoreFeatures(fd: FormData) {
  const staff = await requireStaff("pricing.write");
  const cfg = await featureConfig();
  const p = FeatureConfigInput.safeParse({
    on: Object.fromEntries(FEATURE_KEYS.map((k) => [k, fd.getAll("on").map(String).includes(k)])),
    offFor: cfg.offFor,
    limits: { maxVariants: str(fd, "maxVariants"), maxImages: str(fd, "maxImages"), maxAnnouncements: str(fd, "maxAnnouncements"), catalogItems: str(fd, "catalogItems") },
  });
  if (!p.success) back(`err=${encodeURIComponent(p.error.issues[0]?.message ?? "Check the limits")}`);
  await saveFeatureConfig(staff.userId, p.data!);
  back("ok=Store+features+saved");
}

/** One feature for one store (store page or the features tab). */
export async function toggleStoreFeature(fd: FormData) {
  const staff = await requireStaff("customers.write");
  const f = str(fd, "feature") as StoreFeature;
  if (!FEATURE_KEYS.includes(f)) back("err=Unknown+feature");
  const db = await getDb();
  const slug = str(fd, "slug").toLowerCase();
  const id = str(fd, "storeId");
  const [s] = id
    ? await db.select({ id: schema.stores.id }).from(schema.stores).where(eq(schema.stores.id, id))
    : await db.select({ id: schema.stores.id }).from(schema.stores).where(eq(schema.stores.slug, slug));
  if (!s) back("err=Store+not+found");
  await setStoreFeature(staff.userId, s!.id, f, str(fd, "on") === "1");
  if (str(fd, "from") === "store") redirect(`/admin/online-stores/${s!.id}/?ok=Saved#features`);
  back("ok=Saved");
}

/** Queue a fresh catalogue sync for a store whose last sync failed. */
export async function retryCatalogSync(fd: FormData) {
  const staff = await requireStaff("customers.write");
  const id = str(fd, "storeId");
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) back("err=Store+not+found");
  await enqueue("store.catalog.sync", { storeId: id, kind: "full" }, { dedupeKey: `store.catalog.sync:${id}:retry:${Math.floor(Date.now() / 60_000)}` });
  await audit({ actorUserId: staff.userId, actorKind: "staff", action: "store.catalog_retry", targetType: "store", targetId: id });
  back("ok=Sync+queued+(runs+within+a+minute)");
}
