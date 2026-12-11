/* architecture.ts: the document model. Plain JSON, so undo is a snapshot and a
   locked slide is a copy of everything that shaped it. */
import type { Doc, Labels, ModuleState, Photo, ResolvedSlide, Rng, Roles, Shared, Slide, SliderDef, Style, Theme, Values } from './types';
import { ABSTRACT_KEYS, INKS, LOOKS, randomLook, resolveInks } from './abstract';
import { MASKS, MODULES } from './modules';
import { SHAPES } from './shapes';
import { COMPOSITIONS, autoFocus, paletteOf, patchesOf } from './context';
import { applyStyle } from './styles';
import { FORMATS, clamp, rng } from './util';
import { FRAMES } from './frame';

export const GROUNDS: Record<string, { label: string; hex: string | null }> = {
  white: { label: 'Белый', hex: '#FFFFFF' },
  obsidian: { label: 'Чёрный', hex: '#0A0A0A' },
  paper: { label: 'Тёплая бумага', hex: '#F3EFE6' },
  cobalt: { label: 'Тёмно-синий', hex: '#102542' },
  pastel: { label: 'Пастель из фото', hex: null },
};
export const ROLES: Labels = { any: 'Везде', lead: 'Только главным', detail: 'Только кусочками', off: 'Не брать' };

// Slider definitions: shown value -> stored fraction or pixels. `group` says
// where a slider appears: collage, both, or a heading of the abstract controls.
const percent = (x: number) => x / 100;
const slider = (group: string, label: string, max = 100, rest: Partial<SliderDef> = {}): SliderDef => ({ group, label, min: 0, max, unit: '%', to: percent, ...rest });
export const SLIDERS: Record<string, SliderDef> = {
  // 0 is automatic: one large photo, small pieces from all the others.
  mix: slider('photos', 'Фото на слайде', 16, { unit: '', to: (x: number) => x, show: (x: number) => x || 'Авто' }),
  amount: slider('main', 'Сила эффектов', 200),
  close: slider('form', 'Приближение'),
  flow: slider('form', 'Волны'),
  waves: slider('form', 'Размер волн'),
  twist: slider('form', 'Закрутка'),
  stretch: slider('form', 'Вытягивание'),
  smear: slider('form', 'Смазывание'),
  blur: slider('form', 'Размытие'),
  glass: slider('form', 'Рифлёное стекло'),
  mirror: slider('form', 'Зеркала', 12, { unit: '', to: (x: number) => x }),
  recolour: slider('colour', 'Перекраска'),
  steps: slider('colour', 'Плоские цвета'),
  fade: slider('film', 'Выцветание'),
  leak: slider('film', 'Засветка'),
  night: slider('film', 'Ночь'),
  bokeh: slider('film', 'Боке'),
  dust: slider('film', 'Пыль'),
  split: slider('colour', 'Радуга по краям'),
  sat: slider('colour', 'Насыщенность', 200),
  contrast: slider('colour', 'Контраст'),
  space: { group: 'space', label: 'Пустота', min: 10, max: 85, unit: '%', to: (x: number) => x / 100 },
  grid: { group: 'collage', label: 'Размер клетки', min: 8, max: 90, unit: 'px', to: (x: number) => x },
  sens: { group: 'collage', label: 'Детали', min: 0, max: 100, unit: '%', to: (x: number) => x / 100 },
  glitch: { group: 'collage', label: 'Глитч', min: 0, max: 100, unit: '%', to: (x: number) => x / 100 },
  frame: slider('frame', 'Ширина рамки'),
  film: { group: 'both', label: 'Зерно и свечение', min: 0, max: 100, unit: '%', to: (x: number) => x / 100 },
};

// A small mountain, so "My stamp" works before anything is drawn.
const STARTER = ['............', '.....##.....', '....####....', '....#..#....', '...##..##...', '...######...',
  '..########..', '..##.##.##..', '.###....###.', '.##########.', '############', '............'];

const START_VALUES = (): Values => ({ mix: 0, frame: 40, space: 45, grid: 30, sens: 50, glitch: 35, film: 35, amount: 100, ...LOOKS.liquid.values });
/** Fill in whatever a project saved by an older version does not have. */
export const upgradeDoc = (doc: Doc) => ({ ...newDoc(), ...doc, values: { ...START_VALUES(), ...doc.values } });

