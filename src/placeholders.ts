/* placeholders.ts: procedural "photographs" so the first load is a full piece. */
import type { Canvas, Pair } from './types';
import { clamp, ctx2d, lerp, makeCanvas, noise2D, rng, smoothstep } from './util';
import { Photo } from './photos';

const W = 540, H = 675, OUT = 2; // computed at half size, shown at 1080 x 1350

type RGB = number[];
type Noise = ReturnType<typeof noise2D>;
/** A mountain: where its peak is, its slopes and the colours around it. */
interface Massif {
  peakX: number; top: number; steep: number; rock: number; cloud: number;
  sky: RGB[]; haze: RGB; sun: RGB; shade: RGB; stone: RGB;
}

/** Fill a canvas per pixel; shade(x, y, out) writes r, g, b in 0..255. */
function paint(shade: (x: number, y: number, out: RGB) => void, w = W, h = H) {
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c, true);
  const img = ctx.createImageData(w, h);
  const out = [0, 0, 0];
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      shade(x, y, out);
      img.data[i] = out[0];
      img.data[i + 1] = out[1];
      img.data[i + 2] = out[2];
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const big = makeCanvas(w * OUT, h * OUT);
  const bctx = ctx2d(big);
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(c, 0, 0, big.width, big.height);
  return big;
}

const mix = (out: RGB, a: RGB, b: RGB, t: number) => {
  for (let i = 0; i < 3; i++) out[i] = lerp(a[i], b[i], t);
};

/** Snowy massif with side light, rock bands and hazy ranges behind it. */
function mountain(seed: number, o: Massif) {
  const n = noise2D(seed);
  const peak = Float32Array.from({ length: W }, (_, x) => {
    const u = x / W;
    const cone = Math.abs(u - o.peakX) * o.steep;
    return H * (o.top + cone * (0.75 + 0.5 * n.fbm(u * 3, 5, 3)))
      + (n.fbm(u * 9, 1, 5) - 0.5) * H * 0.2;
  });
  const far = [0, 1].map((k) => Float32Array.from({ length: W }, (_, x) =>
    H * (o.top + 0.17 + k * 0.1) + (n.fbm((x / W) * (4 + k * 2) + 40 * k, 30 + k, 5) - 0.5) * H * 0.3));
  const light = (x: number, y: number) => n.fbm(x * 0.016 + y * 0.011, y * 0.009 - x * 0.004, 5);

  return paint((x, y, out) => {
    if (y < peak[x]) {
      mix(out, o.sky[0], o.sky[1], smoothstep(0, H * (o.top + 0.5), y));
      const cloud = smoothstep(0.52, 0.8, n.fbm(x * 0.006 + 9, y * 0.018, 4)) * o.cloud;
      mix(out, out, [236, 236, 238], cloud);
      far.forEach((ridge, k) => {
        if (y > ridge[x]) mix(out, o.haze, o.sky[1], 0.45 - k * 0.3 + (y - ridge[x]) / H);
      });
      return;
    }
    const d = (y - peak[x]) / H;
    const slope = (light(x + 3, y) - light(x - 3, y)) * 9; // pseudo surface normal
    const lit = clamp(0.5 + slope * 1.5);
    const rock = smoothstep(0.5, 0.6, n.fbm(x * 0.022 - y * 0.012, y * 0.034, 5) + o.rock - d * 0.12 + Math.abs(slope) * 0.12);
    const grit = (n.noise(x * 0.7, y * 0.7) - 0.5) * 24;
    const snow = [0, 1, 2].map((i) => lerp(o.shade[i], o.sun[i], lit));
    const stone = [0, 1, 2].map((i) => lerp(o.stone[i] * 0.45, o.stone[i] * 1.25, lit) + grit);
    mix(out, snow, stone, rock);
  });
}

function clouds(seed: number) {
  const n = noise2D(seed);
  return paint((x, y, out) => {
    mix(out, [84, 122, 168], [206, 213, 220], smoothstep(0, H, y));
    const warp = n.fbm(x * 0.006, y * 0.01, 3) * 2.4;
    const puff = smoothstep(0.46, 0.78, n.fbm(x * 0.007 + warp, y * 0.013 + warp, 5));
    mix(out, out, [242, 238, 233], puff);
    const under = smoothstep(0.5, 0.8, n.fbm(x * 0.007 + warp, y * 0.013 + warp - 0.22, 4));
    mix(out, out, [128, 143, 166], under * puff * 0.55);
  });
}

