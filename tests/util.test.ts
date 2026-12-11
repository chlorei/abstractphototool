import { describe, expect, it } from 'vitest';
import { clamp, count, cover, lru, newId, rng } from '../src/util';

describe('rng', () => {
  it('repeats itself for the same seed', () => {
    const take = (seed: string, salt?: string) => { const r = rng(seed, salt); return Array.from({ length: 20 }, () => r()); };
    expect(take('a')).toEqual(take('a'));
    expect(take('a')).not.toEqual(take('b'));
    expect(take('a', 'mask')).not.toEqual(take('a', 'grain'));
  });
  // Saved projects keep only seeds, so these numbers must never change.
  it('draws the same numbers as when projects were saved', () => {
    const r = rng('first look');
    expect([r.int(0, 999999), r.int(0, 999999), r.int(0, 999999)]).toMatchInlineSnapshot(`
      [
        476139,
        414440,
        193127,
      ]
    `);
  });
  it('stays within its bounds', () => {
    const r = rng(1);
    const ints = new Set(Array.from({ length: 300 }, () => r.int(2, 5)));
    expect([...ints].sort()).toEqual([2, 3, 4, 5]);
    for (let i = 0; i < 300; i++) {
      const v = r.range(-1, 1);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThan(1);
    }
  });
});

it.each([[1, '1 лайк'], [2, '2 лайка'], [5, '5 лайков'], [11, '11 лайков'], [21, '21 лайк'], [112, '112 лайков'], [0, '0 лайков']])(
  'counts in Russian: %i', (n, text) => expect(count(n, 'лайк', 'лайка', 'лайков')).toBe(text));

it('clamps', () => expect([clamp(-1), clamp(0.5), clamp(9, 0, 5)]).toEqual([0, 0.5, 5]));

it('covers a region without leaving the picture', () => {
  for (const x of [0, 0.5, 1]) {
    const m = cover({ width: 400, height: 100 }, { x: 0, y: 0, w: 50, h: 50 }, { x, y: 0.5 });
    expect(m.sw / m.sh).toBeCloseTo(1);
    expect(m.sx).toBeGreaterThanOrEqual(0);
    expect(m.sx + m.sw).toBeLessThanOrEqual(400);
  }
});

it('remembers only the latest results', () => {
  const made: string[] = [], keep = lru<string>(2);
  const get = (key: string) => keep(key, () => { made.push(key); return key; });
  for (const key of ['a', 'b', 'a', 'c', 'a', 'b']) get(key);
  expect(made).toEqual(['a', 'b', 'c', 'b']);
});

it('makes ids that a server folder can have', () => expect(newId()).toMatch(/^[0-9a-f]{16}$/));
