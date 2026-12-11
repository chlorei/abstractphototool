/* main.ts: application state, controls and shortcuts. */
import type { Ctx, Doc, Labels, Photo, PhotoRef, PhotoSource, Rect, Roles, Shared, Slide, Style, Values } from './types';
import { $, outputOf, reason } from './dom';
import { createStage } from './stage';
import { GROUNDS, ROLES, SLIDERS, clampCount, copySlide as twinSlide, dealLeads, insertSlide, moveSlide, removeSlide, mutate as mutateDoc, mutateStyle, newDoc, randomModule, reroll as rerollDoc, resizeDoc, resolveSlides, resolveTheme, setLock, upgradeDoc } from './architecture';
import { FORMATS, clamp, count, cover, ctx2d, makeCanvas, newId, photosText, rng } from './util';
import { STYLES, applyStyle, applyTaste, captureStyle, loadList, saveList } from './styles';
import { COMPOSITIONS, autoFocus, paletteOf } from './context';
import { INKS, LOOKS, MODES, canAbstract } from './abstract';
import { FRAMES } from './frame';
import { type Shelf, setupVariants } from './variants';
import { BLENDS, createEngine, renderPreview } from './engine';
import { SHAPES, makeRune } from './shapes';
import { MASKS, MODULES } from './modules';
import { setupFolderPicker } from './folder';
import { MAX_PHOTOS, isImageFile, loadFiles } from './photos';
import { download, downloadImages, exportImages, revealImages, saveImages as writeImages, slideImage } from './export';
import { setupFeed } from './feed';
import { setupVideo } from './video';
import { setupProjectBrowser } from './projects';
import { isProjectFile, packProject, unpackProject } from './projectfile';
import { type ProjectFile, advice, connect, photoSource, store } from './store';
import { createViewer } from './viewer';
import { makePlaceholders } from './placeholders';

// The open project. Switching projects swaps these four; see openSession.
let doc = newDoc();
let photos: Photo[] = [];
let roles: Roles = {};
let history: string[] = [];
let scope = 'all'; // which slides the sliders change
let mirror = true; // stamp pad
let fileType = 'png'; // the chosen export type; layers are always PNG
let exporting = false, loading = false;

const dice = () => rng(Math.floor(Math.random() * 2 ** 32));
const format = () => ({ ...FORMATS[doc.format], count: doc.count });
const active = () => doc.slides[view.slide];
const setStatus = (text: string) => { $('status').textContent = text; };

// ==========================================================================
// State changes
// ==========================================================================
let lastKey: string | null = null, lastTime = 0;
/**
 * Every change goes through here, which makes it undoable. Rapid edits that
 * share a `key` (dragging one slider) collapse into a single undo step.
 */
function edit(key: string | null, fn: () => void) {
  const now = performance.now();
  if (!key || key !== lastKey || now - lastTime > 900) {
    history.push(JSON.stringify(doc));
    if (history.length > 80) history.shift();
  }
  lastKey = key;
  lastTime = now;
  fn();
  refresh();
  touch();
}

function undo() {
  const last = history.pop();
  if (!last) return;
  lastKey = null;
  doc = JSON.parse(last);
  const ids = new Set(photos.map((p) => p.id)); // photos may have been removed since
  const lost = doc.slides.flatMap((s, i) => (ids.has(s.lead!) ? [] : [i]));
  if (lost.length) dealLeads(doc, photos, roles, dice(), lost);
  setStatus('');
  refresh();
  touch();
}

let ownStyles: Style[] = []; // saved by the user, shown after STYLES
const allStyles = () => [...STYLES, ...ownStyles];
let taste: Style[] = []; // variants the user liked: styles with an id
const TASTE_LIMIT = 60;

/** Give a document a new look; now and then one close to what the user liked. */
function renew(d: Doc) {
  const r = dice();
  if (d.mine) { mutateStyle(d, allStyles(), photos, roles, r); return; }
  mutateDoc(d, photos, roles, r);
  const liked = taste.filter((t) => t.mode === d.mode);
  if (liked.length && r.chance(Math.min(0.5, 0.15 + liked.length * 0.05))) applyTaste(d, r.pick(liked), r);
}
const mutate = () => edit(null, () => renew(doc));
const reroll = () => edit(null, () => rerollDoc(doc, dice()));

function mutateOne(i: number) {
  if (doc.slides[i].locked) return;
  edit(null, () => {
    // Hold every other slide still by treating it as locked for a moment.
    const held = doc.slides.map((s) => s.locked);
    doc.slides.forEach((s, k) => { if (k !== i) s.locked = s.locked || ({} as Shared); });
    mutateDoc(doc, photos, roles, dice(), i);
    doc.slides.forEach((s, k) => { if (k !== i) s.locked = held[k]; });
  });
}

function toggleLock(i: number) {
  const s = doc.slides[i];
  edit(null, () => setLock(doc, s, photos, roles, !s.locked));
  setStatus(s.locked ? `Слайд ${i + 1} закреплён: новые варианты и ползунки его не тронут.` : `Слайд ${i + 1} откреплён.`);
}

/** Change which slides there are; `fn` returns the one to select. */
function arrange(fn: () => number) {
  edit(null, () => { view.slide = view.pos = fn(); });
}
const addSlide = (i: number) => arrange(() => insertSlide(doc, i + 1, photos, roles, dice()));

/** Make photos lead: the first on slide `i`, the others on the ones after it. */
function placeLeads(i: number, ids: string[]) {
  const free = doc.slides.slice(i).filter((s) => !s.locked);
  if (doc.slides[i].locked) return setStatus('Этот слайд закреплён.');
  edit(null, () => {
    view.slide = i;
    if (view.mode === 'slide') view.pos = i;
    ids.slice(0, free.length).forEach((id, k) => Object.assign(free[k], { lead: id, pinned: true }));
  });
}

/** Bring the slide's photo closer or push it away. */
function zoomPhoto(factor: number) {
  const s = active(), next = clamp(Math.round(s.zoom * factor * 100) / 100, 1, MAX_ZOOM);
  if (next !== s.zoom && !s.locked) edit(`zoom${view.slide}`, () => { s.zoom = next; });
}
const MAX_ZOOM = 4;

function placeFocus(i: number, x: number, y: number) {
  const changed = view.slide !== i;
  view.slide = i;
  if (view.mode === 'slide') view.pos = i;
  if (doc.slides[i].locked) {
    setStatus(`Слайд ${i + 1} закреплён. Открепи его, чтобы сдвинуть центр.`);
    if (changed) refresh();
    return;
  }
  edit(null, () => { doc.slides[i].att = { x, y }; });
}

function selectSlide(i: number) {
  view.goTo(i);
  syncAll();
}

// ==========================================================================
// Rendering
// ==========================================================================
function refresh() {
  clampCount(doc);
  resizeDoc(doc, photos, roles, dice());
  view.slide = Math.min(view.slide, doc.count - 1);
  const f = format(), w = f.w * f.count;
  if (buffer.width !== w || buffer.height !== f.h) {
    buffer.width = w;
    buffer.height = f.h;
    view.pos = view.slide;
    view.fit();
  }
  const theme = resolveTheme(doc, photos), slides = resolveSlides(doc, photos, roles, theme);
  // Keep large copies of the photos in use, unless there are too many for memory.
  const cast = new Set(slides.flatMap((s) => s.cast)), leads = new Set(slides.map((s) => s.lead));
  photos.forEach((p) => { if (!(cast.size <= 20 ? cast : leads).has(p)) p.trim(); });
  engine.request(slides, theme);
  syncAll();
}

/** Where a slide's focal point is, in fractions of it. */
function focusOf(s: Slide) {
  if (s.att) return s.att;
  const { w, h } = FORMATS[doc.format], B = Math.round(Math.min(200, w * 0.16));
  const auto = autoFocus(photos.find((p) => p.id === s.lead) || photos[0], w, h, B, s.zoom);
  return { x: auto.x / w, y: auto.y / h };
}

