/* modules.js: the generative engines. Each draws one transparent layer for one
   slide. Coordinates run 0..W by 0..H, with a bleed of B px past both seams. */
(function () {
  'use strict';
  const C = window.Carousel;
  const { clamp, lerp, geo, makeCanvas, ctx2d } = C;
  const FONT = '"Helvetica Neue", Arial, "Noto Sans Armenian", Mshtakan, Sylfaen, sans-serif';

  /** Bresenham line of w-px squares: hard pixels, no grey fringe. */
  function pixelLine(ctx, x0, y0, x1, y1, w = 1, dash = 0) {
    const step = (q) => Math.round(q / w);
    x0 = step(x0); y0 = step(y0); x1 = step(x1); y1 = step(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    for (let err = dx + dy, i = 0; ; i++) {
      if (!dash || i % (dash * 2) < dash) ctx.fillRect(x0 * w, y0 * w, w, w);
      if (x0 === x1 && y0 === y1) return;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  function tracePoly(ctx, poly) {
    ctx.beginPath();
    poly.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.closePath();
  }

  /** Paint a 1-bit buffer; paper may be null for transparent. */
  function bitsCanvas({ bits, w, h }, ink, paper) {
    const c = makeCanvas(w, h), ctx = ctx2d(c, true);
    const rgba = (colour) => {
      if (!colour) return 0;
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      ctx.clearRect(0, 0, 1, 1);
      return new Uint32Array(d.buffer)[0]; // one whole pixel, in native byte order
    };
    const A = rgba(ink), P = rgba(paper);
    const img = ctx.createImageData(w, h);
    const out = new Uint32Array(img.data.buffer);
    for (let i = 0; i < bits.length; i++) out[i] = bits[i] ? A : P;
    ctx.putImageData(img, 0, 0);
    return c;
  }

  /** On dark grounds the light half of the picture carries the ink. */
  function ditherFor(M, kind, px) {
    const bias = (M.v.sens - 0.5) * (M.theme.dark ? 0.5 : -0.5);
    const d = M.dither(kind, px, bias);
    const flip = M.theme.dark && !M.s.duo;
    return flip ? { ...d, bits: d.bits.map((b) => 1 - b) } : d;
  }

  const modules = (C.MODULES = {});

  // ==========================================================================
  // Photo plate: the lead photo, large, eroding at the edge of its area
  // ==========================================================================
  modules.plate = {
    label: 'Большое фото', mass: true, weight: 1.2,
    variants: { erode: 'Осыпается', window: 'Одна фигура', panels: 'Сдвинутые куски' },
    draw(M) {
      const { ctx, r, W, H, B, g, m, U } = M;
      if (m.variant === 'window') {
        const size = Math.min(W, H) * lerp(1.25, 0.5, M.v.space);
        M.stamp(lerp(W / 2, M.att.x, 0.6), lerp(H / 2, M.att.y, 0.6), size, 'plate');
        const extra = r.int(1, 4);
        for (const p of M.scatter(extra, size * 0.4)) M.stamp(p.x, p.y, size * r.range(0.16, 0.4), r.chance(0.6) ? 'plate' : 'fragment');
        return;
      }
      if (m.variant === 'panels') {
        const n = Math.round(lerp(7, 2, M.v.space));
        for (let i = 0; i < n; i++) {
          const w = M.snap(W * r.range(0.16, 0.55)) || g, h = M.snap(H * r.range(0.1, 0.42)) || g;
          let best = null;
          for (let t = 0; t < 8; t++) {
            const x = M.snap(r.range(-B * 0.5, W - w + B * 0.5)), y = M.snap(r.range(0, H - h));
            const q = M.weight(x + w / 2, y + h / 2) + r() * 0.2;
            if (!best || q > best.q) best = { x, y, q };
          }
          const off = r.chance(0.5) ? 0 : 1;
          M.reveal(best.x, best.y, w, h, off * r.gauss() * W * 0.12, off * r.gauss() * H * 0.08);
        }
        return;
      }
      const t = Math.max(12, g);
      for (let y = 0; y < H; y += t) {
        const h = Math.min(t, H - y), dx = M.slip(y);
        for (let x = -Math.ceil(B / t) * t, from = null; x < W + B + t; x += t) { // one step past the end closes the last run
          const on = x < W + B && M.keep(x + t / 2, y + t / 2, 0.34);
          if (on && from === null) from = x;
          if (!on && from !== null) {
            M.reveal(Math.max(from, -B), y, Math.min(x, W + B) - Math.max(from, -B), h, dx);
            from = null;
          }
          // Crumbs: foreign crops where the plate has broken away.
          if (!on && M.keep(x + t / 2, y + t / 2, 0.8) && r.chance(0.2)) M.fragment(x, y, t, h);
        }
      }
    },
  };

  // ==========================================================================
  // A. Subdivision driven by local colour variance
  // ==========================================================================
  modules.divide = {
    label: 'Мозаика', mass: true, weight: 1.2,
    variants: { quad: 'Квадраты', bsp: 'Неровные блоки' },
    draw(M) {
      const { ctx, r, W, H, B, g, m, v } = M;
      // Each reroll weighs the cell types differently, so mosaics vary in kind.
      const odds = { photo: r.range(0.2, 1), crop: r.range(0.05, 0.6), flat: r.range(0.2, 1), dither: r.range(0, 0.7), void: r.range(0, 0.35) };
      const total = Object.values(odds).reduce((a, b) => a + b);
      const pick = () => {
        let t = r() * total;
        for (const k in odds) if ((t -= odds[k]) <= 0) return k;
        return 'flat';
      };
      const px = clamp(Math.round(g / 8), 2, 8);
      let dots = null;
      const min = Math.max(8, g);
      const limit = lerp(0.2, 0.03, v.sens);

      const leaf = (x, y, w, h) => {
        if (!M.keep(x + w / 2, y + h / 2, 0.2)) return;
        const kind = pick();
        if (kind === 'photo') M.reveal(x, y, w, h, M.slip(y));
        else if (kind === 'crop') M.fragment(x, y, w, h);
        else if (kind === 'flat') {
          ctx.fillStyle = M.stats(x, y, w, h).colour;
          ctx.fillRect(x, y, w, h);
        } else if (kind === 'dither') {
          dots = dots || bitsCanvas(ditherFor(M, 'bayer4', px), M.duo.ink, M.duo.paper);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(dots, (x + B) / px, y / px, w / px, h / px, x, y, w, h);
        }
      };
      const divide = (x, y, w, h, depth) => {
        if (x >= W + B || x + w <= -B || y >= H) return;
        const tall = y + h > H;
        const canX = w >= min * 2, canY = h >= min * 2;
        const busy = M.stats(x, y, w, h).spread;
        const split = (canX || canY) && (tall || depth < 1 || busy > limit * (1 + depth * 0.25) || r.chance(0.1));
        if (!split) return leaf(x, y, w, Math.min(h, H - y));
        if (m.variant === 'bsp') {
          const acrossX = canX && (!canY || r.chance(w / (w + h)));
          const len = acrossX ? w : h;
          const cut = clamp(Math.round((len * r.range(0.25, 0.75)) / min) * min, min, len - min);
          if (acrossX) { divide(x, y, cut, h, depth + 1); divide(x + cut, y, w - cut, h, depth + 1); }
          else { divide(x, y, w, cut, depth + 1); divide(x, y + cut, w, h - cut, depth + 1); }
        } else {
          const a = w / 2, b = h / 2;
          divide(x, y, a, b, depth + 1); divide(x + a, y, a, b, depth + 1);
          divide(x, y + b, a, b, depth + 1); divide(x + a, y + b, a, b, depth + 1);
        }
      };
      let root = min;
      while (root * 2 <= Math.max(min, W * 0.36)) root *= 2;
      if (m.variant === 'bsp') root = Math.ceil(W / 2 / min) * min;
      for (let y = 0; y < H; y += root) for (let x = -Math.ceil(B / root) * root; x < W + B; x += root) divide(x, y, root, root, 0);
      M.flush();
    },
  };

  // ==========================================================================
  // B. Network on real landmarks in the photo
  // ==========================================================================
  modules.network = {
    label: 'Сеть', weight: 1.2,
    variants: { tree: 'Ветки', mesh: 'Треугольники', circuit: 'Микросхема' },
    draw(M) {
      const { ctx, r, U, m, v, theme } = M;
      const want = Math.round(lerp(12, 90, v.sens) * lerp(1.2, 0.5, v.space));
      const gap = lerp(90, 34, v.sens) * U;
      const nodes = [];
      for (const k of M.keypoints()) { // strongest landmarks first
        if (nodes.length >= want) break;
        const q = M.weight(k.x, k.y);
        if (q <= 0 && !r.chance(0.06)) continue;
        if (nodes.every((n) => Math.hypot(n.x - k.x, n.y - k.y) > gap * lerp(1.3, 0.7, q))) nodes.push({ x: k.x, y: k.y, q });
      }
      if (nodes.length < 2) return;
      const line = r.chance(0.2) ? M.accent() : theme.ink, w = r.chance(0.75) ? 1 : 2;
      ctx.fillStyle = line;
      if (m.variant === 'mesh') {
        for (const [a, b] of geo.edgesOf(geo.delaunay(nodes))) {
          const A = nodes[a], D = nodes[b];
          if (Math.hypot(A.x - D.x, A.y - D.y) < gap * 5) pixelLine(ctx, A.x, A.y, D.x, D.y, w);
        }
      } else {
        for (const [a, b] of geo.mst(nodes)) {
          const A = nodes[a], D = nodes[b];
          if (m.variant !== 'circuit') { pixelLine(ctx, A.x, A.y, D.x, D.y, w); continue; }
          const dx = D.x - A.x, dy = D.y - A.y, k = Math.min(Math.abs(dx), Math.abs(dy));
          // Straight run, then a 45 degree elbow or a right angle.
          let mid;
          if (r.chance(0.65)) mid = Math.abs(dx) > Math.abs(dy) ? { x: D.x - Math.sign(dx) * k, y: A.y } : { x: A.x, y: D.y - Math.sign(dy) * k };
          else mid = r.chance(0.5) ? { x: D.x, y: A.y } : { x: A.x, y: D.y };
          pixelLine(ctx, A.x, A.y, mid.x, mid.y, w);
          pixelLine(ctx, mid.x, mid.y, D.x, D.y, w);
          const via = 3 * w;
          ctx.fillRect(Math.round(mid.x) - via, Math.round(mid.y) - via, via * 2 + 1, via * 2 + 1);
        }
      }
      const photo = r.range(0.3, 0.9);
      for (const n of nodes) {
        const size = (14 + 62 * Math.pow(r(), 1.8) * (0.4 + n.q)) * U;
        M.stamp(n.x, n.y, size, r.chance(photo) ? (r.chance(0.35) ? 'plate' : 'fragment') : r.chance(0.7) ? theme.ink : M.accent());
      }
    },
  };

  // ==========================================================================
  // C. 1-bit dithering and duotone
  // ==========================================================================
  modules.dither = {
    label: 'Растр', mass: true, weight: 1,
    variants: { atkinson: 'Зернистый', bayer4: 'Крупный узор', bayer8: 'Мелкий узор' },
    draw(M) {
      const { ctx, W, H, B, g, r, m } = M;
      const px = clamp(Math.round(g / r.range(5, 9)), 2, 10);
      const art = bitsCanvas(ditherFor(M, m.variant, px), M.duo.ink, M.duo.paper);
      const t = Math.max(px * 2, Math.round(g / px) * px);
      ctx.imageSmoothingEnabled = false;
      for (let y = 0; y < H; y += t) {
        const dx = Math.round(M.slip(y) / px) * px;
        for (let x = -Math.floor(B / t) * t; x < W + B; x += t) {
          if (!M.keep(x + t / 2, y + t / 2, 0.16)) continue;
          const sx = clamp((x + B + dx) / px, 0, art.width - t / px);
          ctx.drawImage(art, sx, y / px, t / px, t / px, x, y, t, t);
        }
      }
    },
  };

  // ==========================================================================
  // D. Memory drift: fragments carried by curl noise
  // ==========================================================================
  modules.drift = {
    label: 'Россыпь', weight: 1.2,
    variants: { stream: 'Потоки', cluster: 'Вокруг центра', swarm: 'Рой фигур' },
    draw(M) {
      const { ctx, r, W, H, B, g, U, v, m, theme, noise } = M;
      const tile = (x, y, size) => {
        const n = Math.max(6, Math.round(size / (g / 2)) * (g / 2));
        x = M.snap(x - n / 2, g / 2); y = M.snap(y - n / 2, g / 2);
        if (x < -B || x + n > W + B || y < 0 || y + n > H) return;
        const t = r();
        if (t < 0.5) M.fragment(x, y, n);
        else if (t < 0.82) M.reveal(x, y, n, n);
        else { ctx.fillStyle = M.colourAt(x, y); ctx.fillRect(x, y, n, n); }
      };
      if (m.variant === 'swarm') {
        const solid = r.chance(0.45) ? (r.chance(0.5) ? theme.ground : M.accent()) : null;
        for (let i = 0, n = lerp(150, 35, v.space); i < n; i++) {
          const far = r.chance(0.2) ? 2.4 : 1;
          const x = M.att.x + r.gauss() * W * 0.17 * far, y = M.att.y + r.gauss() * H * 0.13 * far;
          if (x < -B || x > W + B) continue;
          M.stamp(x, y, (12 + 84 * Math.pow(r(), 2.4)) * U, solid || (r.chance(0.7) ? 'fragment' : theme.ink));
        }
        return;
      }
      if (m.variant === 'cluster') {
        const hearts = [{ x: M.att.x, y: M.att.y, q: 1 }, ...M.scatter(r.int(1, 3), W * 0.35)];
        for (const h of hearts) {
          const n = Math.round(lerp(60, 14, v.space) * (h.q ? 0.5 + h.q * 0.6 : 0.6));
          for (let i = 0; i < n; i++) {
            const d = Math.pow(r(), 0.7) * W * 0.2, a = r.range(0, 6.283);
            tile(h.x + Math.cos(a) * d, h.y + Math.sin(a) * d * 1.2, g * r.pick([0.5, 1, 1, 2, 2, 3]));
          }
        }
        for (const p of M.scatter(Math.round(lerp(40, 12, v.space)), 60 * U)) tile(p.x, p.y, g * r.pick([0.5, 0.5, 1]));
        M.flush();
        return;
      }
      // Curl of a scalar noise field: divergence free, so streams never pinch.
      const k = 1 / (W * r.range(0.22, 0.5)), e = 0.01;
      const psi = (x, y) => noise.fbm(x * k + 11, y * k + 5, 3);
      const starts = M.scatter(Math.round(lerp(26, 7, v.space)), 70 * U);
      const step = Math.max(14, g * 0.9);
      for (const s of starts) {
        let { x, y } = s;
        const len = r.int(8, 26), big = g * r.pick([1, 1, 2, 2, 3]), shaped = r.chance(0.35);
        for (let i = 0; i < len; i++) {
          const vx = (psi(x, y + e / k) - psi(x, y - e / k)) / e, vy = -(psi(x + e / k, y) - psi(x - e / k, y)) / e;
          const l = Math.hypot(vx, vy) || 1;
          const size = big * (1 - i / len) + g * 0.3;
          if (shaped) M.stamp(x, y, Math.max(10, size * 1.2), i % 3 ? 'fragment' : theme.ink);
          else tile(x, y, size);
          x += (vx / l) * (step + size * 0.6) + r.gauss() * g * 0.15;
          y += (vy / l) * (step + size * 0.6) + r.gauss() * g * 0.15;
        }
      }
      M.flush();
    },
  };

  // ==========================================================================
  // Cut and scatter: a band of the photo, cut and shifted, shedding small squares
  // ==========================================================================
  modules.scatter = {
    label: 'Разрез и разлёт', mass: true, weight: 1,
    variants: { cut: 'Разрезанное фото', loose: 'Только квадратики' },
    draw(M) {
      const { ctx, r, W, H, B, g, m, v } = M;
      const tall = M.snap(H * lerp(0.62, 0.14, v.space)), y = M.snap(clamp(M.att.y - tall / 2, H * 0.08, H * 0.92 - tall));
      const band = m.variant === 'cut' ? { y, h: tall } : { y: H * 0.5, h: 0 };
      if (band.h) {
        // Two or three pieces side by side, each starting and ending at its own height.
        const from = M.snap(W * r.range(0, 0.06)), pieces = r.int(2, 3);
        for (let i = 0, x = from; i < pieces; i++) {
          const end = i === pieces - 1 ? W : M.snap(x + ((W - x) / (pieces - i)) * r.range(0.7, 1.3));
          const up = r.int(-2, 1) * g, down = r.int(-3, 1) * g;
          M.reveal(x, y + up, end - x, Math.max(g * 2, tall + down - up));
          x = end;
        }
        // Slabs of the same picture, slipped out of place.
        for (let i = 0, n = 1 + Math.round(v.glitch * 4); i < n; i++) {
          const w = M.snap(W * r.range(0.07, 0.2)) || g, h = M.snap(tall * r.range(0.35, 0.95)) || g;
          M.reveal(M.snap(r.range(W * 0.1, W - w)), M.snap(y + r.range(-0.12, 0.45) * tall), w, h,
            M.snap(r.gauss() * W * 0.08), M.snap(r.gauss() * tall * 0.3));
        }
      }
      // Squares: thick around a few drifts and along the band, rare elsewhere.
      const drifts = Array.from({ length: r.int(2, 3) }, () => ({ x: r.range(-0.05, 1.05) * W, y: r.range(0.08, 0.9) * H, s: r.range(0.1, 0.22) * W }));
      for (let i = 0, n = Math.round(lerp(240, 110, v.space) * (H / 1350)); i < n; i++) {
        const t = r(), d = r.pick(drifts);
        const x = t < 0.5 ? d.x + r.gauss() * d.s : r.range(-B * 0.5, W + B * 0.5);
        const at = t < 0.5 ? d.y + r.gauss() * d.s * 1.3 : t < 0.85 && band.h ? band.y + r.range(-0.1, 1.15) * band.h : r.range(0, H);
        const size = Math.max(5, Math.round(g * lerp(0.16, 0.85, Math.pow(r(), 2.6)))), a = Math.round(x), b = Math.round(at);
        if (a < -B || a + size > W + B || b < 0 || b + size > H) continue;
        const kind = r();
        if (kind < 0.45) M.fragment(a, b, size);
        else if (kind < 0.8) { ctx.fillStyle = M.colourAt(r.range(0, W), r.range(0, H)); ctx.fillRect(a, b, size, size); }
        else { ctx.fillStyle = M.theme.ink; ctx.fillRect(a, b, Math.min(size, 10), Math.min(size, 10)); }
      }
      M.flush();
    },
  };

  // ==========================================================================
  // Prints: whole photos with white edges, tossed on the table
  // ==========================================================================
  modules.prints = {
    label: 'Снимки с краями', mass: true, weight: 0.9,
    variants: { print: 'Белые края', worn: 'Старые отпечатки', polaroid: 'Полароиды' },
    draw(M) {
      const { ctx, r, W, H, s, m, v, U } = M, kind = m.variant;
      const n = Math.round(lerp(6, 2, v.space)), side = Math.min(W, H);
      // The lead photo lies on top; the others show once before any repeats.
      const others = s.pool.filter((p) => p !== s.lead).map((p) => [r(), p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
      const deck = Array.from({ length: n }, (_, i) => (i === n - 1 || !others.length ? s.lead : others[i % others.length]));
      const placed = [];
      deck.forEach((photo, i) => {
        M.used.add(photo);
        const src = photo.fragment(s.tone), top = i === n - 1;
        const shape = kind === 'polaroid' ? 0.84 : C.clamp(src.width / src.height, 0.66, 1.5); // width to height
        const size = side * (top ? lerp(0.66, 0.5, v.space) : r.range(0.34, 0.52));
        const w = size * Math.min(1, Math.sqrt(shape)), h = w / shape;
        let best = null;
        for (let t = 0; t < 14; t++) {
          const x = r.range(w * 0.4, W - w * 0.4), y = r.range(h * 0.5, H - h * 0.5);
          const clear = Math.min(1, ...placed.map((p) => Math.hypot(p.x - x, p.y - y) / (side * 0.5)));
          const q = M.weight(x, y) * 0.5 + clear + r() * 0.15;
          if (!best || q > best.q) best = { x, y, q };
        }
        placed.push(best);
        const edge = side * (kind === 'polaroid' ? 0.026 : 0.022), bottom = kind === 'polaroid' ? 3.6 : 1;
        const tall = h + (bottom - 1) * edge, c = C.cover(src, { x: 0, y: 0, w, h }, photo.info.focus);
        ctx.save();
        ctx.translate(best.x, best.y);
        ctx.rotate(r.gauss() * 0.11);
        ctx.translate(-w / 2, -tall / 2);
        ctx.shadowColor = 'rgba(0,0,0,.38)';
        ctx.shadowBlur = 26 * U;
        ctx.shadowOffsetY = 8 * U;
        ctx.fillStyle = '#faf8f3';
        ctx.fillRect(0, 0, w, tall);
        ctx.shadowColor = 'transparent';
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(src, c.sx, c.sy, c.sw, c.sh, 0, 0, w, h);
        C.grainOver(ctx, v.film, [[0, 0, w, h]]);
        C.paintFrame(ctx, kind, w, tall, edge, r);
        ctx.restore();
      });
    },
  };

  // ==========================================================================
  // E. Slit-scan and pixel sorting
  // ==========================================================================
  modules.slit = {
    label: 'Полосы', mass: true, weight: 1,
    variants: { streak: 'Вытянутые пиксели', sort: 'Сортировка пикселей', tear: 'Рваные полосы' },
    draw(M) {
      const { ctx, r, W, H, B, g, U, v, m } = M;
      ctx.imageSmoothingEnabled = false;
      if (m.variant === 'sort') {
        // Sort runs of mid-tones along each row or column of a reduced plate.
        const step = clamp(Math.round(g / 8), 3, 6), src = M.sample(step);
        const { w, h } = src, down = r.chance(0.55);
        const lo = lerp(0.35, 0.02, v.glitch), hi = lerp(0.75, 0.99, v.glitch);
        const c = makeCanvas(w, h), cc = ctx2d(c, true), img = cc.createImageData(w, h);
        const from = new Uint32Array(src.data.buffer, src.data.byteOffset, w * h), to = new Uint32Array(img.data.buffer);
        const outer = down ? w : h, inner = down ? h : w;
        for (let o = 0; o < outer; o++) {
          const at = (i) => (down ? i * w + o : o * w + i);
          for (let i = 0; i < inner;) {
            const l = src.lum[at(i)];
            if (l < lo || l > hi) { to[at(i)] = from[at(i)]; i++; continue; }
            let j = i;
            while (j < inner && src.lum[at(j)] >= lo && src.lum[at(j)] <= hi) j++;
            const run = Array.from({ length: j - i }, (_, q) => at(i + q)).sort((a, b) => src.lum[a] - src.lum[b]);
            run.forEach((q, n) => { to[at(i + n)] = from[q]; });
            i = j;
          }
        }
        cc.putImageData(img, 0, 0);
        const t = Math.max(step * 2, Math.round(g / step) * step);
        for (let y = 0; y < H; y += t) {
          for (let x = -Math.floor(B / t) * t; x < W + B; x += t) {
            if (M.keep(x + t / 2, y + t / 2, 0.2)) ctx.drawImage(c, (x + B) / step, y / step, t / step, t / step, x, y, t, t);
          }
        }
        return;
      }
      if (m.variant === 'tear') {
        const round = M.s.shape === 'capsule' || r.chance(0.4), upright = r.chance(0.35);
        const span = upright ? W : H, other = upright ? H : W;
        for (let a = upright ? 0 : 0; a < span;) {
          const t = Math.max(6, M.snap(r.range(0.4, 3.2) * g, g / 2)), mid = a + t / 2;
          // Extent of the filled area across this strip.
          let lo = null, hi = null;
          for (let b = upright ? 0 : -B; b <= other + (upright ? 0 : B); b += 20) {
            if (M.weight(upright ? mid : b, upright ? b : mid) > 0) { if (lo === null) lo = b; hi = b; }
          }
          if (lo !== null && hi - lo > 40 && r.chance(0.9)) {
            lo += r.gauss() * 40 * U; hi += r.gauss() * 40 * U;
            const gapPx = round ? Math.min(6, t * 0.2) : r.chance(0.3) ? 2 : 0, th = t - gapPx;
            const shift = r.gauss() * (0.03 + v.glitch * 0.22) * W;
            const [x, y, w, h] = (upright ? [a, lo, th, hi - lo] : [lo, a, hi - lo, th]).map(Math.round);
            if (w > 4 && h > 4) {
              ctx.save();
              if (round) { ctx.beginPath(); ctx.roundRect(x, y, w, h, Math.min(w, h) / 2); ctx.clip(); }
              M.reveal(x, y, w, h, upright ? 0 : shift, upright ? shift : 0);
              ctx.restore();
            }
          }
          a += t;
        }
        return;
      }
      // One-pixel lines of the plate pulled out into long bars, across seams.
      const upright = r.chance(0.4), plate = M.plate();
      const n = Math.round(lerp(34, 8, v.space) * (0.6 + v.glitch));
      for (const p of M.scatter(n, 12 * U)) {
        const t = Math.max(4, M.snap(g * r.range(0.4, 4) * (0.5 + p.q), Math.max(2, g / 4)));
        const len = M.snap((upright ? H : W) * r.range(0.12, 0.35 + v.glitch * 0.6));
        const dir = r.chance(0.5) ? 1 : -1;
        if (upright) {
          const x = M.snap(p.x - t / 2, g / 2), y = Math.round(p.y), y0 = dir > 0 ? y : y - len;
          ctx.drawImage(plate, clamp(x + B, 0, plate.width - t), clamp(y, 0, H - 1), t, 1, x, y0, t, len);
        } else {
          const y = M.snap(p.y - t / 2, g / 2), x = Math.round(p.x), past = B * r(); // each bar ends at its own distance past the seam
          const x0 = Math.round(Math.max(-past, dir > 0 ? x : x - len)), x1 = Math.round(Math.min(W + past, x0 + len));
          if (x1 > x0) ctx.drawImage(plate, clamp(x + B, 0, plate.width - 1), clamp(y, 0, H - t), 1, t, x0, y, x1 - x0, t);
        }
      }
    },
  };

  // ==========================================================================
  // G. Voronoi shatter and Delaunay shards
  // ==========================================================================
  modules.shatter = {
    label: 'Осколки', mass: true, weight: 1.1,
    variants: { glass: 'Треснувшее фото', tectonic: 'Цветные плиты', shards: 'Грани' },
    draw(M) {
      const { ctx, r, W, H, B, U, v, m, theme } = M;
      const n = Math.round(clamp(lerp(170, 24, (v.grid - 8) / 82), 24, 170));
      const { x: ax, y: ay } = M.att;
      const sites = [];
      for (let i = 0; i < n; i++) { // half spread evenly, half crowd the focal point
        const near = r.chance(0.5), k = Math.abs(r.gauss()) * 0.22;
        const a = r.range(0, 6.283);
        const x = near ? ax + Math.cos(a) * k * W : r.range(-B, W + B), y = near ? ay + Math.sin(a) * k * H : r.range(0, H);
        if (x > -B && x < W + B && y > 0 && y < H) sites.push({ x, y });
      }
      const centre = (p) => ({ x: p.reduce((q, a) => q + a.x, 0) / p.length, y: p.reduce((q, a) => q + a.y, 0) / p.length });
      const line = r.chance(0.5);
      if (m.variant === 'shards') {
        for (const x of [-B, W / 2, W + B]) for (const y of [0, H / 2, H]) sites.push({ x: x + r(), y: y + r() });
        for (const t of geo.delaunay(sites)) {
          const poly = t.map((i) => sites[i]), c = centre(poly);
          if (!M.keep(c.x, c.y, 0.1)) continue;
          tracePoly(ctx, poly);
          ctx.fillStyle = ctx.strokeStyle = M.colourAt(c.x, c.y);
          ctx.fill();
          ctx.lineWidth = 1; // closes hairline gaps between neighbours
          if (line) ctx.strokeStyle = theme.ground;
          ctx.stroke();
        }
        return;
      }
      const crack = r.range(0, 7) * U;
      geo.voronoi(sites, M.region).forEach((cell) => {
        if (cell.length < 3) return;
        const c = centre(cell);
        if (!M.keep(c.x, c.y, 0.1)) return;
        const reach = Math.max(...cell.map((p) => Math.hypot(p.x - c.x, p.y - c.y)));
        const shrink = Math.max(0.3, 1 - crack / reach);
        const poly = cell.map((p) => ({ x: c.x + (p.x - c.x) * shrink, y: c.y + (p.y - c.y) * shrink }));
        tracePoly(ctx, poly);
        const t = r();
        if (m.variant === 'tectonic' ? t < 0.72 : t < 0.1) {
          ctx.fillStyle = r.chance(0.12) ? M.accent() : M.colourAt(c.x, c.y);
          ctx.fill();
        } else if (t < 0.95) {
          const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
          const x = Math.floor(Math.min(...xs)), y = Math.floor(Math.min(...ys));
          const w = Math.ceil(Math.max(...xs)) - x, h = Math.ceil(Math.max(...ys)) - y;
          ctx.save();
          ctx.clip();
          // Shards slip outward from the focal point.
          const push = v.glitch * 90 * U, d = Math.hypot(c.x - ax, c.y - ay) || 1;
          M.reveal(x, y, w, h, (-(c.x - ax) / d) * push * r(), (-(c.y - ay) / d) * push * r());
          ctx.restore();
        } else {
          ctx.strokeStyle = theme.ink;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      });
    },
  };

  // ==========================================================================
  // H. Topographic isolines
  // ==========================================================================
  modules.isolines = {
    label: 'Линии рельефа', weight: 1.1,
    variants: { line: 'Сплошные', dash: 'Пунктир', dots: 'Точки' },
    draw(M) {
      const { ctx, r, U, v, m, theme, B, W } = M;
      const levels = Math.round(lerp(4, 18, v.sens));
      const tinted = r.chance(0.35);
      const w = m.variant === 'dots' ? r.int(3, 5) : 1;
      M.isolines(levels).forEach((l, i) => {
        const bold = i % 5 === 0;
        ctx.fillStyle = tinted ? M.theme.accents[Math.floor(l.level * 97) % theme.accents.length] : theme.ink;
        let run = 0;
        const at = l.closed ? [...l.pts, l.pts[0]] : l.pts;
        for (let k = 1; k < at.length; k++) {
          const [x0, y0] = at[k - 1], [x1, y1] = at[k];
          const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
          if (x < -B || x > W + B || M.weight(x, y) <= 0) continue;
          run++;
          if (m.variant === 'dots') {
            if (m.variant === 'dots' && tinted) ctx.fillStyle = M.colourAt(x, y);
            const p = w + 3, q = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.round(q / p));
            for (let t = 0; t < n; t++) ctx.fillRect(M.snap(lerp(x0, x1, t / n), p), M.snap(lerp(y0, y1, t / n), p), w, w);
          } else if (m.variant === 'line' || run % 3 !== 0) {
            pixelLine(ctx, x0, y0, x1, y1, bold ? 2 : 1);
          }
        }
      });
      // Spot heights on the strongest landmarks: the luminance actually measured there.
      ctx.fillStyle = theme.ink;
      ctx.font = `${Math.round(15 * U)}px ${FONT}`;
      let spots = 0;
      for (const k of M.keypoints()) {
        if (spots >= 5) break;
        if (M.weight(k.x, k.y) < 0.25 || !r.chance(0.2) || k.x < 20 || k.x > W - 70) continue;
        ctx.fillRect(Math.round(k.x) - 2, Math.round(k.y) - 2, 5, 5);
        ctx.fillText(String(Math.round(M.lumAt(k.x, k.y) * 1000)), k.x + 9, k.y + 5);
        spots++;
      }
    },
  };

  // ==========================================================================
  // I. Halftone, block character and Braille matrix
  // ==========================================================================
  const BLOCKS = ['░', '▒', '▓', '█'];
  modules.matrix = {
    label: 'Точки и символы', mass: true, weight: 1,
    variants: { dots: 'Точки', squares: 'Квадратики', ascii: 'Символы', braille: 'Брайль' },
    draw(M) {
      const { ctx, r, W, H, B, g, m, theme, v } = M;
      const t = Math.max(m.variant === 'ascii' ? 12 : 8, Math.round(g * 0.6));
      const own = r.chance(0.35); // colour each mark from the photo instead of one ink
      const gamma = lerp(1.7, 0.7, v.sens);
      const tone = (x, y) => Math.pow(theme.dark ? M.lumAt(x, y) : 1 - M.lumAt(x, y), gamma);
      ctx.fillStyle = M.duo.ink;
      ctx.font = `${t}px Menlo, Consolas, "DejaVu Sans Mono", monospace`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      const shift = m.variant === 'dots';
      for (let row = 0, y = 0; y < H; y += t, row++) {
        for (let x = -Math.floor(B / t) * t + (shift && row % 2 ? t / 2 : 0); x < W + B - t; x += t) {
          const cx = x + t / 2, cy = y + t / 2;
          if (!M.keep(cx, cy, 0.14)) continue;
          const k = tone(cx, cy);
          if (k < 0.06) continue;
          if (own) ctx.fillStyle = M.colourAt(cx, cy);
          if (m.variant === 'dots') {
            ctx.beginPath();
            ctx.arc(cx, cy, t * 0.62 * Math.sqrt(k), 0, 6.2832);
            ctx.fill();
          } else if (m.variant === 'squares') {
            const q = Math.round(t * Math.sqrt(k));
            ctx.fillRect(Math.round(cx - q / 2), Math.round(cy - q / 2), q, q);
          } else if (m.variant === 'braille') {
            const d = Math.max(1, Math.round(t / 7));
            for (let j = 0; j < 4; j++) {
              for (let i = 0; i < 2; i++) {
                const px = x + ((i + 0.5) * t) / 2.6, py = y + ((j + 0.5) * t) / 4;
                if (tone(px, py) > ((i * 3 + j * 5) % 8) / 9 + 0.06) ctx.fillRect(Math.round(px), Math.round(py), d, d);
              }
            }
          } else {
            // Diagonals follow the direction of the edge underneath; blocks follow tone.
            const gx = M.lumAt(cx + t, cy) - M.lumAt(cx - t, cy), gy = M.lumAt(cx, cy + t) - M.lumAt(cx, cy - t);
            const edge = Math.hypot(gx, gy) > lerp(0.6, 0.2, v.sens);
            ctx.fillText(edge ? (gx * gy > 0 ? '╱' : '╲') : BLOCKS[Math.min(3, Math.floor(k * 4))], cx, cy);
          }
        }
      }
    },
  };

  // ==========================================================================
  // F. HUD and telemetry. Every number shown is real.
  // ==========================================================================
  modules.hud = {
    label: 'Чертёж', weight: 0.9,
    variants: { frame: 'Линейки и данные', type: 'Крупный текст', grid: 'Мелкая сетка' },
    draw(M) {
      const { ctx, r, W, H, U, s, m, theme, att } = M;
      const px = Math.max(1, Math.round(U)), pad = Math.round(30 * U);
      const size = Math.round(19 * U);
      ctx.fillStyle = theme.ink;

      const ticks = () => {
        const step = M.g >= 24 ? M.g : M.g * Math.ceil(24 / M.g);
        for (let x = 0, i = 0; x <= W; x += step, i++) {
          const l = (i % 5 ? 7 : 16) * U;
          ctx.fillRect(x, 0, px, l); ctx.fillRect(x, H - l, px, l);
        }
        for (let y = 0, i = 0; y <= H; y += step, i++) ctx.fillRect(0, y, (i % 5 ? 7 : 16) * U, px);
      };
      const swatches = (x, y) => {
        const q = Math.round(24 * U);
        s.palette.swatches.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(x + i * q, y, q, q); });
        ctx.fillStyle = theme.ink;
      };
      const reticle = () => {
        const q = 46 * U, x = Math.round(att.x), y = Math.round(att.y);
        ctx.fillRect(x - q, y, q * 0.7, px); ctx.fillRect(x + q * 0.3, y, q * 0.7, px);
        ctx.fillRect(x, y - q, px, q * 0.7); ctx.fillRect(x, y + q * 0.3, px, q * 0.7);
      };
      const text = (str, x, y, align = 'left', fs = size) => {
        ctx.textAlign = align;
        ctx.font = `${fs}px ${FONT}`;
        ctx.fillText(str, x, y);
      };

      if (m.variant === 'grid') {
        const step = Math.max(45, M.snap(90 * U));
        for (let y = step; y < H; y += step) {
          for (let x = step; x < W; x += step) {
            const arm = M.weight(x, y) > 0 ? 6 * U : 2 * U;
            ctx.fillRect(Math.round(x - arm), y, Math.round(arm * 2) + px, px);
            ctx.fillRect(x, Math.round(y - arm), px, Math.round(arm * 2) + px);
          }
        }
      }
      if (m.variant === 'type' && s.caption.trim()) {
        // Big type, fitted to the panel width or run up the side.
        const words = s.caption.trim().split(/\s{2,}|\n/), word = words[0];
        ctx.save();
        ctx.font = `700 100px ${FONT}`;
        const upright = r.chance(0.35), room = (upright ? H : W) - pad * 2;
        const fs = Math.min((100 * room) / ctx.measureText(word).width, (upright ? W : H) * 0.3);
        ctx.font = `700 ${fs}px ${FONT}`;
        ctx.letterSpacing = `${-fs * 0.03}px`;
        const low = att.y < H / 2;
        if (upright) { ctx.translate(att.x > W / 2 ? pad + fs * 0.74 : W - pad, H - pad); ctx.rotate(-Math.PI / 2); ctx.fillText(word, 0, 0); }
        else ctx.fillText(word, pad - fs * 0.04, low ? H - pad - fs * 0.04 : pad + fs * 0.74);
        ctx.restore();
        if (words[1]) text(words.slice(1).join('  '), W - pad, low ? pad + size : H - pad, 'right');
        return;
      }
      if (m.variant === 'frame') ticks();
      if (r.chance(0.7)) reticle();
      const top = r.chance(0.5), y = top ? pad + size : H - pad, far = top ? H - pad : pad + size;
      if (s.caption.trim()) text(s.caption.trim(), W - pad, y, 'right');
      const st = M.stats(0, 0, W, H);
      const lines = [
        `x ${Math.round(att.x)}  y ${Math.round(att.y)}`,
        `luminance ${st.mean.toFixed(2)}`,
        `seed ${s.seed}`,
        `empty ${Math.round(M.v.space * 100)}%`,
      ].slice(0, r.int(1, 4));
      lines.forEach((l, i) => text(l, pad, top ? far - (lines.length - 1 - i) * size * 1.35 : far + i * size * 1.35));
      swatches(top ? pad : W - pad - s.palette.swatches.length * Math.round(24 * U), top ? pad : pad);
    },
  };

  // ==========================================================================
  // Layer masks: big shapes that crop a whole module
  // ==========================================================================
  C.MASKS = {
    none: 'Без маски', split: 'Половина', pills: 'Капсулы', disc: 'Круг', steps: 'Лестница', bars: 'Полоски', shape: 'Фигура слайда',
  };
  C.applyMask = function (ctx, s, m) {
    if (m.mask === 'none') return;
    const { W, H, B, att, v } = s, r = C.rng(`${s.seed}:${m.seed}`, 'mask');
    const g = Math.max(v.grid, 10), p = new Path2D();
    let rule = 'nonzero';
    if (m.mask === 'split') {
      const t = r();
      const cut = C.lerp(0.35, 0.65, r());
      if (t < 0.4) att.x < W / 2 ? p.rect(-B, 0, B + Math.round(W * cut), H) : p.rect(Math.round(W * (1 - cut)), 0, W + B, H);
      else if (t < 0.75) att.y < H / 2 ? p.rect(-B, 0, W + 2 * B, Math.round(H * cut)) : p.rect(-B, Math.round(H * (1 - cut)), W + 2 * B, H);
      else { p.moveTo(-B, 0); p.lineTo(W + B, r.chance(0.5) ? H : H * 0.4); p.lineTo(W + B, att.y < H / 2 ? 0 : H); p.lineTo(-B, att.y < H / 2 ? 0 : H); }
    } else if (m.mask === 'pills') {
      const n = r.int(2, 5), w = W / n;
      for (let i = 0; i < n; i++) {
        const a = r.range(0, 0.3) * H, b = r.range(0.65, 1) * H, gap = w * 0.06;
        p.roundRect(i * w + gap, a, w - gap * 2, b - a, (w - gap * 2) / 2);
      }
    } else if (m.mask === 'disc') {
      p.arc(att.x, att.y, Math.min(W, H) * r.range(0.3, 0.52), 0, 6.2832);
    } else if (m.mask === 'steps') {
      const flip = att.x > W / 2, t = Math.ceil((W / r.int(5, 12)) / g) * g;
      for (let y = 0, x = r.range(0.2, 0.5) * W; y < H; y += t) {
        x = C.clamp(x + (r.int(-2, 2)) * t, W * 0.15, W * 0.9);
        const q = Math.round(x / g) * g;
        flip ? p.rect(W - q, y, q + B, t) : p.rect(-B, y, q + B, t);
      }
    } else if (m.mask === 'bars') {
      for (let y = 0; y < H;) {
        const on = Math.max(8, r.range(0.02, 0.16) * H), off = r.range(0.01, 0.08) * H;
        p.rect(-B, Math.round(y), W + 2 * B, Math.round(on));
        y += on + off;
      }
    } else if (m.mask === 'shape') {
      const size = Math.min(W, H) * r.range(0.8, 1.1);
      const M = C.createContext(ctx, s, m);
      const kind = ['marker', 'matrix'].includes(s.shape) ? 'rune' : s.shape;
      const shape = C.makeShape(kind, r, { star: s.star, stamp: s.stamp, loops: M.isolines(7).filter((l) => l.closed && l.pts.length > 14).map((l) => l.pts), contrastAt: () => 1 });
      const q = C.placeShape(shape, C.lerp(W / 2, att.x, 0.4), C.lerp(H / 2, att.y, 0.4), size);
      p.addPath(shape.path, new DOMMatrix([q.size, 0, 0, q.size, q.x, q.y]));
      rule = shape.thin ? 'nonzero' : shape.rule || 'nonzero';
    }
    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = '#000';
    ctx.fill(p, rule);
    ctx.restore();
  };
})();
