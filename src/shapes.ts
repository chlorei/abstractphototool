/* shapes.ts: procedural shapes used as stamps, clipping masks and node marks.
   A shape is { path: Path2D in a unit box centred on 0,0 } and, for pixel art,
   also { bits, n } so it can be drawn at whole-pixel scale. */
import type { Colour, Ctx, Labels, Pair, Rng, Shape, ShapeEnv } from './types';
import { ctx2d, lru, makeCanvas } from './util';

const TAU = Math.PI * 2;

export const SHAPES: Labels = {
  shard: 'Осколки',
  contour: 'Кольца рельефа',
  marker: 'Метки',
  rune: 'Пиксельные руны',
  stamp: 'Мой штамп',
  capsule: 'Капсулы',
  matrix: 'Точки',
  star: 'Звёзды',
  hybrid: 'Всё сразу',
};
const SINGLE = Object.keys(SHAPES).filter((k) => k !== 'hybrid');

const polygon = (pts: Pair[]) => {
  const p = new Path2D();
  pts.forEach(([x, y]) => p.lineTo(x, y));
  p.closePath();
  return p;
};

// ---- Pixel art -----------------------------------------------------------
const fromBits = (bits: ArrayLike<number>, n: number): Shape => {
  const path = new Path2D();
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let run = 0; // merge horizontal runs to keep the path small
      while (x + run < n && bits[y * n + x + run]) run++;
      if (run) path.rect(x / n - 0.5, y / n - 0.5, run / n, 1 / n);
      x += run;
    }
  }
  return { path, bits, n };
};

/** Mirror-symmetric sigil: cellular automaton, chevron or flora. */
export function makeRune(r: Rng): Shape {
  const n = r.chance(0.5) ? 12 : 16, half = n / 2;
  let g = new Uint8Array(n * n);
  const set = (x: number, y: number) => {
    if (x < 0 || x >= half || y < 0 || y >= n) return;
    g[y * n + x] = g[y * n + n - 1 - x] = 1;
  };
  const kind = r();
  if (kind < 0.55) {
    for (let y = 1; y < n - 1; y++) for (let x = 1; x < half; x++) if (r.chance(0.36 + (x / half) * 0.22)) set(x, y);
    for (let step = 0; step < 2; step++) {
      const next = new Uint8Array(n * n);
      for (let y = 1; y < n - 1; y++) {
        for (let x = 1; x < n - 1; x++) {
          let c = 0;
          for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (i || j) c += g[(y + j) * n + x + i];
          next[y * n + x] = g[y * n + x] ? +(c >= 2 && c <= 5) : +(c === 3 || c === 6);
        }
      }
      g = next;
    }
    if (r.chance(0.4)) for (let y = 0; y < half; y++) for (let x = 0; x < n; x++) g[(n - 1 - y) * n + x] = g[y * n + x];
  } else if (kind < 0.78) {
    const period = r.int(3, 5), thick = r.int(1, 2), dir = r.chance(0.5) ? 1 : -1;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < half; x++) {
        const v = (((y + dir * (half - x)) % period) + period) % period;
        if (v < thick && x + Math.abs(y - half) * 0.5 > 1.5) set(x, y);
      }
    }
  } else {
    for (let y = 1; y < n; y++) set(half - 1, y); // stem
    for (let y = 2; y < n - 2; y += r.int(2, 3)) {
      const len = r.int(2, half - 2);
      for (let k = 1; k <= len; k++) { set(half - 1 - k, y - Math.round(k * 0.6) + 1); if (k > 1 && k < len) set(half - 1 - k, y - Math.round(k * 0.6)); }
    }
  }
  if (g.reduce((a, b) => a + b, 0) < n) return makeRune(r); // died out, try again
  return fromBits(g, n);
}

