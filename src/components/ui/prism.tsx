"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import { Mesh, Program, Renderer, Triangle } from "ogl";

/**
 * Prism — a raymarched crystal, rendered live on the GPU.
 *
 * The shape is a signed-distance pyramid (optionally mirrored into a bipyramid)
 * marched per pixel, so the silhouette, the internal dispersion and the halo are
 * one continuous surface rather than three stacked divs pretending to be one.
 * That is the whole reason this is WebGL and not CSS: the colour banding has to
 * follow the *refracted* ray to read as a crystal, and CSS has no ray.
 *
 * Every visual prop is a live uniform, and the component eases each uniform
 * toward its prop value every frame. A parent can therefore hand it a new set
 * of numbers mid-scroll and the prism *travels* to them instead of cutting —
 * which is what makes the personality system on the landing page possible.
 */

export type PrismAnimation = "rotate" | "3drotate" | "hover";

export interface PrismProps {
  /** `rotate` spins on Y, `3drotate` tumbles on all three, `hover` follows the pointer. */
  animationType?: PrismAnimation;
  /** Rotation speed multiplier. */
  timeScale?: number;
  /** Crystal height, in the shader's world units. */
  height?: number;
  /** Base width of the pyramid. */
  baseWidth?: number;
  /** Overall zoom. Scales the crystal without moving the camera. */
  scale?: number;
  /** Rotates the whole palette. 0-360. */
  hueShift?: number;
  /** How tightly the dispersion bands repeat across the surface. */
  colorFrequency?: number;
  /** Film grain, 0-1. */
  noise?: number;
  /** Volumetric halo around the crystal, 0-2. */
  glow?: number;

  /* ---- extensions beyond the original API ---- */

  /** Colour intensity, 0 (graphite) to 1 (full chroma). */
  saturation?: number;
  /** Rounds the edges. 0 is a hard crystal, 0.3 a lozenge. */
  bevel?: number;
  /** Twists the body around its own axis. Signed. */
  twist?: number;
  /** 0 = single pyramid, 1 = mirrored into a full bipyramid. */
  split?: number;
  /** Master opacity, so a parent can fade the whole render. */
  opacity?: number;
  /** Seconds for a prop change to be absorbed. 0 applies instantly. */
  transition?: number;
  /** Internal render resolution, 0.5-1. Lower is cheaper and softer. */
  resolution?: number;
  className?: string;
  style?: CSSProperties;
}

const VERT = /* glsl */ `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }
`;

