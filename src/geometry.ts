/* geometry.ts: pure functions. Voronoi, Delaunay, MST, isolines, dithering. */
import type { Pair, Point, Rect } from './types';

const dist2 = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

/** Voronoi cells, found by clipping the bounds with each pair's bisector. */
export function voronoi(sites: Point[], { x, y, w, h }: Rect) {
  return sites.map((s) => {
    let poly = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    const others = sites.filter((o) => o !== s).sort((a, b) => dist2(a, s) - dist2(b, s));
    for (const o of others) {
      const reach = Math.max(...poly.map((p) => dist2(p, s)));
      if (dist2(o, s) > reach * 4) break; // too far to cut this cell
      const mx = (s.x + o.x) / 2, my = (s.y + o.y) / 2, nx = o.x - s.x, ny = o.y - s.y;
      const side = (p: Point) => (p.x - mx) * nx + (p.y - my) * ny;
      const next: Point[] = [];
      poly.forEach((a, i) => {
        const b = poly[(i + 1) % poly.length];
        const da = side(a), db = side(b);
        if (da <= 0) next.push(a);
        if (da < 0 !== db < 0 && da !== db) {
          const t = da / (da - db);
          next.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
      });
      poly = next;
      if (poly.length < 3) break;
    }
    return poly;
  });
}

/** Bowyer-Watson. Returns triangles as index triples. */
export function delaunay(pts: Point[]) {
  const n = pts.length;
  if (n < 3) return [];
  const M = 1e5;
  const all = [...pts, { x: -M, y: -M }, { x: M, y: -M }, { x: 0, y: M }];
  const make = (a: number, b: number, c: number) => {
    const A = all[a], B = all[b], D = all[c];
    const d = 2 * (A.x * (B.y - D.y) + B.x * (D.y - A.y) + D.x * (A.y - B.y));
    if (Math.abs(d) < 1e-9) return null;
    const a2 = A.x * A.x + A.y * A.y, b2 = B.x * B.x + B.y * B.y, c2 = D.x * D.x + D.y * D.y;
    const x = (a2 * (B.y - D.y) + b2 * (D.y - A.y) + c2 * (A.y - B.y)) / d;
    const y = (a2 * (D.x - B.x) + b2 * (A.x - D.x) + c2 * (B.x - A.x)) / d;
    return { v: [a, b, c], x, y, r: (A.x - x) ** 2 + (A.y - y) ** 2 };
  };
  let tris = [make(n, n + 1, n + 2)!];
  for (let i = 0; i < n; i++) {
    const edges = new Map<number, Pair>();
    tris = tris.filter((t) => {
      if (dist2(t, pts[i]) >= t.r) return true;
      for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
        const u = t.v[a], v = t.v[b], k = u < v ? u * 1e4 + v : v * 1e4 + u;
        if (edges.has(k)) edges.delete(k); // shared edges vanish with the hole
        else edges.set(k, [u, v]);
      }
      return false;
    });
    for (const [u, v] of edges.values()) {
      const t = make(u, v, i);
      if (t) tris.push(t);
    }
  }
  return tris.filter((t) => t.v.every((v) => v < n)).map((t) => t.v);
}

/** Unique undirected edges of a triangle list. */
export function edgesOf(tris: number[][]): Pair[] {
  const seen = new Map<number, Pair>();
  for (const [a, b, c] of tris) {
    for (const [u, v] of [[a, b], [b, c], [c, a]] as Pair[]) seen.set(Math.min(u, v) * 1e4 + Math.max(u, v), [u, v]);
  }
  return [...seen.values()];
}

/** Prim's minimum spanning tree as index pairs. */
export function mst(pts: Point[]): Pair[] {
  const n = pts.length, edges: Pair[] = [];
  if (n < 2) return edges;
  const best = new Array(n).fill(Infinity), from = new Array(n).fill(0), done = new Array(n).fill(false);
  let cur = 0;
  for (let k = 1; k < n; k++) {
    done[cur] = true;
    let next = -1;
    for (let i = 0; i < n; i++) {
      if (done[i]) continue;
      const d = dist2(pts[cur], pts[i]);
      if (d < best[i]) { best[i] = d; from[i] = cur; }
      if (next < 0 || best[i] < best[next]) next = i;
    }
    edges.push([from[next], next]);
    cur = next;
  }
  return edges;
}

/**
 * Marching squares. Returns polylines in grid coordinates, each
 * { pts: [[x, y]...], closed }.
 */