function snowField(seed: number) {
  const n = noise2D(seed);
  const dune = (x: number, y: number) => n.fbm(x * 0.006 + y * 0.004, y * 0.02, 5);
  return paint((x, y, out) => {
    const lit = clamp(0.55 + (dune(x + 2, y + 2) - dune(x - 2, y - 2)) * 11);
    mix(out, [118, 143, 181], [240, 238, 236], lit);
    const sparkle = n.noise(x * 0.9, y * 0.9) > 0.94 ? 22 : 0;
    for (let i = 0; i < 3; i++) out[i] += sparkle;
  });
}

/** Concrete housing block: repeated balconies, lit windows, weathering. */
function tower(seed: number, warm: boolean) {
  const n = noise2D(seed);
  const r = rng(seed, 'tower');
  const c = paint((x, y, out) => {
    mix(out, warm ? [224, 178, 146] : [132, 158, 190], [216, 219, 222], y / H);
  });
  const g = ctx2d(c);
  const w = c.width, h = c.height;
  const left = w * 0.16, top = h * 0.13, cols = 7, rows = 13;
  const cw = (w - left) / cols, rh = (h - top) / rows;
  g.fillStyle = warm ? '#a88f7c' : '#8d8f92';
  g.fillRect(left, top, w, h);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const X = left + x * cw, Y = top + y * rh;
      g.fillStyle = `hsl(${warm ? 24 : 212},${r.range(4, 14)}%,${r.range(44, 62)}%)`;
      g.fillRect(X + 4, Y + 4, cw - 8, rh - 8);
      g.fillStyle = r.chance(0.14) ? '#f0c27a' : `hsl(215,24%,${r.range(13, 30)}%)`;
      g.fillRect(X + 18, Y + 14, cw * 0.5, rh * 0.56);
      g.fillStyle = '#d9d8d4';
      g.fillRect(X + 18 + cw * 0.24, Y + 14, 4, rh * 0.56);
      g.fillStyle = 'rgba(20,24,34,.45)';
      g.fillRect(X + 4, Y + rh * 0.74, cw - 8, 10);
    }
  }
  weather(c, n);
  return c;
}

/** Two concrete volumes cutting hard diagonals against the sky. */
function concrete(seed: number) {
  const n = noise2D(seed);
  const c = paint((x, y, out) => mix(out, [70, 108, 158], [196, 208, 219], y / H));
  const g = ctx2d(c);
  const w = c.width, h = c.height;
  const poly = (fill: string, pts: Pair[]) => {
    g.fillStyle = fill;
    g.beginPath();
    pts.forEach(([x, y]) => g.lineTo(x * w, y * h));
    g.fill();
  };
  poly('#c4b7a6', [[0, 0.3], [0.56, 0.1], [0.56, 1], [0, 1]]);
  poly('#4f4a4b', [[0.56, 0.1], [0.82, 0.25], [0.82, 1], [0.56, 1]]);
  poly('#8f8a86', [[0.82, 0.52], [1, 0.46], [1, 1], [0.82, 1]]);
  for (let i = 0; i < 9; i++) {
    const y = 0.36 + i * 0.075;
    poly('#2b2e38', [[0.07, y], [0.49, y - 0.05 + i * 0.004], [0.49, y - 0.02 + i * 0.004], [0.07, y + 0.03]]);
  }
  weather(c, n);
  return c;
}

/** Multiply stains and grit over a drawn scene so it reads as a photo. */
function weather(canvas: Canvas, n: Noise) {
  const dirt = paint((x, y, out) => {
    const v = 178 + 60 * n.fbm(x * 0.02, y * 0.005, 5) + (n.noise(x * 0.8, y * 0.8) - 0.5) * 34;
    out[0] = out[1] = out[2] = v;
  });
  const g = ctx2d(canvas);
  g.save();
  g.globalCompositeOperation = 'multiply';
  g.drawImage(dirt, 0, 0, canvas.width, canvas.height);
  g.restore();
}

