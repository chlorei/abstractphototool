/* styles.ts: whole looks to start from. A style holds the mode, every slider and,
   for collages, the modules of each slide; photos stay as they are. */
import type { Doc, ModuleState, Rng, Style, Values } from './types';
import { ABSTRACT_KEYS, INKS, NEUTRAL } from './abstract';
import { SLIDERS } from './architecture';
import { clamp } from './util';
import { MODULES } from './modules';
import { SHAPES } from './shapes';
import { COMPOSITIONS } from './context';
import { store } from './projects';

const film = (values: Values) => ({ mode: 'abstract', tone: true, values: { mix: 1, amount: 100, ...NEUTRAL, ...values } });
const module = (type: string, variant: string, rest: Partial<ModuleState> = {}) => ({ type, variant, on: true, mask: 'none', blend: 'normal', ...rest });

// Film burns, night lights and cut paper: the looks the studio was tuned for.
export const STYLES: Style[] = [
  { name: 'Засветка', ...film({ leak: 95, blur: 14, dust: 55, contrast: 65, film: 55 }) },
  { name: 'Лава', ...film({ leak: 80, smear: 60, flow: 38, waves: 65, dust: 35, contrast: 65, film: 55 }) },
  { name: 'Ночь', ...film({ night: 85, bokeh: 70, contrast: 55, sat: 130, film: 60 }) },
  { name: 'Цветение', ...film({ fade: 85, contrast: 50, sat: 95, dust: 12, film: 40 }) },
  { name: 'Грузия', ...film({ fade: 45, contrast: 45, sat: 130, leak: 12, film: 45 }) },
  {
    name: 'Разлёт', mode: 'collage', ground: 'white', tone: false,
    values: { mix: 0, space: 62, grid: 34, sens: 50, glitch: 30, film: 10 },
    slides: [
      { composition: 'band', modules: [module('scatter', 'cut')] },
      { composition: 'band', modules: [module('scatter', 'cut')] },
      { composition: 'islands', modules: [module('scatter', 'loose')] },
    ],
  },
];

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Describe the open project as a style. */
export const captureStyle = (doc: Doc, name: string): Style => copy({
  name, mode: doc.mode, ground: doc.ground, tone: doc.tone, inks: doc.inks, duo: doc.duo, frame: doc.frame, values: doc.values,
  slides: doc.mode === 'abstract' ? undefined : doc.slides.map(({ shape, composition, modules }) => ({
    shape, composition, modules: modules.map(({ seed, ...m }) => m),
  })),
});

/**
 * Put a style on every unlocked slide. @param vary 0..1, how far the abstract
 * sliders may stray from the style, so that Mutate does not repeat itself
 */
export function applyStyle(doc: Doc, style: Style, r: Rng, vary = 0) {
  for (const key of ['mode', 'ground', 'tone', 'inks', 'duo', 'frame'] as const) if (style[key] !== undefined) Object.assign(doc, { [key]: copy(style[key]) });
  for (const [key, value] of Object.entries(style.values)) {
    const def = SLIDERS[key];
    if (!def) continue;
    const free = vary && value && key !== 'mirror' && ABSTRACT_KEYS.includes(key);
    doc.values[key] = free ? Math.round(clamp(value * r.range(1 - vary, 1 + vary), def.min, def.max)) : value;
  }
  doc.slides.forEach((s, i) => {
    if (s.locked) return;
    s.over = {};
    const plan = style.slides?.[i % style.slides.length];
    if (!plan) return;
    const modules = plan.modules.filter((m) => MODULES[m.type]?.variants[m.variant]);
    if (!modules.length) return;
    if (plan.shape && SHAPES[plan.shape]) s.shape = plan.shape;
    if (COMPOSITIONS[plan.composition]) s.composition = plan.composition;
    s.modules = modules.map((m) => ({ ...m, seed: r.int(0, 999999) }));
  });
}

/**
 * Pull a fresh variant toward something the user liked: its effects, or its
 * modules on about half of the slides. Colours and collage sliders stay.
 */
export function applyTaste(doc: Doc, liked: Style, r: Rng) {
  if (doc.mode !== 'collage') {
    for (const key of ABSTRACT_KEYS) {
      const def = SLIDERS[key], value = liked.values[key] ?? NEUTRAL[key];
      doc.values[key] = key === 'mirror' ? value : Math.round(clamp(value * r.range(0.75, 1.25), def.min, def.max));
    }
    if (liked.inks && INKS[liked.inks]) doc.inks = liked.inks;
  }
  if (doc.mode === 'abstract' || !liked.slides) return;
  for (const s of doc.slides) {
    if (s.locked || r.chance(0.5)) continue;
    const modules = r.pick(liked.slides).modules.filter((m) => MODULES[m.type]?.variants[m.variant]);
    if (modules.length) s.modules = modules.map((m) => ({ ...copy(m), seed: r.int(0, 999999) }));
  }
}

// ---- Lists that outlive a project: 'styles' and 'taste' (liked variants).
//      Kept in <name>.json through server.py, else in this browser.
export async function loadList(name: string): Promise<Style[]> {
  try {
    const list = store.available ? await (await fetch(`api/${name}`)).json() : JSON.parse(localStorage.getItem(`collage-${name}`)!);
    return Array.isArray(list) ? list.filter((s) => s?.name && s.values) : [];
  } catch (err) {
    console.error(`Could not read ${name}`, err);
    return [];
  }
}
export async function saveList(name: string, list: Style[]) {
  const body = JSON.stringify(list);
  if (!store.available) { localStorage.setItem(`collage-${name}`, body); return; }
  const res = await fetch(`api/${name}`, { method: 'PUT', body });
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
}
