/* abstract.ts: turns a whole photo into an abstract picture. One fragment shader
   holds every effect; each has its own slider and is off at zero. */
import type { Canvas, Colour, Duo, Labels, ModuleState, Pair, Photo, ResolvedSlide, Rng, Theme, Values } from './types';
import { SLIDERS } from './architecture';
import { clamp, ctx2d, lerp, luma, makeCanvas, rng } from './util';
import { cropOf, drawPhotos, grainOver } from './context';

export const MODES: Labels = { collage: 'Коллаж', abstract: 'Абстракция', mixed: 'Вместе' };

// Five stops from dark to light. `null` is taken from the project.
export const INKS: Record<string, { label: string; stops: Colour[] | null }> = {
  photos: { label: 'Из моих фото', stops: null },
  duo: { label: 'Свои два цвета', stops: null },
  mono: { label: 'Чёрно-белая', stops: ['#0a0a0a', '#3c3c3c', '#858585', '#cfcfcf', '#ffffff'] },
  sunset: { label: 'Закат', stops: ['#1a0b2e', '#6b1e5c', '#e2483d', '#ff9a3c', '#ffe9b8'] },
  acid: { label: 'Кислота', stops: ['#14063a', '#3b2bff', '#00c2a8', '#c8ff2e', '#f7ffe0'] },
  ice: { label: 'Лёд', stops: ['#07142b', '#1c4b82', '#5aa7d6', '#b9e1ef', '#fbfdff'] },
  candy: { label: 'Конфета', stops: ['#2b0f3a', '#c2267f', '#ff6fa5', '#ffc2d6', '#fff4e3'] },
};

// What every look starts from: all effects off.
export const NEUTRAL: Values = { close: 0, flow: 0, waves: 50, twist: 0, stretch: 0, smear: 0, blur: 0, glass: 0, mirror: 0, recolour: 0, steps: 0, split: 0, sat: 100, contrast: 30, fade: 0, leak: 0, night: 0, bokeh: 0, dust: 0 };
const look = (label: string, values: Values) => ({ label, values: { ...NEUTRAL, ...values } });
export const LOOKS: Record<string, { label: string; values: Values }> = {
  silk: look('Шёлк', { smear: 75, flow: 45, waves: 60, contrast: 55, sat: 130 }),
  liquid: look('Жидкость', { flow: 75, twist: 20, waves: 45, split: 12, contrast: 50, sat: 130 }),
  glass: look('Стекло', { glass: 70, blur: 12, flow: 15, waves: 45, contrast: 45, sat: 130 }),
  streaks: look('Полосы', { stretch: 95, flow: 8, waves: 70, contrast: 45, sat: 130 }),
  mirrors: look('Зеркала', { mirror: 6, flow: 22, close: 15, contrast: 45, sat: 120 }),
  cutout: look('Аппликация', { steps: 80, flow: 40, blur: 20, waves: 65, recolour: 90, contrast: 60 }),
  haze: look('Дымка', { blur: 75, flow: 55, waves: 75, recolour: 45, contrast: 70, sat: 150 }),
  prism: look('Призма', { split: 80, twist: 30, smear: 12, flow: 20, contrast: 50, sat: 130 }),
};
export const ABSTRACT_KEYS = Object.keys(NEUTRAL);

/** A new mixture: one look, a little of another, everything slightly off. */
export function randomLook(r: Rng) {
  const names = Object.keys(LOOKS);
  const a = LOOKS[r.pick(names)].values, b = LOOKS[r.pick(names)].values;
  const out: Values = {};
  for (const k of ABSTRACT_KEYS) {
    const { min, max } = SLIDERS[k];
    let v = a[k];
    if (k !== 'mirror') {
      if (b[k] > v && r.chance(0.3)) v = lerp(v, b[k], r.range(0.3, 0.8));
      if (v) v *= r.range(0.75, 1.25);
    }
    out[k] = Math.round(clamp(v, min, max));
  }
  if (out.mirror) out.mirror = r.pick([1, 2, 3, 4, 6, 8]);
  if (!out.recolour && r.chance(0.3)) out.recolour = r.int(35, 100);
  return out;
}

