import { expect, test, type Page } from '@playwright/test';

const run = <T>(page: Page, name: string, mode: string, seed: string) =>
  page.evaluate(`import('/tests/browser/render.ts').then((m) => m.${name}('${mode}', '${seed}'))`) as Promise<T>;

test.beforeEach(({ page }) => page.goto('http://localhost:5198/tests/browser/blank.html').then(() => {}));

for (const mode of ['collage', 'abstract', 'mixed']) {
  test(`${mode}: a film ends where it began`, async ({ page }) => {
    for (const seed of ['a', 'b']) {
      const { step, seam } = await run<{ step: number; seam: number }>(page, 'seam', mode, seed);
      expect(step).toBeGreaterThan(0);
      expect(seam).toBeLessThan(step * 2 + 0.5);
    }
  });
  test(`${mode}: the first frame is the picture itself`, async ({ page }) => {
    expect(await run<number>(page, 'firstFrame', mode, 'c')).toBeLessThan(1);
  });
  test(`${mode}: the same project looks the same every time`, async ({ page }) => {
    expect(await run<number>(page, 'repeats', mode, 'd')).toBe(0);
  });
}