export const newDoc = (): Doc => ({
  mode: 'collage', // key of MODES
  mine: false, // Mutate picks from the styles instead of everything
  format: 'portrait', // the shape of the profile grid
  count: 5,
  ground: 'white',
  duo: null, // { ink, paper } or null for automatic
  inks: 'photos', // key of INKS, used by Recolour
  frame: 'none', // key of FRAMES
  tone: true,
  values: START_VALUES(),
  star: { points: 5, inner: 0.42 },
  stamp: STARTER.join('').split('').map((c) => +(c === '#')),
  caption: 'Երևան  40.1776, 44.5126',
  slides: [],
});

const weighted = (r: Rng, entries: [string, number][]) => {
  let t = r() * entries.reduce((s, [, w]) => s + w, 0);
  for (const [k, w] of entries) if ((t -= w) <= 0) return k;
  return entries[0][0];
};
function shuffled<T>(list: T[], r: Rng) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = r.int(0, i);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
const seedOf = (r: Rng) => r.int(0, 999999);

export function randomModule(r: Rng, type: string) {
  const mass = MODULES[type].mass;
  return {
    type,
    variant: r.pick(Object.keys(MODULES[type].variants)),
    seed: seedOf(r),
    on: true,
    mask: type !== 'hud' && r.chance(mass ? 0.34 : 0.14) ? r.pick(Object.keys(MASKS).filter((k) => k !== 'none')) : 'none',
    blend: type === 'hud' ? 'normal' : weighted(r, [['normal', 7], ['tint', 2], ['invert', 0.7]]),
  };
}

/** Two to four different modules: something with mass first, detail on top. */
function randomStack(r: Rng, avoid?: string) {
  const types = Object.keys(MODULES);
  const draw = (list: string[]) => weighted(r, list.map((t) => [t, MODULES[t].weight * (t === avoid ? 0.15 : 1)]));
  const stack = [draw(types.filter((t) => MODULES[t].mass))];
  const size = r.pick([2, 3, 3, 3, 4]);
  while (stack.length < size) {
    const masses = stack.filter((t) => MODULES[t].mass).length;
    stack.push(draw(types.filter((t) => !stack.includes(t) && (masses < 2 || !MODULES[t].mass))));
  }
  const rank = (t: string) => (t === 'hud' ? 9 : MODULES[t].mass ? r.range(0, 2.2) : r.range(1.6, 4));
  return stack.map((t): [number, string] => [rank(t), t]).sort((a, b) => a[0] - b[0]).map(([, t]) => randomModule(r, t));
}

export function randomSlide(r: Rng, previous?: Slide): Slide {
  const modules = randomStack(r, previous?.modules[0]?.type);
  modules[0].blend = 'normal'; // the base layer keeps true colour
  const shapes = Object.keys(SHAPES).filter((k) => k !== previous?.shape);
  const comps = Object.keys(COMPOSITIONS).filter((k) => k !== previous?.composition);
  return {
    seed: seedOf(r),
    wave: seedOf(r), // the abstract picture's own seed, so each mode rerolls alone
    shape: r.pick(shapes),
    composition: r.pick(comps),
    zoom: Math.round(100 * (1 + Math.pow(r(), 2) * 0.9)) / 100,
    lead: null, pinned: false, att: null,
    over: {}, // slider values that differ from the document's
    locked: null, // frozen copy of the inputs, see lockSlide
    modules,
  };
}

const usable = (photos: Photo[], roles: Roles, want: string) => {
  const ok = (p: Photo) => ['any', want].includes(roles[p.id] || 'any');
  const list = photos.filter(ok);
  if (want !== 'lead') return list.length ? list : photos;
  const clean = list.filter((p) => !p.info.screenshot || roles[p.id] === 'lead');
  return clean.length ? clean : list.length ? list : photos;
};

/** Deal lead photos to the given slides without repeats while supplies last. */
export function dealLeads(doc: Doc, photos: Photo[], roles: Roles, r: Rng, indices: number[]) {
  const pool = usable(photos, roles, 'lead');
  const taken = new Set(doc.slides.filter((s, i) => !indices.includes(i)).map((s) => s.lead));
  for (const i of indices) {
    const free = pool.filter((p) => !taken.has(p.id));
    const from = free.length ? free : pool;
    // Best of a few: photos with clear structure give every module more to read.
    const pick = [0, 1, 2].map(() => r.pick(from)).sort((a, b) => (b.info.ridge + b.info.contrast) - (a.info.ridge + a.info.contrast))[0];
    doc.slides[i].lead = pick.id;
    taken.add(pick.id);
  }
}

/**
 * Something new on every unlocked slide, or only on slide `only`. Touches just
 * what the current mode shows, so the other mode's work is still there later.
 */