// ---- Vector shapes -------------------------------------------------------
const makers: Record<string, (r: Rng, env: ShapeEnv, x: number, y: number, size: number) => Shape> = {
  shard(r: Rng) {
    const n = r.int(3, 6), squash = r.range(0.45, 1), turn = r.range(0, TAU);
    const c = Math.cos(turn), s = Math.sin(turn);
    const start = r.range(0, TAU);
    return { path: polygon(Array.from({ length: n }, (_, i): Pair => {
      const a = start + ((i + r.range(-0.3, 0.3)) / n) * TAU, q = r.range(0.34, 0.5);
      const x = Math.cos(a) * q, y = Math.sin(a) * q * squash;
      return [x * c - y * s, x * s + y * c];
    })) };
  },

  /** Nested rings taken from the lead photo's own brightness contours. */
  contour(r: Rng, env: ShapeEnv) {
    const loops = env.loops;
    let pts: number[][];
    if (loops.length) {
      const loop = r.pick(loops);
      const xs = loop.map((p) => p[0]), ys = loop.map((p) => p[1]);
      const x0 = Math.min(...xs), y0 = Math.min(...ys);
      const w = Math.max(...xs) - x0, h = Math.max(...ys) - y0, k = 1 / Math.max(w, h);
      pts = loop.map(([x, y]) => [(x - x0 - w / 2) * k, (y - y0 - h / 2) * k]);
    } else {
      const p1 = r.range(0, TAU), p2 = r.range(0, TAU);
      pts = Array.from({ length: 40 }, (_, i) => {
        const a = (i / 40) * TAU, q = 0.38 + 0.07 * Math.sin(a * 2 + p1) + 0.05 * Math.sin(a * 3 + p2);
        return [Math.cos(a) * q, Math.sin(a) * q];
      });
    }
    const path = new Path2D();
    const rings = r.int(2, 4);
    for (let k = 0; k < rings * 2; k++) { // even-odd fill turns these into bands
      const s = 1 - k / (rings * 2 + 0.6);
      pts.forEach(([x, y], i) => (i ? path.lineTo(x * s, y * s) : path.moveTo(x * s, y * s)));
      path.closePath();
    }
    return { path, rule: 'evenodd' };
  },

  marker(r: Rng) {
    const t = r.range(0.045, 0.085), path = new Path2D();
    const bar = (x: number, y: number, w: number, h: number) => path.rect(x, y, w, h);
    const ring = (q: number) => { path.moveTo(q, 0); path.arc(0, 0, q, 0, TAU); path.moveTo(q - t, 0); path.arc(0, 0, q - t, 0, TAU, true); };
    switch (r.int(0, 4)) {
      case 0: // plus
        bar(-0.5, -t / 2, 1, t); bar(-t / 2, -0.5, t, 0.5 - t / 2); bar(-t / 2, t / 2, t, 0.5 - t / 2); break;
      case 1: { // x
        const q = 0.42, k = t * 0.5;
        const arm = (s: number) => { path.moveTo(-q - k, (-q + k) * s); path.lineTo(-q + k, (-q - k) * s); path.lineTo(q + k, (q - k) * s); path.lineTo(q - k, (q + k) * s); path.closePath(); };
        arm(1); arm(-1); break;
      }
      case 2: // reticle
        ring(0.34); bar(-0.5, -t / 2, 0.26, t); bar(0.24, -t / 2, 0.26, t); bar(-t / 2, -0.5, t, 0.26); bar(-t / 2, 0.24, t, 0.26); break;
      case 3: // brackets
        for (const s of [-1, 1]) {
          const x = s * 0.45;
          bar(x - t / 2, -0.5, t, 1);
          for (const y of [-0.5, 0.5 - t]) bar(s < 0 ? x + t / 2 : x - t / 2 - 0.18, y, 0.18, t);
        }
        break;
      default: // registration mark
        ring(0.3); ring(0.14); bar(-0.5, -t / 2, 0.2, t); bar(0.3, -t / 2, 0.2, t); bar(-t / 2, -0.5, t, 0.2); bar(-t / 2, 0.3, t, 0.2);
    }
    return { path, thin: true };
  },

  rune: (r: Rng) => makeRune(r),
  stamp: (r: Rng, env: ShapeEnv) => (env.stamp.some(Boolean) ? fromBits(env.stamp, 12) : makeRune(r)),

  capsule(r: Rng) {
    const q = r.range(0.11, 0.24), path = new Path2D();
    if (r.chance(0.5)) {
      path.arc(-0.5 + q, 0, q, Math.PI / 2, -Math.PI / 2); path.arc(0.5 - q, 0, q, -Math.PI / 2, Math.PI / 2);
    } else {
      path.arc(0, -0.5 + q, q, Math.PI, 0); path.arc(0, 0.5 - q, q, 0, Math.PI);
    }
    path.closePath();
    return { path };
  },

  /** Small halftone screen whose dot sizes follow the photo at that spot. */
  matrix(r: Rng, env: ShapeEnv, x: number, y: number, size: number) {
    const n = r.int(5, 8), round = r.chance(0.6), path = new Path2D(), c = 1 / n;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const u = (i + 0.5) * c - 0.5, v = (j + 0.5) * c - 0.5;
        const k = Math.max(0.16, env.contrastAt(x + u * size, y + v * size)) * (1 - Math.hypot(u, v) * 0.9) * c * 1.05;
        if (k < 0.012) continue;
        if (round) { path.moveTo(u + k / 2, v); path.arc(u, v, k / 2, 0, TAU); }
        else path.rect(u - k / 2, v - k / 2, k, k);
      }
    }
    return { path };
  },

  star(r: Rng, env: ShapeEnv) {
    const { points, inner } = env.star;
    const turn = -Math.PI / 2 + r.range(-0.3, 0.3);
    if (r.chance(0.25)) { // asterisk: thin arms, same point count
      const path = new Path2D(), t = 0.06;
      for (let i = 0; i < points; i++) {
        const a = turn + (i / points) * TAU, c = Math.cos(a), s = Math.sin(a);
        path.moveTo(-s * t, c * t);
        for (const [u, v] of [[0.5, t], [0.5, -t], [0, -t]]) path.lineTo(c * u - s * v, s * u + c * v);
        path.closePath();
      }
      return { path };
    }
    return { path: polygon(Array.from({ length: points * 2 }, (_, i): Pair => {
      const a = turn + (i * Math.PI) / points, q = i % 2 ? 0.5 * inner : 0.5;
      return [Math.cos(a) * q, Math.sin(a) * q];
    })) };
  },
};

