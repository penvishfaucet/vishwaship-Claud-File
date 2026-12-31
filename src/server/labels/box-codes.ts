/** The barcodes that are the courier's own, without Shipmozo's order id. */
export const courierCodes = (drawn: string[], orderRef?: string | null) => drawn.filter((c) => c !== orderRef && !/^\d+AP\d+$/.test(c));

/** Numbers of one booking's boxes look alike (…9553, …9564): an AWB beside a routing code does not. */
const oneSeries = (list: string[]) => {
  const n = list[0].length;
  if (list.some((c) => c.length !== n)) return false;
  let same = 0;
  while (same < n && list.every((c) => c[same] === list[0][same])) same++;
  return same * 2 >= n;
};

/**
 * Which barcodes belong to which box, from every barcode a courier's label file draws, in drawing order.
 *
 * Shipmozo's PDF has one label per box: the box's AWB, then the order id (e.g. "67811AP278198535071"). Delhivery MPS gives
 * each box its own AWB, Ekart B2B "2021328325-0001", XpressBees LTL "MPS53296250002311" (without a barcode of the docket);
 * TCI prints one docket number on all of them. Either way each box must carry what the courier drew.
 * Returns one list per box (first = the barcode to scan), or null when the file does not clearly cover every box.
 */
export function boxCodes(drawn: string[], boxes: number, awb: string, orderRef?: string | null): string[][] | null {
  const codes = courierCodes(drawn, orderRef);
  if (boxes < 1 || !codes.length || codes.length % boxes) return null;
  const per = codes.length / boxes;
  const rows = Array.from({ length: boxes }, (_, i) => codes.slice(i * per, (i + 1) * per));
  const column = (k: number) => rows.map((r) => r[k]);
  // the barcode that differs from box to box is the box's own number
  const own = Array.from({ length: per }, (_, k) => k).find((k) => new Set(column(k)).size === boxes && oneSeries(column(k)));
  if (own !== undefined) return rows.map((r) => [r[own], ...r.filter((c, k) => k !== own && c !== r[own])]);
  // one number for the whole booking: every box shows the same barcodes, the AWB among them
  if (codes.includes(awb) && rows.every((r) => r.join() === rows[0].join())) return rows.map((r) => [awb, ...new Set(r.filter((c) => c !== awb))]);
  return null; // some boxes repeat and others do not: never guessed
}
