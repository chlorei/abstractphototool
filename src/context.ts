/* context.ts: everything a module can ask about its slide. The cropped photo
   ("plate"), analysis of it, the composition field, and drawing helpers.
   Heavy results are cached, keyed by exactly what they depend on. */
import type { Canvas, Ctx, Labels, ModuleState, Pair, Palette, Patch, Photo, Point, ResolvedSlide, ShapeEnv, Size } from './types';
import * as geo from './geometry';
import { clamp, cover, ctx2d, lerp, lru, makeCanvas, noise2D, rng } from './util';
import { grayscale, samplePalette, sobel } from './photos';
import { clipShape, fillShape, makeShape } from './shapes';

// How negative space is arranged. `fit` gives 0..1, higher = filled first.
export const COMPOSITIONS: Labels = {
  focal: 'Вокруг центра', side: 'Сбоку', band: 'Полоса', column: 'Колонна',
  diagonal: 'Диагональ', corner: 'Из угла', islands: 'Островки', frame: 'Рамка',
};

type Noise = ReturnType<typeof noise2D>;
type Picture = { width: number; height: number };
type Box = [x: number, y: number, w: number, h: number];
/** The plate at a reduced size, as brightness and pixels. */
interface Sample extends Size { lum: Float32Array; data: Uint8ClampedArray; step: number }
interface Bits extends Size { bits: Uint8Array }
export interface Spot extends Point { q: number } // q: how much the place matters
interface Contour { closed: boolean; level: number; pts: Pair[] }

const cache = {
  plate: lru<Canvas>(24), sample: lru<Sample>(120), keys: lru<Spot[]>(24), iso: lru<Contour[]>(24),
  dither: lru<Bits>(24), field: lru<ReturnType<typeof buildField>>(24), noise: lru<Noise>(24), palette: lru<Palette>(8),
};
export const paletteOf = (photos: Photo[]) => cache.palette(photos.map((p) => p.id).join(), () => samplePalette(photos));

