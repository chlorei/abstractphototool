/* store.ts: where projects live. Through server.py they are files next to the
   studio; opened by a double click, the studio keeps them in this browser. */
import type { Doc, PhotoRef, PhotoSource, Roles } from './types';
import { folderPhoto } from './folder';

/** project.json */
export interface ProjectFile { version: number; name: string; doc: Doc; roles: Roles; photos: PhotoRef[] }
export interface ProjectCard { id: string; name: string; photos: number; updated: number; preview: boolean }
/** A picture to show; `done` frees it once it has loaded. */
export interface Picture { name: string; url: string; done?(): void }

interface Store {
  available: boolean; // false when nothing can be kept
  server: boolean; // server.py is running: it also has the photo folder and writes exports
  list(): Promise<ProjectCard[]>; // latest first
  load(id: string): Promise<ProjectFile>;
  /** @param leaving the page is about to close */
  save(id: string, data: ProjectFile, leaving?: boolean): Promise<unknown>;
  copy(id: string, to: string, name: string): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  preview(id: string): Promise<Picture>;
  savePreview(id: string, blob: Blob): Promise<unknown>;
  photo(id: string, key: string): Promise<Blob>;
  savePhoto(id: string, key: string, blob: Blob): Promise<unknown>;
  posts(): Promise<Picture[]>; // the feed, newest first
  savePost(name: string, blob: Blob): Promise<unknown>;
  removePost(name: string): Promise<unknown>;
}

// ---- server.py -----------------------------------------------------------
export async function call(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return res;
}
const at = (id: string, rest = '') => `api/projects/${id}${rest}`;

const server: Store = {
  available: true,
  server: true,
  list: async () => (await (await call('api/projects')).json()).projects,
  load: async (id) => (await call(at(id))).json(),
  save: (id, data, leaving = false) => call(at(id), { method: 'PUT', body: JSON.stringify(data), keepalive: leaving }),
  copy: (id, to, name) => call(at(id, `/copy?to=${to}&name=${encodeURIComponent(name)}`), { method: 'POST' }),
  remove: (id) => call(at(id), { method: 'DELETE' }),
  preview: async (id) => ({ name: id, url: `${at(id, '/preview.jpg')}?t=${Date.now()}` }),
  savePreview: (id, blob) => call(at(id, '/preview.jpg'), { method: 'PUT', body: blob }),
  photo: async (id, key) => (await call(at(id, `/photos/${key}.jpg`))).blob(),
  savePhoto: (id, key, blob) => call(at(id, `/photos/${key}.jpg`), { method: 'PUT', body: blob }),
  posts: async () => (await (await call('api/feed')).json()).posts.map((name: string) => ({ name, url: `feed/${name}` })),
  savePost: (name, blob) => call(`api/feed/${name}`, { method: 'PUT', body: blob }),
  removePost: (name) => call(`api/feed/${name}`, { method: 'DELETE' }),
};

// ---- This browser --------------------------------------------------------
type Table = 'projects' | 'previews' | 'photos' | 'feed';
const TABLES: Table[] = ['projects', 'previews', 'photos', 'feed'];
interface Row { id: string; updated: number; data: ProjectFile }
let db: IDBDatabase;

const openDb = () => new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open('collage-studio', 1);
  req.onupgradeneeded = () => TABLES.forEach((name) => req.result.createObjectStore(name));
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

/** Run one transaction; it has reached the disk once the promise resolves. */
function run<T>(mode: IDBTransactionMode, tables: Table[], fn: (table: (name: Table) => IDBObjectStore) => IDBRequest<T> | void) {
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(tables, mode), req = fn((name) => t.objectStore(name));
    t.oncomplete = () => resolve(req?.result as T);
    t.onabort = t.onerror = () => reject(t.error?.name === 'QuotaExceededError'
      ? new Error('в браузере кончилось место. Сохрани старые проекты файлами и удали их отсюда') : t.error);
  });
}
async function get<T>(table: Table, key: string) {
  const found = await run<T | undefined>('readonly', [table], (t) => t(table).get(key));
  if (found === undefined) throw new Error('этого больше нет в браузере');
  return found;
}
const put = (table: Table, key: string, value: unknown) => run('readwrite', [table], (t) => t(table).put(value, key));
const keys = (table: Table) => run<IDBValidKey[]>('readonly', [table], (t) => t(table).getAllKeys()) as Promise<string[]>;
const photosOf = (id: string) => IDBKeyRange.bound(`${id}/`, `${id}0`); // "0" is the character after "/"
const picture = (name: string, blob: Blob): Picture => {
  const url = URL.createObjectURL(blob);
  return { name, url, done: () => URL.revokeObjectURL(url) };
};

