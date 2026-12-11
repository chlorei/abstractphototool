/* variants.js: a page of ready variants to choose from, instead of one at a time. */
(function () {
  'use strict';
  const C = window.Carousel;
  const $ = (id) => document.getElementById(id);
  const PAGE = 12;

  /**
   * @param on { session(): object kept per project, key(): string that changes when
   *             old variants no longer fit, aspect(): width / height,
   *             make(): doc, draw(doc, width, alive): Promise<canvas>,
   *             choose(doc), like(item, liked): Promise, likes(): number,
   *             forget(): Promise, closed() }
   */
  C.setupVariants = function (on) {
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
        ? `Запомнил ${C.count(n, 'лайк', 'лайка', 'лайков')}. Похожее будет попадаться чаще.`
        : 'Ставь сердечки, и похожее будет попадаться чаще.';
      $('taste-clear').hidden = !n;
    }

    function card(item) {
      const box = document.createElement('div');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open';
      open.setAttribute('aria-label', 'Взять этот вариант');
      open.style.aspectRatio = on.aspect();
      if (item.canvas) open.append(item.canvas);
      open.disabled = !item.canvas;
      open.addEventListener('click', () => { dialog.close(); on.choose(item.doc); });
      const heart = document.createElement('button');
      heart.type = 'button';
      heart.className = 'heart';
      const sync = () => {
        heart.textContent = item.liked ? '♥' : '♡';
        heart.setAttribute('aria-pressed', !!item.liked);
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
          say(`Лайк не запомнился: ${err.message}. Окно Терминала со студией открыто?`);
        }
        syncTaste();
      });
      sync();
      box.append(open, heart);
      return box;
    }

    async function fill(more) {
      const mine = ++run, s = shelf(), key = on.key();
      if (more || s.key !== key || !s.items.length) {
        s.key = key;
        s.items = s.items.filter((v) => v.liked);
        for (let i = 0; i < PAGE; i++) s.items.push({ id: C.newId(), doc: on.make(), canvas: null, liked: false });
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
        const open = cards[i].querySelector('.open');
        open.append(canvas);
        open.disabled = false;
      }
    }
    const attempt = (more) => fill(more).catch((err) => {
      console.error(err);
      say(`Не получилось нарисовать варианты: ${err.message}.`);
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
        say(`Не получилось: ${err.message}.`);
      }
    });
    dialog.addEventListener('close', () => { run++; on.closed(); });
  };
})();