/** Take hold of a focal point to drag it. */
function grabFocus(rects: Rect[], x: number, y: number) {
  if (!$('show-focus').checked) return null;
  const i = doc.slides.findIndex((s, k) => {
    const q = focusOf(s), r = rects[k];
    return !s.locked && (view.mode === 'pano' || k === view.slide) && Math.hypot(r.x + q.x * r.w - x, r.y + q.y * r.h - y) < 16;
  });
  if (i < 0) return null;
  lastKey = null; // each drag is its own undo step
  return (px: number, py: number) => {
    const r = rects[i];
    edit(`focus${i}`, () => {
      view.slide = i;
      doc.slides[i].att = { x: clamp((px - r.x) / r.w), y: clamp((py - r.y) / r.h) };
    });
  };
}

/** Focal points, drawn on the preview only. */
function drawOverlay(ctx: Ctx, rects: Rect[]) {
  if (!$('show-focus').checked) return;
  doc.slides.forEach((s, i) => {
    if (view.mode === 'slide' && i !== view.slide) return;
    const q = focusOf(s), r = rects[i];
    if (!r) return;
    const x = Math.round(r.x + q.x * r.w) + 0.5, y = Math.round(r.y + q.y * r.h) + 0.5;
    const size = s.att ? 9 : 5;
    for (const [colour, width] of [['rgba(0,0,0,.75)', 4], [s.att ? '#8fd0ff' : '#fff', 1.5]] as const) {
      ctx.strokeStyle = colour;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(x, y, size, 0, 7);
      ctx.stroke();
    }
  });
}

// ==========================================================================
// Controls: build once
// ==========================================================================
type Props<T> = Partial<Omit<T, 'dataset'>> & { dataset?: Record<string, string | number> };
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) {
  const { dataset, ...rest } = props;
  const node: HTMLElement = Object.assign(document.createElement(tag) as HTMLElement, rest);
  Object.assign(node.dataset, dataset);
  if (node instanceof HTMLButtonElement) node.type = 'button';
  node.append(...children);
  return node as HTMLElementTagNameMap[K];
}
const pressed = (node: Element, on: unknown) => node.setAttribute('aria-pressed', String(!!on));
const childrenOf = <T extends HTMLElement>(node: HTMLElement) => [...node.children] as T[];
const options = (map: Labels) => Object.entries(map).map(([value, label]) => el('option', { value, textContent: label }));
const labels = (map: Record<string, { label: string }>): Labels => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.label]));

function thumb(photo: Photo, size: number) {
  const c = makeCanvas(size * 2, size * 2), ctx = ctx2d(c);
  const m = cover(photo.rawFragment, { x: 0, y: 0, w: size, h: size }, photo.info.focus);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo.rawFragment, m.sx, m.sy, m.sw, m.sh, 0, 0, c.width, c.height);
  return c;
}

let showTab: (name: string) => void;
function buildTabs() {
  const names = ['slide', 'photos', 'canvas', 'shapes'];
  const show = (name: string, focus = false) => names.forEach((n) => {
    const on = n === name;
    $(`tab-${n}`).setAttribute('aria-selected', String(on));
    $(`tab-${n}`).tabIndex = on ? 0 : -1;
    $(`panel-${n}`).hidden = !on;
    if (on && focus) $(`tab-${n}`).focus();
  });
  showTab = show;
  names.forEach((n) => {
    $(`tab-${n}`).addEventListener('click', () => show(n));
    $(`tab-${n}`).addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      e.stopPropagation();
      const open = names.filter((q) => !$(`tab-${q}`).hidden);
      show(open[(open.indexOf(n) + d + open.length) % open.length], true);
    });
  });
  show('slide');
}

/** Set slider values on all unlocked slides or on the selected one. */
function setValues(values: Values) {
  if (scope === 'one') { Object.assign(active().over, values); return; }
  Object.assign(doc.values, values);
  doc.slides.forEach((s) => { if (!s.locked) for (const k in values) delete s.over[k]; });
}

function buildModes() {
  for (const [key, label] of Object.entries(MODES)) {
    const b = el('button', { dataset: { key } }, label);
    b.addEventListener('click', () => {
      if (doc.mode === key) return;
      edit(null, () => { doc.mode = key; });
      const held = doc.slides.filter((s) => s.locked).length;
      setStatus(key !== 'collage' && !canAbstract() ? 'Этот браузер не умеет рисовать абстракцию. Попробуй Chrome или Safari с включённым аппаратным ускорением.'
        : held ? `Закреплённые слайды (${held}) остались в прежнем режиме.` : '');
    });
    $('modes').append(b);
  }
  for (const [key, { label, values }] of Object.entries(LOOKS)) {
    const b = el('button', { dataset: { key } }, label);
    b.addEventListener('click', () => edit(null, () => setValues(values)));
    $('looks').append(b);
  }
  $('frame').append(...options(FRAMES));
  $('frame').addEventListener('change', () => edit(null, () => { doc.frame = $('frame').value; }));
  $('inks').append(...options(labels(INKS)));
  $('inks').addEventListener('change', () => edit(null, () => { doc.inks = $('inks').value; }));
}

// ---- Page of variants ----
function bindVariants() {
  const aspect = () => { const f = format(); return (f.w * f.count) / f.h; };
  setupVariants({
    session: () => current!,
    key: () => JSON.stringify([doc.mode, doc.mine, doc.format, doc.count, doc.slides.map((s) => !!s.locked), photos.map((p) => p.id)]),
    aspect,
    make() {
      const d = JSON.parse(JSON.stringify(doc));
      renew(d);
      return d;
    },
    draw(d, width, alive) {
      const theme = resolveTheme(d, photos);
      return renderPreview(resolveSlides(d, photos, roles, theme), theme, width, alive);
    },
    choose: (d) => edit(null, () => {
      doc = JSON.parse(JSON.stringify(d));
      replaceLost();
    }),
    async like(item, liked) {
      const rest = taste.filter((t) => t.id !== item.id);
      const next = liked ? [...rest, { ...captureStyle(item.doc, 'like'), id: item.id }].slice(-TASTE_LIMIT) : rest;
      await saveList('taste', next);
      taste = next;
    },
    likes: () => taste.length,
    async forget() {
      await saveList('taste', []);
      taste = [];
    },
    closed: refresh, // lets go of large photo copies made for the previews
  });
}

/** Sections of the panel stay the way the user left them. */
function bindSections() {
  let open: Record<string, boolean> = {};
  try { open = JSON.parse(localStorage.getItem('collage-sections')!) || {}; } catch { /* all closed */ }
  for (const d of document.querySelectorAll<HTMLDetailsElement>('#hud details')) {
    d.open = !!open[d.id];
    d.addEventListener('toggle', () => {
      open[d.id] = d.open;
      try { localStorage.setItem('collage-sections', JSON.stringify(open)); } catch { /* private browsing */ }
    });
  }
}