/** Make one shape of the slide's mode. env: {loops, stamp, star, contrastAt}. */
export function makeShape(mode: string, r: Rng, env: ShapeEnv, x = 0, y = 0, size = 100) {
  return makers[mode === 'hybrid' ? r.pick(SINGLE) : mode](r, env, x, y, size);
}

// ---- Drawing -------------------------------------------------------------
const tiny = lru<HTMLCanvasElement>(400);
function bitmap(shape: Shape, colour: Colour) {
  if (!shape.key) shape.key = Array.from(shape.bits!).join('');
  return tiny(shape.key + colour, () => {
    const n = shape.n!, c = makeCanvas(n, n), ctx = ctx2d(c);
    ctx.fillStyle = colour;
    Array.from(shape.bits!).forEach((b, i) => { if (b) ctx.fillRect(i % n, (i / n) | 0, 1, 1); });
    return c;
  });
}

/** Pixel art snaps to whole output pixels per cell so its stairs stay hard. */
export function placeShape(shape: Shape, x: number, y: number, size: number) {
  if (!shape.n) return { x, y, size };
  const s = Math.max(1, Math.round(size / shape.n)) * shape.n;
  return { x: Math.round(x - s / 2) + s / 2, y: Math.round(y - s / 2) + s / 2, size: s };
}

export function fillShape(ctx: Ctx, shape: Shape, x: number, y: number, size: number, colour: Colour) {
  const p = placeShape(shape, x, y, size);
  if (shape.bits) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bitmap(shape, colour), p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    return;
  }
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.scale(p.size, p.size);
  ctx.fillStyle = colour;
  ctx.fill(shape.path, shape.rule || 'nonzero');
  ctx.restore();
}

/** Run `paint` with the shape as the clip. */
export function clipShape(ctx: Ctx, shape: Shape, x: number, y: number, size: number, paint: (at: { x: number; y: number; size: number }) => void) {
  const p = placeShape(shape, x, y, size);
  const world = ctx.getTransform();
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.scale(p.size, p.size);
  ctx.clip(shape.path, shape.rule || 'nonzero');
  ctx.setTransform(world);
  paint(p);
  ctx.restore();
}