export function isolines(f: Float32Array, w: number, h: number, level: number) {
  // Every crossing lies on one grid edge, so the edge id links segments up.
  const point = new Map<number, Pair>(), links = new Map<number, number[]>();
  const cross = (x: number, y: number, vertical: boolean) => {
    const id = (y * w + x) * 2 + (vertical ? 1 : 0);
    if (!point.has(id)) {
      const a = f[y * w + x], b = vertical ? f[(y + 1) * w + x] : f[y * w + x + 1];
      const t = (level - a) / (b - a);
      point.set(id, vertical ? [x, y + t] : [x + t, y]);
    }
    return id;
  };
  const join = (a: number, b: number) => {
    (links.get(a) || links.set(a, []).get(a)!).push(b);
    (links.get(b) || links.set(b, []).get(b)!).push(a);
  };
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      const code = +(f[i] > level) | (+(f[i + 1] > level) << 1) | (+(f[i + w + 1] > level) << 2) | (+(f[i + w] > level) << 3);
      if (code === 0 || code === 15) continue;
      const T = () => cross(x, y, false), B = () => cross(x, y + 1, false);
      const L = () => cross(x, y, true), R = () => cross(x + 1, y, true);
      switch (code) {
        case 1: case 14: join(L(), T()); break;
        case 2: case 13: join(T(), R()); break;
        case 3: case 12: join(L(), R()); break;
        case 4: case 11: join(R(), B()); break;
        case 6: case 9: join(T(), B()); break;
        case 7: case 8: join(L(), B()); break;
        case 5: join(L(), T()); join(R(), B()); break;
        case 10: join(T(), R()); join(L(), B()); break;
      }
    }
  }
  const used = new Set(), lines = [];
  const walk = (start: number) => {
    const ids = [start];
    used.add(start);
    for (let cur = start; ;) {
      const next = links.get(cur)!.find((n) => !used.has(n));
      if (next === undefined) return { pts: ids.map((i) => point.get(i)!), closed: ids.length > 2 && links.get(cur)!.includes(start) };
      used.add(next);
      ids.push(next);
      cur = next;
    }
  };
  // Open lines first (from their ends), then whatever remains is a loop.
  for (const [id, l] of links) if (l.length === 1 && !used.has(id)) lines.push(walk(id));
  for (const id of links.keys()) if (!used.has(id)) lines.push(walk(id));
  return lines;
}

/** Atkinson error diffusion: 1 = dark. */
export function atkinson(lum: Float32Array, w: number, h: number) {
  const f = Float32Array.from(lum), out = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const lit = f[i] > 0.5 ? 1 : 0;
      out[i] = 1 - lit;
      const e = (f[i] - lit) / 8; // Atkinson spreads only 6/8, so contrast rises
      if (x + 1 < w) f[i + 1] += e;
      if (x + 2 < w) f[i + 2] += e;
      if (y + 1 < h) {
        if (x) f[i + w - 1] += e;
        f[i + w] += e;
        if (x + 1 < w) f[i + w + 1] += e;
      }
      if (y + 2 < h) f[i + 2 * w] += e;
    }
  }
  return out;
}

const thresholds = (n: number) => {
  let m = [[0]];
  while (m.length < n) {
    const s = m.length;
    m = Array.from({ length: s * 2 }, (_, y) => Array.from({ length: s * 2 }, (_, x) =>
      4 * m[y % s][x % s] + [[0, 2], [3, 1]][(y / s) | 0][(x / s) | 0]));
  }
  return m.flat().map((v) => (v + 0.5) / (n * n));
};
const BAYER: Record<number, number[]> = { 4: thresholds(4), 8: thresholds(8) };

/** Ordered dithering: 1 = dark. */
export function bayer(lum: Float32Array, w: number, h: number, n: number) {
  const m = BAYER[n], out = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) out[i] = lum[i] < m[(y % n) * n + (x % n)] ? 1 : 0;
  }
  return out;
}

/** Separable box blur, applied twice for a smooth result. */
export function blur(src: ArrayLike<number>, w: number, h: number, radius: number) {
  let a = Float32Array.from(src), b = new Float32Array(w * h);
  const pass = (from: Float32Array, to: Float32Array, n: number, m: number, step: number, stride: number) => {
    for (let j = 0; j < m; j++) {
      let sum = 0;
      const at = (k: number) => from[j * stride + Math.min(n - 1, Math.max(0, k)) * step];
      for (let k = -radius; k <= radius; k++) sum += at(k);
      for (let k = 0; k < n; k++) {
        to[j * stride + k * step] = sum / (2 * radius + 1);
        sum += at(k + radius + 1) - at(k - radius);
      }
    }
  };
  for (let t = 0; t < 2; t++) {
    pass(a, b, w, h, 1, w);
    pass(b, a, h, w, w, 1);
  }
  return a;
}