function buildStyles() {
  $('style-save').addEventListener('click', saveStyle);
  $('style-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveStyle(); });
  $('style-name').addEventListener('keydown', (e) => { if (e.key === 'Escape') $('style-form').hidden = true; });
  $('mine').addEventListener('change', () => edit(null, () => { doc.mine = $('mine').checked; }));
  showStyles();
}

function showStyles() {
  const use = (style: Style) => {
    const b = el('button', { title: style.name }, style.name);
    b.addEventListener('click', () => {
      edit(null, () => applyStyle(doc, style, dice()));
      setStatus(doc.slides.some((s) => s.locked) ? `Стиль «${style.name}», кроме закреплённых слайдов.` : `Стиль «${style.name}»`);
    });
    return b;
  };
  $('styles').replaceChildren(...STYLES.map(use), ...ownStyles.map((style) => {
    const remove = el('button', { title: `Удалить ${style.name}`, ariaLabel: `Удалить ${style.name}` }, '×');
    remove.addEventListener('click', () => {
      if (remove.className) { keepStyles(ownStyles.filter((s) => s !== style), `Стиль «${style.name}» удалён.`); return; }
      remove.className = 'sure'; // the second click confirms
      remove.textContent = 'Точно?';
      setTimeout(() => { remove.className = ''; remove.textContent = '×'; }, 3500);
    });
    return el('div', { className: 'own' }, use(style), remove);
  }));
  const add = el('button', { title: 'Сохранить то, что сейчас на экране, как стиль' }, '+ Свой');
  add.addEventListener('click', () => {
    $('style-form').hidden = !$('style-form').hidden;
    if (!$('style-form').hidden) $('style-name').focus();
  });
  $('styles').append(add);
}

async function keepStyles(list: Style[], message: string) {
  try {
    await saveList('styles', list);
    ownStyles = list;
    showStyles();
    setStatus(message);
    return true;
  } catch (err) {
    console.error(err);
    setStatus(`Стили не сохранились: ${reason(err)}.${advice()}`);
    return false;
  }
}

async function saveStyle() {
  const typed = $('style-name').value.trim();
  let n = ownStyles.length + 1;
  while (ownStyles.some((s) => s.name === `Стиль ${n}`)) n++;
  const name = typed || `Стиль ${n}`, style = captureStyle(doc, name);
  // "Only slide" may differ from the rest; what is on screen for it is what gets saved.
  if (scope === 'one') Object.assign(style.values, active().locked?.values || active().over);
  const at = ownStyles.findIndex((s) => s.name === name);
  const saved = await keepStyles(at < 0 ? [...ownStyles, style] : ownStyles.map((s, i) => (i === at ? style : s)),
    at < 0 ? `Стиль «${name}» сохранён.` : `Стиль «${name}» обновлён.`);
  if (saved) { $('style-name').value = ''; $('style-form').hidden = true; }
}

function buildSliders() {
  for (const [key, def] of Object.entries(SLIDERS)) {
    const input = el('input', { type: 'range', min: String(def.min), max: String(def.max), id: `v-${key}` });
    input.addEventListener('input', () => edit(`slider-${key}-${scope}`, () => setValues({ [key]: +input.value })));
    $(`sliders-${def.group}`).append(el('label', { className: 'slide' }, def.label, input, el('output')));
  }
}

function buildPad() {
  let drawing: number | null = null; // 1 to fill, 0 to erase
  /** The pad cell under an event, if any. */
  const cellOf = (node: EventTarget | null) => (node instanceof HTMLElement && node.dataset.i !== undefined ? +node.dataset.i : null);
  const paint = (i: number) => edit('pad', () => {
    const x = i % 12, y = i - x;
    doc.stamp[i] = drawing!;
    if (mirror) doc.stamp[y + 11 - x] = drawing!;
  });
  for (let i = 0; i < 144; i++) {
    const cell = el('button', { ariaLabel: `Ряд ${Math.floor(i / 12) + 1}, столбец ${(i % 12) + 1}`, dataset: { i } });
    cell.addEventListener('click', (e) => { // keyboard only; pointers are handled below
      if (e.detail) return;
      drawing = doc.stamp[i] ? 0 : 1;
      paint(i);
      drawing = null;
    });
    $('pad').append(cell);
  }
  $('pad').addEventListener('pointerdown', (e) => {
    const i = cellOf(e.target);
    if (i === null) return;
    $('pad').setPointerCapture(e.pointerId);
    drawing = doc.stamp[i] ? 0 : 1;
    lastKey = null; // each stroke is its own undo step
    paint(i);
  });
  $('pad').addEventListener('pointermove', (e) => {
    if (drawing === null) return;
    const i = cellOf(document.elementFromPoint(e.clientX, e.clientY));
    if (i !== null && doc.stamp[i] !== drawing) paint(i);
  });
  const stop = () => { drawing = null; };
  $('pad').addEventListener('pointerup', stop);
  $('pad').addEventListener('pointercancel', stop);

  $('pad-mirror').addEventListener('click', () => { mirror = !mirror; pressed($('pad-mirror'), mirror); });
  $('pad-clear').addEventListener('click', () => edit(null, () => doc.stamp.fill(0)));
  $('pad-random').addEventListener('click', () => edit(null, () => {
    const r = dice();
    let rune;
    do rune = makeRune(r); while (rune.n !== 12);
    doc.stamp = Array.from(rune.bits!);
  }));
  $('pad-use').addEventListener('click', () => {
    if (active().locked) return setStatus('Этот слайд закреплён.');
    edit(null, () => {
      active().shape = 'stamp';
      const list = active().modules;
      // Make sure something on the slide actually draws shapes.
      if (!list.some((m) => m.on && (m.type === 'network' || m.mask === 'shape' || m.variant === 'swarm' || m.variant === 'window'))) {
        if (list.length >= 4) list.pop();
        list.push({ ...randomModule(dice(), 'drift'), variant: 'swarm', blend: 'normal', mask: 'none' });
      }
    });
  });
}

/** The tools under the selected slide. */
function bindSlideTools() {
  const on = (id: 'slide-left' | 'slide-right' | 'slide-copy' | 'slide-add' | 'slide-remove' | 'slide-fresh' | 'photo-smaller' | 'photo-bigger', fn: (i: number) => void) =>
    $(id).addEventListener('click', () => fn(view.slide));
  on('slide-left', (i) => arrange(() => moveSlide(doc, i, i - 1)));
  on('slide-right', (i) => arrange(() => moveSlide(doc, i, i + 1)));
  on('slide-copy', (i) => arrange(() => twinSlide(doc, i)));
  on('slide-add', addSlide);
  on('slide-remove', (i) => arrange(() => removeSlide(doc, i)));
  on('slide-fresh', mutateOne);
  on('photo-smaller', () => zoomPhoto(1 / 1.15));
  on('photo-bigger', () => zoomPhoto(1.15));
}

function bindControls() {
  bindSlideTools();
  buildTabs();
  buildStyles();
  buildModes();
  buildSliders();
  buildPad();

  $('mutate').addEventListener('click', mutate);
  $('reroll').addEventListener('click', reroll);
  $('undo').addEventListener('click', undo);
  $('scope-all').addEventListener('click', () => { scope = 'all'; syncAll(); });
  $('scope-one').addEventListener('click', () => { scope = 'one'; syncAll(); });

  // ---- Slide ----
  $('slide-mutate').addEventListener('click', () => mutateOne(view.slide));
  $('slide-lock').addEventListener('click', () => toggleLock(view.slide));
  $('shape').append(...options(SHAPES));
  $('composition').append(...options(COMPOSITIONS));
  $('shape').addEventListener('change', () => edit(null, () => { active().shape = $('shape').value; }));
  $('composition').addEventListener('change', () => edit(null, () => { active().composition = $('composition').value; }));
  const cycleLead = (d: number) => edit(null, () => {
    const s = active(), at = photos.findIndex((p) => p.id === s.lead);
    s.lead = photos[(at + d + photos.length) % photos.length].id;
  });
  $('lead-prev').addEventListener('click', () => cycleLead(-1));
  $('lead-next').addEventListener('click', () => cycleLead(1));
  $('photo-prev').addEventListener('click', () => cycleLead(-1));
  $('photo-next').addEventListener('click', () => cycleLead(1));
  $('lead-pin').addEventListener('click', () => edit(null, () => { active().pinned = !active().pinned; }));
  $('focus-reset').addEventListener('click', () => edit(null, () => { active().att = null; }));
  $('add-module').append(el('option', { value: '', textContent: 'Добавить слой' }), ...options(labels(MODULES)));
  $('add-module').addEventListener('change', () => {
    const type = $('add-module').value;
    $('add-module').value = '';
    if (type) edit(null, () => { active().modules.push(randomModule(dice(), type)); });
  });

  // ---- Canvas ----
  $('format').append(...options(labels(FORMATS)));
  $('format').addEventListener('change', () => edit(null, () => {
    doc.format = $('format').value;
    doc.count = FORMATS[doc.format].count;
  }));
  $('fewer').addEventListener('click', () => edit(null, () => { doc.count--; }));
  $('more').addEventListener('click', () => edit(null, () => { doc.count++; }));
  for (const [key, g] of Object.entries(GROUNDS)) {
    const b = el('button', { title: g.label, ariaLabel: g.label, dataset: { key } });
    b.addEventListener('click', () => edit(null, () => { doc.ground = key; }));
    $('grounds').append(b);
  }
  const duo = () => { doc.duo = $('duo-on').checked ? { ink: $('duo-ink').value, paper: $('duo-paper').value } : null; };
  $('duo-on').addEventListener('change', () => edit(null, duo));
  for (const id of ['duo-ink', 'duo-paper'] as const) {
    $(id).addEventListener('input', () => edit(id, () => { $('duo-on').checked = true; duo(); }));
  }
  $('tone').addEventListener('change', () => edit(null, () => { doc.tone = $('tone').checked; }));
  $('show-focus').addEventListener('change', () => stage.redraw());
  $('caption').addEventListener('input', () => edit('caption', () => { doc.caption = $('caption').value; }));

  // ---- Shapes ----
  $('star-points').addEventListener('input', () => edit('points', () => { doc.star.points = +$('star-points').value; }));
  $('star-inner').addEventListener('input', () => edit('inner', () => { doc.star.inner = +$('star-inner').value / 100; }));

  // ---- Photos ----
  $('upload').addEventListener('click', () => $('files').click());
  for (const id of ['files', 'directory'] as const) {
    $(id).addEventListener('change', () => {
      addFiles([...$(id).files!]);
      $(id).value = ''; // allow choosing the same files again
    });
  }
  setupFolderPicker(() => MAX_PHOTOS - photos.filter((p) => !p.isPlaceholder).length, addFiles);

  // ---- Output and view ----
  try {
    const { what, type } = JSON.parse(localStorage.getItem('collage-save')!) || {};
    for (const [id, value] of [['save-what', what], ['save-type', type]] as const) {
      if ([...$(id).options].some((o) => o.value === value)) $(id).value = value;
    }
  } catch { /* keep the defaults */ }
  fileType = $('save-type').value;
  for (const id of ['save-what', 'save-type'] as const) {
    $(id).addEventListener('change', () => {
      if (id === 'save-type') fileType = $(id).value;
      try {
        localStorage.setItem('collage-save', JSON.stringify({ what: $('save-what').value, type: fileType }));
      } catch { /* private browsing */ }
      syncAll();
    });
  }
  $('save').addEventListener('click', saveImages);
  $('copy').addEventListener('click', copySlide);
  $('reveal').addEventListener('click', async () => {
    try {
      await revealImages(fileName(current!.name));
    } catch (err) {
      setStatus(/404/.test(reason(err)) ? 'Из этого проекта пока ничего не сохранено.' : `Папка не открылась: ${reason(err)}`);
    }
  });
  $('hide').addEventListener('click', toggleHud);
  $('show').addEventListener('click', toggleHud);
  $('view-pano').addEventListener('click', () => view.setMode('pano'));
  $('view-slide').addEventListener('click', () => view.setMode('slide'));
  $('prev').addEventListener('click', () => selectSlide(view.slide - 1));
  $('next').addEventListener('click', () => selectSlide(view.slide + 1));
  $('fit').addEventListener('click', view.fit);
  setupFeed(() => {
    engine.flush();
    const f = format(), c = makeCanvas(f.w, f.h);
    ctx2d(c).drawImage(buffer, 0, 0);
    return c;
  });
  bindVariants();
  setupVideo({
    state: () => ({ doc, photos, roles, slide: view.slide, project: fileName(current!.name) }),
    ready: () => !exporting && !loading && !!current,
    closed: refresh,
  });
  bindSections();
  bindProjects();
  bindKeys();
  bindDrop();
}

function bindKeys() {
  addEventListener('keydown', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyS' && !e.shiftKey && !e.altKey) {
      e.preventDefault(); // never the browser's own "save page"
      if (!e.repeat && !document.querySelector('dialog[open]')) saveImages();
      return;
    }
    const typing = t?.matches('input[type=text], select');
    if (document.querySelector('dialog[open]') || typing || $('hud').inert) return;
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === 'Space') {
      // Keyboard users keep Space on a focused control; after a mouse click
      // the shortcut still rerolls.
      if (t?.matches('button:focus-visible, input[type=checkbox]:focus-visible')) return;
      e.preventDefault();
      if (!e.repeat) reroll();
    } else if (e.repeat) {
      return;
    } else if (e.code === 'KeyM') mutate(); // physical keys, so Cyrillic layouts work
    else if (e.code === 'KeyV') $('variants-open').click();
    else if (e.code === 'KeyR') $('video-open').click();
    else if (e.code === 'KeyH') toggleHud();
    else if (e.code === 'KeyL') toggleLock(view.slide);
    else if (!t?.matches('input[type=range]')) {
      if (e.key === 'ArrowLeft') selectSlide(view.slide - 1);
      if (e.key === 'ArrowRight') selectSlide(view.slide + 1);
    }
  });
  // A clicked button would otherwise also fire its click on Space release.
  addEventListener('keyup', (e) => {
    if (e.code === 'Space' && e.target instanceof Element && e.target.matches('button:not(:focus-visible)')) e.preventDefault();
  });
}

