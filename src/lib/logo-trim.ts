/**
 * Browser-only: cuts the empty white / transparent border off an uploaded logo, so the picture itself fills
 * the space it is printed in (a logo with wide margins otherwise looks tiny). Returns a PNG data URL no longer
 * than `maxChars`; falls back to the original data URL when the image cannot be read.
 */
export async function trimLogo(dataUrl: string, maxChars = 200_000): Promise<string> {
  try {
    const img = new Image();
    await new Promise<void>((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error("bad image")); img.src = dataUrl; });
    const W = img.naturalWidth, H = img.naturalHeight;
    if (!W || !H) return dataUrl;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const g = c.getContext("2d", { willReadFrequently: true }); if (!g) return dataUrl;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, W, H).data;
    const empty = (i: number) => px[i + 3] < 16 || (px[i] > 242 && px[i + 1] > 242 && px[i + 2] > 242);
    let top = H, bottom = -1, left = W, right = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!empty((y * W + x) * 4)) {
      if (y < top) top = y; if (y > bottom) bottom = y; if (x < left) left = x; if (x > right) right = x;
    }
    if (bottom < 0) return dataUrl; // all blank: leave it alone
    const pad = Math.round(Math.max(right - left, bottom - top) * 0.02);
    left = Math.max(0, left - pad); top = Math.max(0, top - pad); right = Math.min(W - 1, right + pad); bottom = Math.min(H - 1, bottom + pad);
    const cw = right - left + 1, ch = bottom - top + 1;
    for (const max of [800, 600, 400, 300, 200]) {
      const s = Math.min(1, max / Math.max(cw, ch));
      const o = document.createElement("canvas"); o.width = Math.max(1, Math.round(cw * s)); o.height = Math.max(1, Math.round(ch * s));
      o.getContext("2d")!.drawImage(c, left, top, cw, ch, 0, 0, o.width, o.height);
      const out = o.toDataURL("image/png");
      if (out.length <= maxChars) return out;
    }
    return dataUrl;
  } catch { return dataUrl; }
}
