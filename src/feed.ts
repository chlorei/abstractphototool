/* feed.ts: try the cover next to earlier posts, the way the profile grid shows it. */
import { $, reason } from './dom';
import { isImageFile, loadFiles } from './photos';
import { advice, store } from './store';
import { cover as coverCrop, ctx2d, makeCanvas } from './util';

/** @param getCover () => canvas of the first slide */
export function setupFeed(getCover: () => HTMLCanvasElement) {
  const dialog = $('feed'), grid = $('feed-grid'), note = $('feed-note');
  const WIDTH = 600, HEIGHT = 800; // tiles are 3:4, like the profile grid

  function tile(cover = getCover()) {
    const c = makeCanvas(WIDTH, HEIGHT), ctx = ctx2d(c);
    const m = coverCrop(cover, { x: 0, y: 0, w: WIDTH, h: HEIGHT });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cover, m.sx, m.sy, m.sw, m.sh, 0, 0, WIDTH, HEIGHT);
    return c;
  }

  async function attempt(fn: () => unknown) {
    try {
      await fn();
    } catch (err) {
      console.error(err);
      note.textContent = `Не получилось: ${reason(err)}.${advice()}`;
    }
  }

  async function show(withCover = true) {
    const items = (await store.posts()).map(({ name, url, done }) => {
      const box = document.createElement('div');
      const img = new Image();
      img.alt = 'Прошлый пост';
      img.onload = () => done?.();
      img.src = url;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.title = 'Убрать из примерки';
      remove.setAttribute('aria-label', 'Убрать этот пост из примерки');
      remove.addEventListener('click', () => attempt(async () => {
        await store.removePost(name);
        await show(withCover);
      }));
      box.append(img, remove);
      return box;
    });
    if (withCover) {
      const box = document.createElement('div');
      box.className = 'new';
      box.append(tile());
      items.unshift(box);
    }
    grid.replaceChildren(...items);
    $('feed-add').disabled = !withCover;
    note.textContent = withCover ? 'Первый слайд как самый новый пост.' : 'Готово, теперь это один из прошлых постов.';
  }

  const keep = async (picture: HTMLCanvasElement, name: number) => {
    const blob = await new Promise<Blob | null>((resolve) => { picture.toBlob(resolve, 'image/jpeg', 0.9); });
    await store.savePost(`${name}.jpg`, blob!);
  };

  $('feed-open').addEventListener('click', () => {
    grid.replaceChildren();
    dialog.showModal();
    attempt(() => show());
  });
  $('feed-close').addEventListener('click', () => dialog.close());
  $('feed-add').addEventListener('click', () => attempt(async () => {
    await keep(tile(), Date.now());
    await show(false);
  }));
  $('feed-load').addEventListener('click', () => $('feed-files').click());
  $('feed-files').addEventListener('change', () => attempt(async () => {
    const files = [...$('feed-files').files!].filter(isImageFile), now = Date.now();
    $('feed-files').value = '';
    const { photos } = await loadFiles(files, (n, all) => { note.textContent = `Читаю посты: ${n} из ${all}`; });
    for (const [i, p] of photos.entries()) await keep(tile(p.raw), now + i);
    await show();
  }));
}
