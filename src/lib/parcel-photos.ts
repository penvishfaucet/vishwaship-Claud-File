/**
 * Weight and size photos of a packed parcel (owner 2026-12-29). The customer takes them after pasting the label; when the
 * courier later charges a higher weight, they are read and the dispute is raised for the customer.
 * Pure rules, shared by the portal and the server.
 */
export type PhotoKind = "weight" | "size" | "parcel";
export const PHOTO_KINDS: Array<{ key: PhotoKind; title: string; hint: string; max: number; need: boolean }> = [
  { key: "weight", title: "Weight photo", hint: "Parcel on the weighing scale. The scale reading and the pasted label must both be readable.", max: 3, need: true },
  { key: "size", title: "Size photo", hint: "Measuring tape on the box: length, breadth and height. Centimetres or inches, both are fine.", max: 3, need: true },
  { key: "parcel", title: "Parcel photo", hint: "The whole packed box with the label, in good light.", max: 2, need: false },
];
export type PhotoCounts = Record<PhotoKind, number>;
export const noPhotos = (): PhotoCounts => ({ weight: 0, size: 0, parcel: 0 });
export const isPhotoKind = (v: unknown): v is PhotoKind => PHOTO_KINDS.some((k) => k.key === v);
export const photosDone = (c: PhotoCounts) => PHOTO_KINDS.every((k) => !k.need || c[k.key] > 0);
export const photoTotal = (c: PhotoCounts) => c.weight + c.size + c.parcel;

/** Photos are deleted this many days after delivery (or return / cancellation), unless a weight dispute still needs them. */
export const PHOTO_KEEP_DAYS = 4;
export const PHOTO_END_STATUSES = ["delivered", "rto_delivered", "cancelled", "lost"];
/** Before the courier has the parcel: the time to take the photos. */
export const PHOTO_ASK_STATUSES = ["booked", "pickup_pending"];
type Ship = { awb: string | null; bookingStatus: string; status: string };
export const canAddPhotos = (s: Ship) => !!s.awb && s.bookingStatus === "confirmed" && !PHOTO_END_STATUSES.includes(s.status);
export const askForPhotos = (s: Ship) => canAddPhotos(s) && PHOTO_ASK_STATUSES.includes(s.status);

// ---------------------------------------------------------------- checking a courier's weight against the photos

const CM_PER_INCH = 2.54;
export type Dims = { l: number; b: number; h: number };
export const inches = (cm: number) => Math.round((cm / CM_PER_INCH) * 10) / 10;
const n1 = (n: number) => String(Math.round(n * 10) / 10);
export const dimsText = (d: Dims) => `${n1(d.l)} × ${n1(d.b)} × ${n1(d.h)} cm (${inches(d.l)} × ${inches(d.b)} × ${inches(d.h)} in)`;

/** What was read on the photos: one entry per different box. */
export type PhotoReading = {
  labelNumbers: string[];
  scales: Array<{ value: number; unit: "kg" | "g" | "lb" | "unknown"; clear: boolean }>;
  sizes: Array<{ length: number; breadth: number; height: number; unit: "cm" | "in" | "unknown"; clear: boolean }>;
};
export type BookedParcel = { awb: string | null; lr: string | null; mode: string; bookedGrams: number; courierGrams: number; boxes: Array<Dims & { count: number }> };
export type PhotoVerdict = "courier_wrong" | "over_booked" | "unclear";
export type PhotoCheck = { verdict: PhotoVerdict; why: string; grams: number | null; sizes: Dims[]; /** false = the size on the photos could not be read; the booked size was used */ sizeFromPhoto: boolean };

const alnum = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const GRAMS = { kg: 1000, g: 1, lb: 453.592 };

/**
 * Do the photos prove the booked weight? The courier is wrong only when the label is this parcel's, every box has a clear
 * scale reading, the total is within the booked chargeable weight, and the box is not bigger than booked. Anything the
 * photos do not show clearly is "unclear": no dispute is raised from a guess.
 */
export function judgePhotos(r: PhotoReading, p: BookedParcel): PhotoCheck {
  const out = (verdict: PhotoVerdict, why: string, x: Partial<PhotoCheck> = {}): PhotoCheck => ({ verdict, why, grams: null, sizes: [], sizeFromPhoto: false, ...x });
  const mine = [p.awb, p.lr].flatMap((v) => (v && alnum(v).length >= 6 ? [alnum(v)] : []));
  const seen = r.labelNumbers.map(alnum).filter((v) => v.length >= 6);
  if (!seen.some((v) => mine.some((m) => v.includes(m)))) return out("unclear", seen.length ? "the label on the photos does not show this AWB" : "the AWB on the label is not readable");
  const boxes = p.boxes.reduce((t, b) => t + b.count, 0) || 1;
  if (r.scales.length !== boxes || r.scales.some((s) => !s.clear || s.unit === "unknown" || !(s.value > 0)))
    return out("unclear", boxes > 1 ? `a clear scale reading for each of the ${boxes} boxes is needed` : "the reading on the weighing scale is not clear");
  const grams = Math.round(r.scales.reduce((t, s) => t + s.value * GRAMS[s.unit as keyof typeof GRAMS], 0));
  const readable = r.sizes.length === boxes && r.sizes.every((s) => s.clear && s.unit !== "unknown" && s.length > 0 && s.breadth > 0 && s.height > 0);
  const f = (s: PhotoReading["sizes"][number]) => (s.unit === "in" ? CM_PER_INCH : 1);
  const sizes: Dims[] = readable ? r.sizes.map((s) => ({ l: s.length * f(s), b: s.breadth * f(s), h: s.height * f(s) })) : p.boxes.flatMap((b) => Array.from({ length: b.count }, () => ({ l: b.l, b: b.b, h: b.h })));
  const got = { grams, sizes, sizeFromPhoto: readable };
  if (grams > p.bookedGrams) return out("over_booked", `the scale shows ${(grams / 1000).toFixed(2)} kg, more than the booked ${(p.bookedGrams / 1000).toFixed(2)} kg`, got);
  if (readable) {
    const vol = (d: Dims) => d.l * d.b * d.h;
    const now = sizes.reduce((t, d) => t + vol(d), 0), booked = p.boxes.reduce((t, b) => t + vol(b) * b.count, 0);
    // 5% for the tape; a B2C box may also be bigger as long as its volumetric weight (÷ 5000) stays within the booked weight
    if (now > booked * 1.05 && !(p.mode === "B2C" && now / 5 <= p.bookedGrams)) return out("over_booked", `the box on the photos is bigger than booked: ${sizes.map(dimsText).join("; ")}`, got);
  }
  if (p.courierGrams <= p.bookedGrams) return out("unclear", "the courier's weight is not above the booked weight", got);
  return out("courier_wrong", "the photos show the booked weight", got);
}
