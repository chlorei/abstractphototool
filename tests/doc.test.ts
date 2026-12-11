import { describe, expect, it } from 'vitest';
import type { Doc, Photo } from '../src/types';
import { SLIDERS, clampCount, dealLeads, mutate, newDoc, reroll, resizeDoc, setLock, upgradeDoc } from '../src/architecture';
import { MASKS, MODULES } from '../src/modules';
import { BLENDS } from '../src/engine';
import { FRAMES } from '../src/frame';
import { SHAPES } from '../src/shapes';
import { COMPOSITIONS } from '../src/context';
import { STYLES, applyStyle, captureStyle } from '../src/styles';
import { FORMATS, rng } from '../src/util';

// The document needs little of a photo, and none of its pixels.
const photo = (id: string, screenshot = false) => ({ id, name: id, info: { screenshot } }) as Photo;
const photos = ['a', 'b', 'c', 'd'].map((id) => photo(id));
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const make = (seed: string, mode = 'collage') => {
  const doc = newDoc(), r = rng(seed);
  doc.mode = mode;
  resizeDoc(doc, photos, {}, r);
  mutate(doc, photos, {}, r);
  return doc;
};

/** Everything in a document names something that exists. */
function check(doc: Doc) {
  expect(doc.slides).toHaveLength(doc.count);
  expect(FRAMES).toHaveProperty(doc.frame);
  for (const [key, value] of Object.entries(doc.values)) {
    expect(SLIDERS, key).toHaveProperty(key);
    expect(value, key).toBeGreaterThanOrEqual(SLIDERS[key].min);
    expect(value, key).toBeLessThanOrEqual(SLIDERS[key].max);
  }
  for (const s of doc.slides) {
    expect(photos.map((p) => p.id)).toContain(s.lead);
    expect(SHAPES).toHaveProperty(s.shape);
    expect(COMPOSITIONS).toHaveProperty(s.composition);
    expect(s.modules.length).toBeGreaterThan(0);
    for (const m of s.modules) {
      expect(MODULES[m.type].variants).toHaveProperty(m.variant);
      expect(MASKS).toHaveProperty(m.mask);
      expect(BLENDS).toHaveProperty(m.blend);
    }
  }
}

describe('a new variant', () => {
  it.each(['collage', 'abstract', 'mixed'])('is always valid: %s', (mode) => {
    for (let i = 0; i < 60; i++) check(make(`${mode}${i}`, mode));
  });
  it('is the same for the same seed', () => {
    expect(make('x')).toEqual(make('x'));
    expect(make('x')).not.toEqual(make('y'));
  });
});

describe('a locked slide', () => {
  it('is left alone by everything that changes the rest', () => {
    for (const mode of ['collage', 'abstract', 'mixed']) {
      const doc = make('lock', mode), r = rng('after'), s = doc.slides[1];
      setLock(doc, s, photos, {}, true);
      const before = copy(s);
      mutate(doc, photos, {}, r);
      reroll(doc, r);
      STYLES.forEach((style) => applyStyle(doc, style, r));
      expect(doc.slides[1]).toEqual(before);
      check(doc);
    }
  });
  it('can be unlocked', () => {
    const doc = make('lock');
    setLock(doc, doc.slides[0], photos, {}, true);
    expect(doc.slides[0].locked).not.toBeNull();
    setLock(doc, doc.slides[0], photos, {}, false);
    expect(doc.slides[0].locked).toBeNull();
  });
});

it('reroll keeps the settings and changes the drawing', () => {
  const doc = make('reroll'), before = copy(doc);
  reroll(doc, rng('again'));
  expect(doc.values).toEqual(before.values);
  expect(doc.slides.map((s) => s.modules.map((m) => [m.type, m.variant]))).toEqual(before.slides.map((s) => s.modules.map((m) => [m.type, m.variant])));
  expect(doc.slides.map((s) => s.seed)).not.toEqual(before.slides.map((s) => s.seed));
});

it('never leads with a photo that is turned off', () => {
  for (let i = 0; i < 30; i++) {
    const doc = make(`roles${i}`), roles = { a: 'off', b: 'detail' };
    dealLeads(doc, photos, roles, rng(i), doc.slides.map((_, k) => k));
    for (const s of doc.slides) expect(['c', 'd']).toContain(s.lead);
  }
});

it('leads with a screenshot only when asked to', () => {
  const mixed = [photo('shot', true), photo('a'), photo('b')], doc = make('shots'), all = doc.slides.map((_, k) => k);
  for (let i = 0; i < 30; i++) {
    dealLeads(doc, mixed, {}, rng(i), all);
    expect(doc.slides.map((s) => s.lead)).not.toContain('shot');
  }
});

it('holds the number of slides within the format', () => {
  for (const [format, { max }] of Object.entries(FORMATS)) {
    for (const n of [-3, 1, 99]) {
      const doc = newDoc();
      Object.assign(doc, { format, count: n });
      clampCount(doc);
      resizeDoc(doc, photos, {}, rng(n));
      expect(doc.slides).toHaveLength(Math.min(max, Math.max(1, n)));
    }
  }
});

it('opens a project saved before newer sliders existed', () => {
  const { frame: _frame, ...old } = newDoc() as Partial<Doc>;
  old.values = { mix: 3, space: 10 };
  const doc = upgradeDoc(old as Doc);
  expect(doc.frame).toBe('none');
  expect(Object.keys(doc.values).sort()).toEqual(Object.keys(newDoc().values).sort());
  expect(doc.values.space).toBe(10);
});

it('captures a style that brings the look back', () => {
  const doc = make('style', 'mixed'), style = captureStyle(doc, 'Мой');
  const other = make('other', 'collage');
  applyStyle(other, copy(style), rng(1));
  expect(other.mode).toBe('mixed');
  expect(captureStyle(other, 'Мой').values).toEqual(style.values);
  check(other);
});