// ==========================================================================
// Controls: reflect state
// ==========================================================================
function syncAll() {
  const s = active(), n = view.slide + 1, locked = !!s.locked;
  $('undo').disabled = !history.length;

  // Mode: only the controls that do something are shown
  for (const b of childrenOf($('modes'))) pressed(b, b.dataset.key === doc.mode);
  for (const node of document.querySelectorAll<HTMLElement>('[data-for]')) node.hidden = doc.mode !== 'mixed' && node.dataset.for !== doc.mode;
  if ($('tab-shapes').hidden && $('tab-shapes').getAttribute('aria-selected') === 'true') showTab('slide');

  // Sliders
  pressed($('scope-all'), scope === 'all');
  pressed($('scope-one'), scope === 'one');
  $('scope-one').textContent = `Только слайд ${n}`;
  const values = scope === 'one' ? (s.locked?.values || { ...doc.values, ...s.over }) : doc.values;
  for (const [key, def] of Object.entries(SLIDERS)) {
    const input = $(`v-${key}`);
    values[key] ??= doc.values[key]; // locked by an older version
    input.value = String(values[key]);
    input.disabled = scope === 'one' && locked;
    outputOf(input).textContent = def.show ? String(def.show(values[key])) : `${values[key]}${def.unit === '%' ? '%' : ''}`;
    input.parentElement!.classList.toggle('own', scope === 'one' && key in s.over);
  }

  for (const b of childrenOf<HTMLButtonElement>($('looks'))) {
    const look = LOOKS[b.dataset.key!].values;
    pressed(b, Object.keys(look).every((k) => look[k] === values[k]));
    b.disabled = scope === 'one' && locked;
  }
  $('frame').value = FRAMES[doc.frame] ? doc.frame : 'none';
  $('sliders-frame').hidden = doc.frame === 'none';
  $('inks').value = doc.inks;
  $('mine').checked = !!doc.mine;

  // Slide inspector
  $('slide-title').textContent = `Слайд ${n}`;
  $('slide-lock').textContent = locked ? 'Закреплён' : 'Закрепить';
  pressed($('slide-lock'), locked);
  $('slide-mutate').disabled = $('slide-fresh').disabled = locked;
  $('photo-prev').disabled = $('photo-next').disabled = locked || photos.length < 2;
  $('photo-smaller').disabled = locked || s.zoom <= 1;
  $('photo-bigger').disabled = locked || s.zoom >= MAX_ZOOM;
  $('slide-left').disabled = view.slide === 0;
  $('slide-right').disabled = view.slide === doc.count - 1;
  $('slide-add').disabled = $('slide-copy').disabled = doc.count >= FORMATS[doc.format].max;
  $('slide-remove').disabled = doc.count <= 1;
  $('inspector').disabled = locked;
  $('shape').value = s.shape;
  $('composition').value = s.composition;
  pressed($('lead-pin'), s.pinned);
  $('focus-reset').disabled = !s.att;
  const lead = photos.find((p) => p.id === s.lead) || photos[0];
  lead.small = lead.small || thumb(lead, 40);
  $('lead-thumb').replaceChildren(lead.small);
  syncStack(s);

  // Canvas
  const f = FORMATS[doc.format];
  $('format').value = doc.format;
  $('count').textContent = String(doc.count);
  $('fewer').disabled = doc.count <= 1;
  $('more').disabled = doc.count >= f.max;
  const pastel = paletteOf(photos).pastel;
  for (const b of childrenOf($('grounds'))) {
    b.style.background = GROUNDS[b.dataset.key!].hex || pastel;
    pressed(b, b.dataset.key === doc.ground);
  }
  $('duo-on').checked = !!doc.duo;
  if (doc.duo) { $('duo-ink').value = doc.duo.ink; $('duo-paper').value = doc.duo.paper!; }
  $('tone').checked = doc.tone;
  if (document.activeElement !== $('caption')) $('caption').value = doc.caption;

  // Shapes
  [...$('pad').children].forEach((c, i) => pressed(c, doc.stamp[i]));
  $('pad-use').textContent = `Поставить штамп на слайд ${n}`;
  $('star-points').value = String(doc.star.points);
  outputOf($('star-points')).textContent = String(doc.star.points);
  $('star-inner').value = String(Math.round(doc.star.inner * 100));
  outputOf($('star-inner')).textContent = `${Math.round(doc.star.inner * 100)}%`;

  const names: Labels = { slide: `Только слайд ${n}`, photos: `Фото со слайда ${n}`, versions: `Слайд ${n} из каждого фото`, layers: `Слои слайда ${n}` };
  for (const o of $('save-what').options) if (names[o.value]) o.textContent = names[o.value];
  // Layers are transparent, which JPG cannot store.
  $('save-type').disabled = $('save-what').value === 'layers';
  $('save-type').value = $('save-type').disabled ? 'png' : fileType;
  $('copy').title = `Скопировать слайд ${n}, чтобы вставить в другое приложение`;
  $('reveal').hidden = !store.server;
  syncPhotos();
  syncHeads();
  syncViewer();
}

