/* Runs in the page, served by Vite: compares what the studio draws with itself. */
import { mutate, newDoc, resizeDoc, resolveSlides, resolveTheme } from '../../src/architecture';
import { renderPreview } from '../../src/engine';
import { createMotion } from '../../src/motion';
import { makePlaceholders } from '../../src/placeholders';
import type { Canvas } from '../../src/types';
import { ctx2d, makeCanvas, rng } from '../../src/util';

const photos = makePlaceholders();
function scene(mode: string, seed: string) {
  const r = rng(seed), doc = newDoc();
  doc.mode = mode;
  resizeDoc(doc, photos, {}, r);
  mutate(doc, photos, {}, r);
  Object.assign(doc.values, { film: 0, dust: 0 }); // grain is meant to flicker
  const theme = resolveTheme(doc, photos);
  return { theme, slides: resolveSlides(doc, photos, {}, theme) };
}
const pixels = (c: Canvas) => ctx2d(c).getImageData(0, 0, c.width, c.height).data;
function difference(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length; // of 255
}

/** How much the last frame differs from the first, next to an ordinary step between frames. */
export function seam(mode: string, seed: string) {
  const { theme, slides } = scene(mode, seed);
  const motion = createMotion([{ ...slides[1], index: 0, fade: [] }], { theme, res: 3, seconds: 5, force: 0.5, slide: 0, live: false });
  const frame = (i: number) => { motion.draw(i / 150); return pixels(motion.canvas); };
  let last = frame(140), step = 0;
  for (let i = 141; i < 150; i++) { const next = frame(i); step = Math.max(step, difference(last, next)); last = next; }
  return { step, seam: difference(last, frame(0)) };
}

/** How much the first frame of a still film differs from the picture. */
export async function firstFrame(mode: string, seed: string) {
  const { theme, slides } = scene(mode, seed), { W, H } = slides[0];
  const still = (await renderPreview(slides, theme, W * slides.length, () => true))!;
  const cut = makeCanvas(W, H);
  ctx2d(cut).drawImage(still, -W, 0);
  const motion = createMotion(slides, { theme, res: 1, seconds: 5, force: 0, slide: 1, live: false });
  motion.draw(0);
  return difference(pixels(cut), pixels(motion.canvas));
}

/** The same document must give the same picture every time. */
export async function repeats(mode: string, seed: string) {
  const draw = async () => { const { theme, slides } = scene(mode, seed); return pixels((await renderPreview(slides, theme, 1200, () => true))!); };
  return difference(await draw(), await draw());
}
