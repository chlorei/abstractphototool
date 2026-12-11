/* export.js: finished images, saved to the project's folder or downloaded. */
(function () {
  'use strict';
  const C = window.Carousel;

  const TYPES = { png: ['image/png'], jpg: ['image/jpeg', 0.95] };

  const encode = (canvas, type) =>
    new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('картинка не собралась'))), ...TYPES[type]);
    });

  C.slideImage = (pg, format, i, type) => {
    const slice = C.makeCanvas(format.w, format.h);
    C.ctx2d(slice).drawImage(pg.elt, -i * format.w, 0);
    return encode(slice, type);
  };

  /** Every photo that shows up on a slide, its lead photo first. */
  function photosOn({ slide, layers }) {
    const found = new Set(slide.cast);
    for (const { canvas } of layers) canvas.used?.forEach((p) => found.add(p));
    return [...found];
  }

  /** The parts of one slide: 'photos' without any effects, 'versions' made from each photo alone, or 'layers'. */
  async function* slideParts(parts, number, { what, type, ownFocus }) {
    const { slide: s, layers } = parts, { W, H, B } = s;
    const name = (kind, i, label = '') => `слайд ${number} ${kind} ${i + 1}${label && ` ${label}`}.${type}`;
    if (what === 'layers') {
      for (const [i, { canvas, module }] of layers.entries()) {
        const c = C.makeCanvas(W, H);
        C.ctx2d(c).drawImage(canvas, -B, 0);
        yield { name: name('слой', i, module.type === 'abstract' ? 'Абстракция' : C.MODULES[module.type].label), blob: await encode(c, type) };
      }
      return;
    }
    for (const [i, photo] of photosOn(parts).entries()) {
      const solo = C.soloSlide(s, photo, ownFocus && photo === s.lead);
      let c;
      if (what === 'versions') c = C.renderSlide(solo);
      else {
        c = C.makeCanvas(W, H);
        const ctx = C.ctx2d(c);
        ctx.imageSmoothingQuality = 'high';
        C.drawPhotos(ctx, { ...solo, B: 0, patches: [{ photo, x: 0, y: 0, w: W, h: H }] }, (p) => p.full(s.tone));
        C.grainOver(ctx, s.v.film, [[0, 0, W, H]]);
        C.frameSlide(ctx, s);
      }
      yield { name: name(what === 'versions' ? 'вариант' : 'фото', i), blob: await encode(c, type) };
      if (photo !== s.lead) photo.trim(); // large copies of many photos add up
    }
  }

  /**
   * The images one save consists of, encoded one at a time to keep memory low.
   * @param what 'all' | 'slide' | 'pano' | 'both', or a kind of slideParts
   * @param parts the selected slide, from engine.parts
   */
  C.PARTS = ['photos', 'versions', 'layers'];
  C.exportImages = async function* (pg, format, { what, type, slide, parts, ownFocus }) {
    if (C.PARTS.includes(what)) { yield* slideParts(parts, slide + 1, { what, type, ownFocus }); return; }
    const slides = what === 'slide' ? [slide] : what === 'pano' ? [] : Array.from({ length: format.count }, (_, i) => i);
    for (const i of slides) yield { name: `слайд ${i + 1}.${type}`, blob: await C.slideImage(pg, format, i, type) };
    if (what === 'pano' || what === 'both') yield { name: `панорама.${type}`, blob: await encode(pg.elt, type) };
  };

  // ---- Saving to exports/<project>/ through server.py ----
  const at = (project, rest = '') => `api/exports${rest}?project=${encodeURIComponent(project)}`;
  async function call(url, options) {
    const res = await fetch(url, options);
    if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
    return res;
  }

  /** Write images into the project's folder. @returns number of files written */
  C.saveImages = async function (project, images, progress) {
    const { version } = await (await call(at(project))).json();
    const prefix = `v${String(version).padStart(2, '0')} `;
    let n = 0;
    for await (const { name, blob } of images) {
      await call(`${at(project)}&file=${encodeURIComponent(prefix + name)}`, { method: 'PUT', body: blob });
      progress(++n);
    }
    return n;
  };
  C.revealImages = (project) => call(at(project, '/reveal'), { method: 'POST' });

  /** Without the server: one image downloads as it is, several as a ZIP. */
  C.downloadImages = async function (project, images) {
    const files = [];
    for await (const f of images) files.push(f);
    if (files.length === 1) C.download(files[0].blob, `${project} ${files[0].name}`);
    else {
      const zip = new JSZip();
      files.forEach((f) => zip.file(f.name, f.blob));
      C.download(await zip.generateAsync({ type: 'blob', compression: 'STORE' }), `${project}.zip`);
    }
    return files.length;
  };

  C.download = function (blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };
})();
