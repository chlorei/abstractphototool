/* engine.js: renders module layers off screen, caches each one, and composites
   them. Work is spread over frames, so controls stay responsive while dragging. */
(function () {
  'use strict';
  const C = window.Carousel;

  C.BLENDS = { normal: 'Обычно', tint: 'Подкраска', invert: 'Инверсия' };
  // "Tint" has to read on any ground: it darkens light ones and lightens dark ones.
  const operation = (blend, dark) =>
    blend === 'tint' ? (dark ? 'screen' : 'multiply') : blend === 'invert' ? 'difference' : 'source-over';

  C.blendOperation = operation;

  /** One layer of a slide, bleed included, on a transparent canvas. */
  C.renderLayer = renderLayer;
  function renderLayer(s, m) {
    if (m.type === 'abstract') return C.renderAbstract(s, m);
    const canvas = C.makeCanvas(s.W + 2 * s.B, s.H), ctx = C.ctx2d(canvas);
    ctx.translate(s.B, 0);
    const M = C.createContext(ctx, s, m);
    ctx.save();
    C.MODULES[m.type].draw(M);
    M.flush();
    ctx.restore();
    C.applyMask(ctx, s, m);
    canvas.used = M.used; // see photosOn
    return canvas;
  }

  /** A slide on its own, without its neighbours. */
  C.renderSlide = function (s) {
    const canvas = C.makeCanvas(s.W, s.H), ctx = C.ctx2d(canvas);
    ctx.fillStyle = s.theme.ground;
    ctx.fillRect(0, 0, s.W, s.H);
    for (const m of s.modules.filter((q) => q.on)) {
      ctx.globalCompositeOperation = operation(m.blend, s.theme.dark);
      ctx.drawImage(renderLayer(s, m), -s.B, 0);
    }
    C.frameSlide(ctx, s);
    return canvas;
  };

  /**
   * All slides side by side at a reduced size, as the engine would show them.
   * Pauses between layers so the page stays responsive.
   * @param alive () => false to give up; @returns canvas or null
   */
  C.renderPreview = async function (slides, theme, width, alive) {
    const { W, H, B } = slides[0], k = width / (W * slides.length);
    const out = C.makeCanvas(width, H * k), ctx = C.ctx2d(out);
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = theme.ground;
    ctx.fillRect(0, 0, out.width, out.height);
    const stacks = slides.map((s) => s.modules.filter((m) => m.on));
    let last = performance.now();
    for (let level = 0; level < Math.max(...stacks.map((l) => l.length)); level++) {
      for (const [i, s] of slides.entries()) {
        const m = stacks[i][level];
        if (!m) continue;
        ctx.globalCompositeOperation = operation(m.blend, theme.dark);
        ctx.drawImage(renderLayer(s, m), (i * W - B) * k, 0, (W + 2 * B) * k, H * k);
        if (performance.now() - last < 30) continue;
        await new Promise((resolve) => { setTimeout(resolve); });
        if (!alive()) return null;
        last = performance.now();
      }
    }
    slides.forEach((s, i) => C.frameSlide(ctx, s, i * W, 1 / k));
    return out;
  };

  const FRAME_BUDGET = 12; // ms of rendering per animation frame

  /**
   * @param getBuffer () => p5.Graphics
   * @param onFrame   called after the buffer has changed
   */
  C.createEngine = function (getBuffer, onFrame) {
    let target = []; // resolved slides, newest request
    let theme = null;
    let shown = []; // per slide: layers currently composited
    let store = new Map(); // layer key -> canvas
    let raf = 0;
    let cursor = 0; // slide to continue from, so a long drag refreshes all in turn

    /** Only what a layer really depends on goes into its key. */
    function layerKey(s, m) {
      if (m.type === 'abstract') return C.abstractKey(s, m);
      const usesStamp = s.shape === 'stamp' || s.shape === 'hybrid', usesStar = s.shape === 'star' || s.shape === 'hybrid';
      return JSON.stringify([
        m.type, m.variant, m.seed, m.mask, s.W, s.H, s.seed, s.composition, s.zoom, s.att, s.lead.id, s.mixKey,
        s.pool.map((p) => p.id).join(), s.v, s.shape, s.tone, s.duo, s.theme.ground, s.theme.accents,
        usesStamp && s.stamp.join(''), usesStar && s.star, m.type === 'hud' && s.caption,
      ]);
    }

    function composite() {
      const pg = getBuffer(), ctx = pg.drawingContext;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = theme.ground;
      ctx.fillRect(0, 0, pg.width, pg.height);
      ctx.imageSmoothingEnabled = false;
      // Level by level, so neighbours interlock at the seams instead of the
      // right-hand slide always covering the left one.
      const ready = shown.filter(Boolean);
      const depth = Math.max(0, ...ready.map((s) => s.layers.length));
      for (let level = 0; level < depth; level++) {
        for (const s of ready) {
          const l = s.layers[level];
          if (!l) continue;
          ctx.globalCompositeOperation = operation(l.blend, theme.dark);
          ctx.drawImage(l.canvas, s.x - s.B, 0);
        }
      }
      for (const s of ready) C.frameSlide(ctx, s.slide, s.x);
      ctx.restore();
      onFrame();
    }

    /** Render missing layers until `deadline`. Returns true when all are done. */
    function work(deadline) {
      let changed = false;
      for (let n = 0, first = cursor; n < target.length; n++) {
        const i = (first + n) % target.length, t = target[i];
        if (shown[i] === t) continue;
        for (const l of t.layers) {
          if (l.canvas) continue;
          l.canvas = store.get(l.key);
          if (l.canvas) continue;
          if (performance.now() > deadline) {
            if (changed) composite();
            return false;
          }
          l.canvas = renderLayer(t.slide, l.module);
          store.set(l.key, l.canvas);
        }
        shown[i] = t; // swap a slide only once all its layers are ready
        cursor = i + 1;
        changed = true;
      }
      // Forget layers nothing uses any more.
      const live = new Set(target.flatMap((t) => t.all));
      for (const key of store.keys()) if (!live.has(key)) store.delete(key);
      composite();
      return true;
    }

    function tick() {
      raf = 0;
      if (!work(performance.now() + FRAME_BUDGET)) raf = requestAnimationFrame(tick);
    }

    return {
      /** Ask for a new state. Cheap: unchanged layers are reused. */
      request(slides, nextTheme) {
        theme = nextTheme;
        shown.length = Math.min(shown.length, slides.length);
        target = slides.map((s, i) => ({
          slide: s, x: i * s.W, B: s.B,
          all: s.modules.map((m) => layerKey(s, m)), // hidden layers stay cached
          layers: s.modules.filter((m) => m.on).map((m) => ({ key: layerKey(s, m), module: m, blend: m.blend, canvas: null })),
        }));
        // Panels that changed size cannot be shown until redrawn.
        const old = shown.find(Boolean);
        if (old && (old.slide.W !== slides[0].W || old.slide.H !== slides[0].H)) shown = [];
        if (!raf) raf = requestAnimationFrame(tick);
      },
      /** Finish everything now (before an export). */
      flush() {
        cancelAnimationFrame(raf);
        raf = 0;
        work(Infinity);
      },
      /** A finished slide and its visible layers, for exporting the parts. Call flush first. */
      parts: (i) => ({ slide: target[i].slide, layers: target[i].layers }),
      get busy() { return raf !== 0; },
    };
  };
})();
