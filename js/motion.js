/* motion.js: the artwork at any moment of a video. Everything runs in circles,
   so the last frame leads back into the first. */
(function () {
  'use strict';
  const C = window.Carousel;
  const TAU = Math.PI * 2;
  const TURN = 8; // seconds one round of the drift takes, roughly
  const TAKES = 3; // how many other versions of a collage layer a video uses

  /** Start and stop softly, with an even speed in between. */
  function ride(t) {
    const soft = 0.15, speed = 1 / (1 - soft);
    if (t < soft) return (speed * t * t) / (2 * soft);
    if (t > 1 - soft) return 1 - (speed * (1 - t) ** 2) / (2 * soft);
    return speed * (t - soft / 2);
  }

  /**
   * @param slides from C.resolveSlides
   * @param o { theme, res: slide pixels per drawn pixel, seconds, force: 0..1,
   *            slide: index to stay on, or null to travel past all of them,
   *            live: true to never wait for a collage layer (preview) }
   */
  C.createMotion = function (slides, { theme, res, seconds, force, slide, live }) {
    const { W, H, B } = slides[0];
    const canvas = C.makeCanvas(W / res, H / res), ctx = C.ctx2d(canvas);
    const scratch = C.makeCanvas((W + 2 * B) / res, H / res), masks = new Map();
    const stacks = slides.map((s) => s.modules.filter((m) => m.on));
    const turns = Math.max(1, Math.round(seconds / TURN));
    const beats = Math.round(seconds * force * 3); // moments when a collage layer changes

    // ---- Collage layers ----
    const layers = live ? new Map() : null, recent = live ? null : C.lru(40);
    const wanted = [];
    let timer = 0;
    function make(s, m, take) {
      const full = C.renderLayer(s, take ? { ...m, seed: C.rng(m.seed, `take ${take}`).int(0, 999999) } : m);
      if (res === 1) return full;
      const small = C.makeCanvas(scratch.width, scratch.height), p = C.ctx2d(small);
      p.imageSmoothingQuality = 'high';
      p.drawImage(full, 0, 0, small.width, small.height);
      return small;
    }
    function later() { // one layer at a time, between two frames
      timer = 0;
      const job = wanted.shift();
      if (!job) return;
      layers.set(job.key, make(job.s, job.m, job.take));
      timer = setTimeout(later, 10);
    }
    /** A collage layer; in a preview the version seen before until this one is ready. */
    function layer(s, level, m, take) {
      const key = `${s.index},${level},${take}`;
      if (!live) return recent(key, () => make(s, m, take));
      if (!layers.has(key)) {
        layers.set(key, null);
        wanted.push({ key, s, m, take });
        if (!timer) timer = setTimeout(later);
      }
      return layers.get(key) || layers.get(`${s.index},${level},0`);
    }

    /** Which version layer `n` of `total` shows after `beat` beats. Back to its own at the end. */
    function takeOf(n, total, shift, beat) {
      let seen = 0, more = false;
      for (let j = 1; j < beats; j++) {
        if ((j + shift) % total !== n) continue;
        if (j <= beat) seen++;
        else more = true;
      }
      return seen && more ? 1 + ((seen - 1) % TAKES) : 0;
    }

    function drawLayer(s, level, m, x, phase) {
      const plain = stacks[s.index].filter((q) => q.type !== 'abstract'), n = plain.indexOf(m), total = plain.length;
      const beat = Math.floor(phase * beats), take = takeOf(n, total, s.index, beat);
      const art = layer(s, level, m, take);
      if (!art) return;
      // Layers float by different amounts, which gives depth. They are drawn a
      // little larger, so their top and bottom never come into view.
      const r = C.rng(m.seed, 'drift'), way = r.range(0, TAU), amp = (force * W * 0.03 * (n + 1)) / total;
      const a = TAU * turns * phase, u = Math.sin(a) * amp, v = (1 - Math.cos(a)) * 0.5 * amp;
      const dx = u * Math.cos(way) - v * Math.sin(way), dy = u * Math.sin(way) + v * Math.cos(way);
      const k = 1 + (2.4 * amp) / H, w = (W + 2 * B) * k, h = H * k;
      const left = x + W / 2 - w / 2 + dx, top = H / 2 - h / 2 + dy;
      const fresh = beat > 0 && (beat + s.index) % total === n && (phase * beats - beat) * (seconds / beats) < 0.1;
      if (!fresh || !s.v.glitch) { ctx.drawImage(art, left / res, top / res, w / res, h / res); return; }
      // For a moment after a change the layer is torn into strips.
      const tear = C.rng(m.seed, `tear ${beat}`), size = Math.ceil(art.height / 9);
      for (let y = 0; y < art.height; y += size) {
        const part = Math.min(size, art.height - y);
        const push = tear.chance(0.5) ? tear.gauss() * W * 0.1 * s.v.glitch : 0;
        ctx.drawImage(art, 0, y, art.width, part, (left + push) / res, (top + (y / art.height) * h) / res, w / res, ((part / art.height) * h) / res);
      }
    }

    // ---- Frames ----
    /** @param phase 0..1 through the video */
    function draw(phase) {
      const camera = slide === null ? Math.round((ride(phase) * (slides.length - 1) * W) / res) * res : slide * W;
      const a = TAU * turns * phase, time = phase * seconds;
      const move = [Math.sin(a), 1 - Math.cos(a), force, force ? Math.floor(time * 8) : 0];
      const flicker = C.rng(Math.floor(time * 15), 'grain');
      const grain = force ? [flicker.int(0, 255), flicker.int(0, 255)] : [0, 0];
      ctx.globalCompositeOperation = 'source-over';
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = theme.ground;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const seen = slides.filter((s) => s.index * W - B < camera + W && (s.index + 1) * W + B > camera);
      for (let level = 0; level < Math.max(0, ...seen.map((s) => stacks[s.index].length)); level++) {
        for (const s of seen) { // level by level across the seams, as in the still
          const m = stacks[s.index][level], x = s.index * W - camera;
          if (!m) continue;
          if (m.type === 'abstract') {
            // Only the columns that show: of a neighbour, just its bleed.
            const span = [Math.max(0, B - x) / res, Math.min(W + 2 * B, W + B - x) / res];
            C.frameAbstract(scratch, s, m, { move, res, span, grain, masks });
            ctx.globalCompositeOperation = 'source-over';
            ctx.drawImage(scratch, (x - B) / res, 0);
          } else {
            ctx.globalCompositeOperation = C.blendOperation(m.blend, theme.dark);
            drawLayer(s, level, m, x, phase);
          }
        }
      }
      for (const s of seen) C.frameSlide(ctx, s, s.index * W - camera, res);
    }
    return { canvas, draw, stop() { clearTimeout(timer); wanted.length = 0; } };
  };
})();
