/* feed.ts: try the cover next to earlier posts, the way the profile grid shows it. */
import { $, reason } from './dom';
import { cover as coverCrop, ctx2d, makeCanvas } from './util';

async function call(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return res;
}

/** @param getCover () => canvas of the first slide */
export function setupFeed(getCover: () => HTMLCanvasElement) {
  const dialog = $('feed'), grid = $('feed-grid'), note = $('feed-note');
  const WIDTH = 600, HEIGHT = 800; // tiles are 3:4, like the profile grid

  function tile() {
    const cover = getCover(), c = makeCanvas(WIDTH, HEIGHT), ctx = ctx2d(c);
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
      note.textContent = `Не получилось: ${reason(err)}. Окно Терминала со студией открыто?`;
    }
  }

  async function show(withCover = true) {
    const { posts } = await (await call('api/feed')).json();
    const items = posts.map((name: string) => {
      const box = document.createElement('div');
      const img = new Image();
      img.alt = 'Прошлый пост';
      img.src = `feed/${name}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.title = 'Убрать из примерки';
      remove.setAttribute('aria-label', 'Убрать этот пост из примерки');
      remove.addEventListener('click', () => attempt(async () => {
        await call(`api/feed/${name}`, { method: 'DELETE' });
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

  $('feed-open').addEventListener('click', () => {
    grid.replaceChildren();
    dialog.showModal();
    attempt(() => show());
  });
  $('feed-close').addEventListener('click', () => dialog.close());
  $('feed-add').addEventListener('click', () => attempt(async () => {
    const blob = await new Promise<Blob | null>((resolve) => { tile().toBlob(resolve, 'image/jpeg', 0.9); });
    await call(`api/feed/${Date.now()}.jpg`, { method: 'PUT', body: blob });
    await show(false);
  }));
}
