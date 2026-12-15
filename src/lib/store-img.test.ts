import { describe, expect, it } from "vitest";
import { imgProps, sized, srcSet } from "./store-img";

const M = "/api/store-media/sm_mxf2tan0zzjbujc60p6q022r1s9n/";

describe("store photo sizes", () => {
  it("asks the optimiser for an uploaded photo", () => {
    expect(sized(M, 384)).toBe(`/_next/image/?url=${encodeURIComponent(M)}&w=384&q=75`);
    expect(srcSet(M, [384, 640])).toBe(`${sized(M, 384)} 384w, ${sized(M, 640)} 640w`);
    expect(imgProps(M, [384, 640], "50vw")).toEqual({ src: sized(M, 640), srcSet: srcSet(M, [384, 640]), sizes: "50vw" });
  });
  it("leaves everything else alone", () => {
    for (const u of ["/store-demo/hero.svg", "https://cdn.example.com/a.jpg", "/api/store-media/../x/"]) {
      expect(sized(u, 640)).toBe(u);
      expect(imgProps(u, [640], "100vw")).toEqual({ src: u });
    }
  });
});
