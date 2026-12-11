/* styles.js: whole looks to start from. A style holds the mode, every slider and,
   for collages, the modules of each slide; photos stay as they are. */
(function () {
  'use strict';
  const C = window.Carousel;

  const film = (values) => ({ mode: 'abstract', tone: true, values: { mix: 1, amount: 100, ...C.NEUTRAL, ...values } });
  const module = (type, variant, rest = {}) => ({ type, variant, on: true, mask: 'none', blend: 'normal', ...rest });

  // Film burns, night lights and cut paper: the looks the studio was tuned for.
  C.STYLES = [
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

  const copy = (value) => JSON.parse(JSON.stringify(value));

  /** Describe the open project as a style. */
  C.captureStyle = (doc, name) => copy({
    name, mode: doc.mode, ground: doc.ground, tone: doc.tone, inks: doc.inks, duo: doc.duo, frame: doc.frame, values: doc.values,
    slides: doc.mode === 'abstract' ? undefined : doc.slides.map(({ shape, composition, modules }) => ({
      shape, composition, modules: modules.map(({ seed, ...m }) => m),
    })),
  });

  /**
   * Put a style on every unlocked slide. @param vary 0..1, how far the abstract
   * sliders may stray from the style, so that Mutate does not repeat itself
   */
  C.applyStyle = function (doc, style, r, vary = 0) {
    for (const key of ['mode', 'ground', 'tone', 'inks', 'duo', 'frame']) if (style[key] !== undefined) doc[key] = copy(style[key]);
    for (const [key, value] of Object.entries(style.values)) {
      const def = C.SLIDERS[key];
      if (!def) continue;
      const free = vary && value && key !== 'mirror' && C.ABSTRACT_KEYS.includes(key);
      doc.values[key] = free ? Math.round(C.clamp(value * r.range(1 - vary, 1 + vary), def.min, def.max)) : value;
    }
    doc.slides.forEach((s, i) => {
      if (s.locked) return;
      s.over = {};
      const plan = style.slides?.[i % style.slides.length];
      if (!plan) return;
      const modules = plan.modules.filter((m) => C.MODULES[m.type]?.variants[m.variant]);
      if (!modules.length) return;
      if (C.SHAPES[plan.shape]) s.shape = plan.shape;
      if (C.COMPOSITIONS[plan.composition]) s.composition = plan.composition;
      s.modules = modules.map((m) => ({ ...m, seed: r.int(0, 999999) }));
    });
  };

  /**
   * Pull a fresh variant toward something the user liked: its effects, or its
   * modules on about half of the slides. Colours and collage sliders stay.
   */
  C.applyTaste = function (doc, liked, r) {
    if (doc.mode !== 'collage') {
      for (const key of C.ABSTRACT_KEYS) {
        const def = C.SLIDERS[key], value = liked.values[key] ?? C.NEUTRAL[key];
        doc.values[key] = key === 'mirror' ? value : Math.round(C.clamp(value * r.range(0.75, 1.25), def.min, def.max));
      }
      if (C.INKS[liked.inks]) doc.inks = liked.inks;
    }
    if (doc.mode === 'abstract' || !liked.slides) return;
    for (const s of doc.slides) {
      if (s.locked || r.chance(0.5)) continue;
      const modules = r.pick(liked.slides).modules.filter((m) => C.MODULES[m.type]?.variants[m.variant]);
      if (modules.length) s.modules = modules.map((m) => ({ ...copy(m), seed: r.int(0, 999999) }));
    }
  };

  // ---- Lists that outlive a project: 'styles' and 'taste' (liked variants).
  //      Kept in <name>.json through server.py, else in this browser.
  C.loadList = async function (name) {
    try {
      const list = C.store.available ? await (await fetch(`api/${name}`)).json() : JSON.parse(localStorage.getItem(`collage-${name}`));
      return Array.isArray(list) ? list.filter((s) => s?.name && s.values) : [];
    } catch (err) {
      console.error(`Could not read ${name}`, err);
      return [];
    }
  };
  C.saveList = async function (name, list) {
    const body = JSON.stringify(list);
    if (!C.store.available) { localStorage.setItem(`collage-${name}`, body); return; }
    const res = await fetch(`api/${name}`, { method: 'PUT', body });
    if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  };
})();
