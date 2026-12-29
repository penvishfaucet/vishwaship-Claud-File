/** Browser only. */
/** Phone photos are made smaller before sending (faster, and under the 5 MB limit). Any problem → the original file. */
export async function shrinkPhoto(f: File, maxSide = 2400): Promise<File> {
  if (!f.type.startsWith("image/") || f.size < 1024 * 1024) return f;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const cv = document.createElement("canvas");
    cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    const g = cv.getContext("2d");
    if (!g) return f;
    g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(bmp, 0, 0, cv.width, cv.height);
    bmp.close();
    const b = await new Promise<Blob | null>((r) => cv.toBlob(r, "image/jpeg", 0.88));
    return b && b.size < f.size ? new File([b], f.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : f;
  } catch { return f; }
}
