/* util.ts: seeded randomness, small maths helpers, canvas helpers. */
import type { Canvas, Format, Point, Rect, Rng } from './types';

// ---- Formats ---------------------------------------------------------------
// `max` keeps the panorama under 16384 px, the widest canvas browsers accelerate.
export const FORMATS: Record<string, Format> = {
  portrait: { label: 'Пост 3:4, 1080 × 1440', w: 1080, h: 1440, count: 5, max: 15 },
  landscape: { label: 'Пост горизонтальный, 1080 × 810', w: 1080, h: 810, count: 5, max: 15 },
  story: { label: 'Сторис, 1080 × 1920', w: 1080, h: 1920, count: 1, max: 15 },
  carousel: { label: 'Пост 4:5, 1080 × 1350', w: 1080, h: 1350, count: 5, max: 15 },
  square: { label: 'Квадрат, 1080 × 1080', w: 1080, h: 1080, count: 3, max: 15 },
  poster: { label: 'Постер, 1440 × 1920', w: 1440, h: 1920, count: 1, max: 11 },
  ultrawide: { label: 'Широкая полоса, 3840 × 1080', w: 3840, h: 1080, count: 1, max: 4 },
};

// ---- Maths ---------------------------------------------------------------
export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** Russian plural with its number: 1 слайд, 2 слайда, 5 слайдов. */
export const count = (n: number, one: string, few: string, many: string) => {
  const a = n % 10, b = n % 100;
  return `${n} ${a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many}`;
};
export const photosText = (n: number) => count(n, 'фото', 'фото', 'фото');

/** Random lowercase hexadecimal id. */
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

// ---- Seeded random -------------------------------------------------------
/** Hash a string to a 32-bit integer (FNV-1a). */
function hash(str: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic generator (mulberry32). Every layer asks for its own stream
 * via `salt`, so moving one slider never reshuffles unrelated layers.
 */
export function rng(seed: number | string, salt = ''): Rng {
  let a = hash(`${seed}:${salt}`);
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo: number, hi: number) => lo + (hi - lo) * next();
  next.int = (lo: number, hi: number) => Math.floor(lo + (hi - lo + 1) * next()); // inclusive
  next.chance = (p: number) => next() < p;
  next.pick = <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)];
  next.gauss = () =>
    Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return next;
}

/** Seeded 2D value noise plus a fractal sum. Both return roughly 0..1. */
export function noise2D(seed: number | string) {
  const r = rng(seed, 'noise2D');
  const table = new Float32Array(65536);
  for (let i = 0; i < table.length; i++) table[i] = r();
  const at = (x: number, y: number) => table[((y & 255) << 8) | (x & 255)];
  const noise = (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    let fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const top = at(xi, yi) * (1 - fx) + at(xi + 1, yi) * fx;
    const bot = at(xi, yi + 1) * (1 - fx) + at(xi + 1, yi + 1) * fx;
    return top * (1 - fy) + bot * fy;
  };
  const fbm = (x: number, y: number, octaves = 4) => {
    let sum = 0, amp = 0.5, total = 0;
    for (let o = 0; o < octaves; o++) {
      sum += noise(x, y) * amp;
      total += amp;
      amp *= 0.5;
      x = x * 2.03 + 17.1;
      y = y * 2.03 + 9.7;
    }
    return sum / total;
  };
  return { noise, fbm };
}

/** Small least-recently-used cache for expensive intermediate results. */
export function lru<T>(limit: number) {
  const map = new Map<string | number, T>();
  return (key: string | number, make: () => T): T => {
    let v = map.get(key);
    if (v === undefined) v = make();
    else map.delete(key);
    map.set(key, v);
    if (map.size > limit) map.delete(map.keys().next().value!);
    return v;
  };
}

// ---- Canvas helpers ------------------------------------------------------
export function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** 2D context; pass readback=true for canvases we call getImageData on. */
export const ctx2d = (canvas: Canvas, readback = false): CanvasRenderingContext2D =>
  canvas.getContext('2d', readback ? { willReadFrequently: true } : undefined)!;

/** Scaled copy of `src` with its long side capped at `longSide`. */
export function resized(src: Canvas | ImageBitmap, longSide: number, readback = false) {
  const k = Math.min(1, longSide / Math.max(src.width, src.height));
  const out = makeCanvas(src.width * k, src.height * k);
  const ctx = ctx2d(out, readback);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

/**
 * Like CSS object-fit: cover with an object-position. Returns the mapping from
 * destination space to source space: sourceX = sx + (x - region.x) * k.
 */
export function cover(src: { width: number; height: number }, region: Rect, focus: Point = { x: 0.5, y: 0.5 }) {
  const k = Math.min(src.width / region.w, src.height / region.h);
  const sw = region.w * k, sh = region.h * k;
  return {
    k,
    sx: clamp(focus.x * src.width - sw / 2, 0, src.width - sw),
    sy: clamp(focus.y * src.height - sh / 2, 0, src.height - sh),
    sw, sh, region,
  };
}
