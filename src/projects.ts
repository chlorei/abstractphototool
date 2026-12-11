/* projects.ts: the dialog with all saved projects. */
import { $, reason } from './dom';
import { type ProjectCard, advice, store } from './store';
import { newId, photosText } from './util';

interface BrowserActions {
  open(id: string): void;
  rename(id: string, name: string): Promise<void>;
  removed(id: string): Promise<void>;
  beforeList(): Promise<void>; // save what is open
  toFile(id: string): Promise<void>;
  fromFile(files: File[]): void;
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
      store.preview(p.id).then(({ url, done }) => { img.onload = () => done?.(); img.src = url; }).catch(console.error);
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
      remove.textContent = store.server ? 'Точно в Корзину?' : 'Точно, насовсем?';
      setTimeout(() => { delete remove.dataset.sure; remove.textContent = 'Удалить'; }, 3500);
    });
    tools.append(
      button('В файл', 'Сохранить файлом', () => attempt(() => on.toFile(p.id))),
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
      $('projects-note').textContent = `Не получилось: ${reason(err)}.${advice()}`;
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
  $('project-load').addEventListener('click', () => $('project-files').click());
  $('project-files').addEventListener('change', () => {
    const files = [...$('project-files').files!];
    $('project-files').value = '';
    dialog.close();
    on.fromFile(files);
  });
  $('projects-close').addEventListener('click', () => dialog.close());
}
