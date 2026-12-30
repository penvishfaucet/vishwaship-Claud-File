"use client";
import { useEffect, useRef } from "react";

/**
 * The Vishwaship panda in the Home hero. It is one picture (/brand/panda-mocha.webp) laid on a small WebGL mesh
 * that is bent every frame: he marches on the spot, tilts his head (a little towards the mouse), flicks his
 * ears, blinks and bounces the parcel. Without WebGL 2, or when the visitor prefers reduced motion, the plain
 * picture stays. Nothing is drawn while he is off screen. Points in the shaders are pixels of the 1122x1402 original.
 */
const VERTEX = `#version 300 es
in vec2 a;uniform float t;uniform vec2 look;out vec2 p;
vec2 rot(vec2 q,vec2 c,float r){float s=sin(r),k=cos(r);q-=c;return c+vec2(q.x*k-q.y*s,q.x*s+q.y*k);}
float g(vec2 q,vec2 c,float r){vec2 d=(q-c)/r;return exp(-dot(d,d));}
void main(){p=a*vec2(1122.,1402.);vec2 q=p;float w=t*3.6,step1=max(0.,sin(w)),st2=step1*step1*(3.-2.*step1);
// ears flick
float fl=pow(max(0.,sin(t*1.1)),24.)*sin(t*26.);q+=g(p,vec2(272.,165.),95.)*vec2(-9.,-5.)*fl+g(p,vec2(790.,120.),95.)*vec2(9.,-5.)*fl;
// smile opens a little
q.y+=g(p,vec2(592.,470.),62.)*(4.+5.*sin(w*.5));
// lifted leg swings from the hip
float leg=smoothstep(1010.,1190.,p.y)*smoothstep(500.,590.,p.x);q=mix(q,rot(q,vec2(690.,1010.),-.13*st2+.03)+vec2(4.,-34.*st2),leg);
// breathing, box and arms bounce
float mid=smoothstep(470.,600.,p.y)*(1.-smoothstep(930.,1120.,p.y));q.y+=mid*(-9.*abs(sin(w*.5+.6))+4.);q.x+=mid*(p.x-560.)*.010*sin(w);
// head tilts, follows the pointer
float hd=1.-smoothstep(455.,575.,p.y);q=mix(q,rot(q,vec2(575.,520.),.055*sin(w*.5+.4)+look.x*.05)+vec2(look.x*12.,look.y*8.-5.*abs(sin(w*.5))),hd);
// whole body sways over the standing foot
float up=1.-smoothstep(1180.,1320.,p.y);q=mix(q,rot(q,vec2(430.,1330.),.020*sin(w*.5))+vec2(0.,-9.*abs(sin(w*.5))),up);
vec2 n=(q+vec2(60.,70.))/vec2(1242.,1522.);gl_Position=vec4(n.x*2.-1.,1.-n.y*2.,0.,1.);}`;

const FRAGMENT = `#version 300 es
precision highp float;in vec2 p;uniform sampler2D s;uniform float lid;out vec4 o;
void eye(vec2 c,vec2 r,inout vec4 k){vec2 d=(p-c)/r;float e=dot(d,d);if(e<1.&&lid>.01){float y=-1.+2.02*lid-.35*lid*(1.-lid)*d.x*d.x;float m=smoothstep(.06,-.06,d.y-y)*smoothstep(1.,.86,e);vec4 f=texture(s,(vec2(205.,650.)+(p-c))/vec2(1122.,1402.));f.rgb+=vec3(.42,.36,.33)*smoothstep(.2,.02,abs(d.y-min(y,.42-.45*d.x*d.x)))*smoothstep(.95,.6,e);f.a=1.;k=mix(k,f,m);}}
void main(){vec4 k=texture(s,p/vec2(1122.,1402.));eye(vec2(471.,297.),vec2(37.,35.),k);eye(vec2(659.,265.),vec2(34.,34.),k);o=k;}`;

const COLS = 48, ROWS = 60;

