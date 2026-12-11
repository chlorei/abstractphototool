import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, look, test } from './studio';

test('photos from the folder, new variants, undo and the project after a reload', async ({ studio, page }) => {
  await studio.addPhotos();
  const first = await look(page);
  await page.keyboard.press('m');
  expect(await look(page)).not.toBe(first);
  await page.click('#undo');
  expect(await look(page)).toBe(first);
  await page.selectOption('#frame', 'film');
  const framed = await look(page);
  await expect(page.locator('#saved')).toHaveText('Сохранено');
  await page.reload();
  await expect(page.locator('#frame')).toHaveValue('film');
  await expect(page.locator('#saved')).toHaveText('Сохранено');
  await page.evaluate(() => { document.getElementById('status')!.textContent = ''; });
  expect(await look(page)).toBe(framed);
});

test('every mode, frame, look and style draws something of its own', async ({ studio, page }) => {
  await studio.addPhotos();
  const seen = new Set<string>();
  for (const mode of ['collage', 'abstract', 'mixed']) {
    await page.click(`#modes [data-key=${mode}]`);
    seen.add(await look(page));
  }
  for (const frame of ['print', 'worn', 'polaroid', 'film']) {
    await page.selectOption('#frame', frame);
    seen.add(await look(page));
  }
  expect(seen.size).toBe(7);
  const styles = page.locator('#styles > button');
  for (let i = 0; i < (await styles.count()) - 1; i++) {
    await styles.nth(i).click();
    seen.add(await look(page));
  }
  expect(seen.size).toBe(7 + (await styles.count()) - 1);
});

test('a page of variants: likes stay, a click takes one, undo brings the old one back', async ({ studio, page }) => {
  await studio.addPhotos();
  const before = await look(page);
  await page.keyboard.press('v');
  await expect(page.locator('#variants-grid canvas')).toHaveCount(12, { timeout: 60_000 });
  await page.locator('.heart').nth(2).click();
  await expect(page.locator('#taste-note')).toContainText('1 лайк');
  await page.click('#variants-more');
  await expect(page.locator('.heart[aria-pressed=true]')).toHaveCount(1);
  await page.locator('#variants-grid .open:enabled').nth(3).click();
  expect(await look(page)).not.toBe(before);
  await page.click('#undo');
  expect(await look(page)).toBe(before);
});

test('saving every kind of picture', async ({ studio, page }) => {
  await studio.addPhotos();
  const slides = Number(await page.locator('#count').textContent());
  for (const [what, least] of [['all', slides], ['pano', 1], ['slide', 1], ['photos', 1], ['versions', 1], ['layers', 1]] as const) {
    const had = what === 'all' ? 0 : studio.saved().length;
    await page.selectOption('#save-what', what);
    await page.evaluate(() => { document.getElementById('status')!.textContent = ''; });
    await page.click('#save');
    await studio.status(/^Готово/);
    expect(studio.saved().length - had, what).toBeGreaterThanOrEqual(least);
  }
});

test('video is an MP4 with H.264', async ({ studio, page, home }) => {
  await studio.addPhotos();
  await page.click('#modes [data-key=mixed]');
  await page.click('#video-open');
  await page.selectOption('#video-length', '5');
  await page.click('#video-save');
  await expect(page.locator('#video-note')).toHaveText(/^Готово: 1 видео/, { timeout: 80_000 });
  const [name] = studio.saved(), file = join(home, 'exports', name);
  expect(name).toMatch(/\.mp4$/);
  expect(statSync(file).size).toBeGreaterThan(200_000);
  const data = readFileSync(file).toString('latin1');
  expect(data.slice(4, 8)).toBe('ftyp');
  expect(data).toContain('avcC');
});

test('several projects, own styles, the feed', async ({ studio, page }) => {
  await studio.addPhotos();
  const first = await look(page);
  await page.click('#project-new');
  await expect(page.locator('#tabs .tab')).toHaveCount(2);
  await studio.status(/для примера/);
  await page.locator('#tabs .name').first().click();
  await expect(page.locator('#tabs .tab').first()).toHaveClass(/on/);
  await studio.status(/^$/);
  expect(await look(page)).toBe(first);

  await page.locator('#styles button', { hasText: '+ Свой' }).click();
  await page.keyboard.type('Мой вид');
  await page.keyboard.press('Enter');
  await studio.status(/Стиль «Мой вид» сохранён/);
  await page.click('#projects-open');
  await expect(page.locator('.project').first()).toBeVisible();
  await page.click('#projects-close');
  await page.click('#feed-open');
  await expect(page.locator('#feed')).toBeVisible();
  await page.click('#feed-close');
});

test('opens without the server, by a double click on dist/index.html', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(pathToFileURL(resolve('dist/index.html')).href);
  const before = await look(page);
  await page.keyboard.press('m');
  expect(await look(page)).not.toBe(before);
  const download = page.waitForEvent('download');
  await page.click('#save');
  expect((await download).suggestedFilename()).toMatch(/\.(zip|png|jpg)$/);
  expect(errors).toEqual([]);
});
