/* photos.ts: decoding (incl. HEIC), analysis, film tone, and role assignment. */
import type { Canvas, Pair, Palette, PhotoSource } from './types';
import { clamp, ctx2d, luma, makeCanvas, newId, resized } from './util';

// A 4:3 landscape photo at 1800 px is exactly 1350 px tall, i.e. it can fill
// the full carousel height without being enlarged.
const FULL_SIDE = 1800;
const FRAGMENT_SIDE = 900; // pool used for small tiles and stars
const ANALYSIS_SIDE = 96;

export const MAX_PHOTOS = 60; // keeps memory reasonable when a whole camera roll is dropped

// ---- Film tone -----------------------------------------------------------
/**
 * Bakes a gentle S-curve, lifted blacks and warm highlight roll-off. Highlights deliberately stop short of #FFFFFF so
 * snow still separates from the white page.
 */
function filmTone(src: Canvas) {
  const { width: w, height: h } = src;
  const out = makeCanvas(w, h);
  const ctx = ctx2d(out, true);
  ctx.drawImage(src, 0, 0);

  const curve = (gain: number, lift: number) => {
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      const v = i / 255;
      const s = v + (v * v * (3 - 2 * v) - v) * 0.5;
      lut[i] = (lift + s * gain) * 255;
    }
    return lut;
  };
  const R = curve(0.935, 0.03), G = curve(0.92, 0.026), B = curve(0.885, 0.034);

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = R[d[i]];
    d[i + 1] = G[d[i + 1]];
    d[i + 2] = B[d[i + 2]];
  }
  ctx.putImageData(img, 0, 0);

  return out;
}

/**
 * Tiny red-orange highlight map. Stretched over a photo with smoothing on and
 * screened, it becomes halation; the upscale itself is the blur.
 */
function halationMap(src: Canvas) {
  const glow = resized(src, 48, true);
  const ctx = ctx2d(glow, true);
  const img = ctx.getImageData(0, 0, glow.width, glow.height);
  const g = img.data;
  for (let i = 0; i < g.length; i += 4) {
    const hot = clamp((luma(g[i], g[i + 1], g[i + 2]) / 255 - 0.68) / 0.25);
    g[i] = 255 * hot;
    g[i + 1] = 96 * hot;
    g[i + 2] = 44 * hot;
  }
  ctx.putImageData(img, 0, 0);
  return glow;
}

// ---- Edge detection ------------------------------------------------------
/** Sobel gradient of a grayscale Float32Array. */
export function sobel(gray: Float32Array, w: number, h: number) {
  const mag = new Float32Array(w * h);
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = gray[i - w - 1], b = gray[i - w], c = gray[i - w + 1];
      const d = gray[i - 1], f = gray[i + 1];
      const p = gray[i + w - 1], q = gray[i + w], r = gray[i + w + 1];
      gx[i] = c + 2 * f + r - a - 2 * d - p;
      gy[i] = p + 2 * q + r - a - 2 * b - c;
      mag[i] = Math.hypot(gx[i], gy[i]);
    }
  }
  return { mag, gx, gy };
}

export function grayscale(canvas: Canvas) {
  const { width: w, height: h } = canvas;
  const d = ctx2d(canvas, true).getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = luma(d[j], d[j + 1], d[j + 2]) / 255;
  }
  return { gray, data: d, w, h };
}