/** Swap children only when something visible changed, keeping focus stable. */
function rebuild(node: HTMLElement, signature: string, make: () => Node[]) {
  if (node.dataset.sig === signature) return;
  node.dataset.sig = signature;
  const key = document.activeElement instanceof HTMLElement && document.activeElement.dataset.key;
  node.replaceChildren(...make());
  if (key) node.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus({ preventScroll: true });
}

function syncStack(s: Slide) {
  rebuild($('stack'), JSON.stringify([view.slide, s.modules]), () => s.modules.map((m, i) => {
    const def = MODULES[m.type];
    const act = (text: string, label: string, key: string, fn: () => void, off = false) => {
      const b = el('button', { title: label, ariaLabel: `${def.label}: ${label}`, disabled: off, dataset: { key: `${key}${i}` } }, text);
      b.addEventListener('click', () => edit(null, fn));
      return b;
    };
    const choose = (field: 'variant' | 'mask' | 'blend', map: Labels, label: string) => {
      const q = el('select', { ariaLabel: `${def.label}: ${label}`, title: label, dataset: { key: `${field}${i}` } }, ...options(map));
      q.value = m[field];
      q.addEventListener('change', () => edit(null, () => { active().modules[i][field] = q.value; }));
      return q;
    };
    const move = (d: number) => () => { const l = active().modules; [l[i], l[i + d]] = [l[i + d], l[i]]; };
    return el('li', { className: m.on ? '' : 'off' },
      el('div', { className: 'row' },
        el('b', { textContent: def.label }),
        act(m.on ? 'Скрыть' : 'Показать', m.on ? 'Скрыть' : 'Показать', 'on', () => { active().modules[i].on = !m.on; }),
        act('↑', 'Выше', 'up', move(1), i === s.modules.length - 1),
        act('↓', 'Ниже', 'down', move(-1), i === 0),
        act('↻', 'Перемешать этот слой', 'seed', () => { active().modules[i].seed = dice().int(0, 999999); }),
        act('×', 'Убрать', 'remove', () => { active().modules.splice(i, 1); }, s.modules.length === 1)),
      el('div', { className: 'opts' },
        choose('variant', def.variants, 'Вид'), choose('mask', MASKS, 'Маска'), choose('blend', BLENDS, 'Наложение')));
  }).reverse()); // topmost layer first, as it is stacked
  $('add-module').disabled = s.modules.length >= 6;
}

function syncPhotos() {
  $('photos-hint').textContent = photos[0].isPlaceholder
    ? 'Это картинки для примера. Твои фото их заменят.'
    : `Перетащи фото на слайд или нажми, и оно станет главным на слайде ${view.slide + 1}. Подпись под фото меняет, где его брать.`;
  const uses = photos.map((p) => doc.slides.flatMap((s, i) => (s.lead === p.id ? [i + 1] : [])).join(' '));
  rebuild($('strip'), JSON.stringify([photos.map((p) => p.id), uses, roles, view.slide]), () => photos.map((p, k) => {
    const role = roles[p.id] || 'any';
    p.thumb = p.thumb || thumb(p, 72);
    const use = el('button', { className: 'use', title: p.name, ariaLabel: `Сделать главным на слайде ${view.slide + 1}: ${p.name}`, dataset: { key: `use${p.id}` } }, p.thumb);
    use.addEventListener('click', () => placeLeads(view.slide, [p.id]));
    use.draggable = true;
    use.addEventListener('dragstart', (e) => e.dataTransfer!.setData(PHOTO, p.id));
    const next = el('button', { className: 'role', title: 'Где использовать это фото', dataset: { key: `role${p.id}` } }, ROLES[role]);
    next.addEventListener('click', () => {
      const keys = Object.keys(ROLES);
      roles[p.id] = keys[(keys.indexOf(role) + 1) % keys.length];
      refresh();
      touch();
    });
    const box = el('div', { className: `thumb${role === 'off' ? ' off' : ''}` }, use, next);
    if (uses[k]) box.append(el('span', { className: 'tag', textContent: uses[k] }));
    if (photos.length > 1) {
      const rm = el('button', { className: 'remove', title: 'Убрать', ariaLabel: `Убрать ${p.name}` }, '×');
      rm.addEventListener('click', () => { photos = photos.filter((q) => q !== p); replaceLost(); refresh(); touch(); });
      box.append(rm);
    }
    return box;
  }));
}

let carried = false; // the press on a slide's number turned into a drag
/** Drag a slide by its number to another place in the panorama. */
function carry(down: PointerEvent, pick: HTMLElement, i: number) {
  carried = false;
  if (down.button || view.mode !== 'pano') return;
  const ends = new AbortController(), { signal } = ends;
  let gap = i; // the slide goes before this one
  pick.setPointerCapture(down.pointerId);
  pick.addEventListener('pointermove', (e) => {
    if (!carried && Math.abs(e.clientX - down.clientX) < 6) return;
    carried = true;
    const rects = view.rects(), slot = $('slot');
    gap = rects.filter((r) => r.x + r.w / 2 < e.clientX).length;
    const x = gap < rects.length ? rects[gap].x : rects[gap - 1].x + rects[gap - 1].w;
    Object.assign(slot.style, { left: `${x - 2}px`, top: `${rects[0].y}px`, height: `${rects[0].h}px` });
    slot.hidden = false;
  }, { signal });
  const stop = (e: PointerEvent) => {
    ends.abort();
    $('slot').hidden = true;
    const to = gap > i ? gap - 1 : gap;
    if (carried && e.type === 'pointerup' && to !== i) arrange(() => moveSlide(doc, i, to));
  };
  pick.addEventListener('pointerup', stop, { signal });
  pick.addEventListener('pointercancel', stop, { signal });
}

