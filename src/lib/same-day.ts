/** Same Day Delivery within a city via Porter (owner 2026-12-17). Shared by server and browser: no secrets here. */

export type LatLng = { lat: number; lng: number };
export type Stop = LatLng & { name: string; mobile: string; line1: string; line2?: string; landmark?: string; pincode: string };
export type Driver = { name: string | null; mobile: string | null; vehicleNumber: string | null; lat?: number | null; lng?: number | null };
export type PriceRule = { marginBps: number; minMarginPaise: number; rcmBps: number; gstBps: number };
export type SameDayStatus = "creating" | "checking" | "open" | "accepted" | "live" | "ended" | "cancelled" | "failed";

export const STATUS: Record<SameDayStatus, { label: string; chip: string; help: string }> = {
  creating: { label: "Booking…", chip: "c-pending", help: "We are booking this with Porter." },
  checking: { label: "Being checked", chip: "c-pending", help: "Porter did not confirm this booking. Our team is checking it. Please do not book it again yet. The amount is only on hold." },
  open: { label: "Finding a driver", chip: "c-pending", help: "Porter is looking for a driver near the pickup point." },
  accepted: { label: "Driver coming", chip: "c-active", help: "A driver has accepted and is on the way to the pickup point." },
  live: { label: "On the way", chip: "c-active", help: "The parcel is picked up and on the way to the receiver." },
  ended: { label: "Delivered", chip: "c-active", help: "The trip is complete." },
  cancelled: { label: "Cancelled", chip: "c-draft", help: "This delivery was cancelled." },
  failed: { label: "Not booked", chip: "c-failed", help: "Porter did not take this booking. Nothing was charged." },
};
export const ACTIVE: SameDayStatus[] = ["creating", "checking", "open", "accepted", "live"];
export const CANCELLABLE: SameDayStatus[] = ["open", "accepted"];

/** Porter's vehicle keys (exact, lowercase). Only two_wheeler works on a new Porter account; Porter switches the others on. */
export const VEHICLES: Array<{ key: string; label: string }> = [
  { key: "two_wheeler", label: "2 Wheeler" }, { key: "scooter", label: "Scooter" }, { key: "three_wheeler", label: "3 Wheeler" }, { key: "mini_three_wheeler", label: "Mini 3 Wheeler" },
  { key: "e_loader", label: "E Loader" }, { key: "eeco", label: "Eeco" }, { key: "tata_ace", label: "Tata Ace" }, { key: "pickup_8ft", label: "Pickup 8 ft" },
  { key: "pickup_9ft", label: "Pickup 9 ft" }, { key: "tata_407", label: "Tata 407" }, { key: "truck_10ft", label: "Truck 10 ft" },
];
export const vehicleLabel = (key: string) => VEHICLES.find((v) => v.key === key)?.label ?? key.replace(/_/g, " ");

/**
 * Cities in Porter's guide (December 2026) with a rough centre, used only to open the map there and to catch a pin in
 * the wrong city. Haridwar is NOT in Porter's list: kept here, marked, because the owner's pickup is there and Porter
 * was asked; Porter's own price check decides whether a place is served.
 */
export const CITIES: Array<{ name: string; lat: number; lng: number; unconfirmed?: boolean }> = ([
  ["Agra", 27.18, 78.01], ["Ahmedabad", 23.03, 72.58], ["Ajmer", 26.45, 74.64], ["Ambala", 30.36, 76.8], ["Amritsar", 31.63, 74.87], ["Aurangabad", 19.88, 75.34], ["Ayodhya", 26.79, 82.2],
  ["Bangalore", 12.97, 77.59], ["Bharuch", 21.7, 72.99], ["Bhavnagar", 21.76, 72.15], ["Bhopal", 23.25, 77.41], ["Bhubaneswar", 20.3, 85.82], ["Chandigarh", 30.73, 76.78], ["Chennai", 13.06, 80.25],
  ["Coimbatore", 11.02, 76.96], ["Dehradun", 30.32, 78.03], ["Delhi NCR", 28.61, 77.21], ["Guwahati", 26.15, 91.74], ["Gwalior", 26.22, 78.18], ["Hyderabad", 17.4, 78.48], ["Indore", 22.72, 75.86],
  ["Jabalpur", 23.17, 79.94], ["Jaipur", 26.91, 75.79], ["Jalandhar", 31.33, 75.58], ["Jalgaon", 21.01, 75.57], ["Jamnagar", 22.47, 70.06], ["Jodhpur", 26.28, 73.02], ["Kanpur", 26.45, 80.33],
  ["Kochi", 9.97, 76.29], ["Kolkata", 22.57, 88.36], ["Kota", 25.18, 75.84], ["Kottayam", 9.59, 76.52], ["Kozhikode", 11.26, 75.78], ["Lucknow", 26.85, 80.95], ["Ludhiana", 30.9, 75.86],
  ["Madurai", 9.93, 78.12], ["Mangalore", 12.91, 74.86], ["Meerut", 28.98, 77.71], ["Mumbai", 19.08, 72.88], ["Mysore", 12.3, 76.64], ["Nagpur", 21.15, 79.09], ["Nashik", 20, 73.79],
  ["Panipat", 29.39, 76.97], ["Patna", 25.6, 85.13], ["Prayagraj", 25.44, 81.85], ["Pune", 18.52, 73.86], ["Raipur", 21.25, 81.63], ["Rajkot", 22.3, 70.8], ["Ranchi", 23.35, 85.33],
  ["Salem", 11.66, 78.15], ["Surat", 21.17, 72.83], ["Thrissur", 10.53, 76.21], ["Tiruppur", 11.11, 77.34], ["Trivandrum", 8.52, 76.94], ["Ujjain", 23.18, 75.78], ["Vadodara", 22.31, 73.18],
  ["Varanasi", 25.32, 82.99], ["Vijayawada", 16.51, 80.65], ["Visakhapatnam", 17.69, 83.22],
] as Array<[string, number, number]>).map(([name, lat, lng]) => ({ name, lat, lng }));
export const UNCONFIRMED_CITY = { name: "Haridwar", lat: 29.95, lng: 78.16, unconfirmed: true };
export const ALL_CITIES = [...CITIES, UNCONFIRMED_CITY].sort((a, b) => a.name.localeCompare(b.name));
const ALIAS: Record<string, string> = { "new delhi": "Delhi NCR", delhi: "Delhi NCR", noida: "Delhi NCR", "greater noida": "Delhi NCR", gurgaon: "Delhi NCR", gurugram: "Delhi NCR", ghaziabad: "Delhi NCR", faridabad: "Delhi NCR",
  bengaluru: "Bangalore", mysuru: "Mysore", mangaluru: "Mangalore", thiruvananthapuram: "Trivandrum", cochin: "Kochi", ernakulam: "Kochi", calicut: "Kozhikode", thane: "Mumbai", "navi mumbai": "Mumbai", allahabad: "Prayagraj", secunderabad: "Hyderabad", baroda: "Vadodara", howrah: "Kolkata" };