// ---- Film grain ----------------------------------------------------------
let grainTile: Canvas | null = null;
function getGrainTile() {
  if (grainTile) return grainTile;
  const size = 512, r = rng('grain');
  const clump = Float32Array.from({ length: (size / 2) ** 2 }, () => r.gauss());
  grainTile = makeCanvas(size, size);
  const ctx = ctx2d(grainTile, true), img = ctx.createImageData(size, size);
  for (let i = 0, j = 0; i < size * size; i++, j += 4) {
    const v = 128 + r.gauss() * 34 + clump[((i / size) >> 1) * (size / 2) + ((i % size) >> 1)] * 26;
    img.data[j] = v + r.gauss() * 7;
    img.data[j + 1] = v;
    img.data[j + 2] = v + r.gauss() * 9;
    img.data[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return grainTile;
}
export function grainOver(ctx: Ctx, film: number, rects: Box[]) {
  if (!film || !rects.length) return;
  ctx.save();
  ctx.globalCompositeOperation = 'hard-light';
  ctx.globalAlpha = film * 0.5;
  ctx.fillStyle = ctx.createPattern(getGrainTile(), 'repeat')!;
  ctx.beginPath();
  for (const [x, y, w, h] of rects) ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.restore();
}

// ---- Composition field ---------------------------------------------------
/**
 * A scalar over the slide. The threshold is the quantile that leaves exactly
 * `space` of the panel empty, so the negative-space slider means what it says
 * for every composition, and all modules on a slide share the same void.
 */
function buildField(s: ResolvedSlide, noise: Noise) {
  const { W, H, B, att, v } = s;
  const diag = Math.hypot(W, H);
  const tilt = rng(s.seed, 'tilt').chance(0.5) ? 1 : -1;
  const cornerX = att.x < W / 2 ? 0 : W, cornerY = att.y < H / 2 ? 0 : H;
  const shapes: Record<string, (x: number, y: number) => number> = {
    focal: (x: number, y: number) => 1 - Math.hypot(x - att.x, y - att.y) / (diag * 0.6),
    side: (x: number) => (att.x < W / 2 ? 1 - x / W : x / W) * 1.3,
    band: (x: number, y: number) => 1 - Math.abs(y - att.y) / (H * 0.5),
    column: (x: number) => 1 - Math.abs(x - att.x) / (W * 0.55),
    diagonal: (x: number, y: number) => 1 - Math.abs(((x - att.x) / W) * tilt + (y - att.y) / H) * 1.1,
    corner: (x: number, y: number) => 1 - Math.hypot(x - cornerX, y - cornerY) / (diag * 0.85),
    islands: (x: number, y: number) => (noise.fbm(x / (W * 0.16) + 40, y / (W * 0.16), 2) - 0.5) * 2.6 + 0.5,
    frame: (x: number, y: number) => Math.max(Math.abs(x / W - 0.5), Math.abs(y / H - 0.5)) * 2,
  };
  const base = shapes[s.composition];
  const pull = s.composition === 'frame' ? 0 : 0.5;
  const at = (x: number, y: number) => {
    const d = Math.hypot(x - att.x, y - att.y) / (diag * 0.2);
    let f = base(x, y) + (noise.fbm(x / (W * 0.2), y / (W * 0.2), 4) - 0.5) * 1.1 + pull * Math.exp(-d * d);
    const out = Math.max(-x, x - W) / B; // fade beyond the panel: tiles spill, not slabs
    if (out > 0) f -= 0.12 + out * 0.9;
    return f;
  };
  const samples = [];
  for (let j = 0; j < 40; j++) for (let i = 0; i < 32; i++) samples.push(at(((i + 0.5) / 32) * W, ((j + 0.5) / 40) * H));
  samples.sort((a, b) => a - b);
  const cut = samples[Math.floor(v.space * (samples.length - 1))];
  return { at, cut, top: samples[samples.length - 1] };
}

// ---- Context -------------------------------------------------------------
/**
 * @param s resolved slide: { W, H, B, seed, composition, zoom, att, lead, pool,
 *          shape, star, stamp, tone, theme, duo, caption, index, v }
 * @param m module: { type, variant, seed }
 */
export function createContext(ctx: Ctx, s: ResolvedSlide, m: ModuleState) {
  const { W, H, B, v } = s;
  const r = rng(`${s.seed}:${m.seed}`, m.type);
  const noise = cache.noise(s.seed, () => noise2D(s.seed));
  const U = Math.min(W, H) / 1080; // size unit relative to a 1080 px panel

  const cropKey = [s.lead.id, W, H, B, s.zoom, s.seed, s.mixKey].join();
  const region = { x: -B, y: 0, w: W + 2 * B, h: H };

  const plate = () => cache.plate(`${cropKey},${s.tone},${v.film}`, () => {
    const c = makeCanvas(region.w, region.h), p = ctx2d(c);
    p.imageSmoothingQuality = 'high';
    drawPhotos(p, s, (photo, small) => (small ? photo.fragment(s.tone) : photo.full(s.tone)));
    if (v.film) {
      p.globalCompositeOperation = 'screen';
      p.globalAlpha = v.film * 0.45;
      drawPhotos(p, s, (photo) => photo.glow);
      p.globalAlpha = 1;
      p.globalCompositeOperation = 'source-over';
      grainOver(p, v.film, [[0, 0, c.width, c.height]]);
    }
    return c;
  });

  /** The plate at 1/step scale, with luminance stretched to use the full range. */
  const sample = (step: number) => cache.sample(`${cropKey},${s.tone},${step}`, () => {
    const c = makeCanvas(Math.ceil(region.w / step), Math.ceil(region.h / step)), p = ctx2d(c, true);
    p.imageSmoothingQuality = 'high';
    drawPhotos(p, s, (photo) => photo.fragment(s.tone));
    const g = grayscale(c);
    const sorted = Float32Array.from(g.gray).sort();
    const lo = sorted[Math.floor(sorted.length * 0.03)], hi = sorted[Math.floor(sorted.length * 0.97)];
    const lum = g.gray.map((q) => clamp((q - lo) / Math.max(0.08, hi - lo)));
    return { lum, data: g.data, w: g.w, h: g.h, step };
  });

  const base = sample(6);
  const index = (x: number, y: number) =>
    clamp(Math.floor(y / 6), 0, base.h - 1) * base.w + clamp(Math.floor((x + B) / 6), 0, base.w - 1);
  const lumAt = (x: number, y: number) => base.lum[index(x, y)];
  const colourAt = (x: number, y: number) => {
    const i = index(x, y) * 4;
    return `rgb(${base.data[i]},${base.data[i + 1]},${base.data[i + 2]})`;
  };
  /** Average colour and luminance spread of a rectangle. */
  const stats = (x: number, y: number, w: number, h: number) => {
    const ax = clamp(Math.floor((x + B) / 6), 0, base.w - 1), ay = clamp(Math.floor(y / 6), 0, base.h - 1);
    const bx = clamp(Math.ceil((x + w + B) / 6), ax + 1, base.w), by = clamp(Math.ceil((y + h) / 6), ay + 1, base.h);
    let R = 0, G = 0, Bl = 0, l = 0, l2 = 0, n = 0;
    const sx = Math.max(1, (bx - ax) >> 4), sy = Math.max(1, (by - ay) >> 4);
    for (let j = ay; j < by; j += sy) {
      for (let i = ax; i < bx; i += sx) {
        const k = j * base.w + i, q = base.lum[k];
        R += base.data[k * 4]; G += base.data[k * 4 + 1]; Bl += base.data[k * 4 + 2];
        l += q; l2 += q * q; n++;
      }
    }
    return {
      colour: `rgb(${Math.round(R / n)},${Math.round(G / n)},${Math.round(Bl / n)})`,
      mean: l / n,
      spread: Math.sqrt(Math.max(0, l2 / n - (l / n) ** 2)),
    };
  };

  /** Corners and strong edges (Shi-Tomasi score), strongest first. */
  const keypoints = () => cache.keys(cropKey + s.tone, () => {
    const { w, h } = base;
    const { gx, gy } = sobel(geo.blur(base.lum, w, h, 1), w, h);
    const xx = geo.blur(gx.map((q) => q * q), w, h, 2);
    const yy = geo.blur(gy.map((q) => q * q), w, h, 2);
    const xy = geo.blur(gx.map((q, i) => q * gy[i]), w, h, 2);
    const score = new Float32Array(w * h);
    for (let i = 0; i < score.length; i++) {
      const t = (xx[i] + yy[i]) / 2, d = Math.sqrt(((xx[i] - yy[i]) / 2) ** 2 + xy[i] ** 2);
      score[i] = t - d + 0.06 * (t + d); // corners first, plain edges as a fallback
    }
    const found: Spot[] = [];
    for (let y = 3; y < h - 3; y++) {
      for (let x = 3; x < w - 3; x++) {
        const i = y * w + x, q = score[i];
        if (q > 1e-5 && q >= score[i - 1] && q > score[i + 1] && q >= score[i - w] && q > score[i + w]) {
          found.push({ x: x * 6 - B, y: y * 6, q });
        }
      }
    }
    return found.sort((a, b) => b.q - a.q).slice(0, 900);
  });

  /** Brightness contours in slide pixels. */
  const isolines = (levels: number) => cache.iso(`${cropKey},${s.tone},${levels}`, () => {
    const g = sample(12);
    const soft = geo.blur(g.lum, g.w, g.h, 3);
    const out: Contour[] = [];
    for (let k = 1; k <= levels; k++) {
      for (const l of geo.isolines(soft, g.w, g.h, k / (levels + 1))) {
        if (l.pts.length >= 8) out.push({ closed: l.closed, level: k / (levels + 1), pts: l.pts.map(([x, y]): Pair => [(x + 0.5) * 12 - B, (y + 0.5) * 12]) });
      }
    }
    return out;
  });

  const dither = (kind: string, px: number, bias: number) => cache.dither(`${cropKey},${s.tone},${kind},${px},${bias.toFixed(2)}`, () => {
    const g = sample(px);
    const lum = g.lum.map((q) => clamp(q + bias));
    const bits = kind === 'atkinson' ? geo.atkinson(lum, g.w, g.h) : geo.bayer(lum, g.w, g.h, kind === 'bayer4' ? 4 : 8);
    return { bits, w: g.w, h: g.h };
  });

  const field = cache.field([cropKey, s.composition, v.space, s.att.x, s.att.y].join(), () => buildField(s, noise));
  // Loosening the border near 0 % or 100 % would shift the empty share, so the
  // looseness shrinks toward both ends.
  const loose = 4 * v.space * (1 - v.space);
  /** Should something sit here? `rough` loosens the border. */
  const keep = (x: number, y: number, rough = 0.12) => field.at(x, y) + (r() - 0.5) * rough * loose > field.cut;
  /** 0 at the border of the filled area, 1 at its heart. */
  const weight = (x: number, y: number) => clamp((field.at(x, y) - field.cut) / (field.top - field.cut + 1e-6));

  /** Scatter points inside the filled area, denser toward its heart. */
  const scatter = (count: number, gap: number, bias = 1) => {
    const pts: Spot[] = [];
    for (let t = 0; pts.length < count && t < count * 40; t++) {
      const x = r.range(-B * 0.4, W + B * 0.4), y = r.range(0, H), q = weight(x, y);
      if (q <= 0 || !r.chance(0.12 + Math.pow(q, 0.6) * bias)) continue;
      const min = gap * lerp(1.25, 0.6, q) * (1 - (t / (count * 40)) * 0.5);
      if (pts.every((p) => (p.x - x) ** 2 + (p.y - y) ** 2 > min * min)) pts.push({ x, y, q });
    }
    return pts;
  };

  // ---- Glitch: horizontal bands of the plate slip sideways ---------------
  const bands: { y1: number; dx: number }[] = [];
  {
    const b = rng(s.seed, 'slip');
    for (let y = 0; y < H;) {
      const h = Math.max(6, Math.round(b.range(0.01, 0.12) * H));
      const near = Math.exp(-(((y - s.att.y) / (H * 0.25)) ** 2)); // tears gather at the focal point
      const on = b.chance(v.glitch * (0.25 + 0.75 * near));
      bands.push({ y1: y + h, dx: on ? Math.round(b.gauss() * v.glitch * W * 0.16) : (b.gauss(), 0) });
      y += h;
    }
  }
  const slip = (y: number) => bands.find((b) => y < b.y1)?.dx || 0;

  // ---- Drawing -----------------------------------------------------------
  let fresh: Box[] = []; // photo crops waiting for grain
  const used = new Set<Photo>(); // photos the fragments came from
  /** Reveal the lead photo in register, optionally offset by dx, dy. */
  const reveal = (x: number, y: number, w: number, h: number, dx = 0, dy = 0) => {
    const p = plate();
    // Slide the source window back inside the plate instead of leaving gaps.
    const sx = clamp(x + B + dx, 0, Math.max(0, p.width - w)), sy = clamp(y + dy, 0, Math.max(0, p.height - h));
    ctx.drawImage(p, sx, sy, w, h, x, y, w, h);
  };
  /** A sharp crop from any pool photo, chosen for detail and contrast with the ground. */
  const fragment = (x: number, y: number, w: number, h: number = w) => {
    const photo = r.pick(s.pool);
    used.add(photo);
    const src = photo.fragment(s.tone), { gray, w: gw, h: gh } = photo.info;
    const k = Math.min(r.range(1.2, 3.2), src.width / w, src.height / h), sw = w * k, sh = h * k;
    let best = { sx: 0, sy: 0, score: -Infinity };
    for (let t = 0; t < 4; t++) {
      const sx = r.range(0, src.width - sw), sy = r.range(0, src.height - sh);
      let a = 0, b = 0;
      for (let j = 0; j < 9; j++) {
        const q = gray[Math.min(gh - 1, Math.floor(((sy + sh * (0.17 + 0.33 * ((j / 3) | 0))) / src.height) * gh)) * gw
          + Math.min(gw - 1, Math.floor(((sx + sw * (0.17 + 0.33 * (j % 3))) / src.width) * gw))];
        a += q; b += q * q;
      }
      a /= 9;
      const score = Math.sqrt(Math.max(0, b / 9 - a * a)) + 0.35 * (s.theme.dark ? a : 1 - a) + r() * 0.08;
      if (score > best.score) best = { sx, sy, score };
    }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(src, best.sx, best.sy, sw, sh, x, y, w, h);
    ctx.imageSmoothingEnabled = false;
    fresh.push([x, y, w, h]);
  };
  const flush = () => { grainOver(ctx, v.film, fresh); fresh = []; };

  const env: ShapeEnv = {
    star: s.star, stamp: s.stamp,
    get loops() { return isolines(7).filter((l) => l.closed && l.pts.length > 14).map((l) => l.pts); },
    contrastAt: (x: number, y: number) => (s.theme.dark ? lumAt(x, y) : 1 - lumAt(x, y)),
  };
  /** Stamp one shape. fill: 'plate', 'fragment' or a colour. */
  const stamp = (x: number, y: number, size: number, fill: string) => {
    const shape = makeShape(s.shape, r, env, x, y, size);
    // Hairline marks make poor windows; give them a solid colour instead.
    if (shape.thin && size < 150 * U) fill = fill === 'plate' || fill === 'fragment' ? s.theme.ink : fill;
    if (fill !== 'plate' && fill !== 'fragment') return fillShape(ctx, shape, x, y, size, fill);
    clipShape(ctx, shape, x, y, size, (p) => {
      const a = Math.floor(p.x - p.size / 2) - 1, b = Math.floor(p.y - p.size / 2) - 1, d = Math.ceil(p.size) + 2;
      if (fill === 'plate') reveal(a, b, d, d);
      else { fragment(a, b, d); flush(); }
    });
  };

  const accent = () => r.pick(s.theme.accents);
  const M = {
    ctx, s, m, r, v, W, H, B, U, used, g: v.grid, noise, region, theme: s.theme, att: s.att,
    snap: (q: number, step: number = v.grid) => Math.round(q / step) * step,
    plate, sample, lumAt, colourAt, stats, keypoints, isolines, dither,
    keep, weight, scatter, slip, reveal, fragment, flush, stamp, accent,
    duo: s.duo || { ink: r.chance(0.4) ? accent() : s.theme.ink, paper: null },
  };
  return M;
}

/** The part of `src` (any size of this photo) that fills a slide and its bleed. */
export const cropOf = (src: Picture, photo: Photo, W: number, H: number, B: number, zoom: number) => cropTo(src, photo, W + 2 * B, H, zoom);
function cropTo(src: Picture, photo: Photo, w: number, h: number, zoom: number) {
  const f = photo.info.focus, c = cover(src, { x: 0, y: 0, w, h }, f);
  const sw = c.sw / zoom, sh = c.sh / zoom;
  return {
    sx: clamp(f.x * src.width - sw / 2, 0, src.width - sw),
    sy: clamp(f.y * src.height - sh / 2, 0, src.height - sh), sw, sh,
  };
};

/**
 * Divide the slide and its bleed into one rectangle per photo. Each further
 * photo takes half of the largest rectangle, so raising the number keeps the
 * rest in place. The first photo always keeps the focal point.
 */
export function patchesOf(photos: Photo[], W: number, H: number, B: number, att: Point, seed: number): Patch[] {
  const r = rng(seed, 'patches'), list: Patch[] = [{ photo: photos[0], x: 0, y: 0, w: W + 2 * B, h: H }];
  const ax = att.x + B, ay = att.y;
  for (const photo of photos.slice(1)) {
    const p = list.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
    const t = r.range(0.36, 0.64), wide = p.w > p.h * r.range(0.75, 1.3), first = r.chance(0.5);
    const a = { ...p }, b = { ...p };
    if (wide) { a.w = Math.round(p.w * t); b.x += a.w; b.w -= a.w; }
    else { a.h = Math.round(p.h * t); b.y += a.h; b.h -= a.h; }
    const inA = ax < a.x + a.w && ay < a.y + a.h;
    (p.photo === photos[0] ? !inA : first) ? a.photo = photo : b.photo = photo;
    list.splice(list.indexOf(p), 1, a, b);
  }
  return list;
}

/**
 * Paint a slide's photo, or its patches, over the whole of `ctx`.
 * @param sourceOf (photo, small) => image; `small` if the 900 px copy is sharp enough
 */
export function drawPhotos(ctx: Ctx, s: ResolvedSlide, sourceOf: (photo: Photo, small: boolean) => Canvas) {
  const { width, height } = ctx.canvas;
  const kx = width / (s.W + 2 * s.B), ky = height / s.H;
  for (const { photo, x, y, w, h } of s.patches) {
    const small = s.patches.length > 1 && cropTo(photo.rawFragment, photo, w, h, s.zoom).sw >= w * kx * 0.95;
    const src = sourceOf(photo, small), c = cropTo(src, photo, w, h, s.zoom);
    const x0 = Math.round(x * kx), y0 = Math.round(y * ky); // whole pixels: no seams
    ctx.drawImage(src, c.sx, c.sy, c.sw, c.sh, x0, y0, Math.round((x + w) * kx) - x0, Math.round((y + h) * ky) - y0);
  }
}

/** Where the focal point sits until the user places one: the photo's subject. */
export function autoFocus(photo: Photo, W: number, H: number, B: number, zoom: number) {
  const src = photo.rawFragment, f = photo.info.focus;
  const { sx: x0, sy: y0, sw, sh } = cropOf(src, photo, W, H, B, zoom);
  return {
    x: clamp(((f.x * src.width - x0) / sw) * (W + 2 * B) - B, W * 0.15, W * 0.85),
    y: clamp(((f.y * src.height - y0) / sh) * H, H * 0.15, H * 0.85),
  };
}