function syncHeads() {
  rebuild($('heads'), JSON.stringify([doc.slides.map((s) => !!s.locked), view.slide]), () => doc.slides.map((s, i) => {
    const pick = el('button', { className: 'pick', ariaLabel: `Выбрать слайд ${i + 1}`, dataset: { key: `pick${i}` } }, String(i + 1));
    pressed(pick, i === view.slide);
    pick.addEventListener('click', () => { if (!carried) selectSlide(i); });
    pick.addEventListener('pointerdown', (e) => carry(e, pick, i));
    const lock = el('button', { className: 'lock', title: s.locked ? 'Открепить' : 'Не менять этот слайд в новых вариантах', dataset: { key: `lock${i}` } }, s.locked ? 'Закреплён' : 'Закрепить');
    pressed(lock, s.locked);
    lock.addEventListener('click', () => toggleLock(i));
    return el('div', { className: `head${s.locked ? ' locked' : ''}` }, pick, lock);
  }));
  stage.redraw(); // positions are set on layout
}

function layoutHeads(rects: Rect[], mode: string) {
  childrenOf($('heads')).forEach((h, i) => {
    const r = rects[i];
    h.hidden = !r || (mode === 'slide' && i !== Math.round(view.pos));
    if (h.hidden) return;
    h.style.left = `${mode === 'slide' ? rects[0].x + view.pos * r.w : r.x}px`;
    h.style.top = `${r.y}px`;
    h.style.width = `${r.w}px`;
    h.classList.toggle('narrow', r.w < 116);
  });
  const tools = $('slide-tools'), r = mode === 'slide' ? view.rects()[view.slide] : rects[view.slide];
  if (tools.hidden || !r) return;
  const { left, right, bottom } = insets(), half = tools.offsetWidth / 2, x = mode === 'slide' ? rects[0].x + view.pos * r.w : r.x;
  tools.style.left = `${Math.max(left, Math.min(x + r.w / 2 - half, innerWidth - right - half * 2))}px`;
  tools.style.top = `${Math.min(r.y + r.h + 10, innerHeight - bottom + 10)}px`;
}

function syncViewer() {
  const slides = view.mode === 'slide';
  pressed($('view-pano'), !slides);
  pressed($('view-slide'), slides);
  $('pager').hidden = !slides;
  $('fit').hidden = slides || !view.moved;
  $('page').textContent = `${view.slide + 1} / ${doc.count}`;
  $('prev').disabled = view.slide === 0;
  $('next').disabled = view.slide === doc.count - 1;
}

function insets() {
  const open = !$('hud').hidden, phone = innerWidth <= 760;
  return {
    top: open ? 88 : 24, left: 24,
    bottom: open ? (phone ? $('hud').offsetHeight + 100 : 104) : 24, // room for the slide's tools
    right: open && !phone ? $('hud').offsetWidth + 24 : 24,
  };
}

function toggleHud() {
  const hide = !$('hud').hidden;
  for (const id of ['hud', 'viewer', 'heads', 'bar', 'slide-tools']) $(id).hidden = hide;
  $('show').hidden = !hide;
  view.relayout();
}

// ==========================================================================
// Photos
// ==========================================================================
/** Slides whose lead photo is gone get a new one; a lock cannot survive that. */
function replaceLost() {
  const ids = new Set(photos.map((p) => p.id));
  const lost = doc.slides.flatMap((s, i) => (ids.has(s.lead!) ? [] : [i]));
  lost.forEach((i) => Object.assign(doc.slides[i], { locked: null, pinned: false, att: null }));
  if (lost.length) dealLeads(doc, photos, roles, dice(), lost);
}

/** @param slide where the first photo goes; without it they only join the project */
async function addFiles(list: (File | PhotoSource)[], slide = -1) {
  const projects = list.filter((f): f is File => f instanceof File && isProjectFile(f));
  if (projects.length) return openFiles(projects);
  if (loading) return setStatus('Ещё читаю прошлые фото. Подожди немного.');
  let files = list.filter(isImageFile);
  if (!files.length) return setStatus('Здесь нет фото. Подойдут JPG, PNG, WEBP и HEIC.');
  const room = MAX_PHOTOS - photos.filter((p) => !p.isPlaceholder).length;
  if (room <= 0) return setStatus(`Больше ${MAX_PHOTOS} фото не поместится. Убери лишние, чтобы добавить новые.`);
  const offered = files.length;
  // Over the limit, sample evenly across the batch instead of the first few.
  if (offered > room) files = Array.from({ length: room }, (_, i) => files[Math.floor((i * offered) / room)]);

  loading = true;
  $('upload').disabled = $('from-folder').disabled = true;
  setStatus(`Читаю фото: 0 из ${files.length}`);
  try {
    const { photos: read, failed } = await loadFiles(files, (n, all) => setStatus(`Читаю фото: ${n} из ${all}`));
    const have = new Set(photos.map((p) => p.id));
    const added = read.filter((p) => !have.has(p.id) && have.add(p.id)); // skip photos already here
    if (added.length) {
      photos = [...photos.filter((p) => !p.isPlaceholder), ...added]; // real photos replace the samples
      added.forEach((p) => library.set(p.id, p));
      replaceLost();
      refresh();
      touch();
    }
    if (slide >= 0 && read.length) placeLeads(slide, read.map((p) => p.id));
    const notes = [`Добавлено ${photosText(added.length)}.`];
    if (read.length > added.length) notes.push(`Уже были в проекте: ${read.length - added.length}.`);
    if (offered > files.length) notes.push(`Взял часть из ${offered}, больше ${MAX_PHOTOS} не помещается.`);
    if (failed.length) notes.push(`Не открылись: ${failed.slice(0, 2).join(', ')}${failed.length > 2 ? ` и ещё ${failed.length - 2}` : ''}.`);
    setStatus(notes.join(' '));
  } finally {
    loading = false;
    $('upload').disabled = $('from-folder').disabled = false;
  }
}

const PHOTO = 'application/x-collage-photo'; // a photo dragged from the panel
function bindDrop() {
  let depth = 0;
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(PHOTO));
  const slideOf = (e: DragEvent) => (document.querySelector('dialog[open]') ? -1 : e.clientX > innerWidth - insets().right ? -1 : view.slideAt(e.clientX, e.clientY));
  const set = (on: boolean) => document.body.classList.toggle('dropping', on);
  /** Show what letting go here would do. */
  const aim = (e: DragEvent) => {
    const i = slideOf(e), mark = $('drop-slide'), own = e.dataTransfer!.types.includes(PHOTO);
    $('drop-text').textContent = i >= 0 ? `Главным на слайд ${i + 1}` : own ? 'Отпусти фото на слайде' : 'Отпусти, чтобы добавить, или донеси до слайда';
    mark.hidden = i < 0;
    if (i < 0) return;
    const r = view.rects()[i];
    Object.assign(mark.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  };
  addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; set(true); } });
  addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; set(false); } });
  addEventListener('dragover', (e) => { e.preventDefault(); if (hasFiles(e)) aim(e); });
  addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    set(false);
    const i = slideOf(e), id = e.dataTransfer?.getData(PHOTO);
    if (id) { if (i >= 0) placeLeads(i, [id]); } else if (hasFiles(e)) addFiles([...e.dataTransfer!.files], i);
  });
}

// ==========================================================================
// Projects. Each open tab is a session; the active one lives in the variables
// at the top of this file and is written back by `stash`.
// ==========================================================================
interface Session {
  id: string; name: string;
  doc: Doc | null; // null until it is first shown
  photos: PhotoRef[]; // decoded while the project is on screen or not saved yet
  missing: PhotoRef[]; // listed in the project, but their files are gone
  roles: Roles; history: string[]; slide: number;
  stored: boolean; // has a file
  dirty: boolean; // has changes that the file lacks
  uploaded: Set<string>; // ids of photos the server already has
  variants?: Shelf;
}
let sessions: Session[] = [];
let current: Session | null = null;
let samples: Photo[] = [];
const library = new Map<string, Photo>(); // decoded photos by id, shared between projects
const LIBRARY_LIMIT = 90;