function compile(gl: WebGL2RenderingContext, kind: number, src: string) {
  const s = gl.createShader(kind);
  if (!s) throw new Error("shader");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
  return s;
}

/** Starts the animation inside `box`; returns the function that stops it. */
function animate(box: HTMLElement, img: HTMLImageElement): () => void {
  const cv = document.createElement("canvas");
  cv.setAttribute("aria-hidden", "true");
  const gl = cv.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) return () => {};
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
  gl.useProgram(prog);

  const pts: number[] = [], idx: number[] = [];
  for (let y = 0; y <= ROWS; y++) for (let x = 0; x <= COLS; x++) pts.push(x / COLS, y / ROWS);
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
    const i = y * (COLS + 1) + x;
    idx.push(i, i + 1, i + COLS + 1, i + 1, i + COLS + 2, i + COLS + 1);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(prog, "a");
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const uT = gl.getUniformLocation(prog, "t"), uLid = gl.getUniformLocation(prog, "lid"), uLook = gl.getUniformLocation(prog, "look");

  let raf = 0, mx = 0, my = 0, lx = 0, ly = 0;
  const clamp = (v: number) => Math.max(-1, Math.min(1, v));
  const draw = (ms: number) => {
    const t = ms / 1000, c = t % 3.7;
    // one blink every 3.7 s, every second time a double one
    const lid = c < 0.26 ? Math.sin((c / 0.26) * Math.PI) : c > 0.42 && c < 0.62 && Math.floor(t / 3.7) % 2 ? Math.sin(((c - 0.42) / 0.2) * Math.PI) : 0;
    lx += (mx - lx) * 0.06;
    ly += (my - ly) * 0.06;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uT, t);
    gl.uniform1f(uLid, lid);
    gl.uniform2f(uLook, lx, ly);
    gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
  };
  const loop = (ms: number) => { draw(ms); raf = requestAnimationFrame(loop); };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };

  // the canvas is a little larger than the picture so a tilted head is never cut off (see .panda canvas)
  const ro = new ResizeObserver(() => {
    cv.width = Math.max(1, Math.round(((box.offsetWidth * 1242) / 1122) * Math.min(window.devicePixelRatio || 1, 2)));
    cv.height = Math.round((cv.width * 1522) / 1242);
    gl.viewport(0, 0, cv.width, cv.height);
    draw(performance.now());
  });
  const io = new IntersectionObserver(([e]) => { if (!e.isIntersecting) stop(); else if (!raf) raf = requestAnimationFrame(loop); });
  const look = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const r = box.getBoundingClientRect();
    mx = clamp(((e.clientX - r.left - r.width / 2) / window.innerWidth) * 2);
    my = clamp(((e.clientY - r.top - r.height * 0.2) / window.innerHeight) * 2);
  };
  const end = () => {
    stop(); ro.disconnect(); io.disconnect();
    window.removeEventListener("pointermove", look);
    cv.remove(); box.classList.remove("live");
  };
  cv.addEventListener("webglcontextlost", end);
  window.addEventListener("pointermove", look, { passive: true });
  box.append(cv);
  box.classList.add("live");
  ro.observe(box);
  io.observe(box);
  return () => { cv.removeEventListener("webglcontextlost", end); end(); gl.getExtension("WEBGL_lose_context")?.loseContext(); };
}

export function Panda() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current, img = box?.querySelector("img");
    if (!box || !img || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let end = () => {}, gone = false;
    const go = () => { if (!gone) try { end = animate(box, img); } catch (e) { console.warn("[panda]", e); } };
    if (img.complete && img.naturalWidth) go(); else img.addEventListener("load", go, { once: true });
    return () => { gone = true; img.removeEventListener("load", go); end(); };
  }, []);
  return (
    <>
      <div className="floor" aria-hidden="true" />
      <div className="panda" ref={ref}>
        <img src="/brand/panda-mocha.webp" alt="Vishwaship panda in a blue cap carrying a parcel" width={898} height={1122} fetchPriority="high" decoding="async" />
      </div>
    </>
  );
}