let pixel: CanvasRenderingContext2D | null = null;
/** Any CSS colour as three numbers from 0 to 1. */
function rgb(colour: Colour) {
  const ctx = (pixel ??= ctx2d(makeCanvas(1, 1), true));
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, 1, 1);
  return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255);
}
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => lerp(v, b[i], t));

/** The recolouring gradient as 15 numbers. */
export function resolveInks(key: string, duo: Duo | null, theme: Theme) {
  if (key === 'duo') {
    const ink = rgb(duo?.ink || '#1f3cff'), paper = rgb(duo?.paper || '#ffd9e8');
    return [0, 0.25, 0.5, 0.75, 1].flatMap((t) => mix(ink, paper, t));
  }
  const { stops } = INKS[key] || INKS.photos;
  if (stops) return stops.flatMap((c) => rgb(c));
  // The photos' own colours, held together by their liveliest hue.
  const sorted = theme.palette.swatches.map((c) => rgb(c)).sort((a, b) => luma(a[0], a[1], a[2]) - luma(b[0], b[1], b[2]));
  while (sorted.length < 5) sorted.push(sorted[sorted.length - 1] || [0.5, 0.5, 0.5]);
  const hue = Math.round(theme.palette.hues[0]);
  return [
    mix(sorted[0], rgb(`hsl(${hue},60%,10%)`), 0.5), mix(sorted[1], rgb(`hsl(${hue},75%,32%)`), 0.6),
    rgb(`hsl(${hue},78%,54%)`), mix(sorted[sorted.length - 2], rgb(`hsl(${hue},60%,80%)`), 0.4),
    mix(sorted[sorted.length - 1], [1, 1, 1], 0.5),
  ].flat();
}

// ==========================================================================
// Shader
// ==========================================================================
const VERTEX = `#version 300 es
  void main() { // one triangle that covers the canvas
    gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0);
  }`;

const FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  uniform sampler2D photo;
  uniform vec2 canvas, att, attUv, scale; // scale: slide units to texture units
  uniform float bleed, unit, texels, zoom;
  uniform vec2 seed;
  uniform vec4 dice; // 0..1, fixed per slide
  uniform vec2 range; // dark and light end of the photo
  uniform float flow, waves, twist, stretch, smear, blurry, glass, mirror;
  uniform float recolour, steps, split, sat, contrast, film;
  uniform float fade, leak, night, bokeh, dust;
  uniform vec3 inks[5];
  uniform float res; // slide pixels per drawn pixel; 1 except in small video previews
  uniform vec4 move; // video: place on a circle (xy), strength, frame of the dust; 0 in a still
  uniform int seam; // 0 draws the picture; 1 and 2 the dissolve at the left and right seam
  out vec4 result;
  const float PI = 3.14159265;

  float hash(ivec2 p) { // integer hash: the same on every graphics card
    uvec2 q = uvec2(p) * uvec2(1597334677u, 3812015801u);
    uint n = (q.x ^ q.y) * 1597334677u;
    n ^= n >> 16; n *= 2246822519u; n ^= n >> 13;
    return float(n >> 8) / 16777216.0;
  }
  float noise(vec2 p) {
    ivec2 i = ivec2(floor(p));
    vec2 f = fract(p);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(mix(hash(i), hash(i + ivec2(1, 0)), f.x), mix(hash(i + ivec2(0, 1)), hash(i + ivec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) { return (noise(p) + 0.45 * noise(p * 2.03 + 17.1) + 0.2 * noise(p * 4.1 + 9.7)) / 1.65; }
  vec2 fbm2(vec2 p) { return vec2(fbm(p), fbm(p + vec2(31.7, 11.3))) - 0.5; }
  vec2 turn(vec2 p, float a) { return vec2(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a)); }
  float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

  vec3 gradient(float t) {
    t = clamp(t, 0.0, 1.0) * 4.0;
    int i = min(int(t), 3);
    return mix(inks[i], inks[i + 1], smoothstep(0.0, 1.0, t - float(i)));
  }

  void main() {
    vec2 px = vec2(gl_FragCoord.x * res - bleed, canvas.y - gl_FragCoord.y * res);
    vec2 drift = move.xy * move.z; // returns to 0 at the end of a loop
    vec2 q = (px - att) / unit;
    if (seam > 0) { // gone at the outer end of the bleed, with a wandering edge
      float inward = seam == 1 ? px.x + bleed : canvas.x - bleed - px.x;
      float t = clamp(inward / (2.0 * bleed), 0.0, 1.0);
      t += (fbm(px / unit * 4.0 + seed) - 0.5) * 9.0 * t * (1.0 - t);
      result = vec4(smoothstep(0.25, 0.75, t));
      return;
    }
    float freq = mix(6.0, 0.9, waves), light = 0.0;

    if (mirror > 0.5) {
      float wedge = PI / mirror, a = atan(q.y, q.x) + PI * 0.5;
      a = abs(mod(a + wedge, 2.0 * wedge) - wedge) + dice.x * 2.0 + drift.x * 0.35;
      q = length(q) * vec2(cos(a), sin(a));
    }
    if (glass > 0.0) {
      float tilt = dice.y < 0.6 ? 0.0 : (dice.y - 0.8) * 4.0, rib = mix(0.025, 0.16, waves);
      vec2 g = turn(q, tilt);
      float u = fract(g.x / rib) - 0.5;
      g.x += u * abs(u) * rib * 14.0 * glass;
      g.y += u * u * rib * 1.5 * glass;
      light = (u * 0.22 + smoothstep(0.40, 0.5, u) * 0.16) * min(glass * 1.5, 1.0);
      q = turn(g, -tilt);
    }
    if (stretch > 0.0) { // past a wavy line, one row of pixels runs on
      float angle = floor(dice.z * 4.0) * PI * 0.5 + (dice.w < 0.35 ? PI * 0.25 : 0.0);
      vec2 d = vec2(cos(angle), sin(angle));
      float across = dot(q, vec2(-d.y, d.x)), edge = (noise(vec2(across * freq * 0.7, 3.0) + seed + drift) - 0.5) * 0.3 - 0.05;
      q -= d * max(0.0, dot(q, d) - edge) * min(stretch, 0.985);
    }
    if (move.z > 0.0) q = q * (1.0 - 0.06 * drift.y) + drift * 0.07; // the photo floats under the effects
    if (twist > 0.0) q = turn(q, (dice.x < 0.5 ? -1.0 : 1.0) * twist * (1.0 + 0.4 * drift.x) * 5.0 * exp(-dot(q, q) * 3.0));
    if (flow > 0.0) {
      vec2 bend = fbm2(q * freq + seed + drift * 0.8);
      q += fbm2(q * freq + seed + bend * 3.2 + 5.0 - drift.yx * 0.5) * flow * mix(0.4, 1.7, waves);
    }

    // Smear runs along a curved path, blur fills a disc, colour split spreads
    // the spectrum outward. All three share one set of samples.
    float spread = split * 0.16;
    int pairs = smear > 0.0 ? 40 : bokeh > 0.0 ? 48 : blurry > 0.0 ? 24 : split > 0.0 ? 12 : 1;
    float radius = blurry * blurry * 0.34, reach = smear * 0.5 / float(pairs);
    float lens = bokeh * 0.03; // bright points open into discs
    float texel = unit * texels / zoom; // photo pixels per slide unit
    float lod = log2(max(1.0, max(max(radius * 0.45, reach * 0.5), spread / float(pairs)) * texel)) + steps * 3.0;
    float jitter = hash(ivec2(gl_FragCoord.xy)), path = freq * 0.45;
    vec2 ahead = q, behind = q, out1 = q * 1.2;
    vec3 sum = vec3(0.0), total = vec3(0.0);
    for (int i = 0; i < pairs; i++) {
      float t = (float(i) + (pairs > 1 ? jitter : 0.0)) / float(pairs);
      if (smear > 0.0) {
        float a = noise(ahead * path + seed + 40.0 + drift * 0.5) * 9.0, b = noise(behind * path + seed + 40.0 + drift * 0.5) * 9.0;
        ahead += vec2(cos(a), sin(a)) * reach;
        behind -= vec2(cos(b), sin(b)) * reach;
      }
      float turnBy = float(i) * 2.39996 + jitter * 6.2832;
      vec2 disc = max(radius, lens) * sqrt(t) * vec2(cos(turnBy), sin(turnBy));
      vec2 fan = out1 * spread * t * 2.0;
      vec3 wide = split > 0.0 ? vec3(smoothstep(0.1, 1.0, t), 1.0 - t, 0.02) : vec3(1.0);
      vec3 near = split > 0.0 ? vec3(0.02, 1.0 - t, smoothstep(0.1, 1.0, t)) : vec3(1.0);
      vec3 one = textureLod(photo, attUv + (ahead + disc + fan) / zoom * scale, lod).rgb;
      vec3 two = textureLod(photo, attUv + (behind - disc - fan) / zoom * scale, lod).rgb;
      if (bokeh > 0.0) {
        wide *= 1.0 + 40.0 * bokeh * pow(luma(one), 6.0);
        near *= 1.0 + 40.0 * bokeh * pow(luma(two), 6.0);
      }
      sum += one * wide + two * near;
      total += wide + near;
    }
    vec3 c = sum / total;

    c = mix(c, clamp((c - range.x) / (range.y - range.x), 0.0, 1.0), contrast);
    float l = luma(c), tone = contrast > 0.0 ? l : clamp((l - range.x) / (range.y - range.x), 0.0, 1.0);
    if (steps > 0.0) {
      float n = mix(16.0, 3.0, sqrt(min(steps, 1.0))), x = tone * n;
      float soft = clamp(fwidth(x), 0.001, 0.5);
      float flat1 = (floor(x) + smoothstep(1.0 - soft, 1.0, fract(x))) / n + 0.5 / n;
      c = clamp(c * mix(1.0, flat1 / max(tone, 0.04), min(steps * 2.0, 1.0)), 0.0, 1.0);
      tone = flat1;
    }
    c = mix(c, gradient(tone), recolour);
    c = clamp(mix(vec3(luma(c)), c, sat), 0.0, 1.0);
    c = clamp(c + light, 0.0, 1.0);

    if (night > 0.0) { // dusk: blue-black shadows; only small lights stay lit
      float here = luma(textureLod(photo, attUv + q / zoom * scale, 3.0).rgb), around = 0.0;
      for (int i = 0; i < 8; i++) { // dark on every side: the rim of a bright sky is not a lamp
        float a = float(i) * PI / 4.0;
        around = max(around, luma(textureLod(photo, attUv + (q + 0.045 * vec2(cos(a), sin(a))) / zoom * scale, 4.0).rgb));
      }
      float lamp = smoothstep(0.0, 0.14, here - around) * smoothstep(0.35, 0.7, luma(c));
      vec3 dark = pow(c, vec3(1.9)) * vec3(0.30, 0.36, 0.50) + vec3(0.02, 0.022, 0.03);
      c = mix(c, mix(dark, vec3(1.0, 0.82, 0.52) * (0.4 + 0.6 * c), lamp), night);
    }
    if (fade > 0.0) { // cream highlights, slate blues, lifted olive blacks, darker corners
      vec3 aged = mix(vec3(luma(c)), c, 0.82);
      aged = vec3(0.085, 0.08, 0.06) + aged * vec3(0.865, 0.825, 0.745);
      aged.b += 0.05 * smoothstep(0.0, 0.15, c.b - c.r);
      vec2 corner = px / vec2(canvas.x - 2.0 * bleed, canvas.y) - 0.5;
      c = mix(c, aged * (1.0 - 0.45 * smoothstep(0.2, 0.62, dot(corner, corner))), fade);
    }
    if (leak > 0.0) { // light through the camera back: an orange band, dark film at its sides
      float u = px.x / (canvas.x - 2.0 * bleed) + (noise(vec2(px.y / unit * 1.3, 7.0) + seed) - 0.5) * 0.10 + drift.x * 0.15;
      float from = mix(-0.15, 0.22, dice.z), to = mix(0.80, 1.20, dice.w);
      float band = smoothstep(from - 0.04, from + 0.20, u) * (1.0 - smoothstep(to - 0.22, to + 0.04, u));
      vec3 burn = mix(vec3(0.60, 0.15, 0.06), vec3(0.92, 0.36, 0.18), smoothstep(0.0, 0.40, tone));
      burn = mix(burn, vec3(0.94, 0.50, 0.24), smoothstep(0.35, 0.80, tone));
      burn = mix(burn, vec3(1.0, 0.95, 0.88), smoothstep(0.86, 1.0, tone) * 0.9);
      c = mix(c, burn, band * leak);
      c = mix(c, c * 0.16 + vec3(0.07, 0.085, 0.065), (1.0 - band) * leak * leak);
    }
    if (film > 0.0) { // halation: warm light bleeding out of the highlights
      float hot = smoothstep(0.68, 0.93, luma(textureLod(photo, attUv + q / zoom * scale, 6.0).rgb));
      c = 1.0 - (1.0 - c) * (1.0 - vec3(1.0, 0.38, 0.17) * hot * film * 0.35);
    }
    if (dust > 0.0) { // specks and a few short hairs on the negative
      for (int i = 0; i < 2; i++) {
        float size = i == 0 ? 0.05 : 0.17;
        vec2 at = px / unit / size + seed + float(i) * 31.0 + move.w * vec2(13.0, 7.0);
        ivec2 cell = ivec2(floor(at));
        if (hash(cell) > dust * (i == 0 ? 0.16 : 0.22)) continue;
        vec2 d = fract(at) - 0.3 - 0.4 * vec2(hash(cell + 71), hash(cell + 133));
        d = turn(d, hash(cell + 211) * 6.2832) * size * unit;
        float wide = i == 0 ? mix(1.0, 3.2, hash(cell + 17)) : mix(4.0, 22.0, hash(cell + 17));
        float far = length(d / vec2(wide, i == 0 ? wide * 0.8 : 1.1) + vec2(0.0, i == 0 ? 0.0 : d.x * d.x * 0.02));
        float mark = (1.0 - smoothstep(0.7, 1.3, far)) * 0.75;
        c = mix(c, hash(cell + 5) < 0.75 ? c * 0.25 : mix(c, vec3(1.0, 0.97, 0.9), 0.8), mark);
      }
    }
    result = vec4(c, 1.0);
  }`;

// ==========================================================================
// WebGL plumbing: one context for all slides, photos kept as textures
// ==========================================================================
const MAX_TEXTURES = 10;
interface Gpu { gl: WebGL2RenderingContext; canvas: Canvas; textures: Map<string, WebGLTexture>; at(name: string): WebGLUniformLocation | null }
let gpu: Gpu | null = null; // { gl, canvas, at: uniform locations, textures }
let failed = false;

function start(): Gpu {
  const canvas = makeCanvas(1, 1);
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL 2 is not available');
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader) ?? '');
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? '');
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  const names = new Map<string, WebGLUniformLocation | null>();
  return { gl, canvas, textures: new Map(), at: (name: string) => {
    if (!names.has(name)) names.set(name, gl.getUniformLocation(program, name));
    return names.get(name) ?? null;
  } };
}

function ready() {
  if (gpu?.gl.isContextLost()) gpu = null; // the system took the card away; begin again
  if (!gpu && !failed) {
    try {
      gpu = start();
    } catch (err) {
      console.error('Abstract mode cannot draw', err);
      failed = true;
    }
  }
  return gpu;
}
export const canAbstract = () => !!ready();

function bindSource({ gl, textures }: Gpu, key: string, source: () => Canvas) {
  let t = textures.get(key);
  textures.delete(key); // re-inserted below, so the map stays in order of use
  if (!t) {
    t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source());
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.MIRRORED_REPEAT);
  } else gl.bindTexture(gl.TEXTURE_2D, t);
  textures.set(key, t);
  if (textures.size > MAX_TEXTURES) {
    const [oldest, texture] = textures.entries().next().value!;
    gl.deleteTexture(texture);
    textures.delete(oldest);
  }
}

/** Dark and light end of a photo, so foggy pictures still use the full range. */
function toneRange(photo: Photo) {
  if (!photo.range) {
    const sorted = Float32Array.from(photo.info.gray).sort(), n = sorted.length;
    const lo = sorted[Math.floor(n * 0.02)], hi = sorted[Math.floor(n * 0.98)];
    photo.range = [lo, Math.max(hi, lo + 0.12)];
  }
  return photo.range;
}

/** Everything the picture depends on, for the engine's cache. */
export const abstractKey = (s: ResolvedSlide, m: ModuleState) =>
  JSON.stringify(['abstract', m.seed, s.W, s.H, s.fade, s.att, s.zoom, s.lead.id, s.mixKey, s.tone, s.v.film, s.a, s.inks]);

type Source = ReturnType<typeof sourceOf>;
export type Move = [x: number, y: number, strength: number, dust: number];

/** How the photos of a slide become the picture's texture. */
function sourceOf(s: ResolvedSlide) {
  const { W, H, B, lead } = s, width = W + 2 * B;
  // Same crop as the collage plate, so the focal point sits on the same subject.
  // Several photos are first laid out side by side, then bent as one picture.
  const several = s.cast.length > 1;
  const src = several ? { width, height: H } : lead.full(s.tone);
  const crop = several ? { sx: 0, sy: 0, sw: width } : cropOf(src, lead, W, H, B, s.zoom);
  const layOut = (c: Canvas) => {
    const p = ctx2d(c);
    p.imageSmoothingQuality = 'high';
    drawPhotos(p, s, (photo, small) => (small ? photo.fragment(s.tone) : photo.full(s.tone)));
    return c;
  };
  return {
    src, crop, layOut,
    key: `${several ? `${s.mixKey},${s.zoom},${W},${H}` : lead.id},${s.tone}`,
    upload: () => (several ? layOut(makeCanvas(width, H)) : src as Canvas),
  };
}

/**
 * Draw the picture into the shared GPU canvas.
 * @param move the `move` uniform; res: slide pixels per drawn pixel
 * @param span [from, to] drawn columns that will be seen, in drawn pixels
 */
function paint(card: Gpu, s: ResolvedSlide, m: ModuleState, { src, crop, key, upload }: Source, move: Move = [0, 0, 0, 0], res = 1, span: [number, number] | null = null) {
  const { W, H, B, a, att } = s, width = W + 2 * B;
  const { gl, canvas, at } = card, r = rng(m.seed, 'abstract');
  const w = Math.round(width / res), h = Math.round(H / res);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h);
  bindSource(card, key, upload);
  const unit = Math.min(W, H), k = crop.sw / width;
  const amount = a.amount; // the master slider scales everything that bends the picture
  const set = (name: string, ...v: [number, number?, number?, number?]) =>
    (gl[`uniform${v.length as 1}f`] as (at: WebGLUniformLocation | null, ...v: unknown[]) => void).call(gl, at(name), ...v);
  set('canvas', width, H);
  set('bleed', B);
  set('unit', unit);
  set('texels', k);
  set('att', att.x, att.y);
  set('attUv', (crop.sx + (att.x + B) * k) / src.width, (crop.sy + att.y * k) / src.height);
  set('scale', (unit * k) / src.width, (unit * k) / src.height);
  set('zoom', 1 + a.close * amount * 7);
  set('seed', r.range(0, 200), r.range(0, 200));
  set('dice', r(), r(), r(), r());
  const ranges = s.cast.map(toneRange);
  set('range', ...[0, 1].map((i) => ranges.reduce((sum, q) => sum + q[i], 0) / ranges.length) as Pair);
  for (const name of ['flow', 'twist', 'stretch', 'smear', 'glass']) set(name, a[name] * amount);
  set('blurry', a.blur * amount);
  set('steps', a.steps * Math.min(1, amount));
  set('split', a.split * amount);
  set('mirror', amount > 0 ? a.mirror : 0);
  for (const name of ['waves', 'recolour', 'sat', 'contrast', 'fade', 'leak', 'night', 'bokeh', 'dust']) set(name, a[name]);
  set('film', s.v.film);
  set('res', res);
  set('move', ...move);
  gl.uniform3fv(at('inks'), s.inks);
  gl.uniform1i(at('seam'), 0);
  if (span) {
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(Math.floor(span[0]), 0, Math.max(1, Math.ceil(span[1] - span[0]) + 1), h);
  }
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.disable(gl.SCISSOR_TEST);
}

/** The dissolve at one seam, from the settings the last `paint` left in place. */
function paintSeam({ gl, at }: Gpu, side: number) {
  gl.uniform1i(at('seam'), side);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

/** Draw one slide, bleed included. @returns canvas of W + 2B by H */
export function renderAbstract(s: ResolvedSlide, m: ModuleState) {
  const { W, H, B } = s;
  const out = makeCanvas(W + 2 * B, H), ctx = ctx2d(out);
  const source = sourceOf(s), card = ready();
  if (card) {
    paint(card, s, m, source);
    ctx.drawImage(card.canvas, 0, 0);
  } else source.layOut(out);
  grainOver(ctx, s.v.film, [[0, 0, out.width, H]]);

  for (const side of s.fade) { // dissolve into a neighbour across the seam
    if (card) {
      paintSeam(card, side);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(card.canvas, 0, 0);
    } else ctx.clearRect(side === 1 ? 0 : W + B, 0, B, H);
  }
  return out;
}

interface FrameOptions {
  move: Move;
  res: number; // slide pixels per drawn pixel
  span: [number, number]; // drawn columns that will be seen
  grain: [number, number]; // where the grain starts, so it moves
  masks: Map<string, Canvas>; // keeps the seams between frames
}
/** The same picture for one frame of a video. @param out canvas of the drawn size, used again and again */
export function frameAbstract(out: Canvas, s: ResolvedSlide, m: ModuleState, { move, res, span, grain, masks }: FrameOptions) {
  const card = ready(), ctx = ctx2d(out), { W, H, B } = s;
  ctx.globalCompositeOperation = 'source-over';
  if (!card) throw new Error('этот браузер не умеет рисовать абстракцию');
  paint(card, s, m, sourceOf(s), move, res, span);
  ctx.drawImage(card.canvas, 0, 0);
  if (s.v.film) {
    ctx.save();
    ctx.scale(1 / res, 1 / res);
    ctx.translate(-grain[0], -grain[1]);
    grainOver(ctx, s.v.film, [[...grain, W + 2 * B, H]]);
    ctx.restore();
  }
  for (const side of s.fade) {
    const key = `${s.index},${side}`;
    if (!masks.has(key)) {
      paintSeam(card, side);
      const mask = makeCanvas(out.width, out.height);
      ctx2d(mask).drawImage(card.canvas, 0, 0);
      masks.set(key, mask);
    }
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(masks.get(key)!, 0, 0);
  }
}