/** Our name for the city written in a saved address, "" when Porter's list has none. */
export const matchCity = (written: string) => { const k = written.trim().toLowerCase(); return ALIAS[k] ?? ALL_CITIES.find((c) => c.name.toLowerCase() === k)?.name ?? ""; };
export const cityOf = (name: string) => ALL_CITIES.find((c) => c.name === name) ?? null;

export function distanceKm(a: LatLng, b: LatLng) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
export const CITY_RADIUS_KM = 80;
/** Plain reason when a pin cannot belong to the chosen city, else null. */
export function pinProblem(city: string, pickup: LatLng, drop: LatLng): string | null {
  const c = cityOf(city);
  if (!c) return "Choose a city from the list";
  if (distanceKm(c, pickup) > CITY_RADIUS_KM) return `The pickup pin is not in ${city}. Please set it again.`;
  if (distanceKm(c, drop) > CITY_RADIUS_KM) return `The delivery pin is not in ${city}. Same Day works only inside one city.`;
  if (distanceKm(pickup, drop) < 0.03) return "Pickup and delivery pins are at the same place. Please set the delivery pin.";
  return null;
}

const floor6 = (n: number) => Math.floor(n * 1e6) / 1e6;
const point = (lat: number, lng: number): LatLng | null => (lat >= 6 && lat <= 37.6 && lng >= 68 && lng <= 97.5 ? { lat: floor6(lat), lng: floor6(lng) } : null);
/** "29.94, 78.16" or a full Google Maps link → coordinates in India; null when there are none (short links: see /locate). */
export function parseLocation(text: string): LatLng | null {
  let t = text.trim();
  try { t = decodeURIComponent(t); } catch { /* keep as typed */ }
  const n = "(-?\\d{1,3}\\.\\d{3,})";
  // the place itself (!3d…!4d…) wins over the centre of the screen (@…)
  const place = [...t.matchAll(new RegExp(`!3d${n}!4d${n}`, "g"))].pop();
  const m = place ?? t.match(new RegExp(`[?&](?:q|query|ll|destination|center)=(?:loc:)?${n},\\s*\\+?${n}`)) ?? t.match(new RegExp(`/search/${n},\\s*\\+?${n}`)) ?? t.match(new RegExp(`@${n},${n}`)) ?? t.match(new RegExp(`^${n}[,\\s]+${n}$`));
  return m ? point(Number(m[1]), Number(m[2])) : null;
}
export const isShortMapLink = (t: string) => /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\/\S+$/i.test(t.trim());

const up = (paise: number, bps: number) => Math.ceil((paise * bps) / 10_000);
/**
 * Porter fare → our cost (fare + GST we pay under reverse charge) → customer price (cost + margin + GST 18%).
 * Every step rounds up, so the price can never fall below the cost.
 */
export function priceFor(farePaise: number, r: PriceRule) {
  if (!Number.isSafeInteger(farePaise) || farePaise < 0) throw new Error("Bad fare");
  if (farePaise === 0) return { farePaise: 0, rcmPaise: 0, costPaise: 0, marginPaise: 0, gstPaise: 0, totalPaise: 0 };
  const rcmPaise = up(farePaise, r.rcmBps), costPaise = farePaise + rcmPaise;
  const marginPaise = Math.max(up(costPaise, r.marginBps), r.minMarginPaise);
  const gstPaise = up(costPaise + marginPaise, r.gstBps);
  return { farePaise, rcmPaise, costPaise, marginPaise, gstPaise, totalPaise: costPaise + marginPaise + gstPaise };
}