const FRAG = /* glsl */ `
precision highp float;

uniform vec2  uRes;
uniform float uTime;
uniform mat3  uRot;
uniform float uBase;     // base side, world units
uniform float uH;        // height / base side
uniform float uBevel;
uniform float uTwist;
uniform float uSplit;
uniform float uHue;      // 0-1
uniform float uFreq;
uniform float uSat;
uniform float uGlow;
uniform float uNoise;
uniform float uAlpha;

mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// iq's square-base pyramid: base side 1 on y = 0, apex at y = h.
float sdPyramid(vec3 p, float h) {
  float m2 = h * h + 0.25;
  p.xz = abs(p.xz);
  p.xz = (p.z > p.x) ? p.zx : p.xz;
  p.xz -= 0.5;
  vec3 q = vec3(p.z, h * p.y - 0.5 * p.x, h * p.x + 0.5 * p.y);
  float s = max(-q.x, 0.0);
  float t = clamp((q.y - 0.5 * p.z) / (m2 + 0.25), 0.0, 1.0);
  float a = m2 * (q.x + s) * (q.x + s) + q.y * q.y;
  float b = m2 * (q.x + 0.5 * t) * (q.x + 0.5 * t) + (q.y - m2 * t) * (q.y - m2 * t);
  float d2 = min(q.y, -q.x * m2 - q.y * 0.5) > 0.0 ? 0.0 : min(a, b);
  return sqrt((d2 + q.z * q.z) / m2) * sign(max(q.z, -p.y));
}

// The crystal, in unit space where the pyramid's base side is 1.
//
// Split does not stack a second body on top of the first — it mirrors this
// one about its own base plane, halving each half's height so the silhouette
// keeps its overall proportion. At 0 that is a pyramid standing on its base;
// at 1, a true octahedron centred on the origin; in between, the lower half
// grows in from out of frame.
float map(vec3 w) {
  vec3 q = (uRot * w) / uBase;
  q.xz *= rot2(uTwist * q.y);

  float halfH = uH * (1.0 - 0.5 * uSplit);
  q.y += uH * 0.5 * (1.0 - uSplit);

  float d = sdPyramid(q, halfH);

  // The lower half shares the base plane. Its extra phase is tied to the twist,
  // so an untwisted crystal closes cleanly and only a body already fighting
  // itself gets the interlocked, offset halves.
  vec3 m = vec3(q.x, -q.y, q.z);
  m.xz *= rot2(uTwist * 2.0);
  d = min(d, sdPyramid(m, halfH) + (1.0 - uSplit) * 6.0);

  return d * uBase - uBevel;
}

vec3 normalAt(vec3 p) {
  vec2 e = vec2(0.0022, 0.0);
  return normalize(vec3(
    map(p + e.xyy) - map(p - e.xyy),
    map(p + e.yxy) - map(p - e.yxy),
    map(p + e.yyx) - map(p - e.yyx)
  ));
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;

  vec3 ro = vec3(0.0, 0.0, 4.3);
  vec3 rd = normalize(vec3(uv * 0.95, -1.0));

  float t = 0.0;
  float md = 1e5;
  float prev = 1e10;
  vec3 pm = ro;

  for (int i = 0; i < 72; i++) {
    vec3 p = ro + rd * t;
    float d = map(p);

    // The closest approach *between* two samples, estimated from the pair
    // (iq's soft-shadow refinement). Taking the naive min over the samples
    // themselves quantises the halo into visible contour rings, because the
    // marcher's stride — not the geometry — decides how near it ever got.
    float y = d * d / (2.0 * prev);
    float approach = sqrt(max(d * d - y * y, 0.0));
    if (approach < md) { md = approach; pm = p; }
    prev = max(d, 0.0001);

    if (d < 0.0007) break;
    // A twisted body is no longer a true distance field, so the stride has to
    // shorten with the twist or the marcher walks straight through a face.
    t += max(d * (0.55 - 0.22 * min(abs(uTwist), 1.0)), 0.0018);
    if (t > 16.0) break;
  }

  // Two exponentials off the closest approach: a tight sheath and a wide
  // atmospheric bloom. Both come free from a number the marcher already has,
  // and unlike a per-step accumulation neither bands at grazing angles.
  float near = max(md, 0.0);
  float glow = (exp(-near * 4.2) * 0.42 + exp(-near * 1.3) * 0.34) * uGlow;

  // Coverage from the closest approach rather than a hit flag: the silhouette
  // gets a free pixel of antialiasing, which matters when the canvas renders
  // under 1:1 and is upscaled.
  float w = 0.008 + t * 0.010;
  float cov = 1.0 - smoothstep(0.0, w, md);

  vec3 col = vec3(0.0);

  if (cov > 0.001) {
    vec3 n = normalAt(pm);
    vec3 L = normalize(vec3(0.42, 0.78, 0.5));
    float fres = pow(1.0 - clamp(dot(n, -rd), 0.0, 1.0), 2.2);
    vec3 rf = refract(rd, n, 0.62);

    // Dispersion has to be read off the *body*, not off the face normal:
    // a face normal is constant across a flat face, so banding driven by it
    // alone paints each face one flat colour. Object-space height and radius
    // make the spectrum climb the crystal and turn with it.
    vec3 op = uRot * pm;
    float band = uFreq * (op.y * 0.9 + length(op.xz) * 0.7
                         + dot(rf, vec3(0.5, 0.8, 0.4)) * 1.1);
    float hue = fract(uHue + 0.11 * (band / (1.0 + abs(band))) + uTime * 0.01);

    // Glass: dark through the middle, lit at the grazing edges. Inverting that
    // — a bright fill with dark edges — is what makes shader crystals read as
    // flat neon paper.
    float lambert = pow(max(dot(n, L), 0.0), 1.6);
    float value = 0.12 + 0.44 * fres + 0.32 * lambert;
    vec3 surface = hsv2rgb(vec3(hue, uSat * (0.5 + 0.5 * fres), value));

    // Edge chroma, then the single specular hit that gives it a light source.
    surface += pow(fres, 3.0) * hsv2rgb(vec3(fract(hue + 0.1), uSat * 0.4, 1.0)) * 0.9;
    surface += pow(max(dot(reflect(rd, n), L), 0.0), 34.0) * 0.7;

    col += surface * cov;
  }

  float outside = 1.0 - cov;
  col += hsv2rgb(vec3(fract(uHue + 0.04), uSat * 0.8, 1.0)) * glow * outside;

  float a = clamp(cov + glow * outside * 0.9, 0.0, 1.0);

  float g = hash21(gl_FragCoord.xy + fract(uTime * 0.37) * vec2(311.0, 173.0)) - 0.5;
  col += g * uNoise * 0.16;
  a += g * uNoise * 0.06;

  gl_FragColor = vec4(max(col, 0.0) * uAlpha, clamp(a, 0.0, 1.0) * uAlpha);
}
`;

