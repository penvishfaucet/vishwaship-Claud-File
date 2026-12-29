"use client";
import { useEffect, useRef } from "react";

type Flake = { x: number; y: number; z: number; r: number; o: number; v: number; p: number; w: number; a: number; s: number; img: HTMLCanvasElement };

/**
 * New Year snow behind the page (owner 2026-12-29), on the public website only, until 1 January 2027.
 * One fixed canvas, never clickable; its place under the content is set in snow-site.css.
 * Four depths (far and slow to near and blurred), each flake with a soft shadow so it also shows on pale ground, wind
 * with gusts, and a little parallax on scroll. Stops in a hidden tab; stands still for people who asked for less motion.
 */
export function Snowfall() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const cv: HTMLCanvasElement = ref.current;
    const ctx = cv.getContext("2d")!, still = matchMedia("(prefers-reduced-motion: reduce)");
    let W = 0, H = 0, D = 1, flakes: Flake[] = [], raf = 0, last = 0, t = 0, sy = scrollY, slow = 0, density = 1;
    function rnd(a: number, b: number) { return a + Math.random() * (b - a); }

    // one flake picture: soft blue shadow below-right, then a lumpy white clump. soft 0 = sharp, 1 = out of focus
    function sprite(soft: number) {
      let c = document.createElement("canvas"), g = c.getContext("2d")!, S = 96, R = 24;
      c.width = c.height = S;
      function blob(x: number, y: number, r: number, rgb: string, a: number, edge: number) {
        let q = g.createRadialGradient(x, y, 0, x, y, r);
        q.addColorStop(0, "rgba(" + rgb + "," + a + ")");
        q.addColorStop(edge, "rgba(" + rgb + "," + a * 0.8 + ")");
        q.addColorStop(1, "rgba(" + rgb + ",0)");
        g.fillStyle = q; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      }
      blob(S / 2 + 5, S / 2 + 8, R * 1.45, "52,92,162", 0.5 - soft * 0.25, 0.3);
      let n = soft > 0.5 ? 1 : 6;
      for (let i = 0; i < n; i++) {
        let a = i / n * 6.283 + rnd(-0.4, 0.4), d = n === 1 ? 0 : R * rnd(0.2, 0.5);
        blob(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, R * (n === 1 ? 1.15 : rnd(0.5, 0.8)), "255,255,255", n === 1 ? 0.95 : 1, 0.6 - soft * 0.35);
      }
      return c;
    }
    let SHARP = [0, 1, 2, 3, 4].map(function () { return sprite(0.1); }), SOFT = [sprite(0.6), sprite(0.9)];

    function make(anywhere: boolean): Flake {
      let k = Math.random(), f: Flake = { z: 0, r: 0, o: 0, v: 0, img: SOFT[0], x: rnd(-60, W + 60), y: anywhere ? rnd(-20, H) : rnd(-60, -10), p: rnd(0, 6.28), w: rnd(0.5, 1.5), a: rnd(0, 6.28), s: rnd(-0.7, 0.7) };
      if (k < 0.55) { f.z = 0.25; f.r = rnd(1.1, 2.1); f.o = rnd(0.65, 0.95); f.v = rnd(26, 44); }
      else if (k < 0.89) { f.z = 0.55; f.r = rnd(2, 3.6); f.o = rnd(0.88, 1); f.v = rnd(48, 78); }
      else if (k < 0.98) { f.z = 0.9; f.r = rnd(4.2, 7); f.o = rnd(0.88, 1); f.v = rnd(90, 135); }
      else { f.z = 1.3; f.r = rnd(12, 24); f.o = rnd(0.16, 0.3); f.v = rnd(150, 210); }
      f.img = f.z > 1 ? SOFT[1] : f.z < 0.3 ? SOFT[0] : SHARP[Math.random() * SHARP.length | 0];
      return f;
    }
    function size() {
      let w = document.documentElement.clientWidth, h = innerHeight;
      if (w === W && Math.abs(h - H) < 120 && flakes.length) return; // phone address bar moving: keep the snow
      W = w; H = h + 90; D = Math.min(devicePixelRatio || 1, 1.5);
      cv.width = W * D; cv.height = H * D; cv.style.height = H + "px";
      let n = Math.min(950, Math.round(W * H / 1300)) * density;
      flakes = []; while (flakes.length < n) flakes.push(make(true));
      draw();
    }
    function draw() {
      ctx.setTransform(D, 0, 0, D, 0, 0); ctx.clearRect(0, 0, W, H);
      for (let i = 0; i < flakes.length; i++) {
        let f = flakes[i], s = f.r * 4; // sprite is 96 px around a 24 px radius
        ctx.globalAlpha = f.o;
        if (f.z > 0.5 && f.z < 1) {
          // lumpy flakes tumble a little; the shadow stays small enough for this not to show
          ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(Math.sin(f.a) * 0.5); ctx.drawImage(f.img, -s / 2, -s / 2, s, s); ctx.restore();
        } else ctx.drawImage(f.img, f.x - s / 2, f.y - s / 2, s, s);
      }
    }
    function step(now: number) {
      raf = requestAnimationFrame(step);
      let raw = (now - last) / 1000, dt = Math.min(raw, 0.05); last = now; t += dt;
      // slow phone: after about 3 s below 22 fps (30 fps battery-saver screens are fine), drop a third of the flakes
      slow = raw > 0.045 && raw < 0.5 ? slow + 1 : Math.max(0, slow - 2);
      if (slow > 60 && density > 0.35) { density *= 0.66; slow = 0; flakes.length = Math.round(flakes.length * 0.66); }
      let gust = Math.pow(Math.max(0, Math.sin(t * 0.21)), 6) * 70, wind = 14 + Math.sin(t * 0.13) * 16 + Math.sin(t * 0.37) * 8 + gust;
      let dy = scrollY - sy; sy = scrollY; if (Math.abs(dy) > H) dy = 0;
      for (let i = 0; i < flakes.length; i++) {
        let f = flakes[i];
        f.a += f.s * dt;
        f.x += (wind * (0.35 + f.z) + Math.sin(t * f.w + f.p) * 16 * (0.5 + f.z)) * dt;
        f.y += f.v * dt - dy * f.z * 0.45;
        if (f.y > H + 50) { flakes[i] = make(false); continue; }
        if (f.y < -90) f.y = H + 30;
        if (f.x > W + 70) f.x = -60; else if (f.x < -70) f.x = W + 60;
      }
      draw();
    }
    function run() {
      cancelAnimationFrame(raf); raf = 0;
      if (document.hidden || still.matches) { draw(); return; }
      last = performance.now(); sy = scrollY; raf = requestAnimationFrame(step);
    }
    size(); run();
    addEventListener("resize", size, { passive: true });
    document.addEventListener("visibilitychange", run);
    still.addEventListener("change", run);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("resize", size);
      document.removeEventListener("visibilitychange", run);
      still.removeEventListener("change", run);
    };
  }, []);
  return <canvas ref={ref} className="vs-snow" aria-hidden="true" />;
}
