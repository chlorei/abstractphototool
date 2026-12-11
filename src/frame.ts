/* frame.ts: borders of old prints and film, around a slide or a single photo. */
import type { Colour, Ctx, Labels, ResolvedSlide, Rng } from './types';
import { ctx2d, lerp, lru, makeCanvas, noise2D, rng } from './util';

export const FRAMES: Labels = { none: 'Без рамки', print: 'Белые края', worn: 'Старый отпечаток', polaroid: 'Полароид', film: 'Плёнка' };
const WHITE = '#faf8f3', CREAM = '#f1eadb';

const box = (ctx: Ctx, x: number, y: number, w: number, h: number, r = 0) => ctx.roundRect(x, y, w, h, r);

/** Everything outside the opening, in one colour, with a thin shadow on its edge. */
function border(ctx: Ctx, w: number, h: number, colour: Colour, opening: () => void) {
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  opening();
  ctx.fillStyle = colour;
  ctx.fill('evenodd');
  ctx.save(); // paper sits on the photo: the opening darkens a little at its rim
  ctx.beginPath();
  opening();
  ctx.strokeStyle = 'rgba(30,24,16,.22)';
  ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.0018);
  ctx.stroke();
  ctx.restore();
}

/** An opening whose edge wanders and crumbles, as on prints made by hand. */
function rough(ctx: Ctx, r: Rng, x: number, y: number, w: number, h: number, size: number) {
  const { fbm } = noise2D(r.int(0, 999999)), step = Math.max(2, size * 0.04);
  const off = (t: number, side: number) => (fbm(t / (size * 1.6), side * 40, 2) - 0.5) * size * 0.42 + (fbm(t / (size * 0.12), side * 40 + 9, 2) - 0.5) * size * 0.15;
  const points = [];
  for (let t = 0; t < w; t += step) points.push([x + t, y + off(t, 1)]);
  for (let t = 0; t < h; t += step) points.push([x + w + off(t, 2), y + t]);
  for (let t = w; t > 0; t -= step) points.push([x + t, y + h + off(t, 3)]);
  for (let t = h; t > 0; t -= step) points.push([x + off(t, 4), y + t]);
  const path = new Path2D();
  points.forEach(([a, b]) => path.lineTo(a, b));
  path.closePath();
  return path;
}

const PAINT: Record<string, (ctx: Ctx, w: number, h: number, edge: number, r: Rng, number: number) => void> = {
  print(ctx, w, h, e) {
    border(ctx, w, h, WHITE, () => box(ctx, e, e, w - 2 * e, h - 2 * e, e * 0.06));
  },
  polaroid(ctx, w, h, e) {
    border(ctx, w, h, WHITE, () => box(ctx, e, e * 1.1, w - 2 * e, h - e * 4.7, e * 0.05));
  },
  worn(ctx, w, h, e, r) {
    const opening = rough(ctx, r, e, e, w - 2 * e, h - 2 * e, e);
    const paper = new Path2D();
    paper.rect(0, 0, w, h);
    paper.addPath(opening);
    ctx.fillStyle = CREAM;
    ctx.fill(paper, 'evenodd');
    ctx.strokeStyle = 'rgba(70,48,24,.4)'; // the emulsion is darker where it ends
    ctx.lineWidth = Math.max(1, e * 0.035);
    ctx.stroke(opening);
    ctx.save();
    ctx.clip(paper, 'evenodd');
    for (let i = 0; i < 7; i++) { // yellowed patches
      const x = r.range(0, w), y = r.range(0, h), size = r.range(0.2, 0.5) * Math.min(w, h);
      const g = ctx.createRadialGradient(x, y, 0, x, y, size);
      g.addColorStop(0, `rgba(176,128,62,${r.range(0.1, 0.26)})`);
      g.addColorStop(1, 'rgba(176,128,62,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - size, y - size, size * 2, size * 2);
    }
    ctx.restore();
    ctx.fillStyle = CREAM;
    for (let i = 0; i < 46; i++) { // flakes lost next to the border
      const across = r.chance(0.5), far = e * (1 + Math.abs(r.gauss()) * 0.35), size = e * 0.05 * (0.3 + r() * r() * 2.4);
      const x = across ? r.range(e, w - e) : r.chance(0.5) ? far : w - far, y = across ? (r.chance(0.5) ? far : h - far) : r.range(e, h - e);
      ctx.beginPath();
      ctx.ellipse(x, y, size, size * r.range(0.4, 1), r.range(0, 3), 0, 7);
      ctx.fill();
    }
  },
  /** 35 mm film running along the carousel, so the holes continue across slides. */
  film(ctx, w, h, e, r, number) {
    const band = e * 1.75, side = e * 0.4;
    border(ctx, w, h, '#0d0b0a', () => box(ctx, side, band, w - 2 * side, h - 2 * band, e * 0.18));
    const holes = Math.max(4, Math.round(w / (e * 1.25))), pitch = w / holes, hw = pitch * 0.5, hh = e * 0.62;
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    for (let i = 0; i < holes; i++) {
      for (const y of [e * 0.72, h - e * 0.72 - hh]) box(ctx, i * pitch + (pitch - hw) / 2, y, hw, hh, hh * 0.22);
    }
    ctx.fill();
    ctx.fillStyle = '#e9a13b'; // numbers exposed on the edge of the film
    ctx.font = `600 ${Math.round(e * 0.36)}px "Helvetica Neue", Arial, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(`${number}`, w * 0.12, e * 0.4);
    ctx.fillText(`${number}A`, w * 0.62, e * 0.4);
    ctx.fillText(`▸ ${number}`, w * 0.37, h - e * 0.36);
  },
};

/** Paint a frame over the rectangle 0, 0, w, h. @param edge its thickness */
export const paintFrame = (ctx: Ctx, kind: string, w: number, h: number, edge: number, r: Rng, number = 1) => PAINT[kind](ctx, w, h, edge, r, number);

const kept = lru<HTMLCanvasElement>(10);
/**
 * Put the slide's frame over a finished slide whose left edge is at `x`.
 * @param res slide pixels per drawn pixel
 */
export function frameSlide(ctx: Ctx, s: ResolvedSlide, x = 0, res = 1) {
  if (!s.frame) return;
  const { W, H } = s, { kind, size } = s.frame, w = Math.round(W / res), h = Math.round(H / res);
  const canvas = kept([kind, size, W, H, w, s.index, s.seed].join(), () => {
    const c = makeCanvas(w, h), p = ctx2d(c);
    p.scale(w / W, h / H);
    paintFrame(p, kind, W, H, Math.min(W, H) * lerp(0.02, 0.15, size), rng(s.seed, 'frame'), s.index + 1);
    return c;
  });
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const from = Math.round(x / res); // whole pixels, or a gap shows between two frames
  ctx.drawImage(canvas, from, 0, Math.round((x + W) / res) - from, h);
  ctx.restore();
}
