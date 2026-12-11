/* projects.ts: saving projects through server.py, and the project browser. */
import type { Doc, PhotoRef, PhotoSource, Roles } from './types';
import { $, reason } from './dom';
import { folderPhoto } from './folder';
import { newId, photosText } from './util';

const at = (id: string, rest = '') => `api/projects/${id}${rest}`;

async function call(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return res;
}

/** project.json */
export interface ProjectFile { version: number; name: string; doc: Doc; roles: Roles; photos: PhotoRef[] }
interface ProjectCard { id: string; name: string; photos: number; updated: number; preview: boolean }

export const store = {
  available: false, // false when index.html was opened without the launcher
  async list(): Promise<ProjectCard[]> {
    return (await (await call('api/projects')).json()).projects;
  },
  async connect(): Promise<ProjectCard[]> {
    try {
      const list = await store.list();
      store.available = true;
      return list;
    } catch {
      return [];
    }
  },
  load: async (id: string): Promise<ProjectFile> => (await call(at(id))).json(),
  save: (id: string, data: ProjectFile, leaving = false) =>
    call(at(id), { method: 'PUT', body: JSON.stringify(data), keepalive: leaving }),
  savePreview: (id: string, blob: Blob) => call(at(id, '/preview.jpg'), { method: 'PUT', body: blob }),
  savePhoto: (id: string, key: string, blob: Blob) => call(at(id, `/photos/${key}.jpg`), { method: 'PUT', body: blob }),
  copy: (id: string, to: string, name: string) => call(at(id, `/copy?to=${to}&name=${encodeURIComponent(name)}`), { method: 'POST' }),
  remove: (id: string) => call(at(id), { method: 'DELETE' }),
};

/** Turn a saved reference {id, name} into something loadFiles can read. */
export const photoSource = (project: string, ref: PhotoRef): PhotoSource =>
  ref.id.startsWith('folder:') ? folderPhoto(ref.name)
    : { ...ref, type: '', url: at(project, `/photos/${ref.id.slice(5)}.jpg`) };

interface BrowserActions {
  open(id: string): void;
  rename(id: string, name: string): Promise<void>;
  removed(id: string): Promise<void>;
  beforeList(): Promise<void>; // save what is open
}
export function setupProjectBrowser(on: BrowserActions) {
  const dialog = $('projects'), grid = $('projects-grid');
  const when = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });

  function card(p: ProjectCard) {
    const box = document.createElement('div');
    box.className = 'project';
    const button = (text: string, label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.setAttribute('aria-label', `${label} ${p.name}`);
      b.addEventListener('click', fn);
      return b;
    };
    const open = button('', 'Открыть', () => { dialog.close(); on.open(p.id); });
    open.className = 'open';
    if (p.preview) {
      const img = new Image();
      img.alt = '';
      img.src = `${at(p.id, '/preview.jpg')}?t=${p.updated}`;
      open.append(img);
    }
    const name = document.createElement('input');
    name.type = 'text';
    name.value = p.name;
    name.maxLength = 60;
    name.setAttribute('aria-label', 'Название проекта');
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    name.addEventListener('change', async () => {
      const next = name.value.trim();
      if (!next) { name.value = p.name; return; }
      await attempt(() => on.rename(p.id, next));
      p.name = next;
    });
    const info = document.createElement('p');
    info.textContent = `${photosText(p.photos)}, ${when.format(p.updated * 1000)}`;
    const tools = document.createElement('div');
    tools.className = 'row';

    const remove = button('Удалить', 'Удалить', () => {
      // Second click confirms, in place.
      if (remove.dataset.sure) {
        attempt(async () => { await on.removed(p.id); await show(); });
        return;
      }
      remove.dataset.sure = '1';
      remove.textContent = 'Точно в Корзину?';
      setTimeout(() => { delete remove.dataset.sure; remove.textContent = 'Удалить'; }, 3500);
    });
    tools.append(
      button('Копия', 'Сделать копию:', () => attempt(async () => {
        await store.copy(p.id, newId(), `${p.name} копия`);
        await show();
      })), remove);
    box.append(open, name, info, tools);
    return box;
  }

  async function attempt(fn: () => unknown) {
    try {
      await fn();
    } catch (err) {
      console.error(err);
      $('projects-note').textContent = `Не получилось: ${reason(err)}. Окно Терминала со студией открыто?`;
    }
  }

  async function show() {
    await on.beforeList(); // include the latest edits and previews
    const list = await store.list();
    $('projects-note').textContent = list.length ? '' : 'Пока ничего не сохранено. Проект сохранится сам после первого изменения.';
    grid.replaceChildren(...list.map(card));
  }

  $('projects-open').addEventListener('click', () => {
    grid.replaceChildren();
    $('projects-note').textContent = '';
    dialog.showModal();
    attempt(show);
  });
  $('projects-close').addEventListener('click', () => dialog.close());
}
