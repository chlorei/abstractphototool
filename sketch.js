/* sketch.js: application state, the p5 instance, controls and shortcuts. */
(function () {
  'use strict';
  const C = window.Carousel;
  const $ = (id) => document.getElementById(id);

  // The open project. Switching projects swaps these four; see openSession.
  let doc = C.newDoc();
  let photos = [];
  let roles = {}; // photo id -> key of C.ROLES
  let history = [];
  let scope = 'all'; // which slides the sliders change
  let mirror = true; // stamp pad
  let fileType = 'png'; // the chosen export type; layers are always PNG
  let exporting = false, loading = false;

  let sketch, buffer, view, engine;

  const dice = () => C.rng(Math.floor(Math.random() * 2 ** 32));
  const format = () => ({ ...C.FORMATS[doc.format], count: doc.count });
  const active = () => doc.slides[view.slide];
  const setStatus = (text) => { $('status').textContent = text; };

  // ==========================================================================
  // State changes
  // ==========================================================================
  let lastKey = null, lastTime = 0;
  /**
   * Every change goes through here, which makes it undoable. Rapid edits that
   * share a `key` (dragging one slider) collapse into a single undo step.
   */
  function edit(key, fn) {
    const now = performance.now();
    if (!key || key !== lastKey || now - lastTime > 900) {
      history.push(JSON.stringify(doc));
      if (history.length > 80) history.shift();
    }
    lastKey = key;
    lastTime = now;
    fn();
    refresh();
    touch();
  }

  function undo() {
    const last = history.pop();
    if (!last) return;
    lastKey = null;
    doc = JSON.parse(last);
    const ids = new Set(photos.map((p) => p.id)); // photos may have been removed since
    const lost = doc.slides.flatMap((s, i) => (ids.has(s.lead) ? [] : [i]));
    if (lost.length) C.dealLeads(doc, photos, roles, dice(), lost);
    setStatus('');
    refresh();
    touch();
  }

  let ownStyles = []; // saved by the user, shown after C.STYLES
  const allStyles = () => [...C.STYLES, ...ownStyles];
  let taste = []; // variants the user liked: styles with an id
  const TASTE_LIMIT = 60;

  /** Give a document a new look; now and then one close to what the user liked. */
  function renew(d) {
    const r = dice();
    if (d.mine) { C.mutateStyle(d, allStyles(), photos, roles, r); return; }
    C.mutate(d, photos, roles, r);
    const liked = taste.filter((t) => t.mode === d.mode);
    if (liked.length && r.chance(Math.min(0.5, 0.15 + liked.length * 0.05))) C.applyTaste(d, r.pick(liked), r);
  }
  const mutate = () => edit(null, () => renew(doc));
  const reroll = () => edit(null, () => C.reroll(doc, dice()));

  function mutateOne(i) {
    if (doc.slides[i].locked) return;
    edit(null, () => {
      // Hold every other slide still by treating it as locked for a moment.
      const held = doc.slides.map((s) => s.locked);
      doc.slides.forEach((s, k) => { if (k !== i) s.locked = s.locked || {}; });
      C.mutate(doc, photos, roles, dice(), i);
      doc.slides.forEach((s, k) => { if (k !== i) s.locked = held[k]; });
    });
  }

  function toggleLock(i) {
    const s = doc.slides[i];
    edit(null, () => C.setLock(doc, s, photos, roles, !s.locked));
    setStatus(s.locked ? `Слайд ${i + 1} закреплён: новые варианты и ползунки его не тронут.` : `Слайд ${i + 1} откреплён.`);
  }

  function placeFocus(i, x, y) {
    const changed = view.slide !== i;
    view.slide = i;
    if (view.mode === 'slide') view.pos = i;
    if (doc.slides[i].locked) {
      setStatus(`Слайд ${i + 1} закреплён. Открепи его, чтобы сдвинуть центр.`);
      if (changed) refresh();
      return;
    }
    edit(null, () => { doc.slides[i].att = { x, y }; });
  }

  function selectSlide(i) {
    view.goTo(i);
    syncAll();
  }

  // ==========================================================================
  // Rendering
  // ==========================================================================
  function refresh() {
    C.clampCount(doc);
    C.resizeDoc(doc, photos, roles, dice());
    view.slide = Math.min(view.slide, doc.count - 1);
    const f = format(), w = f.w * f.count;
    if (buffer.width !== w || buffer.height !== f.h) {
      buffer.resizeCanvas(w, f.h);
      buffer.noSmooth();
      view.pos = view.slide;
      view.fit();
    }
    const theme = C.resolveTheme(doc, photos), slides = C.resolveSlides(doc, photos, roles, theme);
    // Keep large copies of the photos in use, unless there are too many for memory.
    const cast = new Set(slides.flatMap((s) => s.cast)), leads = new Set(slides.map((s) => s.lead));
    photos.forEach((p) => { if (!(cast.size <= 20 ? cast : leads).has(p)) p.trim(); });
    engine.request(slides, theme);
    syncAll();
  }

  /** Focal points, drawn on the preview only. */
  function drawOverlay(ctx, rects) {
    if (!$('show-focus').checked) return;
    const { w, h } = C.FORMATS[doc.format], B = Math.round(Math.min(200, w * 0.16));
    doc.slides.forEach((s, i) => {
      if (view.mode === 'slide' && i !== view.slide) return;
      const lead = photos.find((p) => p.id === s.lead) || photos[0];
      const auto = C.autoFocus(lead, w, h, B, s.zoom);
      const q = s.att || { x: auto.x / w, y: auto.y / h };
      const r = rects[i];
      if (!r) return;
      const x = Math.round(r.x + q.x * r.w) + 0.5, y = Math.round(r.y + q.y * r.h) + 0.5;
      const size = s.att ? 9 : 5;
      for (const [colour, width] of [['rgba(0,0,0,.75)', 4], [s.att ? '#8fd0ff' : '#fff', 1.5]]) {
        ctx.strokeStyle = colour;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.arc(x, y, size, 0, 7);
        ctx.stroke();
      }
    });
  }

  // ==========================================================================
  // Controls: build once
  // ==========================================================================
  function el(tag, props = {}, ...children) {
    const { dataset, ...rest } = props;
    const node = Object.assign(document.createElement(tag), rest);
    Object.assign(node.dataset, dataset);
    if (tag === 'button') node.type = 'button';
    node.append(...children);
    return node;
  }
  const pressed = (node, on) => node.setAttribute('aria-pressed', !!on);
  const options = (map) => Object.entries(map).map(([value, label]) => el('option', { value, textContent: label }));
  const labels = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.label || v]));

  function thumb(photo, size) {
    const c = C.makeCanvas(size * 2, size * 2), ctx = C.ctx2d(c);
    const m = C.cover(photo.rawFragment, { x: 0, y: 0, w: size, h: size }, photo.info.focus);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(photo.rawFragment, m.sx, m.sy, m.sw, m.sh, 0, 0, c.width, c.height);
    return c;
  }

  let showTab;
  function buildTabs() {
    const names = ['slide', 'photos', 'canvas', 'shapes'];
    const show = (name, focus) => names.forEach((n) => {
      const on = n === name;
      $(`tab-${n}`).setAttribute('aria-selected', on);
      $(`tab-${n}`).tabIndex = on ? 0 : -1;
      $(`panel-${n}`).hidden = !on;
      if (on && focus) $(`tab-${n}`).focus();
    });
    showTab = show;
    names.forEach((n) => {
      $(`tab-${n}`).addEventListener('click', () => show(n));
      $(`tab-${n}`).addEventListener('keydown', (e) => {
        const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!d) return;
        e.stopPropagation();
        const open = names.filter((q) => !$(`tab-${q}`).hidden);
        show(open[(open.indexOf(n) + d + open.length) % open.length], true);
      });
    });
    show('slide');
  }

  /** Set slider values on all unlocked slides or on the selected one. */
  function setValues(values) {
    if (scope === 'one') { Object.assign(active().over, values); return; }
    Object.assign(doc.values, values);
    doc.slides.forEach((s) => { if (!s.locked) for (const k in values) delete s.over[k]; });
  }

  function buildModes() {
    for (const [key, label] of Object.entries(C.MODES)) {
      const b = el('button', { dataset: { key } }, label);
      b.addEventListener('click', () => {
        if (doc.mode === key) return;
        edit(null, () => { doc.mode = key; });
        const held = doc.slides.filter((s) => s.locked).length;
        setStatus(key !== 'collage' && !C.canAbstract() ? 'Этот браузер не умеет рисовать абстракцию. Попробуй Chrome или Safari с включённым аппаратным ускорением.'
          : held ? `Закреплённые слайды (${held}) остались в прежнем режиме.` : '');
      });
      $('modes').append(b);
    }
    for (const [key, { label, values }] of Object.entries(C.LOOKS)) {
      const b = el('button', { dataset: { key } }, label);
      b.addEventListener('click', () => edit(null, () => setValues(values)));
      $('looks').append(b);
    }
    $('frame').append(...options(C.FRAMES));
    $('frame').addEventListener('change', (e) => edit(null, () => { doc.frame = e.target.value; }));
    $('inks').append(...options(labels(C.INKS)));
    $('inks').addEventListener('change', (e) => edit(null, () => { doc.inks = e.target.value; }));
  }

  // ---- Page of variants ----
  function bindVariants() {
    const aspect = () => { const f = format(); return (f.w * f.count) / f.h; };
    C.setupVariants({
      session: () => current,
      key: () => JSON.stringify([doc.mode, doc.mine, doc.format, doc.count, doc.slides.map((s) => !!s.locked), photos.map((p) => p.id)]),
      aspect,
      make() {
        const d = JSON.parse(JSON.stringify(doc));
        renew(d);
        return d;
      },
      draw(d, width, alive) {
        const theme = C.resolveTheme(d, photos);
        return C.renderPreview(C.resolveSlides(d, photos, roles, theme), theme, width, alive);
      },
      choose: (d) => edit(null, () => {
        doc = JSON.parse(JSON.stringify(d));
        replaceLost();
      }),
      async like(item, liked) {
        const rest = taste.filter((t) => t.id !== item.id);
        const next = liked ? [...rest, { ...C.captureStyle(item.doc, 'like'), id: item.id }].slice(-TASTE_LIMIT) : rest;
        await C.saveList('taste', next);
        taste = next;
      },
      likes: () => taste.length,
      async forget() {
        await C.saveList('taste', []);
        taste = [];
      },
      closed: refresh, // lets go of large photo copies made for the previews
    });
  }

  /** Sections of the panel stay the way the user left them. */
  function bindSections() {
    let open = {};
    try { open = JSON.parse(localStorage.getItem('collage-sections')) || {}; } catch { /* all closed */ }
    for (const d of document.querySelectorAll('#hud details')) {
      d.open = !!open[d.id];
      d.addEventListener('toggle', () => {
        open[d.id] = d.open;
        try { localStorage.setItem('collage-sections', JSON.stringify(open)); } catch { /* private browsing */ }
      });
    }
  }

  function buildStyles() {
    $('style-save').addEventListener('click', saveStyle);
    $('style-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveStyle(); });
    $('style-name').addEventListener('keydown', (e) => { if (e.key === 'Escape') $('style-form').hidden = true; });
    $('mine').addEventListener('change', (e) => edit(null, () => { doc.mine = e.target.checked; }));
    showStyles();
  }

  function showStyles() {
    const use = (style) => {
      const b = el('button', { title: style.name }, style.name);
      b.addEventListener('click', () => {
        edit(null, () => C.applyStyle(doc, style, dice()));
        setStatus(doc.slides.some((s) => s.locked) ? `Стиль «${style.name}», кроме закреплённых слайдов.` : `Стиль «${style.name}»`);
      });
      return b;
    };
    $('styles').replaceChildren(...C.STYLES.map(use), ...ownStyles.map((style) => {
      const remove = el('button', { title: `Удалить ${style.name}`, ariaLabel: `Удалить ${style.name}` }, '×');
      remove.addEventListener('click', () => {
        if (remove.className) { keepStyles(ownStyles.filter((s) => s !== style), `Стиль «${style.name}» удалён.`); return; }
        remove.className = 'sure'; // the second click confirms
        remove.textContent = 'Точно?';
        setTimeout(() => { remove.className = ''; remove.textContent = '×'; }, 3500);
      });
      return el('div', { className: 'own' }, use(style), remove);
    }));
    const add = el('button', { title: 'Сохранить то, что сейчас на экране, как стиль' }, '+ Свой');
    add.addEventListener('click', () => {
      $('style-form').hidden = !$('style-form').hidden;
      if (!$('style-form').hidden) $('style-name').focus();
    });
    $('styles').append(add);
  }

  async function keepStyles(list, message) {
    try {
      await C.saveList('styles', list);
      ownStyles = list;
      showStyles();
      setStatus(message);
      return true;
    } catch (err) {
      console.error(err);
      setStatus(`Стили не сохранились: ${err.message}. Окно Терминала со студией открыто?`);
      return false;
    }
  }

  async function saveStyle() {
    const typed = $('style-name').value.trim();
    let n = ownStyles.length + 1;
    while (ownStyles.some((s) => s.name === `Стиль ${n}`)) n++;
    const name = typed || `Стиль ${n}`, style = C.captureStyle(doc, name);
    // "Only slide" may differ from the rest; what is on screen for it is what gets saved.
    if (scope === 'one') Object.assign(style.values, active().locked?.values || active().over);
    const at = ownStyles.findIndex((s) => s.name === name);
    const saved = await keepStyles(at < 0 ? [...ownStyles, style] : ownStyles.map((s, i) => (i === at ? style : s)),
      at < 0 ? `Стиль «${name}» сохранён.` : `Стиль «${name}» обновлён.`);
    if (saved) { $('style-name').value = ''; $('style-form').hidden = true; }
  }

  function buildSliders() {
    for (const [key, def] of Object.entries(C.SLIDERS)) {
      const input = el('input', { type: 'range', min: def.min, max: def.max, id: `v-${key}` });
      input.addEventListener('input', () => edit(`slider-${key}-${scope}`, () => setValues({ [key]: +input.value })));
      $(`sliders-${def.group}`).append(el('label', { className: 'slide' }, def.label, input, el('output')));
    }
  }

  function buildPad() {
    let drawing = null; // 1 to fill, 0 to erase
    const paint = (i) => edit('pad', () => {
      const x = i % 12, y = i - x;
      doc.stamp[i] = drawing;
      if (mirror) doc.stamp[y + 11 - x] = drawing;
    });
    for (let i = 0; i < 144; i++) {
      const cell = el('button', { ariaLabel: `Ряд ${Math.floor(i / 12) + 1}, столбец ${(i % 12) + 1}`, dataset: { i } });
      cell.addEventListener('click', (e) => { // keyboard only; pointers are handled below
        if (e.detail) return;
        drawing = doc.stamp[i] ? 0 : 1;
        paint(i);
        drawing = null;
      });
      $('pad').append(cell);
    }
    $('pad').addEventListener('pointerdown', (e) => {
      const i = e.target.dataset.i;
      if (i === undefined) return;
      $('pad').setPointerCapture(e.pointerId);
      drawing = doc.stamp[i] ? 0 : 1;
      lastKey = null; // each stroke is its own undo step
      paint(+i);
    });
    $('pad').addEventListener('pointermove', (e) => {
      if (drawing === null) return;
      const i = document.elementFromPoint(e.clientX, e.clientY)?.dataset.i;
      if (i !== undefined && doc.stamp[i] !== drawing) paint(+i);
    });
    const stop = () => { drawing = null; };
    $('pad').addEventListener('pointerup', stop);
    $('pad').addEventListener('pointercancel', stop);

    $('pad-mirror').addEventListener('click', () => { mirror = !mirror; pressed($('pad-mirror'), mirror); });
    $('pad-clear').addEventListener('click', () => edit(null, () => doc.stamp.fill(0)));
    $('pad-random').addEventListener('click', () => edit(null, () => {
      const r = dice();
      let rune;
      do rune = C.makeRune(r); while (rune.n !== 12);
      doc.stamp = [...rune.bits];
    }));
    $('pad-use').addEventListener('click', () => {
      if (active().locked) return setStatus('Этот слайд закреплён.');
      edit(null, () => {
        active().shape = 'stamp';
        const list = active().modules;
        // Make sure something on the slide actually draws shapes.
        if (!list.some((m) => m.on && (m.type === 'network' || m.mask === 'shape' || m.variant === 'swarm' || m.variant === 'window'))) {
          if (list.length >= 4) list.pop();
          list.push({ ...C.randomModule(dice(), 'drift'), variant: 'swarm', blend: 'normal', mask: 'none' });
        }
      });
    });
  }

  function bindControls() {
    buildTabs();
    buildStyles();
    buildModes();
    buildSliders();
    buildPad();

    $('mutate').addEventListener('click', mutate);
    $('reroll').addEventListener('click', reroll);
    $('undo').addEventListener('click', undo);
    $('scope-all').addEventListener('click', () => { scope = 'all'; syncAll(); });
    $('scope-one').addEventListener('click', () => { scope = 'one'; syncAll(); });

    // ---- Slide ----
    $('slide-mutate').addEventListener('click', () => mutateOne(view.slide));
    $('slide-lock').addEventListener('click', () => toggleLock(view.slide));
    $('shape').append(...options(C.SHAPES));
    $('composition').append(...options(C.COMPOSITIONS));
    $('shape').addEventListener('change', (e) => edit(null, () => { active().shape = e.target.value; }));
    $('composition').addEventListener('change', (e) => edit(null, () => { active().composition = e.target.value; }));
    const cycleLead = (d) => edit(null, () => {
      const s = active(), at = photos.findIndex((p) => p.id === s.lead);
      s.lead = photos[(at + d + photos.length) % photos.length].id;
    });
    $('lead-prev').addEventListener('click', () => cycleLead(-1));
    $('lead-next').addEventListener('click', () => cycleLead(1));
    $('lead-pin').addEventListener('click', () => edit(null, () => { active().pinned = !active().pinned; }));
    $('focus-reset').addEventListener('click', () => edit(null, () => { active().att = null; }));
    $('add-module').append(el('option', { value: '', textContent: 'Добавить слой' }), ...options(labels(C.MODULES)));
    $('add-module').addEventListener('change', (e) => {
      const type = e.target.value;
      e.target.value = '';
      if (type) edit(null, () => { active().modules.push(C.randomModule(dice(), type)); });
    });

    // ---- Canvas ----
    $('format').append(...options(labels(C.FORMATS)));
    $('format').addEventListener('change', (e) => edit(null, () => {
      doc.format = e.target.value;
      doc.count = C.FORMATS[doc.format].count;
    }));
    $('fewer').addEventListener('click', () => edit(null, () => { doc.count--; }));
    $('more').addEventListener('click', () => edit(null, () => { doc.count++; }));
    for (const [key, g] of Object.entries(C.GROUNDS)) {
      const b = el('button', { title: g.label, ariaLabel: g.label, dataset: { key } });
      b.addEventListener('click', () => edit(null, () => { doc.ground = key; }));
      $('grounds').append(b);
    }
    const duo = () => { doc.duo = $('duo-on').checked ? { ink: $('duo-ink').value, paper: $('duo-paper').value } : null; };
    $('duo-on').addEventListener('change', () => edit(null, duo));
    for (const id of ['duo-ink', 'duo-paper']) {
      $(id).addEventListener('input', () => edit(id, () => { $('duo-on').checked = true; duo(); }));
    }
    $('tone').addEventListener('change', (e) => edit(null, () => { doc.tone = e.target.checked; }));
    $('show-focus').addEventListener('change', () => sketch.redraw());
    $('caption').addEventListener('input', (e) => edit('caption', () => { doc.caption = e.target.value; }));

    // ---- Shapes ----
    $('star-points').addEventListener('input', (e) => edit('points', () => { doc.star.points = +e.target.value; }));
    $('star-inner').addEventListener('input', (e) => edit('inner', () => { doc.star.inner = e.target.value / 100; }));

    // ---- Photos ----
    $('upload').addEventListener('click', () => $('files').click());
    for (const id of ['files', 'directory']) {
      $(id).addEventListener('change', (e) => {
        addFiles(e.target.files);
        e.target.value = ''; // allow choosing the same files again
      });
    }
    C.setupFolderPicker(() => C.MAX_PHOTOS - photos.filter((p) => !p.isPlaceholder).length, addFiles);

    // ---- Output and view ----
    try {
      const { what, type } = JSON.parse(localStorage.getItem('collage-save')) || {};
      for (const [id, value] of [['save-what', what], ['save-type', type]]) {
        if ([...$(id).options].some((o) => o.value === value)) $(id).value = value;
      }
    } catch { /* keep the defaults */ }
    fileType = $('save-type').value;
    for (const id of ['save-what', 'save-type']) {
      $(id).addEventListener('change', () => {
        if (id === 'save-type') fileType = $(id).value;
        try {
          localStorage.setItem('collage-save', JSON.stringify({ what: $('save-what').value, type: fileType }));
        } catch { /* private browsing */ }
        syncAll();
      });
    }
    $('save').addEventListener('click', saveImages);
    $('copy').addEventListener('click', copySlide);
    $('reveal').addEventListener('click', async () => {
      try {
        await C.revealImages(fileName(current.name));
      } catch (err) {
        setStatus(/404/.test(err.message) ? 'Из этого проекта пока ничего не сохранено.' : `Папка не открылась: ${err.message}`);
      }
    });
    $('hide').addEventListener('click', toggleHud);
    $('show').addEventListener('click', toggleHud);
    $('view-pano').addEventListener('click', () => view.setMode('pano'));
    $('view-slide').addEventListener('click', () => view.setMode('slide'));
    $('prev').addEventListener('click', () => selectSlide(view.slide - 1));
    $('next').addEventListener('click', () => selectSlide(view.slide + 1));
    $('fit').addEventListener('click', view.fit);
    C.setupFeed(() => {
      engine.flush();
      const f = format(), c = C.makeCanvas(f.w, f.h);
      C.ctx2d(c).drawImage(buffer.elt, 0, 0);
      return c;
    });
    bindVariants();
    C.setupVideo({
      state: () => ({ doc, photos, roles, slide: view.slide, project: fileName(current.name) }),
      ready: () => !exporting && !loading && !!current,
      closed: refresh,
    });
    bindSections();
    bindProjects();
    bindKeys();
    bindDrop();
  }

  function bindKeys() {
    addEventListener('keydown', (e) => {
      const t = e.target;
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyS' && !e.shiftKey && !e.altKey) {
        e.preventDefault(); // never the browser's own "save page"
        if (!e.repeat && !document.querySelector('dialog[open]')) saveImages();
        return;
      }
      const typing = t.matches?.('input[type=text], select');
      if (document.querySelector('dialog[open]') || typing || $('hud').inert) return;
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ' && !e.shiftKey) { e.preventDefault(); undo(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Space') {
        // Keyboard users keep Space on a focused control; after a mouse click
        // the shortcut still rerolls.
        if (t.matches?.('button:focus-visible, input[type=checkbox]:focus-visible')) return;
        e.preventDefault();
        if (!e.repeat) reroll();
      } else if (e.repeat) {
        return;
      } else if (e.code === 'KeyM') mutate(); // physical keys, so Cyrillic layouts work
      else if (e.code === 'KeyV') $('variants-open').click();
      else if (e.code === 'KeyR') $('video-open').click();
      else if (e.code === 'KeyH') toggleHud();
      else if (e.code === 'KeyL') toggleLock(view.slide);
      else if (!t.matches?.('input[type=range]')) {
        if (e.key === 'ArrowLeft') selectSlide(view.slide - 1);
        if (e.key === 'ArrowRight') selectSlide(view.slide + 1);
      }
    });
    // A clicked button would otherwise also fire its click on Space release.
    addEventListener('keyup', (e) => {
      if (e.code === 'Space' && e.target.matches?.('button:not(:focus-visible)')) e.preventDefault();
    });
  }

  // ==========================================================================
  // Controls: reflect state
  // ==========================================================================
  function syncAll() {
    const s = active(), n = view.slide + 1, locked = !!s.locked;
    $('undo').disabled = !history.length;

    // Mode: only the controls that do something are shown
    for (const b of $('modes').children) pressed(b, b.dataset.key === doc.mode);
    for (const node of document.querySelectorAll('[data-for]')) node.hidden = doc.mode !== 'mixed' && node.dataset.for !== doc.mode;
    if ($('tab-shapes').hidden && $('tab-shapes').getAttribute('aria-selected') === 'true') showTab('slide');

    // Sliders
    pressed($('scope-all'), scope === 'all');
    pressed($('scope-one'), scope === 'one');
    $('scope-one').textContent = `Только слайд ${n}`;
    const values = scope === 'one' ? (s.locked?.values || { ...doc.values, ...s.over }) : doc.values;
    for (const [key, def] of Object.entries(C.SLIDERS)) {
      const input = $(`v-${key}`);
      values[key] ??= doc.values[key]; // locked by an older version
      input.value = values[key];
      input.disabled = scope === 'one' && locked;
      input.nextElementSibling.textContent = def.show ? def.show(values[key]) : `${values[key]}${def.unit === '%' ? '%' : ''}`;
      input.parentElement.classList.toggle('own', scope === 'one' && key in s.over);
    }

    for (const b of $('looks').children) {
      const look = C.LOOKS[b.dataset.key].values;
      pressed(b, Object.keys(look).every((k) => look[k] === values[k]));
      b.disabled = scope === 'one' && locked;
    }
    $('frame').value = C.FRAMES[doc.frame] ? doc.frame : 'none';
    $('sliders-frame').hidden = doc.frame === 'none';
    $('inks').value = doc.inks;
    $('mine').checked = !!doc.mine;

    // Slide inspector
    $('slide-title').textContent = `Слайд ${n}`;
    $('slide-lock').textContent = locked ? 'Закреплён' : 'Закрепить';
    pressed($('slide-lock'), locked);
    $('slide-mutate').disabled = locked;
    $('inspector').disabled = locked;
    $('shape').value = s.shape;
    $('composition').value = s.composition;
    pressed($('lead-pin'), s.pinned);
    $('focus-reset').disabled = !s.att;
    const lead = photos.find((p) => p.id === s.lead) || photos[0];
    lead.small = lead.small || thumb(lead, 40);
    $('lead-thumb').replaceChildren(lead.small);
    syncStack(s);

    // Canvas
    const f = C.FORMATS[doc.format];
    $('format').value = doc.format;
    $('count').textContent = doc.count;
    $('fewer').disabled = doc.count <= 1;
    $('more').disabled = doc.count >= f.max;
    const pastel = C.paletteOf(photos).pastel;
    for (const b of $('grounds').children) {
      b.style.background = C.GROUNDS[b.dataset.key].hex || pastel;
      pressed(b, b.dataset.key === doc.ground);
    }
    $('duo-on').checked = !!doc.duo;
    if (doc.duo) { $('duo-ink').value = doc.duo.ink; $('duo-paper').value = doc.duo.paper; }
    $('tone').checked = doc.tone;
    if (document.activeElement !== $('caption')) $('caption').value = doc.caption;

    // Shapes
    [...$('pad').children].forEach((c, i) => pressed(c, doc.stamp[i]));
    $('pad-use').textContent = `Поставить штамп на слайд ${n}`;
    $('star-points').value = doc.star.points;
    $('star-points').nextElementSibling.textContent = doc.star.points;
    $('star-inner').value = Math.round(doc.star.inner * 100);
    $('star-inner').nextElementSibling.textContent = `${Math.round(doc.star.inner * 100)}%`;

    const names = { slide: `Только слайд ${n}`, photos: `Фото со слайда ${n}`, versions: `Слайд ${n} из каждого фото`, layers: `Слои слайда ${n}` };
    for (const o of $('save-what').options) if (names[o.value]) o.textContent = names[o.value];
    // Layers are transparent, which JPG cannot store.
    $('save-type').disabled = $('save-what').value === 'layers';
    $('save-type').value = $('save-type').disabled ? 'png' : fileType;
    $('copy').title = `Скопировать слайд ${n}, чтобы вставить в другое приложение`;
    $('reveal').hidden = !C.store.available;
    syncPhotos();
    syncHeads();
    syncViewer();
  }

  /** Swap children only when something visible changed, keeping focus stable. */
  function rebuild(node, signature, make) {
    if (node.dataset.sig === signature) return;
    node.dataset.sig = signature;
    const key = document.activeElement?.dataset?.key;
    node.replaceChildren(...make());
    if (key) node.querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
  }

  function syncStack(s) {
    rebuild($('stack'), JSON.stringify([view.slide, s.modules]), () => s.modules.map((m, i) => {
      const def = C.MODULES[m.type];
      const act = (text, label, key, fn, off = false) => {
        const b = el('button', { title: label, ariaLabel: `${def.label}: ${label}`, disabled: off, dataset: { key: `${key}${i}` } }, text);
        b.addEventListener('click', () => edit(null, fn));
        return b;
      };
      const choose = (field, map, label) => {
        const q = el('select', { ariaLabel: `${def.label}: ${label}`, title: label, dataset: { key: `${field}${i}` } }, ...options(map));
        q.value = m[field];
        q.addEventListener('change', () => edit(null, () => { active().modules[i][field] = q.value; }));
        return q;
      };
      const move = (d) => () => { const l = active().modules; [l[i], l[i + d]] = [l[i + d], l[i]]; };
      return el('li', { className: m.on ? '' : 'off' },
        el('div', { className: 'row' },
          el('b', { textContent: def.label }),
          act(m.on ? 'Скрыть' : 'Показать', m.on ? 'Скрыть' : 'Показать', 'on', () => { active().modules[i].on = !m.on; }),
          act('↑', 'Выше', 'up', move(1), i === s.modules.length - 1),
          act('↓', 'Ниже', 'down', move(-1), i === 0),
          act('↻', 'Перемешать этот слой', 'seed', () => { active().modules[i].seed = dice().int(0, 999999); }),
          act('×', 'Убрать', 'remove', () => { active().modules.splice(i, 1); }, s.modules.length === 1)),
        el('div', { className: 'opts' },
          choose('variant', def.variants, 'Вид'), choose('mask', C.MASKS, 'Маска'), choose('blend', C.BLENDS, 'Наложение')));
    }).reverse()); // topmost layer first, as it is stacked
    $('add-module').disabled = s.modules.length >= 6;
  }

  function syncPhotos() {
    $('photos-hint').textContent = photos[0].isPlaceholder
      ? 'Это картинки для примера. Твои фото их заменят.'
      : `Нажми на фото, и оно станет главным на слайде ${view.slide + 1}. Подпись под фото меняет, где его брать.`;
    const uses = photos.map((p) => doc.slides.flatMap((s, i) => (s.lead === p.id ? [i + 1] : [])).join(' '));
    rebuild($('strip'), JSON.stringify([photos.map((p) => p.id), uses, roles, view.slide]), () => photos.map((p, k) => {
      const role = roles[p.id] || 'any';
      p.thumb = p.thumb || thumb(p, 72);
      const use = el('button', { className: 'use', title: p.name, ariaLabel: `Сделать главным на слайде ${view.slide + 1}: ${p.name}`, dataset: { key: `use${p.id}` } }, p.thumb);
      use.addEventListener('click', () => {
        if (active().locked) return setStatus('Этот слайд закреплён.');
        edit(null, () => { Object.assign(active(), { lead: p.id, pinned: true }); });
      });
      const next = el('button', { className: 'role', title: 'Где использовать это фото', dataset: { key: `role${p.id}` } }, C.ROLES[role]);
      next.addEventListener('click', () => {
        const keys = Object.keys(C.ROLES);
        roles[p.id] = keys[(keys.indexOf(role) + 1) % keys.length];
        refresh();
        touch();
      });
      const box = el('div', { className: `thumb${role === 'off' ? ' off' : ''}` }, use, next);
      if (uses[k]) box.append(el('span', { className: 'tag', textContent: uses[k] }));
      if (photos.length > 1) {
        const rm = el('button', { className: 'remove', title: 'Убрать', ariaLabel: `Убрать ${p.name}` }, '×');
        rm.addEventListener('click', () => { photos = photos.filter((q) => q !== p); replaceLost(); refresh(); touch(); });
        box.append(rm);
      }
      return box;
    }));
  }

  function syncHeads() {
    rebuild($('heads'), JSON.stringify([doc.slides.map((s) => !!s.locked), view.slide]), () => doc.slides.map((s, i) => {
      const pick = el('button', { className: 'pick', ariaLabel: `Выбрать слайд ${i + 1}`, dataset: { key: `pick${i}` } }, String(i + 1));
      pressed(pick, i === view.slide);
      pick.addEventListener('click', () => selectSlide(i));
      const lock = el('button', { className: 'lock', title: s.locked ? 'Открепить' : 'Не менять этот слайд в новых вариантах', dataset: { key: `lock${i}` } }, s.locked ? 'Закреплён' : 'Закрепить');
      pressed(lock, s.locked);
      lock.addEventListener('click', () => toggleLock(i));
      return el('div', { className: 'head' }, pick, lock);
    }));
    sketch.redraw(); // positions are set on layout
  }

  function layoutHeads(rects, mode) {
    [...$('heads').children].forEach((h, i) => {
      const r = rects[i];
      h.hidden = !r || (mode === 'slide' && i !== Math.round(view.pos));
      if (h.hidden) return;
      h.style.left = `${mode === 'slide' ? rects[0].x + view.pos * r.w : r.x}px`;
      h.style.top = `${r.y}px`;
      h.style.width = `${r.w}px`;
    });
  }

  function syncViewer() {
    const slides = view.mode === 'slide';
    pressed($('view-pano'), !slides);
    pressed($('view-slide'), slides);
    $('pager').hidden = !slides;
    $('fit').hidden = slides || !view.moved;
    $('page').textContent = `${view.slide + 1} / ${doc.count}`;
    $('prev').disabled = view.slide === 0;
    $('next').disabled = view.slide === doc.count - 1;
  }

  function insets() {
    const open = !$('hud').hidden, phone = innerWidth <= 760;
    return {
      top: open ? 88 : 24, left: 24,
      bottom: open ? (phone ? $('hud').offsetHeight + 56 : 60) : 24,
      right: open && !phone ? $('hud').offsetWidth + 24 : 24,
    };
  }

  function toggleHud() {
    const hide = !$('hud').hidden;
    for (const id of ['hud', 'viewer', 'heads', 'bar']) $(id).hidden = hide;
    $('show').hidden = !hide;
    view.relayout();
  }

  // ==========================================================================
  // Photos
  // ==========================================================================
  /** Slides whose lead photo is gone get a new one; a lock cannot survive that. */
  function replaceLost() {
    const ids = new Set(photos.map((p) => p.id));
    const lost = doc.slides.flatMap((s, i) => (ids.has(s.lead) ? [] : [i]));
    lost.forEach((i) => Object.assign(doc.slides[i], { locked: null, pinned: false, att: null }));
    if (lost.length) C.dealLeads(doc, photos, roles, dice(), lost);
  }

  async function addFiles(fileList) {
    if (loading) return setStatus('Ещё читаю прошлые фото. Подожди немного.');
    let files = [...fileList].filter(C.isImageFile);
    if (!files.length) return setStatus('Здесь нет фото. Подойдут JPG, PNG, WEBP и HEIC.');
    const room = C.MAX_PHOTOS - photos.filter((p) => !p.isPlaceholder).length;
    if (room <= 0) return setStatus(`Больше ${C.MAX_PHOTOS} фото не поместится. Убери лишние, чтобы добавить новые.`);
    const offered = files.length;
    // Over the limit, sample evenly across the batch instead of the first few.
    if (offered > room) files = Array.from({ length: room }, (_, i) => files[Math.floor((i * offered) / room)]);

    loading = true;
    $('upload').disabled = $('from-folder').disabled = true;
    setStatus(`Читаю фото: 0 из ${files.length}`);
    try {
      const { photos: read, failed } = await C.loadFiles(files, (n, all) => setStatus(`Читаю фото: ${n} из ${all}`));
      const have = new Set(photos.map((p) => p.id));
      const added = read.filter((p) => !have.has(p.id) && have.add(p.id)); // skip photos already here
      if (added.length) {
        photos = [...photos.filter((p) => !p.isPlaceholder), ...added]; // real photos replace the samples
        added.forEach((p) => library.set(p.id, p));
        replaceLost();
        refresh();
        touch();
      }
      const notes = [`Добавлено ${C.photosText(added.length)}.`];
      if (read.length > added.length) notes.push(`Уже были в проекте: ${read.length - added.length}.`);
      if (offered > files.length) notes.push(`Взял часть из ${offered}, больше ${C.MAX_PHOTOS} не помещается.`);
      if (failed.length) notes.push(`Не открылись: ${failed.slice(0, 2).join(', ')}${failed.length > 2 ? ` и ещё ${failed.length - 2}` : ''}.`);
      setStatus(notes.join(' '));
    } finally {
      loading = false;
      $('upload').disabled = $('from-folder').disabled = false;
    }
  }

  function bindDrop() {
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const set = (on) => document.body.classList.toggle('dropping', on);
    addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; set(true); } });
    addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; set(false); } });
    addEventListener('dragover', (e) => e.preventDefault());
    addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      set(false);
      if (hasFiles(e)) addFiles(e.dataTransfer.files);
    });
  }

  // ==========================================================================
  // Projects. Each open tab is a session; the active one lives in the variables
  // at the top of this file and is written back by `stash`.
  // ==========================================================================
  let sessions = [];
  let current = null;
  let samples = [];
  const library = new Map(); // decoded photos by id, shared between projects
  const LIBRARY_LIMIT = 90;

  const fileName = (name) => name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'коллаж';
  const note = (text) => { $('saved').textContent = text; };

  const newSession = (name) => ({ id: C.newId(), name, doc: null, photos: [], missing: [], roles: {}, history: [], slide: 0, stored: false, dirty: false, uploaded: new Set() });

  function stash() {
    if (current) Object.assign(current, { doc, photos, roles, history, slide: view.slide });
  }

  function freeName() {
    const names = new Set(sessions.map((s) => s.name).concat(knownNames));
    let n = 1;
    while (names.has(`Проект ${n}`)) n++;
    return `Проект ${n}`;
  }
  let knownNames = []; // saved projects that are not open

  // ---- Saving ----
  let timer = 0, saving = Promise.resolve();
  /** The active project changed: save it shortly. */
  function touch() {
    stash();
    current.dirty = true;
    if (!C.store.available) return;
    note('Сохраняю');
    clearTimeout(timer);
    timer = setTimeout(() => save(current), 900);
  }

  const serialise = (s) => ({
    version: 1, name: s.name, doc: s.doc, roles: s.roles,
    // Photos that could not be found stay listed, in case they come back.
    photos: [...s.photos.map(({ id, name }) => ({ id, name })), ...s.missing],
  });

  function previewBlob() {
    engine.flush();
    const k = Math.min(1, 720 / buffer.width, 400 / buffer.height);
    const c = C.makeCanvas(buffer.width * k, buffer.height * k), ctx = C.ctx2d(c);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(buffer.elt, 0, 0, c.width, c.height);
    return new Promise((resolve) => { c.toBlob(resolve, 'image/jpeg', 0.85); });
  }

  /** Saves run one after another, so an older state never lands last. */
  function save(s) {
    if (!C.store.available || !s.dirty) return saving;
    s.dirty = false;
    const preview = s === current ? previewBlob() : null;
    const data = serialise(s), uploads = s.photos.filter((p) => p.id.startsWith('file:') && !s.uploaded.has(p.id));
    saving = saving.then(async () => {
      try {
        for (const p of uploads) {
          const blob = await new Promise((resolve) => { p.raw.toBlob(resolve, 'image/jpeg', 0.93); });
          await C.store.savePhoto(s.id, p.id.slice(5), blob);
          s.uploaded.add(p.id);
        }
        await C.store.save(s.id, data);
        s.stored = true;
        rememberTabs(); // a new project is worth reopening from now on
        if (preview) await C.store.savePreview(s.id, await preview);
        if (s === current && !s.dirty) note('Сохранено');
      } catch (err) {
        console.error(err);
        s.dirty = true;
        note('Не сохранено. Окно Терминала со студией открыто?');
      }
    });
    return saving;
  }
  const saveNow = () => { clearTimeout(timer); return save(current); };

  // ---- Opening and closing ----
  function rememberTabs() {
    try {
      localStorage.setItem('collage-tabs', JSON.stringify({ open: sessions.filter((s) => s.stored || s.dirty).map((s) => s.id), active: current?.id }));
    } catch { /* private browsing: tabs are simply not restored */ }
  }

  /** Decoded photos for a list of references; unreadable ones are reported. */
  async function gather(s, refs) {
    const need = refs.filter((r) => !library.has(r.id));
    if (need.length) {
      const { photos: read } = await C.loadFiles(need.map((r) => C.photoSource(s.id, r)), (n, all) => setStatus(`Открываю ${s.name}: фото ${n} из ${all}`));
      read.forEach((p) => library.set(p.id, p));
    }
    const found = [], missing = [];
    for (const r of refs) (library.has(r.id) ? found : missing).push(library.get(r.id) || r);
    return { found, missing };
  }

  /** Forget decoded photos no longer on screen once there are many. */
  function trimLibrary() {
    if (!C.store.available) return; // nothing could load them again
    const used = new Set(photos.map((p) => p.id));
    // Photos of unsaved projects exist only here.
    sessions.filter((s) => s.dirty).forEach((s) => s.photos.forEach((p) => used.add(p.id)));
    for (const [id, p] of library) {
      if (library.size <= LIBRARY_LIMIT) break;
      if (!used.has(id) && !p.isPlaceholder) library.delete(id);
    }
  }

  async function openSession(s) {
    if (loading || exporting) return setStatus('Подожди, пока закончится текущая задача.');
    if (s === current) return;
    loading = true;
    $('hud').inert = true;
    try {
      if (current) {
        stash();
        await saveNow();
        // A saved tab in the background keeps only references, not pixels.
        if (C.store.available && !current.dirty) current.photos = current.photos.map(({ id, name }) => ({ id, name }));
      }
      if (!s.doc && s.stored) { // saved project opened for the first time
        const data = await C.store.load(s.id);
        Object.assign(s, { name: data.name, doc: C.upgradeDoc(data.doc), roles: data.roles || {}, refs: data.photos || [] });
        s.refs.forEach((r) => { if (r.id.startsWith('file:')) s.uploaded.add(r.id); });
      }
      // Reload anything the library has let go of since this tab was last shown.
      const refs = s.refs || [...s.photos.map(({ id, name }) => ({ id, name })), ...s.missing];
      const { found, missing } = await gather(s, refs);
      delete s.refs;
      s.missing = missing;

      current = s;
      photos = found.length ? found : samples;
      ({ roles, history } = s);
      doc = s.doc || C.newDoc();
      s.doc = doc;
      lastKey = null;
      scope = 'all';
      if (!sessions.includes(s)) sessions.push(s);
      view.slide = view.pos = Math.min(s.slide, doc.count - 1);
      if (doc.slides.length) replaceLost();
      refresh();
      view.fit();
      trimLibrary();
      setStatus(missing.length ? `В папке больше нет ${C.photosText(missing.length)} из этого проекта, поэтому он может выглядеть иначе.`
        : photos[0].isPlaceholder ? 'Это картинки для примера. Добавь свои во вкладке «Фото».' : '');
      note(!C.store.available ? 'Не сохраняется: открой через start.command' : s.dirty ? 'Сохраняю' : s.stored ? 'Сохранено' : '');
    } catch (err) {
      console.error(err);
      setStatus(`Не получилось открыть ${s.name}: ${err.message}`);
      if (!current) throw err;
      current.photos = photos; // still the one on screen
    } finally {
      loading = false;
      $('hud').inert = false;
      syncTabs();
      rememberTabs();
    }
  }

  const newProject = () => openSession(newSession(freeName()));

  function openById(id) {
    const s = sessions.find((q) => q.id === id) || Object.assign(newSession('project'), { id, stored: true });
    return openSession(s);
  }

  async function closeTab(s) {
    if (loading || exporting) return setStatus('Подожди, пока закончится текущая задача.');
    if (s === current) {
      stash();
      const i = sessions.indexOf(s), next = sessions[i + 1] || sessions[i - 1];
      await (next ? openSession(next) : newProject());
      if (current === s) return;
    }
    await save(s);
    if (s.dirty && C.store.available) return setStatus(`${s.name} не сохранился, поэтому остаётся открытым.`);
    if (s.stored && !knownNames.includes(s.name)) knownNames.push(s.name);
    sessions = sessions.filter((q) => q !== s);
    syncTabs();
    rememberTabs();
  }

  async function rename(s, name) {
    s.name = name;
    syncTabs();
    if (s === current) return touch();
    if (s.doc) { s.dirty = true; await save(s); }
  }

  function syncTabs(editing = null) {
    $('tabs').replaceChildren(...sessions.map((s) => {
      const box = el('div', { className: `tab${s === current ? ' on' : ''}` });
      if (s === editing) {
        const input = el('input', { type: 'text', value: s.name, maxLength: 60, ariaLabel: 'Название проекта' });
        let done = false;
        const finish = (keep) => {
          if (done) return;
          done = true;
          const name = input.value.trim();
          if (keep && name && name !== s.name) rename(s, name);
          else syncTabs();
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') finish(true);
          if (e.key === 'Escape') finish(false);
        });
        input.addEventListener('blur', () => finish(true));
        box.append(input);
        queueMicrotask(() => { input.focus(); input.select(); });
        return box;
      }
      const name = el('button', { className: 'name', title: s === current ? `${s.name}. Нажми, чтобы переименовать` : s.name }, s.name);
      if (s === current) name.setAttribute('aria-current', 'true');
      name.addEventListener('click', () => (s === current ? syncTabs(s) : openSession(s)));
      const close = el('button', { className: 'close', title: 'Закрыть вкладку', ariaLabel: `Закрыть ${s.name}` }, '×');
      close.addEventListener('click', () => closeTab(s));
      box.append(name, close);
      return box;
    }));
    $('tabs').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function bindProjects() {
    $('project-new').addEventListener('click', newProject);
    C.setupProjectBrowser({
      open: openById,
      beforeList: async () => { stash(); await saveNow(); },
      async rename(id, name) {
        const s = sessions.find((q) => q.id === id);
        if (s?.doc) { await rename(s, name); await saveNow(); return; }
        if (s) { s.name = name; syncTabs(); }
        await C.store.save(id, { ...(await C.store.load(id)), name });
      },
      async removed(id) {
        const s = sessions.find((q) => q.id === id);
        if (s) { // leave the tab first, without saving it back
          Object.assign(s, { dirty: false });
          if (s === current) {
            clearTimeout(timer);
            const next = sessions.find((q) => q !== s);
            await (next ? openSession(next) : newProject());
            if (current === s) throw new Error('проект сейчас занят');
          }
          await saving;
          sessions = sessions.filter((q) => q !== s);
          syncTabs();
          rememberTabs();
        }
        await C.store.remove(id);
      },
    });
    // Last chance for an edit made within the save delay.
    addEventListener('pagehide', () => {
      if (!current?.dirty || !C.store.available) return;
      stash();
      C.store.save(current.id, serialise(current), true).catch(() => {});
    });
  }

  /** Bring back the tabs of the last visit, or the latest project, or a new one. */
  async function restore() {
    const list = await C.store.connect();
    for (const id of ['projects-open', 'reveal', 'feed-open']) $(id).hidden = !C.store.available;
    [ownStyles, taste] = await Promise.all([C.loadList('styles'), C.loadList('taste')]);
    showStyles();
    knownNames = list.map((p) => p.name);
    let last = {};
    try { last = JSON.parse(localStorage.getItem('collage-tabs')) || {}; } catch { /* nothing to restore */ }
    const byId = new Map(list.map((p) => [p.id, p]));
    const ids = (last.open || []).filter((id) => byId.has(id));
    if (!ids.length && list.length) ids.push(list[0].id);
    sessions = ids.map((id) => Object.assign(newSession(byId.get(id).name), { id, stored: true }));
    const first = sessions.find((s) => s.id === last.active) || sessions[0];
    try {
      await (first ? openSession(first) : newProject());
    } catch { // the saved project is unreadable: start fresh, leave its file alone
      sessions = sessions.filter((s) => s !== first);
      await newProject();
    }
  }

  // ==========================================================================
  // Export
  // ==========================================================================
  /** Run an export task while the artwork is finished and cannot change. */
  async function exporter(doing, task) {
    if (exporting || loading || !current) return;
    exporting = true;
    $('hud').inert = true;
    setStatus(doing);
    try {
      engine.flush();
      setStatus(await task());
    } catch (err) {
      console.error(err);
      setStatus(`Не получилось: ${err.message}.${C.store.available ? ' Окно Терминала со студией открыто?' : ''}`);
    } finally {
      exporting = false;
      $('hud').inert = false;
    }
  }

  function saveImages() {
    return exporter('Сохраняю картинки', async () => {
      const f = format(), name = fileName(current.name);
      const what = $('save-what').value;
      const images = C.exportImages(buffer, f, {
        what, type: $('save-type').value, slide: view.slide,
        parts: engine.parts(view.slide), ownFocus: !!active().att,
      });
      const files = (n) => C.count(n, 'картинка', 'картинки', 'картинок');
      if (!C.store.available) return `Скачано: ${files(await C.downloadImages(name, images))}.`;
      const n = await C.saveImages(name, images, (done) => setStatus(`Сохраняю картинки: ${done}`));
      return `Готово: ${files(n)} в exports/${name}`;
    });
  }

  function copySlide() {
    return exporter('Копирую', async () => {
      if (!navigator.clipboard?.write) throw new Error('этот браузер не умеет копировать картинки');
      // Safari needs the pending image itself, not an await before the call.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': C.slideImage(buffer, format(), view.slide, 'png') })]);
      return `Слайд ${view.slide + 1} скопирован, вставляй куда угодно.`;
    });
  }

  // ==========================================================================
  // p5 instance
  // ==========================================================================
  new p5((p) => {
    p.setup = () => {
      sketch = p;
      const f = format();
      // The artwork buffer is always 1:1; only the preview uses the display's density.
      p.pixelDensity(1);
      buffer = p.createGraphics(f.w * f.count, f.h);
      buffer.pixelDensity(1);
      buffer.noSmooth();
      p.pixelDensity(Math.min(2, window.devicePixelRatio || 1));
      const canvas = p.createCanvas(p.windowWidth, p.windowHeight);
      p.noLoop();

      engine = C.createEngine(() => buffer, () => p.redraw());
      view = C.createViewer(p, {
        getBuffer: () => buffer, getFormat: format, getInsets: insets,
        onChange: () => view && doc.slides.length && syncViewer(),
        onLayout: layoutHeads, onPlace: placeFocus, overlay: drawOverlay,
      });
      view.attach(canvas.elt);

      samples = C.makePlaceholders();
      samples.forEach((s) => library.set(s.id, s));
      photos = samples;
      C.resizeDoc(doc, photos, roles, C.rng('first look'));
      bindControls();
      refresh();
      view.fit();
      restore();
    };
    p.draw = () => view && doc.slides.length && view.draw();
    p.windowResized = () => {
      p.resizeCanvas(p.windowWidth, p.windowHeight, true);
      view.relayout();
    };
  }, $('stage'));
})();
