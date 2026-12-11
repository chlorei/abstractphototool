/* A studio of its own for each test: the built page, a few made-up photos and no projects yet. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { test as base, expect, type Page } from '@playwright/test';

/** A PNG of coloured waves, different for every `n`. */
function picture(n: number, w = 640, h = 800) {
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0, at = 0; y < h; y++) {
    at++; // filter: none
    for (let x = 0; x < w; x++) {
      const v = Math.sin(x / (30 + n * 17)) * Math.cos(y / (90 - n * 9)) * 0.5 + 0.5;
      rows[at++] = 255 * v;
      rows[at++] = (40 * n + 200 * (y / h)) % 256;
      rows[at++] = 255 * (1 - v * (x / w));
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2], 8); // 8 bits, RGB
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

interface Studio {
  page: Page;
  saved(): string[]; // everything in exports/
  status(text: RegExp): Promise<void>;
  addPhotos(): Promise<void>;
}

export const test = base.extend<{ home: string; studio: Studio }>({
  home: async ({}, use) => {
    const home = mkdtempSync(join(tmpdir(), 'studio-'));
    mkdirSync(join(home, 'app'));
    for (const name of ['server.py', 'dist']) cpSync(name, join(home, 'app', name), { recursive: true });
    for (let n = 1; n <= 5; n++) writeFileSync(join(home, `photo ${n}.png`), picture(n));
    await use(home);
    rmSync(home, { recursive: true, force: true });
  },
  studio: async ({ home, page }, use) => {
    const server = spawn('python3', [join(home, 'app', 'server.py'), '--no-open'], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    const url = await new Promise<string>((resolve, reject) => {
      let text = '';
      const read = (data: Buffer) => { text += data; const found = text.match(/http:\S+/); if (found) resolve(found[0]); };
      server.stdout.on('data', read);
      server.stderr.on('data', (data: Buffer) => { text += data; });
      server.on('exit', () => reject(new Error(text)));
    });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.stack ?? err.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(url);
    await expect(page.locator('#tabs .tab.on')).toBeVisible();
    const status = (text: RegExp) => expect(page.locator('#status')).toHaveText(text, { timeout: 60_000 });
    await use({
      page, status,
      saved: () => readdirSync(join(home, 'exports'), { recursive: true }).map(String).filter((f) => /\.\w+$/.test(f)).sort(),
      async addPhotos() {
        await page.click('#tab-photos');
        await page.click('#from-folder');
        await page.click('#folder-random');
        await page.click('#folder-add');
        await status(/^Добавлено 5 фото/);
        await page.click('#tab-slide');
      },
    });
    server.removeAllListeners('exit');
    server.kill();
    expect(errors).toEqual([]);
  },
});
export { expect };

/** A fingerprint of the picture on the stage, without the panels over it. */
export async function look(page: Page) {
  const shot = async () => createHash('sha1').update(await page.screenshot({ style: 'body > :not(#stage) { visibility: hidden !important }' })).digest('hex');
  let last = '', next = await shot();
  while (next !== last) { // until drawing settles
    await page.waitForTimeout(400);
    [last, next] = [next, await shot()];
  }
  return next;
}