// ---- Analysis ------------------------------------------------------------
function analyse(canvas: Canvas) {
  const { gray, data, w, h } = grayscale(resized(canvas, ANALYSIS_SIDE, true));
  const { mag } = sobel(gray, w, h);
  const n = gray.length;

  let mean = 0, sq = 0, cool = 0, energy = 0, centre = 0, fx = 0, fy = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      mean += gray[i];
      sq += gray[i] * gray[i];
      cool += (data[i * 4 + 2] - data[i * 4]) / 255;
      const u = x / w - 0.5, v = y / h - 0.5;
      // Weight edges toward the middle so the focus is a subject, not a border.
      const prior = Math.exp(-(u * u + v * v) * 5);
      const e = mag[i] * mag[i];
      energy += e;
      centre += e * prior;
      fx += (x / w) * e * prior;
      fy += (y / h) * e * prior;
    }
  }
  mean /= n;
  const contrast = Math.sqrt(Math.max(0, sq / n - mean * mean));

  // Ridge score: how much of the total edge energy sits in the top 4 %.
  const sorted = Float32Array.from(mag).sort();
  let strong = 0, all = 1e-6;
  for (let i = 0; i < n; i++) {
    all += sorted[i];
    if (i > n * 0.96) strong += sorted[i];
  }

  return {
    gray, data, w, h, mean, contrast,
    cool: cool / n,
    busy: all / n,
    ridge: (strong / all) * (0.3 + contrast),
    central: centre / (energy + 1e-6),
    focus: centre > 1e-6
      ? { x: clamp(fx / centre, 0.25, 0.75), y: clamp(fy / centre, 0.25, 0.75) }
      : { x: 0.5, y: 0.5 },
    // Very tall images are usually phone screenshots; keep them out of anchors.
    screenshot: h / w > 1.9,
  };
}

type Analysis = ReturnType<typeof analyse>;

// ---- Photo record --------------------------------------------------------
export class Photo {
  id: string;
  name: string;
  isPlaceholder: boolean;
  raw: Canvas;
  rawFragment: Canvas;
  info: Analysis;
  glow: Canvas;
  range?: Pair; // dark and light end, worked out when the abstract picture needs it
  bytes?: Blob; // what a project keeps of it
  small?: Canvas; // pictures for the panel, made when first shown
  thumb?: Canvas;
  private toned: Canvas | null;
  private tonedFragment: Canvas | null;
  /** @param id stable across sessions: "folder:<name>", "file:<hash>" or "sample:<name>" */
  constructor(source: Canvas | ImageBitmap, name: string, id: string) {
    this.id = id;
    this.name = name;
    this.isPlaceholder = id.startsWith('sample:');
    this.raw = resized(source, FULL_SIDE);
    this.rawFragment = resized(this.raw, FRAGMENT_SIDE);
    this.info = analyse(this.rawFragment);
    this.glow = halationMap(this.rawFragment);
    this.toned = null;
    this.tonedFragment = null;
  }
  /** Large version, for panels. */
  full(tone: boolean) {
    if (!tone) return this.raw;
    return (this.toned = this.toned || filmTone(this.raw));
  }
  /** Small version, for tiles and stars. */
  fragment(tone: boolean) {
    if (!tone) return this.rawFragment;
    return (this.tonedFragment = this.tonedFragment || filmTone(this.rawFragment));
  }
  /** Drop the big toned copy once this photo no longer leads a slide. */
  trim() {
    this.toned = null;
  }
}

// ---- Decoding ------------------------------------------------------------
// Files are decoded in parallel lanes. The HEIC library runs one worker per
// evaluated copy of its script, so each lane loads its own copy; otherwise
// every HEIC file would queue behind the others.
const LANES = 3;
type HeicTo = (options: { blob: Blob; type: 'bitmap' }) => Promise<ImageBitmap>;
const heicDecoders: (Promise<HeicTo> | null)[] = [];

/** Load a HEIC decoder for a lane, only once a HEIC file needs it (~3 MB). */
function heicDecoder(lane: number): Promise<HeicTo> {
  if (!heicDecoders[lane]) {
    heicDecoders[lane] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'heic-to.js';
      s.onload = () => resolve((window as unknown as { HeicTo: HeicTo }).HeicTo); // the copy that just ran
      s.onerror = () => {
        heicDecoders[lane] = null;
        reject(new Error('HEIC decoder failed to load'));
      };
      document.head.appendChild(s);
    });
  }
  return heicDecoders[lane]!;
}

const isHeic = (f: File) => /hei[cf]/i.test(f.type) || /\.hei[cf]$/i.test(f.name);
export const isImageFile = (f: { name: string; type: string }) =>
  /^image\//.test(f.type) || /\.(jpe?g|png|webp|hei[cf])$/i.test(f.name);

async function decode(file: File, lane: number) {
  try {
    return await createImageBitmap(file); // applies EXIF rotation
  } catch (err) {
    if (!isHeic(file)) throw err;
    const heicTo = await heicDecoder(lane);
    return heicTo({ blob: file, type: 'bitmap' });
  }
}