/** Lone figure crossing a snow slope. */
function figure(seed: number) {
  const c = snowField(seed);
  const g = ctx2d(c);
  const w = c.width, h = c.height;
  const sky = g.createLinearGradient(0, 0, 0, h * 0.42);
  sky.addColorStop(0, '#6f8db4');
  sky.addColorStop(1, '#dcd9d6');
  g.fillStyle = sky;
  g.beginPath();
  g.moveTo(0, 0); g.lineTo(w, 0); g.lineTo(w, h * 0.3);
  g.quadraticCurveTo(w * 0.5, h * 0.36, 0, h * 0.47);
  g.fill();
  const x = w * 0.52, y = h * 0.3, s = h * 0.36;
  g.fillStyle = 'rgba(58,78,118,.4)'; // cast shadow
  g.beginPath();
  g.moveTo(x - s * 0.1, y + s); g.lineTo(x + s * 0.12, y + s);
  g.lineTo(x + s * 0.95, y + s * 1.32); g.lineTo(x + s * 0.78, y + s * 1.36);
  g.fill();
  g.strokeStyle = g.fillStyle = '#1b2130';
  g.lineCap = 'round';
  g.lineWidth = s * 0.095;
  g.beginPath();
  g.moveTo(x - s * 0.02, y + s * 0.56); g.lineTo(x - s * 0.1, y + s);
  g.moveTo(x + s * 0.04, y + s * 0.56); g.lineTo(x + s * 0.12, y + s);
  g.stroke();
  g.fillStyle = '#a3372f'; // red shell jacket
  g.beginPath();
  g.moveTo(x - s * 0.13, y + s * 0.22); g.lineTo(x + s * 0.13, y + s * 0.22);
  g.lineTo(x + s * 0.15, y + s * 0.62); g.lineTo(x - s * 0.12, y + s * 0.62);
  g.fill();
  g.fillStyle = '#1b2130';
  g.beginPath();
  g.arc(x, y + s * 0.1, s * 0.085, 0, 7);
  g.fill();
  return c;
}

/** Bare tree against a pale sky. */
function tree(seed: number) {
  const n = noise2D(seed);
  const r = rng(seed, 'tree');
  const c = paint((x, y, out) => {
    mix(out, [156, 178, 204], [232, 222, 212], y / H);
    const v = (n.fbm(x * 0.006, y * 0.012, 4) - 0.5) * 46;
    for (let i = 0; i < 3; i++) out[i] += v;
  });
  const g = ctx2d(c);
  g.strokeStyle = '#1d222d';
  g.lineCap = 'round';
  const grow = (x: number, y: number, a: number, len: number, wide: number) => {
    if (len < 12) return;
    const X = x + Math.cos(a) * len, Y = y + Math.sin(a) * len;
    g.lineWidth = wide;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(X, Y);
    g.stroke();
    const kids = r.chance(0.35) ? 3 : 2;
    for (let i = 0; i < kids; i++) {
      grow(X, Y, a + r.range(-0.62, 0.62), len * r.range(0.68, 0.86), wide * 0.66);
    }
  };
  grow(c.width * 0.48, c.height * 1.02, -Math.PI / 2, c.height * 0.2, 38);
  return c;
}

export function makePlaceholders() {
  const blue = {
    peakX: 0.44, top: 0.2, steep: 0.62, rock: 0.03, cloud: 0.35,
    sky: [[38, 82, 142], [178, 203, 226]], haze: [112, 142, 178],
    sun: [248, 244, 238], shade: [98, 128, 176], stone: [92, 84, 82],
  };
  const dawn = {
    peakX: 0.62, top: 0.28, steep: 0.5, rock: 0.07, cloud: 0.5,
    sky: [[92, 104, 148], [242, 190, 160]], haze: [152, 130, 150],
    sun: [252, 214, 186], shade: [98, 106, 152], stone: [106, 78, 72],
  };
  const storm = {
    peakX: 0.3, top: 0.34, steep: 0.42, rock: 0.11, cloud: 0.8,
    sky: [[108, 120, 138], [214, 217, 220]], haze: [142, 152, 166],
    sun: [232, 234, 236], shade: [108, 124, 148], stone: [58, 60, 68],
  };
  const scenes: [string, Canvas][] = [
    ['Синяя гора', mountain(11, blue)],
    ['Облака', clouds(5)],
    ['Бетон', concrete(8)],
    ['Прохожий', figure(21)],
    ['Рассвет', mountain(27, dawn)],
    ['Дом', tower(3, false)],
    ['Снег', snowField(14)],
    ['Дерево', tree(6)],
    ['Гроза', mountain(52, storm)],
    ['Вечерний дом', tower(19, true)],
  ];
  return scenes.map(([name, canvas]) => new Photo(canvas, name, `sample:${name}`));
}
