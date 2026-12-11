/* folder.ts: pick photos from the project folder (served by server.py). */
import type { PhotoSource } from './types';
import { $ } from './dom';
import { photosText } from './util';

const url = (kind: string, name: string) => `api/${kind}?name=${encodeURIComponent(name)}`;
async function fetchPhoto(name: string) {
  const res = await fetch(url('photo', name));
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return res.blob();
}
/** A project-folder photo as loadFiles wants it. */
export const folderPhoto = (name: string): PhotoSource => ({ id: `folder:${name}`, name, type: '', read: () => fetchPhoto(name) });

/**
 * @param roomLeft () => how many more photos the app can take
 * @param onPick   (sources) => void; sources are folderPhoto objects
 */
export function setupFolderPicker(roomLeft: () => number, onPick: (photos: PhotoSource[]) => void) {
  const dialog = $('folder'), grid = $('folder-grid');
  let names: string[] = [];
  let last = -1; // anchor for Shift-click ranges
  const chosen = new Set<string>();

  function sync() {
    [...grid.children].forEach((b, i) => b.setAttribute('aria-pressed', String(chosen.has(names[i]))));
    const n = chosen.size, room = roomLeft();
    $('folder-add').disabled = !n || n > room;
    $('folder-add').textContent = n ? `Добавить ${photosText(n)}` : 'Добавить';
    $('folder-note').textContent = n > room
      ? `Поместится ещё ${room}. Сними выделение с ${n - room}.`
      : 'Нажимай на фото, чтобы выбрать. Shift выделяет подряд.';
  }

  function build() {
    grid.replaceChildren(...names.map((name, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = name;
      const img = new Image();
      img.loading = 'lazy';
      img.alt = name;
      img.src = url('thumb', name);
      b.append(img);
      b.addEventListener('click', (e) => {
        const on = !chosen.has(name);
        const from = e.shiftKey && last >= 0 ? last : i;
        for (let k = Math.min(from, i); k <= Math.max(from, i); k++) {
          if (on) chosen.add(names[k]);
          else chosen.delete(names[k]);
        }
        last = i;
        sync();
      });
      return b;
    }));
  }

  $('from-folder').addEventListener('click', async () => {
    let data: { folder: string; photos: string[] };
    try {
      if (location.protocol === 'file:') throw new Error('no server');
      const res = await fetch('api/photos');
      if (!res.ok) throw new Error(String(res.status));
      data = await res.json();
    } catch {
      // Opened without the launcher: let the browser ask for a folder.
      $('directory').click();
      return;
    }
    names = data.photos;
    chosen.clear();
    last = -1;
    $('folder-title').textContent = names.length
      ? `${photosText(names.length)} в папке «${data.folder}»`
      : `В папке «${data.folder}» нет фото`;
    build();
    sync();
    dialog.showModal();
  });

  $('folder-random').addEventListener('click', () => {
    chosen.clear();
    // iPhone screenshots are PNG, so prefer everything else when there is enough.
    const camera = names.filter((n) => !/\.png$/i.test(n));
    const pool = camera.length >= 10 ? camera : [...names];
    const want = Math.min(24, roomLeft(), pool.length);
    while (chosen.size < want) {
      chosen.add(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }
    sync();
  });
  $('folder-clear').addEventListener('click', () => { chosen.clear(); sync(); });
  $('folder-cancel').addEventListener('click', () => dialog.close());
  $('folder-add').addEventListener('click', () => {
    dialog.close();
    onPick(names.filter((n) => chosen.has(n)).map(folderPhoto));
  });
}