/** A photo, drawn from the very bytes a project keeps, so it looks the same next time. */
async function read(source: File | PhotoSource, lane: number) {
  let bytes: Blob, id: string, bitmap: ImageBitmap;
  if ('read' in source) {
    ({ id } = source);
    bytes = await source.read();
    bitmap = await decode(new File([bytes], source.name, { type: bytes.type }), lane);
  } else {
    id = await contentId(source);
    const original = await decode(source, lane), copy = resized(original, FULL_SIDE);
    original.close();
    bytes = await new Promise<Blob>((resolve, reject) => {
      copy.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('не хватило памяти'))), 'image/jpeg', 0.93);
    });
    bitmap = await createImageBitmap(bytes);
  }
  const photo = new Photo(bitmap, source.name, id);
  photo.bytes = bytes;
  bitmap.close();
  return photo;
}

/** Content hash, so the same upload is recognised in any project. */
export async function contentId(file: Blob) {
  if (!window.crypto?.subtle) return `file:${newId()}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  return `file:${[...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Decode files with limited concurrency, preserving order.
 * @returns the photos, and the names of files that could not be read
 */
export async function loadFiles(files: (File | PhotoSource)[], onProgress: (done: number, all: number) => void) {
  const slots: (Photo | null)[] = new Array(files.length).fill(null);
  const failed: string[] = [];
  let cursor = 0, done = 0;
  const worker = async (_: unknown, lane: number) => {
    while (cursor < files.length) {
      const i = cursor++;
      try {
        slots[i] = await read(files[i], lane);
      } catch (err) {
        console.error(`Could not read ${files[i].name}`, err);
        failed.push(files[i].name);
      }
      onProgress(++done, files.length);
    }
  };
  await Promise.all(Array.from({ length: LANES }, worker));
  return { photos: slots.filter((p) => p !== null), failed };
}

// ---- Colour sampling -----------------------------------------------------
interface RGB { r: number; g: number; b: number }
function hue({ r, g, b }: RGB) {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (!d) return 215;
  const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/**
 * Palette of a photo pool.
 * swatches: the 6 most common distinct colours, as they are in the photos.
 * vivid: the most saturated hues, pushed so they work as accents.
 * pastel: a pale ground in the pool's overall hue.
 */
export function samplePalette(photos: Photo[]): Palette {
  const bins = new Map();
  const lively = [];
  for (const { info } of photos) {
    for (let i = 0; i < info.data.length; i += 4 * 11) {
      const r = info.data[i], g = info.data[i + 1], b = info.data[i + 2];
      const max = Math.max(r, g, b), sat = max ? (max - Math.min(r, g, b)) / max : 0;
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      const bin = bins.get(key) || { r: 0, g: 0, b: 0, n: 0, w: 0 };
      bin.r += r; bin.g += g; bin.b += b; bin.n++; bin.w += 0.4 + sat * 2;
      bins.set(key, bin);
      if (max > 60 && sat > 0.2) lively.push({ r, g, b, sat, h: hue({ r, g, b }) });
    }
  }
  const ranked = [...bins.values()].map((c) => ({ r: c.r / c.n, g: c.g / c.n, b: c.b / c.n, w: c.w }))
    .sort((a, b) => b.w - a.w);
  const swatches: RGB[] = [];
  for (const gap of [70, 30, 0]) { // relax until six are found
    for (const c of ranked) {
      if (swatches.length >= 6) break;
      if (swatches.every((s) => Math.hypot(s.r - c.r, s.g - c.g, s.b - c.b) > gap)) swatches.push(c);
    }
  }
  const rgb = (c: RGB) => `rgb(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)})`;

  lively.sort((a, b) => b.sat - a.sat);
  const hues: number[] = [];
  for (const c of lively) {
    if (hues.length >= 4) break;
    if (hues.every((h) => Math.abs(((h - c.h + 540) % 360) - 180) > 32)) hues.push(c.h);
  }
  if (!hues.length) hues.push(215);
  const main = ranked.length ? hue(ranked.find((c) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) > 14) || ranked[0]) : 215;
  return { swatches: swatches.map(rgb), hues, pastel: `hsl(${Math.round(main)},38%,88%)` };
}
