/* video.js: the video window. Plays the moving artwork and saves it as MP4. */
(function () {
  'use strict';
  const C = window.Carousel;
  const $ = (id) => document.getElementById(id);
  const FPS = 30;
  const KEEP = 'collage-video';
  const CODECS = ['avc1.640028', 'avc1.640033', 'avc1.4d0033', 'avc1.420033']; // H.264, what Instagram expects

  async function pickCodec(width, height) {
    if (!window.VideoEncoder) return null;
    // Grain needs a lot of data to survive Instagram compressing it again.
    const bitrate = Math.round(C.clamp(width * height * FPS * 0.25, 8e6, 30e6));
    for (const codec of CODECS) {
      const config = { codec, width, height, bitrate, framerate: FPS, avc: { format: 'avc' } };
      try {
        if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
      } catch { /* try the next one */ }
    }
    return null;
  }

  /** Encode every frame of a motion. @returns Blob, or null when stopped */
  async function encode(motion, seconds, { alive, progress }) {
    const { width, height } = motion.canvas, frames = seconds * FPS;
    const config = await pickCodec(width, height);
    if (!config) throw new Error('этот браузер не умеет собирать видео, попробуй свежий Chrome или Safari');
    const muxer = new Mp4Muxer.Muxer({
      target: new Mp4Muxer.ArrayBufferTarget(), fastStart: 'in-memory', video: { codec: 'avc', width, height, frameRate: FPS },
    });
    let failed = null, wake = () => {};
    const encoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (err) => { failed = err; wake(); },
    });
    encoder.addEventListener('dequeue', () => wake());
    // A message instead of a timer: timers almost stop when the tab is hidden.
    const breathe = () => new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => { port1.close(); resolve(); };
      port2.postMessage(0);
    });
    try {
      encoder.configure(config);
      for (let i = 0; i < frames; i++) {
        motion.draw(i / frames);
        const frame = new VideoFrame(motion.canvas, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
        encoder.encode(frame, { keyFrame: i % (FPS * 2) === 0 });
        frame.close();
        while (encoder.encodeQueueSize > 4 && !failed) await new Promise((resolve) => { wake = resolve; });
        if (failed) throw failed;
        progress((i + 1) / frames);
        await breathe();
        if (!alive()) return null;
      }
      await encoder.flush();
      if (failed) throw failed;
    } finally {
      if (encoder.state !== 'closed') encoder.close();
    }
    muxer.finalize();
    return new Blob([muxer.target.buffer], { type: 'video/mp4' });
  }

  /**
   * @param on { state(): { doc, photos, roles, slide, project }, ready(): boolean, closed() }
   */
  C.setupVideo = function (on) {
    const dialog = $('video'), screen = $('video-canvas');
    let set = { what: 'slide', size: 'story', length: 10, force: 50 };
    try { set = { ...set, ...JSON.parse(localStorage.getItem(KEEP)) }; } catch { /* defaults */ }
    let playing = null; // motion on screen
    let raf = 0, saving = 0, from = 0;

    const say = (text) => { $('video-note').textContent = text; };

    /** The slides in the chosen shape, composed anew for it. */
    function scene() {
      const { doc, photos, roles, slide } = on.state();
      const own = set.size === 'own' || doc.format === 'story';
      const d = own ? doc : { ...doc, format: 'story' };
      const theme = C.resolveTheme(d, photos);
      return { theme, slides: C.resolveSlides(d, photos, roles, theme), slide, own };
    }
    const what = () => (on.state().doc.count === 1 ? 'slide' : set.what);

    function motion({ theme, slides, slide, own }, rest) {
      // In another shape a single slide is not part of the carousel any more.
      const alone = what() !== 'drive' && !own;
      const list = alone ? [{ ...slides[slide], index: 0, fade: [] }] : slides;
      return C.createMotion(list, { theme, slide: what() === 'drive' ? null : alone ? 0 : slide, seconds: set.length, force: set.force / 100, ...rest });
    }

    function stop() {
      cancelAnimationFrame(raf);
      playing?.stop();
      playing = null;
    }
    function show(canvas) {
      if (screen.width !== canvas.width || screen.height !== canvas.height) { screen.width = canvas.width; screen.height = canvas.height; }
      C.ctx2d(screen).drawImage(canvas, 0, 0);
    }
    function play() {
      stop();
      try {
        const s = scene(), { W, H } = s.slides[0];
        const box = $('video-stage').getBoundingClientRect(), k = Math.min(box.width / W, box.height / H);
        playing = motion(s, { live: true, res: Math.max(1, 1 / (k * Math.min(1.5, devicePixelRatio || 1))) });
      } catch (err) {
        fail(err);
        return;
      }
      from = performance.now();
      const step = (now) => {
        raf = requestAnimationFrame(step);
        try {
          playing.draw((Math.max(0, now - from) / 1000 / set.length) % 1);
          show(playing.canvas);
        } catch (err) {
          stop();
          fail(err);
        }
      };
      raf = requestAnimationFrame(step);
    }
    function fail(err) {
      console.error(err);
      say(`Не получилось: ${err.message}.`);
    }

    function sync() {
      const { doc, slide } = on.state(), many = doc.count > 1;
      for (const o of $('video-what').options) {
        if (o.value === 'slide') o.textContent = `Слайд ${slide + 1}`;
        else o.hidden = o.disabled = !many;
      }
      $('video-what').value = what();
      const size = $('video-size');
      size.options[1].textContent = `Как слайды: ${C.FORMATS[doc.format].label}`;
      size.options[1].hidden = size.options[1].disabled = doc.format === 'story';
      size.value = doc.format === 'story' ? 'story' : set.size;
      $('video-length').value = set.length;
      $('video-force').value = set.force;
      $('video-force').nextElementSibling.textContent = `${set.force}%`;
      $('video-hint').textContent = what() === 'drive'
        ? 'Камера едет по карусели от первого слайда до последнего.'
        : 'Ролик зациклен: конец переходит в начало без рывка.';
      $('video-options').disabled = !!saving;
      $('video-save').textContent = saving ? 'Остановить' : 'Сохранить MP4';
      $('video-reveal').hidden = !C.store.available;
    }

    async function* films(alive) {
      const s = scene(), each = what() === 'all';
      for (const i of each ? s.slides.keys() : [s.slide]) {
        const m = motion({ ...s, slide: i }, { res: 1, live: false });
        let shown = 0;
        const blob = await encode(m, set.length, { alive, progress: (done) => {
          const now = performance.now();
          if (now - shown < 120 && done < 1) return;
          shown = now;
          show(m.canvas);
          say(`Собираю видео${each ? ` ${i + 1} из ${s.slides.length}` : ''}: ${Math.round(done * 100)}%`);
        } });
        if (!blob) return;
        const number = each ? i + 1 : on.state().slide + 1;
        yield { name: `видео ${what() === 'drive' ? 'проезд' : `слайд ${number}`}.mp4`, blob };
      }
    }

    async function save() {
      if (saving) { saving = 0; return; }
      const mine = (saving = performance.now()), alive = () => saving === mine;
      stop();
      sync();
      say('Собираю видео: 0%');
      try {
        const { project } = on.state(), list = films(alive);
        const files = (n) => C.count(n, 'видео', 'видео', 'видео');
        const n = C.store.available ? await C.saveImages(project, list, () => {}) : await download(project, list);
        say(!alive() ? 'Остановлено.' : C.store.available ? `Готово: ${files(n)} в exports/${project}` : `Скачано: ${files(n)}.`);
      } catch (err) {
        fail(err);
      }
      if (saving && !alive()) return; // closed, opened and started again meanwhile
      saving = 0;
      sync();
      if (dialog.open) play();
    }
    async function download(project, list) { // one by one: videos are large
      let n = 0;
      for await (const { name, blob } of list) { C.download(blob, `${project} ${name}`); n++; }
      return n;
    }

    const change = (key, value) => {
      set[key] = value;
      try { localStorage.setItem(KEEP, JSON.stringify(set)); } catch { /* private browsing */ }
      say('');
      sync();
      play();
    };
    $('video-what').addEventListener('change', (e) => change('what', e.target.value));
    $('video-size').addEventListener('change', (e) => change('size', e.target.value));
    $('video-length').addEventListener('change', (e) => change('length', +e.target.value));
    $('video-force').addEventListener('input', (e) => {
      set.force = +e.target.value;
      e.target.nextElementSibling.textContent = `${set.force}%`;
    });
    $('video-force').addEventListener('change', (e) => change('force', +e.target.value));
    $('video-save').addEventListener('click', save);
    $('video-reveal').addEventListener('click', async () => {
      try {
        await C.revealImages(on.state().project);
      } catch (err) {
        say(/404/.test(err.message) ? 'Из этого проекта пока ничего не сохранено.' : `Папка не открылась: ${err.message}`);
      }
    });
    $('video-open').addEventListener('click', () => {
      if (!on.ready() || saving) return;
      say('');
      sync();
      dialog.showModal();
      play();
    });
    $('video-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      saving = 0;
      stop();
      on.closed();
    });
    let wait = 0;
    addEventListener('resize', () => {
      clearTimeout(wait);
      wait = setTimeout(() => { if (dialog.open && !saving) play(); }, 200);
    });
  };
})();
