/* export.ts: finished images, saved to the project's folder or downloaded. */
import type { Canvas, Format, NamedBlob, Photo, SlideParts } from './types';
import JSZip from 'jszip';
import { ctx2d, makeCanvas } from './util';
import { MODULES } from './modules';
import { soloSlide } from './architecture';
import { renderSlide } from './engine';
import { drawPhotos, grainOver } from './context';
import { frameSlide } from './frame';

const TYPES: Record<string, [type: string, quality?: number]> = { png: ['image/png'], jpg: ['image/jpeg', 0.95] };

/** What to save; `what` is 'all' | 'slide' | 'pano' | 'both' or one of PARTS. */
export interface SaveOptions { what: string; type: string; slide: number; parts: SlideParts; ownFocus: boolean }
type Images = AsyncIterable<NamedBlob>;

const encode = (canvas: Canvas, type: string) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('картинка не собралась'))), ...TYPES[type]);
  });

export const slideImage = (art: Canvas, format: Format, i: number, type: string) => {
  const slice = makeCanvas(format.w, format.h);
  ctx2d(slice).drawImage(art, -i * format.w, 0);
  return encode(slice, type);
};

/** Every photo that shows up on a slide, its lead photo first. */
function photosOn({ slide, layers }: SlideParts): Photo[] {
  const found = new Set(slide.cast);
  for (const { canvas } of layers) canvas!.used?.forEach((p) => found.add(p));
  return [...found];
}

/** The parts of one slide: 'photos' without any effects, 'versions' made from each photo alone, or 'layers'. */
async function* slideParts(parts: SlideParts, number: number, { what, type, ownFocus }: Pick<SaveOptions, 'what' | 'type' | 'ownFocus'>): AsyncGenerator<NamedBlob> {
  const { slide: s, layers } = parts, { W, H, B } = s;
  const name = (kind: string, i: number, label = '') => `слайд ${number} ${kind} ${i + 1}${label && ` ${label}`}.${type}`;
  if (what === 'layers') {
    for (const [i, { canvas, module }] of layers.entries()) {
      const c = makeCanvas(W, H);
      ctx2d(c).drawImage(canvas!, -B, 0);
      yield { name: name('слой', i, module.type === 'abstract' ? 'Абстракция' : MODULES[module.type].label), blob: await encode(c, type) };
    }
    return;
  }
  for (const [i, photo] of photosOn(parts).entries()) {
    const solo = soloSlide(s, photo, ownFocus && photo === s.lead);
    let c;
    if (what === 'versions') c = renderSlide(solo);
    else {
      c = makeCanvas(W, H);
      const ctx = ctx2d(c);
      ctx.imageSmoothingQuality = 'high';
      drawPhotos(ctx, { ...solo, B: 0, patches: [{ photo, x: 0, y: 0, w: W, h: H }] }, (p) => p.full(s.tone));
      grainOver(ctx, s.v.film, [[0, 0, W, H]]);
      frameSlide(ctx, s);
    }
    yield { name: name(what === 'versions' ? 'вариант' : 'фото', i), blob: await encode(c, type) };
    if (photo !== s.lead) photo.trim(); // large copies of many photos add up
  }
}

/**
 * The images one save consists of, encoded one at a time to keep memory low.
 * @param what 'all' | 'slide' | 'pano' | 'both', or a kind of slideParts
 * @param parts the selected slide, from engine.parts
 */
export const PARTS = ['photos', 'versions', 'layers'];
export async function* exportImages(art: Canvas, format: Format, { what, type, slide, parts, ownFocus }: SaveOptions): AsyncGenerator<NamedBlob> {
  if (PARTS.includes(what)) { yield* slideParts(parts, slide + 1, { what, type, ownFocus }); return; }
  const slides = what === 'slide' ? [slide] : what === 'pano' ? [] : Array.from({ length: format.count }, (_, i) => i);
  for (const i of slides) yield { name: `слайд ${i + 1}.${type}`, blob: await slideImage(art, format, i, type) };
  if (what === 'pano' || what === 'both') yield { name: `панорама.${type}`, blob: await encode(art, type) };
}

// ---- Saving to exports/<project>/ through server.py ----
const at = (project: string, rest = '') => `api/exports${rest}?project=${encodeURIComponent(project)}`;
async function call(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return res;
}

/** Write images into the project's folder. @returns number of files written */
export async function saveImages(project: string, images: Images, progress: (done: number) => void) {
  const { version } = await (await call(at(project))).json();
  const prefix = `v${String(version).padStart(2, '0')} `;
  let n = 0;
  for await (const { name, blob } of images) {
    await call(`${at(project)}&file=${encodeURIComponent(prefix + name)}`, { method: 'PUT', body: blob });
    progress(++n);
  }
  return n;
}
export const revealImages = (project: string) => call(at(project, '/reveal'), { method: 'POST' });

/** Without the server: one image downloads as it is, several as a ZIP. */
export async function downloadImages(project: string, images: Images) {
  const files = [];
  for await (const f of images) files.push(f);
  if (files.length === 1) download(files[0].blob, `${project} ${files[0].name}`);
  else {
    const zip = new JSZip();
    files.forEach((f) => zip.file(f.name, f.blob));
    download(await zip.generateAsync({ type: 'blob', compression: 'STORE' }), `${project}.zip`);
  }
  return files.length;
}

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
