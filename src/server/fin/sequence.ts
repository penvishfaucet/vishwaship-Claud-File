import "server-only";
import { sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { seriesNumber, seriesOf, type SeriesKind } from "@/lib/fin";

export type Q = Awaited<ReturnType<typeof getDb>> | Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];

/**
 * The next number of a series. Call it inside the transaction that inserts the document: the row lock makes two
 * documents issued at the same moment wait for each other, and a failed insert gives its number back (no gap).
 */
export async function nextNumber(q: Q, kind: SeriesKind, at: Date) {
  const series = seriesOf(kind, at);
  const [r] = await q.insert(schema.docSequences).values({ series, last: 1 })
    .onConflictDoUpdate({ target: schema.docSequences.series, set: { last: sql`${schema.docSequences.last} + 1`, updatedAt: new Date() } }).returning({ n: schema.docSequences.last });
  return seriesNumber(series, r.n);
}
