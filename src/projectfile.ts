/* projectfile.ts: a whole project, photos included, as one file to keep or pass on.
   It is a ZIP with project.json and photos/. */
import JSZip from 'jszip';
import type { Doc, PhotoSource } from './types';
import { upgradeDoc } from './architecture';
import { MODULES } from './modules';
import { contentId } from './photos';
import { type ProjectFile, photoSource, store } from './store';
import { FORMATS } from './util';

export const isProjectFile = (f: { name: string }) => /\.collage$/i.test(f.name);
const KEY = /^[a-f0-9]{8,64}$/;

/** @returns the file, and how many photos could not be found */
export async function packProject(id: string) {
  const data = await store.load(id), zip = new JSZip();
  const renamed = new Map<string, string>(); // a photo of this folder means nothing elsewhere
  let lost = 0;
  for (const ref of data.photos) {
    if (ref.id.startsWith('sample:')) continue;
    try {
      const blob = await photoSource(id, ref).read();
      const next = ref.id.startsWith('file:') ? ref.id : await contentId(blob);
      renamed.set(ref.id, next);
      zip.file(`photos/${next.slice(5)}.jpg`, blob);
    } catch (err) {
      console.error(`Could not read ${ref.name}`, err);
      lost++;
    }
  }
  const to = (photo: string) => renamed.get(photo) ?? photo;
  zip.file('project.json', JSON.stringify({
    ...data,
    doc: renameDoc(data.doc, to),
    roles: Object.fromEntries(Object.entries(data.roles).map(([photo, role]) => [to(photo), role])),
    photos: data.photos.map((ref) => ({ ...ref, id: to(ref.id) })),
  }));
  return { name: data.name, lost, blob: await zip.generateAsync({ type: 'blob', compression: 'STORE' }) };
}

/** The same document with other photo ids. */
export const renameDoc = (doc: Doc, to: (id: string) => string): Doc => ({
  ...doc,
  slides: doc.slides.map((s) => ({
    ...s, lead: s.lead && to(s.lead),
    locked: s.locked && { ...s.locked, pool: s.locked.pool.map(to) },
  })),
});

export async function unpackProject(file: Blob): Promise<{ data: ProjectFile; sources: PhotoSource[] }> {
  let zip: JSZip, data: ProjectFile;
  try {
    zip = await JSZip.loadAsync(file);
    data = JSON.parse(await zip.file('project.json')!.async('string'));
    data.doc = upgradeDoc(data.doc);
    if (!FORMATS[data.doc.format] || !data.doc.slides.length) throw new Error('empty');
    for (const s of data.doc.slides) {
      s.modules = s.modules.filter((m) => MODULES[m.type]?.variants[m.variant]);
      if (!s.modules.length) throw new Error('a slide without layers');
    }
  } catch (err) {
    console.warn('Not a project file', err);
    throw new Error('это не файл проекта или он повреждён');
  }
  const photos = (data.photos || []).filter((p) => p.id.startsWith('sample:') || (p.id.startsWith('file:') && KEY.test(p.id.slice(5))));
  const sources = photos.flatMap((ref) => {
    const entry = zip.file(`photos/${ref.id.slice(5)}.jpg`);
    return entry ? [{ ...ref, type: 'image/jpeg', read: () => entry.async('blob') }] : [];
  });
  return { data: { ...data, name: String(data.name || 'Проект').slice(0, 60), roles: data.roles || {}, photos }, sources };
}
