/* viewer.ts: on-screen preview. Panorama (zoom and pan) or one slide at a time. */
import type { Stage } from './stage';
import type { Canvas, Ctx, Format, Point, Rect } from './types';
import { clamp } from './util';

interface ViewerOptions {
  getBuffer(): Canvas;
  getFormat(): Format;
  getInsets(): { top: number; left: number; bottom: number; right: number };
  onChange(): void;
  onLayout(rects: Rect[], mode: string): void;
  onPlace(slide: number, x: number, y: number): void; // a click, in fractions of the slide
  /** A press at (x, y) that may take hold of something: returns what to do while it moves. */
  grab(rects: Rect[], x: number, y: number): ((x: number, y: number) => void) | null;
  overlay(ctx: Ctx, rects: Rect[]): void;
}
export interface Viewer extends Point {
  mode: string; // 'pano' or 'slide'
  slide: number; // the selected one
  pos: number; // where the slide view is, also between slides
  scale: number;
  moved: boolean; // the user has framed the panorama themselves
  fit(): void;
  relayout(): void;
  setMode(mode: string): void;
  goTo(slide: number): void;
  draw(): void;
  slideAt(x: number, y: number): number; // the slide under a point of the window, or -1
  rects(): Rect[]; // where the slides are
  attach(canvas: Canvas): void;
}

/** @param stage the canvas that fills the window */
export function createViewer(stage: Stage, o: ViewerOptions) {
  const view = { mode: 'pano', slide: 0, pos: 0, scale: 1, x: 0, y: 0, moved: false } as Viewer;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  let anim = 0;

  function fitted(w: number, h: number) {
    const i = o.getInsets();
    const aw = stage.width - i.left - i.right, ah = stage.height - i.top - i.bottom;
    const scale = Math.max(0.01, Math.min(aw / w, ah / h));
    return { scale, x: i.left + (aw - w * scale) / 2, y: i.top + (ah - h * scale) / 2 };
  }

  view.fit = () => {
    const f = o.getFormat();
    Object.assign(view, fitted(f.w * f.count, f.h), { moved: false });
    o.onChange();
    stage.redraw();
  };
  /** Refit after a resize, unless the user has framed something themselves. */
  view.relayout = () => (view.moved && view.mode === 'pano' ? stage.redraw() : view.fit());

  view.setMode = (mode: string) => {
    view.mode = mode;
    view.pos = view.slide;
    o.onChange();
    stage.redraw();
  };

  view.goTo = (slide: number) => {
    view.slide = clamp(slide, 0, o.getFormat().count - 1);
    o.onChange();
    cancelAnimationFrame(anim);
    const step = () => {
      const d = view.slide - view.pos;
      const done = calm.matches || view.mode === 'pano' || Math.abs(d) < 0.002;
      view.pos = done ? view.slide : view.pos + d * 0.22;
      stage.redraw();
      if (!done) anim = requestAnimationFrame(step);
    };
    step();
  };

  function zoomAt(mx: number, my: number, factor: number) {
    const next = clamp(view.scale * factor, 0.02, 6), k = next / view.scale;
    view.x = mx - (mx - view.x) * k;
    view.y = my - (my - view.y) * k;
    view.scale = next;
    view.moved = true;
    o.onChange();
    stage.redraw();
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

  view.rects = rects;
  view.slideAt = (x, y) => {
    const all = rects(), hit = (q: Rect) => x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h;
    return view.mode === 'slide' ? (hit(all[view.slide]) ? view.slide : -1) : all.findIndex(hit);
  };

  view.draw = () => {
    stage.clear();
    const art = o.getBuffer();
    if (!art) return;
    const ctx = stage.ctx, f = o.getFormat(), r = rects();
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    ctx.imageSmoothingEnabled = r[0].w < f.w; // true pixels when zoomed in
    if (view.mode === 'slide') {
      const q = fitted(f.w, f.h);
      ctx.beginPath();
      ctx.rect(q.x, q.y, f.w * q.scale, f.h * q.scale);
      ctx.clip();
    }
    ctx.drawImage(art, r[0].x, r[0].y, r[0].w * f.count, r[0].h);
    o.overlay(ctx, r);
    ctx.restore();
    o.onLayout(r, view.mode);
  };

  // ---- Pointer input -----------------------------------------------------
  view.attach = (canvas: Canvas) => {
    const pointers = new Map<number, Point>();
    let held: ReturnType<ViewerOptions['grab']> = null;
    let start = { x: 0, y: 0, pos: 0, dragged: false };

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      start = { x: e.offsetX, y: e.offsetY, pos: view.pos, dragged: pointers.size > 1 };
      held = pointers.size > 1 ? null : o.grab(rects(), e.offsetX, e.offsetY);
      cancelAnimationFrame(anim);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });

    canvas.addEventListener('pointermove', (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const now = { x: e.offsetX, y: e.offsetY };
      // A few pixels of wobble still count as a click.
      if (!start.dragged && Math.hypot(now.x - start.x, now.y - start.y) < 5) return;
      start.dragged = true;
      canvas.classList.add('dragging');
      if (held) {
        held(now.x, now.y);
      } else if (view.mode === 'slide') {
        const count = o.getFormat().count;
        view.pos = clamp(start.pos - (now.x - start.x) / rects()[0].w, -0.15, count - 0.85);
      } else if (pointers.size === 2) { // pinch
        const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
        const before = Math.hypot(last.x - other.x, last.y - other.y) || 1;
        zoomAt(other.x, other.y, Math.hypot(now.x - other.x, now.y - other.y) / before);
      } else {
        view.x += now.x - last.x;
        view.y += now.y - last.y;
        if (!view.moved) { view.moved = true; o.onChange(); }
      }
      pointers.set(e.pointerId, now);
      stage.redraw();
    });

    const release = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return;
      if (!pointers.size) canvas.classList.remove('dragging');
      if (!start.dragged && e.type === 'pointerup') {
        const all = rects(), i = view.slideAt(e.offsetX, e.offsetY);
        if (i >= 0) o.onPlace(i, (e.offsetX - all[i].x) / all[i].w, (e.offsetY - all[i].y) / all[i].h);
        return;
      }
      if (view.mode !== 'slide' || held) return;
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
}