type M3 = Float32Array;

/* Column-major 3x3s, matching what uniformMatrix3fv hands to GLSL. */
function mul3(a: M3, b: M3, out: M3): M3 {
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) {
      out[c * 3 + r] =
        a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
    }
  }
  return out;
}

function rotX(a: number, out: M3): M3 {
  const c = Math.cos(a), s = Math.sin(a);
  out.set([1, 0, 0, 0, c, s, 0, -s, c]);
  return out;
}
function rotY(a: number, out: M3): M3 {
  const c = Math.cos(a), s = Math.sin(a);
  out.set([c, 0, -s, 0, 1, 0, s, 0, c]);
  return out;
}
function rotZ(a: number, out: M3): M3 {
  const c = Math.cos(a), s = Math.sin(a);
  out.set([c, s, 0, -s, c, 0, 0, 0, 1]);
  return out;
}

export default function Prism({
  animationType = "3drotate",
  timeScale = 0.5,
  height = 3.5,
  baseWidth = 5.5,
  scale = 3.6,
  hueShift = 0,
  colorFrequency = 1,
  noise = 0,
  glow = 1,
  saturation = 0.85,
  bevel = 0,
  twist = 0,
  split = 0,
  opacity = 1,
  transition = 1.1,
  resolution = 0.8,
  className,
  style,
}: PrismProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  // Props are read through a ref inside the frame loop: changing a knob must
  // not tear down the GL context, and the loop needs the *latest* target every
  // frame so it can keep easing toward a moving goal.
  const target = useRef({
    animationType, timeScale, height, baseWidth, scale, hueShift,
    colorFrequency, noise, glow, saturation, bevel, twist, split,
    opacity, transition,
  });
  target.current = {
    animationType, timeScale, height, baseWidth, scale, hueShift,
    colorFrequency, noise, glow, saturation, bevel, twist, split,
    opacity, transition,
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let renderer: Renderer;
    try {
      renderer = new Renderer({
        alpha: true,
        antialias: false,
        // Premultiplied: the halo should *add* light over the deep field
        // rather than blend toward it, and a raymarched glow has no meaningful
        // unpremultiplied colour where its coverage is near zero.
        premultipliedAlpha: true,
        powerPreference: "high-performance",
        dpr: 1,
      });
    } catch {
      // No WebGL. The host stays empty and whatever sits behind it shows
      // through, which on the landing page is the deep-field background.
      return;
    }

    const gl = renderer.gl;
    gl.canvas.style.width = "100%";
    gl.canvas.style.height = "100%";
    gl.canvas.style.display = "block";
    host.appendChild(gl.canvas);

    const t0 = target.current;
    const uniforms = {
      uRes: { value: new Float32Array([1, 1]) },
      uTime: { value: 0 },
      uRot: { value: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]) },
      uBase: { value: t0.baseWidth * t0.scale * 0.065 },
      uH: { value: (t0.height * 2.1) / Math.max(t0.baseWidth, 0.001) },
      uBevel: { value: t0.bevel },
      uTwist: { value: t0.twist },
      uSplit: { value: t0.split },
      uHue: { value: t0.hueShift / 360 },
      uFreq: { value: t0.colorFrequency },
      uSat: { value: t0.saturation },
      uGlow: { value: t0.glow },
      uNoise: { value: t0.noise },
      uAlpha: { value: t0.opacity },
    };

    const program = new Program(gl, {
      vertex: VERT,
      fragment: FRAG,
      uniforms,
      // One full-screen triangle over a cleared buffer: blending and depth
      // would only cost state changes. The fragment writes the final pixel.
      transparent: false,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new Mesh(gl, { geometry: new Triangle(gl), program });

    // A full-screen raymarch is priced per pixel, and a 4K monitor asks for
    // eight times the pixels of a laptop for a background nobody is inspecting.
    // Cap the device ratio, apply the caller's quality scale, then hold the
    // whole buffer under a fixed budget however large the window gets.
    const BUDGET = 1_500_000;
    const pixelRatio = (w: number, h: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * resolution;
      const area = Math.max(w * h, 1);
      return Math.min(dpr, Math.sqrt(BUDGET / area));
    };

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = host;
      if (!w || !h) return;
      renderer.dpr = pixelRatio(w, h);
      renderer.setSize(w, h);
      uniforms.uRes.value[0] = gl.drawingBufferWidth;
      uniforms.uRes.value[1] = gl.drawingBufferHeight;
    };
    resize();
    const sizeWatch = new ResizeObserver(resize);
    sizeWatch.observe(host);

    const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    const onPointer = (e: PointerEvent) => {
      pointer.tx = (e.clientX / window.innerWidth - 0.5) * 2;
      pointer.ty = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener("pointermove", onPointer, { passive: true });

    const a = new Float32Array(9);
    const b = new Float32Array(9);
    const c = new Float32Array(9);
    const tmp = new Float32Array(9);

    let spin = 0;
    let clock = 0;
    let last = performance.now();
    let raf = 0;
    let running = true;

    // How far anything moved this frame. Under `prefers-reduced-motion` the
    // crystal holds a still pose, and a still pose does not need redrawing —
    // this is what lets the loop go quiet instead of re-rendering an identical
    // frame sixty times a second.
    let moved = 0;
    let settled = false;

    const ease = (cur: number, to: number, dt: number, secs: number) => {
      const next = secs <= 0 ? to : cur + (to - cur) * (1 - Math.exp(-dt / (secs * 0.35)));
      const delta = Math.abs(next - cur);
      if (delta > moved) moved = delta;
      return next;
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;

      const p = target.current;
      const secs = p.transition;
      moved = 0;

      if (!reduced) {
        clock += dt;
        spin += dt * p.timeScale;
      }
      uniforms.uTime.value = clock;

      uniforms.uBase.value = ease(uniforms.uBase.value, p.baseWidth * p.scale * 0.065, dt, secs);
      uniforms.uH.value = ease(uniforms.uH.value, (p.height * 2.1) / Math.max(p.baseWidth, 0.001), dt, secs);
      uniforms.uBevel.value = ease(uniforms.uBevel.value, p.bevel, dt, secs);
      uniforms.uTwist.value = ease(uniforms.uTwist.value, p.twist, dt, secs);
      uniforms.uSplit.value = ease(uniforms.uSplit.value, p.split, dt, secs);
      uniforms.uFreq.value = ease(uniforms.uFreq.value, p.colorFrequency, dt, secs);
      uniforms.uSat.value = ease(uniforms.uSat.value, p.saturation, dt, secs);
      uniforms.uGlow.value = ease(uniforms.uGlow.value, p.glow, dt, secs);
      uniforms.uNoise.value = ease(uniforms.uNoise.value, p.noise, dt, secs);
      uniforms.uAlpha.value = ease(uniforms.uAlpha.value, p.opacity, dt, secs);

      // Hue takes the short way round the wheel, or a palette shift from 350°
      // to 10° would drag the whole spectrum backwards through green.
      let delta = p.hueShift / 360 - uniforms.uHue.value;
      delta -= Math.round(delta);
      uniforms.uHue.value = ease(uniforms.uHue.value, uniforms.uHue.value + delta, dt, secs);

      if (!reduced) {
        pointer.x = ease(pointer.x, pointer.tx, dt, 0.7);
        pointer.y = ease(pointer.y, pointer.ty, dt, 0.7);
      }

      const rotation = uniforms.uRot.value as M3;
      if (p.animationType === "rotate") {
        mul3(rotX(0.24, a), rotY(spin * 0.9, b), rotation);
      } else if (p.animationType === "hover") {
        mul3(rotX(0.2 + pointer.y * 0.42, a), rotY(spin * 0.16 + pointer.x * 0.6, b), rotation);
      } else {
        mul3(rotX(Math.sin(spin * 0.42) * 0.5, a), rotY(spin * 0.66, b), tmp);
        mul3(tmp, rotZ(spin * 0.21, c), rotation);
      }

      if (!reduced || !settled) renderer.render({ scene: mesh });
      if (reduced) settled = moved < 1e-4;
    };

    raf = requestAnimationFrame(frame);

    // Off-screen and background tabs render nothing. A full-viewport raymarch
    // is the most expensive thing on this page; it should not burn a core
    // while the reader is somewhere else.
    const setRunning = (should: boolean) => {
      if (should === running) return;
      running = should;
      cancelAnimationFrame(raf);
      if (should) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };

    const visible = new IntersectionObserver(
      ([entry]) => setRunning(entry.isIntersecting && !document.hidden),
      { threshold: 0 },
    );
    visible.observe(host);

    const onVisibility = () => setRunning(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelAnimationFrame(raf);
      sizeWatch.disconnect();
      visible.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onPointer);
      gl.canvas.remove();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
    // Only the render-target resolution justifies rebuilding the context;
    // everything else is a live uniform.
  }, [resolution]);

  return (
    <div
      ref={hostRef}
      className={className}
      style={{ width: "100%", height: "100%", ...style }}
      aria-hidden="true"
    />
  );
}
