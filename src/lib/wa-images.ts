/**
 * Header photo of each buyer WhatsApp template (owner 2026-12-06: "message ke according ek image").
 * The files live in public/wa and are built by scripts/build-wa-images.mjs. A template only gets the photo when it is
 * created on Meta from Admin → WhatsApp Ops (the mapping then remembers it in notification_templates.header_image).
 */
export const WA_IMAGES: Partial<Record<string, string>> = {
  cod_confirmation: "/wa/cod_confirmation.jpg",
  ndr_confirmation: "/wa/ndr_confirmation.jpg",
  order_placed: "/wa/order_placed.jpg",
  pickup_pending: "/wa/pickup_pending.jpg",
  picked_up: "/wa/picked_up.jpg",
  in_transit: "/wa/in_transit.jpg",
  out_for_delivery: "/wa/out_for_delivery.jpg",
  delivered: "/wa/delivered.jpg",
  cancelled: "/wa/cancelled.jpg",
  review_request: "/wa/review_request.jpg",
  store_order_accepted: "/wa/store_order_accepted.jpg",
  store_order_dispatched: "/wa/store_order_dispatched.jpg",
  store_order_cancelled: "/wa/store_order_cancelled.jpg",
};

/** Template names of the photo + emoji versions (Meta names cannot be reused once created, so they get _v2). */
export const waTemplateName = (prefix: string, language: string, version = 2) => `${prefix}_v${version}_${language === "hi" ? "hi" : "en"}`;