const fileName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'коллаж';
const savedText = () => (store.server ? 'Сохранено' : 'Сохранено в браузере');
const note = (text: string) => { $('saved').textContent = text; };

const newSession = (name: string): Session => ({ id: newId(), name, doc: null, photos: [], missing: [], roles: {}, history: [], slide: 0, stored: false, dirty: false, uploaded: new Set() });

function stash() {
  if (current) Object.assign(current, { doc, photos, roles, history, slide: view.slide });
}

function freeName() {
  const names = new Set(sessions.map((s) => s.name).concat(knownNames));
  let n = 1;
  while (names.has(`Проект ${n}`)) n++;
  return `Проект ${n}`;
}
let knownNames: string[] = []; // saved projects that are not open

// ---- Saving ----
let timer = 0, saving: Promise<void> = Promise.resolve();
/** The active project changed: save it shortly. */
function touch() {
  stash();
  current!.dirty = true;
  if (!store.available) return;
  note('Сохраняю');
  clearTimeout(timer);
  timer = window.setTimeout(() => save(current!), 900);
}

const serialise = (s: Session): ProjectFile => ({
  version: 1, name: s.name, doc: s.doc!, roles: s.roles,
  // Photos that could not be found stay listed, in case they come back.
  photos: [...s.photos.map(({ id, name }) => ({ id, name })), ...s.missing],
});

function previewBlob() {
  engine.flush();
  const k = Math.min(1, 720 / buffer.width, 400 / buffer.height);
  const c = makeCanvas(buffer.width * k, buffer.height * k), ctx = ctx2d(c);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(buffer, 0, 0, c.width, c.height);
  return new Promise<Blob | null>((resolve) => { c.toBlob(resolve, 'image/jpeg', 0.85); });
}

/** Saves run one after another, so an older state never lands last. */
function save(s: Session) {
  if (!store.available || !s.dirty) return saving;
  s.dirty = false;
  const preview = s === current ? previewBlob() : null;
  const data = serialise(s), uploads = (s.photos as Photo[]).filter((p) => p.id.startsWith('file:') && !s.uploaded.has(p.id));
  saving = saving.then(async () => {
    try {
      for (const p of uploads) {
        await store.savePhoto(s.id, p.id.slice(5), p.bytes!);
        s.uploaded.add(p.id);
      }
      await store.save(s.id, data);
      s.stored = true;
      rememberTabs(); // a new project is worth reopening from now on
      if (preview) await store.savePreview(s.id, (await preview)!);
      if (s === current && !s.dirty) note(savedText());
    } catch (err) {
      console.error(err);
      s.dirty = true;
      note(store.server ? 'Не сохранено. Окно Терминала со студией открыто?' : `Не сохранено: ${reason(err)}`);
    }
  });
  return saving;
}
const saveNow = () => { clearTimeout(timer); return save(current!); };

// ---- Opening and closing ----
function rememberTabs() {
  try {
    localStorage.setItem('collage-tabs', JSON.stringify({ open: sessions.filter((s) => s.stored || s.dirty).map((s) => s.id), active: current?.id }));
  } catch { /* private browsing: tabs are simply not restored */ }
}

/** Decoded photos for a list of references; unreadable ones are reported. */
async function gather(s: Session, refs: PhotoRef[]) {
  const need = refs.filter((r) => !library.has(r.id));
  if (need.length) {
    const { photos: read } = await loadFiles(need.map((r) => photoSource(s.id, r)), (n, all) => setStatus(`Открываю ${s.name}: фото ${n} из ${all}`));
    read.forEach((p) => library.set(p.id, p));
  }
  const found: Photo[] = [], missing: PhotoRef[] = [];
  for (const r of refs) {
    const p = library.get(r.id);
    if (p) found.push(p);
    else missing.push(r);
  }
  return { found, missing };
}

/** Forget decoded photos no longer on screen once there are many. */
function trimLibrary() {
  if (!store.available) return; // nothing could load them again
  const used = new Set(photos.map((p) => p.id));
  // Photos of unsaved projects exist only here.
  sessions.filter((s) => s.dirty).forEach((s) => s.photos.forEach((p) => used.add(p.id)));
  for (const [id, p] of library) {
    if (library.size <= LIBRARY_LIMIT) break;
    if (!used.has(id) && !p.isPlaceholder) library.delete(id);
  }
}

async function openSession(s: Session) {
  if (loading || exporting) return setStatus('Подожди, пока закончится текущая задача.');
  if (s === current) return;
  loading = true;
  $('hud').inert = true;
  try {
    if (current) {
      stash();
      await saveNow();
      // A saved tab in the background keeps only references, not pixels.
      if (store.available && !current.dirty) current.photos = current.photos.map(({ id, name }) => ({ id, name }));
    }
    let refs = [...s.photos, ...s.missing].map(({ id, name }) => ({ id, name }));
    if (!s.doc && s.stored) { // saved project opened for the first time
      const data = await store.load(s.id);
      Object.assign(s, { name: data.name, doc: upgradeDoc(data.doc), roles: data.roles || {} });
      refs = data.photos || [];
      refs.forEach((r) => { if (r.id.startsWith('file:')) s.uploaded.add(r.id); });
    }
    // Reload anything the library has let go of since this tab was last shown.
    const { found, missing } = await gather(s, refs);
    s.missing = missing;

    current = s;
    photos = found.length ? found : samples;
    ({ roles, history } = s);
    doc = s.doc || newDoc();
    s.doc = doc;
    lastKey = null;
    scope = 'all';
    if (!sessions.includes(s)) sessions.push(s);
    view.slide = view.pos = Math.min(s.slide, doc.count - 1);
    if (doc.slides.length) replaceLost();
    refresh();
    view.fit();
    trimLibrary();
    setStatus(missing.length ? `В папке больше нет ${photosText(missing.length)} из этого проекта, поэтому он может выглядеть иначе.`
      : photos[0].isPlaceholder ? 'Это картинки для примера. Добавь свои во вкладке «Фото».' : '');
    note(!store.available ? 'Браузер не даёт сохранять проекты. Открой через start.command' : s.dirty ? 'Сохраняю' : s.stored ? savedText() : '');
  } catch (err) {
    console.error(err);
    setStatus(`Не получилось открыть ${s.name}: ${reason(err)}`);
    if (!current) throw err;
    current.photos = photos; // still the one on screen
  } finally {
    loading = false;
    $('hud').inert = false;
    syncTabs();
    rememberTabs();
  }
}

/** Open whole projects from files, each as a new one. */
async function openFiles(files: File[]) {
  for (const file of files.filter(isProjectFile)) {
    if (loading || exporting) return setStatus('Подожди, пока закончится текущая задача.');
    loading = true;
    setStatus(`Открываю ${file.name}`);
    const s = newSession('');
    try {
      const { data, sources } = await unpackProject(file);
      const { photos: read } = await loadFiles(sources.filter((p) => !library.has(p.id)), (n, all) => setStatus(`Открываю ${data.name}: фото ${n} из ${all}`));
      read.forEach((p) => library.set(p.id, p));
      const taken = new Set([...sessions.map((q) => q.name), ...knownNames]);
      s.name = data.name;
      for (let n = 2; taken.has(s.name); n++) s.name = `${data.name} ${n}`;
      Object.assign(s, { doc: data.doc, roles: data.roles, photos: data.photos, dirty: true });
    } catch (err) {
      setStatus(`${file.name} не открылся: ${reason(err)}.`);
      return;
    } finally {
      loading = false;
    }
    await openSession(s);
    if (current === s) touch(); // keep it here from now on
  }
}

