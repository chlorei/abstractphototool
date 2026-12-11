/* variants.ts: a page of ready variants to choose from, instead of one at a time. */
import type { Canvas, Doc } from './types';
import { $, reason } from './dom';
import { count, newId } from './util';

const PAGE = 12;

interface Variant { id: string; doc: Doc; canvas: Canvas | null; liked: boolean }
/** The variants of one project, kept while the studio is open. */
export interface Shelf { key: string; items: Variant[] }

interface VariantActions {
  session(): { variants?: Shelf };
  key(): string; // changes when old variants no longer fit
  aspect(): number; // width / height
  make(): Doc;
  draw(doc: Doc, width: number, alive: () => boolean): Promise<Canvas | null>;
  choose(doc: Doc): void;
  like(item: Variant, liked: boolean): Promise<void>;
  likes(): number;
  forget(): Promise<void>;
  closed(): void;
}
export function setupVariants(on: VariantActions) {
  const dialog = $('variants'), grid = $('variants-grid');
  let run = 0; // raised to stop the drawing in progress

  const shelf = () => {
    const s = on.session();
    return (s.variants = s.variants || { key: '', items: [] });
  };

  function say(text = 'Нажми на вариант, чтобы взять его. Сердечко сохранит его на этой странице, когда попросишь ещё.') {
    $('variants-note').textContent = text;
  }
  function syncTaste() {
    const n = on.likes();
    $('taste-note').textContent = n
      ? `Запомнил ${count(n, 'лайк', 'лайка', 'лайков')}. Похожее будет попадаться чаще.`
      : 'Ставь сердечки, и похожее будет попадаться чаще.';
    $('taste-clear').hidden = !n;
  }

  function card(item: Variant) {
    const box = document.createElement('div');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'open';
    open.setAttribute('aria-label', 'Взять этот вариант');
    open.style.aspectRatio = String(on.aspect());
    if (item.canvas) open.append(item.canvas);
    open.disabled = !item.canvas;
    open.addEventListener('click', () => { dialog.close(); on.choose(item.doc); });
    const heart = document.createElement('button');
    heart.type = 'button';
    heart.className = 'heart';
    const sync = () => {
      heart.textContent = item.liked ? '♥' : '♡';
      heart.setAttribute('aria-pressed', String(item.liked));
      heart.setAttribute('aria-label', item.liked ? 'Убрать сердечко' : 'Нравится');
    };
    heart.addEventListener('click', async () => {
      item.liked = !item.liked;
      sync();
      try {
        await on.like(item, item.liked);
        say();
      } catch (err) {
        console.error(err);
        say(`Лайк не запомнился: ${reason(err)}. Окно Терминала со студией открыто?`);
      }
      syncTaste();
    });
    sync();
    box.append(open, heart);
    return box;
  }

  async function fill(more: boolean) {
    const mine = ++run, s = shelf(), key = on.key();
    if (more || s.key !== key || !s.items.length) {
      s.key = key;
      s.items = s.items.filter((v) => v.liked);
      for (let i = 0; i < PAGE; i++) s.items.push({ id: newId(), doc: on.make(), canvas: null, liked: false });
    }
    // Rows of a comfortable height, whatever the shape of the project.
    grid.style.setProperty('--card', `${Math.round(Math.min(640, Math.max(150, 190 * on.aspect())))}px`);
    const cards = s.items.map(card);
    grid.replaceChildren(...cards);
    syncTaste();
    const alive = () => run === mine && dialog.open;
    for (const [i, item] of s.items.entries()) {
      if (item.canvas) continue;
      const canvas = await on.draw(item.doc, Math.round(Math.min(1300, Math.max(400, 400 * on.aspect()))), alive);
      if (!canvas || !alive()) return;
      item.canvas = canvas;
      const open = cards[i].querySelector<HTMLButtonElement>('.open')!;
      open.append(canvas);
      open.disabled = false;
    }
  }
  const attempt = (more: boolean) => fill(more).catch((err) => {
    console.error(err);
    say(`Не получилось нарисовать варианты: ${reason(err)}.`);
  });

  $('variants-open').addEventListener('click', () => {
    say();
    dialog.showModal();
    attempt(false);
  });
  $('variants-more').addEventListener('click', () => { grid.scrollTop = 0; attempt(true); });
  $('variants-close').addEventListener('click', () => dialog.close());
  $('taste-clear').addEventListener('click', async () => {
    try {
      await on.forget();
      shelf().items.forEach((v) => { v.liked = false; });
      attempt(false);
    } catch (err) {
      say(`Не получилось: ${reason(err)}.`);
    }
  });
  dialog.addEventListener('close', () => { run++; on.closed(); });
}
