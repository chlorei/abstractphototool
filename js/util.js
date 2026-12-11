/* util.js: seeded randomness, small maths helpers, canvas helpers. */
(function () {
  'use strict';
  const C = (window.Carousel = window.Carousel || {});

  // ---- Formats ---------------------------------------------------------------
  // `max` keeps the panorama under 16384 px, the widest canvas browsers accelerate.
  C.FORMATS = {
    portrait: { label: 'Пост 3:4, 1080 × 1440', w: 1080, h: 1440, count: 5, max: 8 },
    landscape: { label: 'Пост горизонтальный, 1080 × 810', w: 1080, h: 810, count: 5, max: 8 },
    story: { label: 'Сторис, 1080 × 1920', w: 1080, h: 1920, count: 1, max: 8 },
    carousel: { label: 'Пост 4:5, 1080 × 1350', w: 1080, h: 1350, count: 5, max: 8 },
    square: { label: 'Квадрат, 1080 × 1080', w: 1080, h: 1080, count: 3, max: 8 },
    poster: { label: 'Постер, 1440 × 1920', w: 1440, h: 1920, count: 1, max: 8 },
    ultrawide: { label: 'Широкая полоса, 3840 × 1080', w: 3840, h: 1080, count: 1, max: 4 },
  };

  // ---- Maths ---------------------------------------------------------------
  C.clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  C.lerp = (a, b, t) => a + (b - a) * t;
  C.smoothstep = (a, b, v) => {
    const t = C.clamp((v - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  C.luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

  /** Russian plural with its number: 1 слайд, 2 слайда, 5 слайдов. */
  C.count = (n, one, few, many) => {
    const a = n % 10, b = n % 100;
    return `${n} ${a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many}`;
  };
  C.photosText = (n) => C.count(n, 'фото', 'фото', 'фото');

  /** Random lowercase hexadecimal id. */
  C.newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

  // ---- Seeded random -------------------------------------------------------
  /** Hash a string to a 32-bit integer (FNV-1a). */
  function hash(str) {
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
  C.rng = function (seed, salt = '') {
    let a = hash(`${seed}:${salt}`);
    const next = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    next.range = (lo, hi) => lo + (hi - lo) * next();
    next.int = (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()); // inclusive
    next.chance = (p) => next() < p;
    next.pick = (arr) => arr[Math.floor(next() * arr.length)];
    next.gauss = () =>
      Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
    return next;
  };

  /** Seeded 2D value noise plus a fractal sum. Both return roughly 0..1. */
  C.noise2D = function (seed) {
    const r = C.rng(seed, 'noise2D');
    const table = new Float32Array(65536);
    for (let i = 0; i < table.length; i++) table[i] = r();
    const at = (x, y) => table[((y & 255) << 8) | (x & 255)];
    const noise = (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y);
      let fx = x - xi, fy = y - yi;
      fx = fx * fx * (3 - 2 * fx);
      fy = fy * fy * (3 - 2 * fy);
      const top = at(xi, yi) * (1 - fx) + at(xi + 1, yi) * fx;
      const bot = at(xi, yi + 1) * (1 - fx) + at(xi + 1, yi + 1) * fx;
      return top * (1 - fy) + bot * fy;
    };
    const fbm = (x, y, octaves = 4) => {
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
  };

  /** Small least-recently-used cache for expensive intermediate results. */
  C.lru = function (limit) {
    const map = new Map();
    return (key, make) => {
      let v = map.get(key);
      if (v === undefined) v = make();
      else map.delete(key);
      map.set(key, v);
      if (map.size > limit) map.delete(map.keys().next().value);
      return v;
    };
  };

  // ---- Canvas helpers ------------------------------------------------------
  C.makeCanvas = function (w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  };

  /** 2D context; pass readback=true for canvases we call getImageData on. */
  C.ctx2d = (canvas, readback = false) =>
    canvas.getContext('2d', readback ? { willReadFrequently: true } : undefined);

  /** Scaled copy of `src` with its long side capped at `longSide`. */
  C.resized = function (src, longSide, readback = false) {
    const k = Math.min(1, longSide / Math.max(src.width, src.height));
    const out = C.makeCanvas(src.width * k, src.height * k);
    const ctx = C.ctx2d(out, readback);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, out.width, out.height);
    return out;
  };

  /**
   * Like CSS object-fit: cover with an object-position. Returns the mapping from
   * destination space to source space: sourceX = sx + (x - region.x) * k.
   */
  C.cover = function (src, region, focus = { x: 0.5, y: 0.5 }) {
    const k = Math.min(src.width / region.w, src.height / region.h);
    const sw = region.w * k, sh = region.h * k;
    return {
      k,
      sx: C.clamp(focus.x * src.width - sw / 2, 0, src.width - sw),
      sy: C.clamp(focus.y * src.height - sh / 2, 0, src.height - sh),
      sw, sh, region,
    };
  };
})();
