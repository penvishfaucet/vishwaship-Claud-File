import { rgb, type PDFImage, type PDFPage } from "pdf-lib";

/**
 * Owner 2026-12-07: the client PDFs should not look like a plain sheet — soft Vishwaship graphics behind every page
 * (rings, a dotted delivery route with pins and a moving parcel, speed lines, a dot grid, a faint logo watermark).
 * Everything is very light so the prices stay easy to read; it is drawn first, so tables and cards sit on top.
 * Coordinates of paths: top-left origin, y down (pdf-lib drawSvgPath at x 0, y = page height).
 */
const ORANGE = rgb(0.99, 0.4, 0.09), NAVY = rgb(0.05, 0.12, 0.28), TEAL = rgb(0.05, 0.6, 0.53);

export function drawBackdrop(page: PDFPage, brand: PDFImage | null, variant = 0) {
  const W = page.getWidth(), H = page.getHeight();
  const svg = (d: string, o: Parameters<PDFPage["drawSvgPath"]>[1]) => page.drawSvgPath(d, { x: 0, y: H, ...o });
  const flip = variant % 2 === 1; // alternate pages mirror the route, so a long PDF does not repeat one picture

  // soft glow blobs: top right (behind the title) and bottom left, partly off the page
  page.drawCircle({ x: W + 30, y: H + 40, size: 190, color: ORANGE, opacity: 0.05 });
  page.drawCircle({ x: W - 70, y: H - 10, size: 95, color: ORANGE, opacity: 0.045 });
  page.drawCircle({ x: -60, y: -70, size: 210, color: NAVY, opacity: 0.035 });

  // concentric rings, like a signal from a pickup point
  for (const [r, op] of [[60, 0.22], [92, 0.17], [126, 0.12], [162, 0.08], [200, 0.05]] as const) {
    page.drawCircle({ x: W - 40, y: H - 20, size: r, borderColor: ORANGE, borderWidth: 0.8, borderOpacity: op, opacity: 0 });
  }
  for (const [r, op] of [[70, 0.07], [110, 0.05]] as const) {
    page.drawCircle({ x: 40, y: 30, size: r, borderColor: NAVY, borderWidth: 0.8, borderOpacity: op, opacity: 0 });
  }

  // dotted delivery route across the lower page: pickup pin -> parcel on the move -> delivered pin
  const y0 = H - 70, y1 = H - 40;
  const route = flip
    ? `M ${W - 60} ${y1} C ${W * 0.7} ${H - 190}, ${W * 0.45} ${H - 10}, ${W * 0.25} ${H - 110} S 60 ${H - 150}, 40 ${y0}`
    : `M 40 ${y0} C ${W * 0.22} ${H - 190}, ${W * 0.45} ${H - 10}, ${W * 0.62} ${H - 110} S ${W - 120} ${H - 150}, ${W - 60} ${y1}`;
  svg(route, { borderColor: ORANGE, borderWidth: 1.3, borderOpacity: 0.22, borderDashArray: [2, 5], borderLineCap: 1 });
  const pin = (px: number, py: number, c: typeof ORANGE, op: number) => {
    svg(`M ${px} ${py} c -7 -9 -11 -13 -11 -19 a 11 11 0 0 1 22 0 c 0 6 -4 10 -11 19 z`, { color: c, opacity: op });
    page.drawCircle({ x: px, y: H - py + 19, size: 4, color: rgb(1, 1, 1), opacity: Math.min(1, op * 3) });
  };
  const a = flip ? W - 60 : 40, b = flip ? 40 : W - 60;
  pin(a, flip ? y1 : y0, ORANGE, 0.2);
  pin(b, flip ? y0 : y1, TEAL, 0.2);

  // a parcel in motion with speed lines (the "animation" feel), mid-route
  const px = flip ? W * 0.36 : W * 0.5, py = H - 62;
  const dir = flip ? 1 : -1; // speed lines trail behind the direction of travel
  for (const [dy, len, op] of [[-6, 34, 0.14], [0, 48, 0.18], [6, 28, 0.12]] as const) {
    const sx = px + dir * 16;
    svg(`M ${sx} ${py + dy} L ${sx + dir * len} ${py + dy}`, { borderColor: ORANGE, borderWidth: 1.6, borderOpacity: op, borderLineCap: 1 });
  }
  svg(`M ${px - 12} ${py - 9} h 24 v 18 h -24 z`, { color: ORANGE, opacity: 0.16, borderColor: ORANGE, borderWidth: 0.8, borderOpacity: 0.25 });
  svg(`M ${px - 12} ${py - 3} h 24 M ${px} ${py - 9} v 6`, { borderColor: ORANGE, borderWidth: 0.8, borderOpacity: 0.3 });

  // dot grid in the lower right corner
  for (let i = 0; i < 9; i++) for (let j = 0; j < 5; j++) {
    page.drawCircle({ x: W - 32 - i * 11, y: 46 + j * 11, size: 1.15, color: NAVY, opacity: 0.09 });
  }
  // small sparkle accents
  for (const [sx, sy, s] of (flip ? [[W * 0.18, H - 30, 5], [W * 0.82, 120, 4]] : [[W * 0.42, H - 28, 5], [W * 0.12, 150, 4]]) as [number, number, number][]) {
    svg(`M ${sx} ${H - sy - s} L ${sx + s * 0.28} ${H - sy - s * 0.28} L ${sx + s} ${H - sy} L ${sx + s * 0.28} ${H - sy + s * 0.28} L ${sx} ${H - sy + s} L ${sx - s * 0.28} ${H - sy + s * 0.28} L ${sx - s} ${H - sy} L ${sx - s * 0.28} ${H - sy - s * 0.28} Z`, { color: ORANGE, opacity: 0.25 });
  }

  // faint logo watermark, centred low on the page
  if (brand) {
    const ww = 300, wh = (brand.height / brand.width) * ww;
    page.drawImage(brand, { x: (W - ww) / 2, y: H * 0.3 - wh / 2, width: ww, height: wh, opacity: 0.035 });
  }
}
