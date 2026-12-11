import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync('index.html', 'utf8');
const source = readFileSync('src/dom.ts', 'utf8');

/** Tags of index.html by id. */
const tags = new Map([...page.matchAll(/<([a-z0-9]+)\b[^>]*?\sid="([^"]+)"/g)].map(([, tag, id]) => [id, tag]));
const listed = [...source.matchAll(/^ {2}'?([\w-]+)'?: HTML(\w+)Element;$/gm)].map(([, id, kind]) => [id, kind] as const);
const KINDS: Record<string, string> = { FieldSet: 'fieldset', Dialog: 'dialog', TextArea: 'textarea' };

describe('the typed list of page elements', () => {
  it('is found', () => expect(listed.length).toBeGreaterThan(80));
  it.each(listed)('%s is in index.html as %s', (id, kind) => {
    expect(tags.get(id)).toBe(KINDS[kind] ?? kind.toLowerCase());
  });
});

it('has no id twice', () => {
  const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
});

it('has every element the code asks for', () => {
  const used = ['main', 'feed', 'folder', 'projects', 'variants', 'video']
    .flatMap((file) => [...readFileSync(`src/${file}.ts`, 'utf8').matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]));
  expect(used.filter((id) => !tags.has(id))).toEqual([]);
});