const LEFT = 'collage-left';
/** Finish the save that the page was closed on. */
async function finishLeft() {
  try {
    const row: Row | null = JSON.parse(localStorage.getItem(LEFT)!);
    if (!row) return;
    const kept = await run<Row | undefined>('readonly', ['projects'], (t) => t('projects').get(row.id));
    if (!kept || kept.updated < row.updated) await put('projects', row.id, row);
    localStorage.removeItem(LEFT);
  } catch (err) {
    console.error('Could not finish the last save', err);
  }
}

const browser: Store = {
  available: true,
  server: false,
  async list() {
    const [rows, previews] = [await run<Row[]>('readonly', ['projects'], (t) => t('projects').getAll()), new Set(await keys('previews'))];
    return rows.sort((a, b) => b.updated - a.updated).map(({ id, updated, data }) =>
      ({ id, name: data.name, photos: data.photos.length, updated: updated / 1000, preview: previews.has(id) }));
  },
  load: async (id) => (await get<Row>('projects', id)).data,
  save(id, data, leaving = false) {
    const row: Row = { id, updated: Date.now(), data };
    // A closing page may not finish a transaction, so leave a note as well.
    if (leaving) try { localStorage.setItem(LEFT, JSON.stringify(row)); } catch { /* full: hope for the best */ }
    return put('projects', id, row);
  },
  async copy(id, to, name) {
    const row = await get<Row>('projects', id);
    await run('readwrite', ['projects', 'previews', 'photos'], (t) => {
      t('projects').put({ id: to, updated: Date.now(), data: { ...row.data, name } }, to);
      const preview = t('previews').get(id);
      preview.onsuccess = () => { if (preview.result) t('previews').put(preview.result, to); };
      const photos = t('photos').openCursor(photosOf(id));
      photos.onsuccess = () => {
        const c = photos.result;
        if (!c) return;
        t('photos').put(c.value, to + String(c.key).slice(id.length));
        c.continue();
      };
    });
  },
  remove(id) {
    if (localStorage.getItem(LEFT)?.includes(id)) localStorage.removeItem(LEFT); // or it would come back
    return run('readwrite', ['projects', 'previews', 'photos'], (t) => {
      t('projects').delete(id);
      t('previews').delete(id);
      t('photos').delete(photosOf(id));
    });
  },
  preview: async (id) => picture(id, await get('previews', id)),
  savePreview: (id, blob) => put('previews', id, blob),
  photo: (id, key) => get('photos', `${id}/${key}`),
  savePhoto: (id, key, blob) => put('photos', `${id}/${key}`, blob),
  async posts() {
    const names = (await keys('feed')).sort((a, b) => parseInt(b) - parseInt(a));
    return Promise.all(names.map(async (name) => picture(name, await get('feed', name))));
  },
  savePost: (name, blob) => put('feed', name, blob),
  removePost: (name) => run('readwrite', ['feed'], (t) => { t('feed').delete(name); }),
};

// --------------------------------------------------------------------------
export let store: Store = { ...server, available: false, server: false };

/** Find out where to keep things. @returns the saved projects */
export async function connect(): Promise<ProjectCard[]> {
  if (location.protocol !== 'file:') {
    try {
      const list = await server.list();
      store = server;
      return list;
    } catch { /* a plain web server: keep everything in the browser */ }
  }
  try {
    db = await openDb();
    await finishLeft();
    const list = await browser.list();
    store = browser;
    navigator.storage?.persist?.().catch(() => {}); // ask not to be cleared when the disk fills up
    return list;
  } catch (err) {
    console.error('Nothing can be saved', err);
    return [];
  }
}

/** What to check when saving fails. */
export const advice = () => (store.server ? ' Окно Терминала со студией открыто?' : '');

/** Turn a saved reference {id, name} into something loadFiles can read. */
export const photoSource = (project: string, ref: PhotoRef): PhotoSource =>
  ref.id.startsWith('folder:') ? folderPhoto(ref.name)
    : { ...ref, type: '', read: () => store.photo(project, ref.id.slice(5)) };
