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

const local = (file: string) => pathToFileURL(resolve(file)).href;
const pictures = (home: string) => [1, 2, 3, 4, 5].map((n) => join(home, `photo ${n}.png`));

test('arranging the panorama: tools, dragging a slide, its centre and photos', async ({ studio, page }) => {
  await studio.addPhotos();
  const heads = page.locator('#heads .head'), seen = new Set([await look(page)]);
  const changes = async () => { const now = await look(page); expect(seen.has(now)).toBe(false); seen.add(now); };
  const first = [...seen][0];

  await page.click('#slide-add');
  await expect(heads).toHaveCount(6);
  await expect(page.locator('#slide-title')).toHaveText('Слайд 2');
  await changes();
  await page.click('#slide-remove');
  await expect(heads).toHaveCount(5);
  expect(await look(page)).toBe(first);
  await page.locator('#heads .pick').first().click();
  await page.click('#photo-bigger');
  await changes();
  await page.click('#undo');
  expect(await look(page)).toBe(first);

  // The first slide to the place after the third, and back with the undo button
  const box = (await page.locator('#heads .pick').first().boundingBox())!, third = (await heads.nth(2).boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(third.x + third.width - 20, box.y + 40, { steps: 5 });
  await expect(page.locator('#slot')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('#slide-title')).toHaveText('Слайд 3');
  await changes();
  await page.click('#undo');
  expect(await look(page)).toBe(first);

  // A photo from the panel onto slide 4
  await page.click('#tab-photos');
  const tag = page.locator('#strip .thumb').nth(1).locator('.tag'), target = (await heads.nth(3).boundingBox())!;
  await page.locator('#strip .use').nth(1).dragTo(page.locator('#stage canvas'), { targetPosition: { x: target.x + target.width / 2, y: target.y + 120 } });
  await expect(page.locator('#slide-title')).toHaveText('Слайд 4');
  await expect(tag).toContainText('4');
  await expect(page.locator('body')).not.toHaveClass(/dropping/);

  // A click sets the centre, then it can be dragged; both are one step back each
  const before = await look(page), x = target.x + target.width / 2, y = target.y + 120;
  await page.mouse.click(x, y);
  const placed = await look(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 60, { steps: 6 });
  await page.mouse.up();
  expect(await look(page)).not.toBe(placed);
  await page.click('#undo');
  expect(await look(page)).toBe(placed);
  await page.click('#undo');
  expect(await look(page)).toBe(before);
});

test('a panorama of 15 slides draws and saves', async ({ studio, page }) => {
  await studio.addPhotos();
  for (let n = 5; n < 15; n++) await page.click('#slide-add');
  await expect(page.locator('#heads .head')).toHaveCount(15);
  await expect(page.locator('#slide-add')).toBeDisabled();
  await look(page);
  await page.selectOption('#save-what', 'both');
  await page.click('#save');
  await studio.status(/^Готово: 16 картинок/);
});

test('without the server: a double click, everything kept in the browser', async ({ page, home }) => {
  await page.goto(local('index.html')); // the source page sends you to the built one
  await expect(page).toHaveURL(/dist\/index\.html$/);
  await expect(page.locator('#tabs .tab.on')).toBeVisible();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setInputFiles('#files', pictures(home));
  await expect(page.locator('#status')).toHaveText(/^Добавлено 5 фото/);
  await page.keyboard.press('m');
  const mine = await look(page);
  await expect(page.locator('#saved')).toHaveText('Сохранено в браузере');
  await page.reload();
  await expect(page.locator('#saved')).toHaveText('Сохранено в браузере');
  expect(await look(page)).toBe(mine);

  // An edit right before leaving is kept too
  await page.selectOption('#frame', 'print');
  await page.reload();
  await expect(page.locator('#frame')).toHaveValue('print');

  await page.click('#projects-open');
  await page.locator('.project').getByText('Копия', { exact: true }).click();
  await expect(page.locator('.project')).toHaveCount(2);
  await expect(page.locator('.project img').first()).toBeVisible();
  await page.locator('.project').first().getByText('Удалить').click();
  await page.getByText('Точно, насовсем?').click();
  await expect(page.locator('.project')).toHaveCount(1);
  await page.click('#projects-close');

  await page.click('#feed-open');
  await page.setInputFiles('#feed-files', pictures(home).slice(0, 2));
  await expect(page.locator('#feed-grid img')).toHaveCount(2);
  await page.click('#feed-close');

  const download = page.waitForEvent('download');
  await page.click('#save');
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);
  expect(errors).toEqual([]);
});

test('a project travels as one file, from the server to a bare browser', async ({ studio, page, home, browser }) => {
  await studio.addPhotos();
  await page.click('#modes [data-key=mixed]');
  await page.locator('#heads .lock').nth(1).click(); // keeps its own list of photos
  const mine = await look(page), file = join(home, 'mine.collage');
  const download = page.waitForEvent('download');
  await page.click('#project-file');
  expect((await download).suggestedFilename()).toBe('Проект 1.collage');
  await (await download).saveAs(file);

  const other = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await other.goto(local('Студия.html'));
  await expect(other).toHaveURL(/dist\/index\.html$/);
  await other.setInputFiles('#project-files', file);
  await expect(other.locator('#saved')).toHaveText('Сохранено в браузере');
  await expect(other.locator('#tabs .tab.on')).toContainText('Проект 1');
  expect(Number(await other.locator('#strip .thumb').count())).toBe(5);
  const there = await look(other);
  await other.reload();
  await expect(other.locator('#saved')).toHaveText('Сохранено в браузере');
  expect(await look(other)).toBe(there);
  expect(there).toBe(mine);

  await other.setInputFiles('#project-files', { name: 'broken.collage', mimeType: '', buffer: Buffer.from('nonsense') });
  await expect(other.locator('#status')).toHaveText(/не файл проекта/);
  await other.close();
});