/** The whole project as one file, photos included. */
async function toFile(id: string) {
  const { name, blob, lost } = await packProject(id);
  download(blob, `${fileName(name)}.collage`);
  return `Проект «${name}» скачан одним файлом.${lost ? ` Без ${photosText(lost)}: их больше нет на месте.` : ''}`;
}

const newProject = () => openSession(newSession(freeName()));

function openById(id: string) {
  const s = sessions.find((q) => q.id === id) || Object.assign(newSession('project'), { id, stored: true });
  return openSession(s);
}

async function closeTab(s: Session) {
  if (loading || exporting) return setStatus('Подожди, пока закончится текущая задача.');
  if (s === current) {
    stash();
    const i = sessions.indexOf(s), next = sessions[i + 1] || sessions[i - 1];
    await (next ? openSession(next) : newProject());
    if (current === s) return;
  }
  await save(s);
  if (s.dirty && store.available) return setStatus(`${s.name} не сохранился, поэтому остаётся открытым.`);
  if (s.stored && !knownNames.includes(s.name)) knownNames.push(s.name);
  sessions = sessions.filter((q) => q !== s);
  syncTabs();
  rememberTabs();
}

async function rename(s: Session, name: string) {
  s.name = name;
  syncTabs();
  if (s === current) return touch();
  if (s.doc) { s.dirty = true; await save(s); }
}

function syncTabs(editing: Session | null = null) {
  $('tabs').replaceChildren(...sessions.map((s) => {
    const box = el('div', { className: `tab${s === current ? ' on' : ''}` });
    if (s === editing) {
      const input = el('input', { type: 'text', value: s.name, maxLength: 60, ariaLabel: 'Название проекта' });
      let done = false;
      const finish = (keep: boolean) => {
        if (done) return;
        done = true;
        const name = input.value.trim();
        if (keep && name && name !== s.name) rename(s, name);
        else syncTabs();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
      box.append(input);
      queueMicrotask(() => { input.focus(); input.select(); });
      return box;
    }
    const name = el('button', { className: 'name', title: s === current ? `${s.name}. Нажми, чтобы переименовать` : s.name }, s.name);
    if (s === current) name.setAttribute('aria-current', 'true');
    name.addEventListener('click', () => (s === current ? syncTabs(s) : openSession(s)));
    const close = el('button', { className: 'close', title: 'Закрыть вкладку', ariaLabel: `Закрыть ${s.name}` }, '×');
    close.addEventListener('click', () => closeTab(s));
    box.append(name, close);
    return box;
  }));
  $('tabs').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function bindProjects() {
  $('project-new').addEventListener('click', newProject);
  $('project-file').addEventListener('click', () => exporter('Собираю файл проекта', async () => {
    current!.dirty = true; // one that was never changed has not been saved yet
    stash();
    await saveNow();
    if (current!.dirty) throw new Error('проект не сохранился');
    return toFile(current!.id);
  }));
  setupProjectBrowser({
    open: openById,
    fromFile: openFiles,
    toFile: async (id) => setStatus(await toFile(id)),
    beforeList: async () => { stash(); await saveNow(); },
    async rename(id: string, name: string) {
      const s = sessions.find((q) => q.id === id);
      if (s?.doc) { await rename(s, name); await saveNow(); return; }
      if (s) { s.name = name; syncTabs(); }
      await store.save(id, { ...(await store.load(id)), name });
    },
    async removed(id: string) {
      const s = sessions.find((q) => q.id === id);
      if (s) { // leave the tab first, without saving it back
        Object.assign(s, { dirty: false });
        if (s === current) {
          clearTimeout(timer);
          const next = sessions.find((q) => q !== s);
          await (next ? openSession(next) : newProject());
          if (current === s) throw new Error('проект сейчас занят');
        }
        await saving;
        sessions = sessions.filter((q) => q !== s);
        syncTabs();
        rememberTabs();
      }
      await store.remove(id);
    },
  });
  // Last chance for an edit made within the save delay.
  const leave = () => {
    if (!current?.dirty || !store.available) return;
    stash();
    store.save(current.id, serialise(current), true).catch(() => {});
  };
  addEventListener('pagehide', leave);
  addEventListener('visibilitychange', () => { if (document.hidden) leave(); });
}

/** Bring back the tabs of the last visit, or the latest project, or a new one. */
async function restore() {
  const list = await connect();
  for (const id of ['projects-open', 'project-file', 'feed-open'] as const) $(id).hidden = !store.available;
  $('reveal').hidden = !store.server;
  $('saved').title = store.server ? 'Проекты лежат файлами в папке projects' : 'Проекты лежат в этом браузере на этом компьютере. Чтобы не потерять важный, скачай его файлом';
  [ownStyles, taste] = await Promise.all([loadList('styles'), loadList('taste')]);
  showStyles();
  knownNames = list.map((p) => p.name);
  let last: { open?: string[]; active?: string } = {};
  try { last = JSON.parse(localStorage.getItem('collage-tabs')!) || {}; } catch { /* nothing to restore */ }
  const byId = new Map(list.map((p) => [p.id, p]));
  const ids = (last.open || []).filter((id) => byId.has(id));
  if (!ids.length && list.length) ids.push(list[0].id);
  sessions = ids.map((id) => Object.assign(newSession(byId.get(id)!.name), { id, stored: true }));
  const first = sessions.find((s) => s.id === last.active) || sessions[0];
  try {
    await (first ? openSession(first) : newProject());
  } catch { // the saved project is unreadable: start fresh, leave its file alone
    sessions = sessions.filter((s) => s !== first);
    await newProject();
  }
}

// ==========================================================================
// Export
// ==========================================================================
/** Run an export task while the artwork is finished and cannot change. */
async function exporter(doing: string, task: () => Promise<string>) {
  if (exporting || loading || !current) return;
  exporting = true;
  $('hud').inert = true;
  setStatus(doing);
  try {
    engine.flush();
    setStatus(await task());
  } catch (err) {
    console.error(err);
    setStatus(`Не получилось: ${reason(err)}.${advice()}`);
  } finally {
    exporting = false;
    $('hud').inert = false;
  }
}

function saveImages() {
  return exporter('Сохраняю картинки', async () => {
    const f = format(), name = fileName(current!.name);
    const what = $('save-what').value;
    const images = exportImages(buffer, f, {
      what, type: $('save-type').value, slide: view.slide,
      parts: engine.parts(view.slide), ownFocus: !!active().att,
    });
    const files = (n: number) => count(n, 'картинка', 'картинки', 'картинок');
    if (!store.server) return `Скачано: ${files(await downloadImages(name, images))}.`;
    const n = await writeImages(name, images, (done) => setStatus(`Сохраняю картинки: ${done}`));
    return `Готово: ${files(n)} в exports/${name}`;
  });
}

function copySlide() {
  return exporter('Копирую', async () => {
    if (!navigator.clipboard?.write) throw new Error('этот браузер не умеет копировать картинки');
    // Safari needs the pending image itself, not an await before the call.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': slideImage(buffer, format(), view.slide, 'png') })]);
    return `Слайд ${view.slide + 1} скопирован, вставляй куда угодно.`;
  });
}

// ==========================================================================
// Start
// ==========================================================================
const start = format();
// The artwork is always 1:1; only the preview uses the display's density.
const buffer = makeCanvas(start.w * start.count, start.h);
const stage = createStage($('stage'), () => { if (doc.slides.length) view.draw(); }, () => view.relayout());
const engine = createEngine(() => buffer, () => stage.redraw());
const view = createViewer(stage, {
  getBuffer: () => buffer, getFormat: format, getInsets: insets,
  onChange: () => { if (doc.slides.length) syncViewer(); },
  onLayout: layoutHeads, onPlace: placeFocus, grab: grabFocus, overlay: drawOverlay,
});
view.attach(stage.canvas);

samples = makePlaceholders();
samples.forEach((s) => library.set(s.id, s));
photos = samples;
resizeDoc(doc, photos, roles, rng('first look'));
bindControls();
refresh();
view.fit();
restore();
