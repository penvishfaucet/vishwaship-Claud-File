import { z } from "zod";
import { cityOf } from "@/lib/same-day";

const text = (min: number, max: number, msg: string) => z.string().trim().min(min, msg).max(max, `Please keep this under ${max} letters`);
const stop = (who: string) => z.object({
  name: text(2, 80, `Enter the ${who} name`),
  mobile: z.string().transform((m) => m.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "")).pipe(z.string().regex(/^[6-9]\d{9}$/, `Enter a 10-digit ${who} mobile number`)),
  line1: text(5, 200, `Enter the full ${who} address`),
  line2: z.string().trim().max(200).optional(),
  landmark: z.string().trim().max(120).optional(),
  pincode: z.string().trim().regex(/^[1-9]\d{5}$/, `Enter the 6-digit ${who} PIN code`),
  lat: z.number({ invalid_type_error: `Set the ${who} location on the map`, required_error: `Set the ${who} location on the map` }).min(6).max(37.6),
  lng: z.number().min(68).max(97.5),
});
export const RouteInput = z.object({ city: z.string().refine((c) => !!cityOf(c), "Choose a city"), pickup: stop("pickup"), drop: stop("receiver") });
export const BookInput = RouteInput.extend({
  clientKey: z.string().regex(/^[a-f0-9-]{32,36}$/),
  warehouseId: z.string().max(80).nullish(),
  goods: text(2, 120, "Write what is in the parcel"),
  note: z.string().trim().max(200).optional(),
  allowedGoods: z.literal(true, { errorMap: () => ({ message: "Please confirm what is in the parcel" }) }),
  vehicleType: z.string().regex(/^[a-z0-9_]{2,40}$/),
  expectedTotal: z.number().int().positive(),
});
