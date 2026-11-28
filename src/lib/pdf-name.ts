/** "Maa Ganga Super Collection" → "Vishwaship-Rate-Chart-Maa-Ganga-Super-Collection.pdf" (safe on every phone and PC). */
export const pdfName = (title: string, who: string) =>
  `Vishwaship-${title}-${who}`.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 90) + ".pdf";
