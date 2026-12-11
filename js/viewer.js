/* viewer.js: on-screen preview. Panorama (zoom and pan) or one slide at a time. */
(function () {
  'use strict';
  const C = window.Carousel;
  const { clamp } = C;

  /**
   * @param p p5 instance whose main canvas is the viewport
   * @param o { getBuffer, getFormat: () => {w, h, count}, getInsets, onChange,
   *            onLayout(rects), onPlace(slide, x, y), overlay(ctx, rects) }
   */
  C.createViewer = function (p, o) {
    const view = { mode: 'pano', slide: 0, pos: 0, scale: 1, x: 0, y: 0, moved: false };
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    let anim = 0;

    function fitted(w, h) {
      const i = o.getInsets();
      const aw = p.width - i.left - i.right, ah = p.height - i.top - i.bottom;
      const scale = Math.max(0.01, Math.min(aw / w, ah / h));
      return { scale, x: i.left + (aw - w * scale) / 2, y: i.top + (ah - h * scale) / 2 };
    }

    view.fit = () => {
      const f = o.getFormat();
      Object.assign(view, fitted(f.w * f.count, f.h), { moved: false });
      o.onChange();
      p.redraw();
    };
    /** Refit after a resize, unless the user has framed something themselves. */
    view.relayout = () => (view.moved && view.mode === 'pano' ? p.redraw() : view.fit());

    view.setMode = (mode) => {
      view.mode = mode;
      view.pos = view.slide;
      o.onChange();
      p.redraw();
    };

    view.goTo = (slide) => {
      view.slide = clamp(slide, 0, o.getFormat().count - 1);
      o.onChange();
      cancelAnimationFrame(anim);
      const step = () => {
        const d = view.slide - view.pos;
        const done = calm.matches || view.mode === 'pano' || Math.abs(d) < 0.002;
        view.pos = done ? view.slide : view.pos + d * 0.22;
        p.redraw();
        if (!done) anim = requestAnimationFrame(step);
      };
      step();
    };

    function zoomAt(mx, my, factor) {
      const next = clamp(view.scale * factor, 0.02, 6), k = next / view.scale;
      view.x = mx - (mx - view.x) * k;
      view.y = my - (my - view.y) * k;
      view.scale = next;
      view.moved = true;
      o.onChange();
      p.redraw();
    }

    /** On-screen rectangle of every slide. */
    function rects() {
      const f = o.getFormat();
      if (view.mode === 'pano') {
        return Array.from({ length: f.count }, (_, i) =>
          ({ x: view.x + i * f.w * view.scale, y: view.y, w: f.w * view.scale, h: f.h * view.scale }));
      }
      const q = fitted(f.w, f.h), w = f.w * q.scale;
      return Array.from({ length: f.count }, (_, i) => ({ x: q.x + (i - view.pos) * w, y: q.y, w, h: f.h * q.scale }));
    }

    view.draw = () => {
      p.clear();
      const art = o.getBuffer();
      if (!art) return;
      const ctx = p.drawingContext, f = o.getFormat(), r = rects();
      ctx.save();
      ctx.imageSmoothingQuality = 'high';
      ctx.imageSmoothingEnabled = r[0].w < f.w; // true pixels when zoomed in
      if (view.mode === 'slide') {
        const q = fitted(f.w, f.h);
        ctx.beginPath();
        ctx.rect(q.x, q.y, f.w * q.scale, f.h * q.scale);
        ctx.clip();
      }
      ctx.drawImage(art.elt, r[0].x, r[0].y, r[0].w * f.count, r[0].h);
      o.overlay(ctx, r);
      ctx.restore();
      o.onLayout(r, view.mode);
    };

    // ---- Pointer input -----------------------------------------------------
    view.attach = (canvas) => {
      const pointers = new Map();
      let start = null;

      canvas.addEventListener('pointerdown', (e) => {
        if (e.button) return;
        canvas.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
        start = { x: e.offsetX, y: e.offsetY, pos: view.pos, dragged: pointers.size > 1 };
        cancelAnimationFrame(anim);
        if (document.activeElement) document.activeElement.blur();
      });

      canvas.addEventListener('pointermove', (e) => {
        const last = pointers.get(e.pointerId);
        if (!last) return;
        const now = { x: e.offsetX, y: e.offsetY };
        // A few pixels of wobble still count as a click.
        if (!start.dragged && Math.hypot(now.x - start.x, now.y - start.y) < 5) return;
        start.dragged = true;
        canvas.classList.add('dragging');
        if (view.mode === 'slide') {
          const count = o.getFormat().count;
          view.pos = clamp(start.pos - (now.x - start.x) / rects()[0].w, -0.15, count - 0.85);
        } else if (pointers.size === 2) { // pinch
          const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
          const before = Math.hypot(last.x - other.x, last.y - other.y) || 1;
          zoomAt(other.x, other.y, Math.hypot(now.x - other.x, now.y - other.y) / before);
        } else {
          view.x += now.x - last.x;
          view.y += now.y - last.y;
          if (!view.moved) { view.moved = true; o.onChange(); }
        }
        pointers.set(e.pointerId, now);
        p.redraw();
      });

      const release = (e) => {
        if (!pointers.delete(e.pointerId)) return;
        if (!pointers.size) canvas.classList.remove('dragging');
        if (!start.dragged && e.type === 'pointerup') {
          const all = rects();
          const hit = (q) => e.offsetX >= q.x && e.offsetX < q.x + q.w && e.offsetY >= q.y && e.offsetY < q.y + q.h;
          const i = view.mode === 'slide' ? (hit(all[view.slide]) ? view.slide : -1) : all.findIndex(hit);
          if (i >= 0) o.onPlace(i, (e.offsetX - all[i].x) / all[i].w, (e.offsetY - all[i].y) / all[i].h);
          return;
        }
        if (view.mode !== 'slide') return;
        const moved = view.pos - start.pos, from = Math.round(start.pos);
        view.goTo(Math.abs(moved) > 0.12 ? from + Math.sign(moved) * Math.max(1, Math.round(Math.abs(moved))) : from);
      };
      canvas.addEventListener('pointerup', release);
      canvas.addEventListener('pointercancel', release);

      let wheelLock = 0;
      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        if (view.mode === 'pano') {
          const d = e.deltaMode ? e.deltaY * 16 : e.deltaY;
          zoomAt(e.offsetX, e.offsetY, Math.exp(-clamp(d, -120, 120) * (e.ctrlKey ? 0.01 : 0.0025)));
          return;
        }
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (Math.abs(d) > 12 && e.timeStamp > wheelLock) {
          wheelLock = e.timeStamp + 450;
          view.goTo(view.slide + Math.sign(d));
        }
      }, { passive: false });
    };

    return view;
  };
})();