export function mutate(doc: Doc, photos: Photo[], roles: Roles, r: Rng, only: number | null = null) {
  if (doc.mode !== 'collage') {
    const values = randomLook(r);
    if (only !== null) Object.assign(doc.slides[only].over, values);
    else {
      Object.assign(doc.values, values);
      doc.inks = r.chance(0.25) ? 'photos' : r.pick(Object.keys(INKS).filter((k) => k !== 'duo'));
      doc.slides.forEach((s) => { if (!s.locked) ABSTRACT_KEYS.forEach((k) => { delete s.over[k]; }); });
    }
  }
  if (doc.mode === 'abstract') {
    const deal: number[] = [];
    doc.slides.forEach((s, i) => {
      if (s.locked) return;
      s.wave = seedOf(r);
      if (!s.pinned) { s.att = null; deal.push(i); }
    });
    dealLeads(doc, photos, roles, r, deal);
    return;
  }
  const deal: number[] = [];
  for (let i = 0; i < doc.count; i++) {
    const old = doc.slides[i];
    if (old?.locked) continue;
    const next = randomSlide(r, doc.slides[i - 1]);
    if (old?.pinned) Object.assign(next, { lead: old.lead, pinned: true, att: old.att });
    else deal.push(i);
    if (old) next.over = old.over;
    doc.slides[i] = next;
  }
  // Big type is a headline: one slide at most carries it.
  const isType = (m: ModuleState) => m.type === 'hud' && m.variant === 'type';
  let headline = doc.slides.some((s) => s.locked && s.modules?.some(isType));
  for (const s of doc.slides) {
    if (s.locked) continue;
    for (const m of s.modules.filter(isType)) {
      if (headline) m.variant = r.pick(['frame', 'grid']);
      headline = true;
    }
  }
  dealLeads(doc, photos, roles, r, deal);
}

/** Same architecture, new arrangement. */
export function reroll(doc: Doc, r: Rng) {
  for (const s of doc.slides) {
    if (s.locked) continue;
    if (doc.mode !== 'collage') s.wave = seedOf(r);
    if (doc.mode === 'abstract') continue;
    s.seed = seedOf(r);
    s.modules.forEach((m) => { m.seed = seedOf(r); });
  }
}

/** Mutate within the given styles: one of them, slightly varied, with new photos. */
export function mutateStyle(doc: Doc, styles: Style[], photos: Photo[], roles: Roles, r: Rng) {
  applyStyle(doc, r.pick(styles), r, 0.18);
  reroll(doc, r);
  const deal: number[] = [];
  doc.slides.forEach((s, i) => { if (!s.locked && !s.pinned) { s.att = null; deal.push(i); } });
  dealLeads(doc, photos, roles, r, deal);
}

export function resizeDoc(doc: Doc, photos: Photo[], roles: Roles, r: Rng) {
  const before = doc.slides.length;
  doc.slides.length = Math.min(before, doc.count);
  const added = [];
  while (doc.slides.length < doc.count) {
    doc.slides.push(randomSlide(r, doc.slides[doc.slides.length - 1]));
    added.push(doc.slides.length - 1);
  }
  if (added.length) dealLeads(doc, photos, roles, r, added);
}

// ---- Arranging slides. Each returns the index of the slide to look at. ----
export function insertSlide(doc: Doc, at: number, photos: Photo[], roles: Roles, r: Rng) {
  doc.slides.splice(at, 0, randomSlide(r, doc.slides[at - 1]));
  doc.count = doc.slides.length;
  dealLeads(doc, photos, roles, r, [at]);
  return at;
}
export function copySlide(doc: Doc, i: number) {
  doc.slides.splice(i + 1, 0, structuredClone(doc.slides[i]));
  doc.count = doc.slides.length;
  return i + 1;
}
export function removeSlide(doc: Doc, i: number) {
  doc.slides.splice(i, 1);
  doc.count = doc.slides.length;
  return Math.min(i, doc.count - 1);
}
export function moveSlide(doc: Doc, from: number, to: number) {
  doc.slides.splice(to, 0, ...doc.slides.splice(from, 1));
  return to;
}

/** Inputs a slide shares with the document; a lock stores its own copy. */
const shared = (doc: Doc, slide: Slide, photos: Photo[], roles: Roles): Shared => ({
  values: { ...doc.values, ...slide.over },
  star: { ...doc.star },
  stamp: [...doc.stamp],
  caption: doc.caption,
  mode: doc.mode,
  inks: doc.inks,
  frame: doc.frame,
  tone: doc.tone,
  duo: doc.duo && { ...doc.duo },
  pool: usable(photos, roles, 'detail').map((p) => p.id),
});
export function setLock(doc: Doc, slide: Slide, photos: Photo[], roles: Roles, on: boolean) {
  slide.locked = on ? shared(doc, slide, photos, roles) : null;
}

// ---- Theme ---------------------------------------------------------------
export function resolveTheme(doc: Doc, photos: Photo[]) {
  const palette = paletteOf(photos);
  const ground = GROUNDS[doc.ground].hex || palette.pastel;
  const dark = doc.ground === 'obsidian' || doc.ground === 'cobalt';
  return {
    ground, dark, palette,
    ink: doc.ground === 'cobalt' ? '#DDE8F8' : dark ? '#F1EFEA' : '#1B1C1F',
    accents: palette.hues.map((h) => `hsl(${Math.round(h)},${dark ? 88 : 82}%,${dark ? 66 : 44}%)`),
  };
}

/** Turn the document into the exact inputs the engine renders from. */
export function resolveSlides(doc: Doc, photos: Photo[], roles: Roles, theme: Theme): ResolvedSlide[] {
  const { w: W, h: H } = FORMATS[doc.format];
  const B = Math.round(Math.min(200, W * 0.16)); // how far layers may cross a seam
  const byId = new Map(photos.map((p) => [p.id, p]));
  const modeOf = (slide: Slide) => (slide.locked ? slide.locked.mode || 'collage' : doc.mode); // old locks have none
  return doc.slides.map((slide, index) => {
    const from = slide.locked || shared(doc, slide, photos, roles);
    const lead = byId.get(slide.lead!) || photos[0];
    const pool = from.pool.map((id) => byId.get(id)).filter((p) => p !== undefined);
    const v: Values = {}, a: Values = {}; // what the collage and the abstract picture read
    for (const [k, def] of Object.entries(SLIDERS)) {
      if (k === 'frame') continue; // drawn over the layers, so it must not redraw them
      (['collage', 'space', 'both', 'photos'].includes(def.group) ? v : a)[k] = def.to(from.values[k] ?? doc.values[k]);
    }
    const mode = modeOf(slide), next = doc.slides[index + 1];
    // An abstract picture covers the slide before it, so it dissolves at its left
    // seam (1). At the right seam (2) only a plain collage needs protecting.
    const fade = [...(index > 0 ? [1] : []), ...(next && modeOf(next) === 'collage' ? [2] : [])];
    const picture: ModuleState = { type: 'abstract', variant: '', seed: slide.wave ?? slide.seed, on: true, blend: 'normal', mask: 'none' };
    const att = slide.att ? { x: slide.att.x * W, y: slide.att.y * H } : autoFocus(lead, W, H, B, slide.zoom);
    // The photos on this slide: the lead first, then as many as the slider asks for.
    const all = pool.length ? pool : photos;
    const castSeed = mode === 'abstract' ? picture.seed : slide.seed;
    const cast = [lead, ...shuffled(all.filter((p) => p !== lead), rng(castSeed, 'cast')).slice(0, Math.max(0, v.mix - 1))];
    const patches = patchesOf(cast, W, H, B, att, castSeed);
    return {
      cast, patches,
      mixKey: cast.length > 1 ? patches.map((p) => [p.photo.id, p.x, p.y, p.w, p.h].join()).join(';') : '',
      index, W, H, B, v, a, fade, lead, att, theme,
      seed: slide.seed, shape: slide.shape, composition: slide.composition, zoom: slide.zoom,
      pool: v.mix ? cast : all,
      star: from.star, stamp: from.stamp, caption: from.caption, tone: from.tone, duo: from.duo,
      frame: FRAMES[from.frame] && from.frame !== 'none' ? { kind: from.frame, size: percent(from.values.frame ?? doc.values.frame) } : null,
      inks: resolveInks(from.inks, from.duo, theme),
      palette: theme.palette,
      modules: mode === 'collage' ? slide.modules : mode === 'abstract' ? [picture] : [picture, ...slide.modules],
    };
  });
}
/** The same slide made from one photo only, standing on its own. */
export function soloSlide(s: ResolvedSlide, photo: Photo, ownFocus: boolean): ResolvedSlide {
  const att = ownFocus ? s.att : autoFocus(photo, s.W, s.H, s.B, s.zoom);
  return { ...s, lead: photo, cast: [photo], pool: [photo], mixKey: '', att, fade: [], patches: patchesOf([photo], s.W, s.H, s.B, att, 0) };
}
export const clampCount = (doc: Doc) => { doc.count = clamp(doc.count, 1, FORMATS[doc.format].max); };
