/* types.ts: the data the studio works with. Doc is what a project saves. */
import type { createContext } from './context';
import type { Photo } from './photos';

export type { Photo };
export type Canvas = HTMLCanvasElement;
export type Ctx = CanvasRenderingContext2D;
export type Colour = string;
export interface Point { x: number; y: number }
export interface Size { w: number; h: number }
export interface Rect extends Point, Size {}
export type Pair = [number, number];
export interface Format extends Size { label: string; count: number; max: number }

/** A seeded stream of random numbers, see `rng`. */
export interface Rng {
  (): number;
  range(lo: number, hi: number): number;
  int(lo: number, hi: number): number; // both ends included
  chance(p: number): boolean;
  pick<T>(list: readonly T[]): T;
  gauss(): number;
}

/** Slider values as shown to the user, by key of SLIDERS. */
export type Values = Record<string, number>;
export type Labels = Record<string, string>;
export interface SliderDef {
  group: string; label: string; min: number; max: number; unit: string;
  to(x: number): number; // shown value to the one used for drawing
  show?(x: number): number | string;
}

// ---- What a project saves ----
export interface ModuleState { type: string; variant: string; seed: number; on: boolean; mask: string; blend: string }
export interface Duo { ink: Colour; paper: Colour | null }
export interface Star { points: number; inner: number }
export type Roles = Record<string, string>; // photo id to key of ROLES

/** Inputs a slide shares with its document; a locked slide keeps its own copy. */
export interface Shared {
  values: Values; star: Star; stamp: number[]; caption: string; mode: string; inks: string;
  frame: string; tone: boolean; duo: Duo | null; pool: string[];
}
export interface Slide {
  seed: number;
  wave: number; // the abstract picture's own seed
  shape: string; composition: string; zoom: number;
  lead: string | null; // photo id
  pinned: boolean;
  att: Point | null; // focal point in fractions of the slide; null is automatic
  over: Values; // slider values that differ from the document's
  locked: Shared | null;
  modules: ModuleState[];
}
export interface Doc {
  mode: string; mine: boolean; format: string; count: number; ground: string; duo: Duo | null;
  inks: string; frame: string; tone: boolean; values: Values; star: Star; stamp: number[]; caption: string;
  slides: Slide[];
}
export interface Style {
  id?: string; name: string; mode?: string; ground?: string; tone?: boolean; inks?: string; duo?: Duo | null; frame?: string;
  values: Values;
  slides?: { shape?: string; composition: string; modules: Omit<ModuleState, 'seed'>[] }[];
}
export interface PhotoRef { id: string; name: string }
/** A photo kept somewhere; loadFiles takes these as well as Files. */
export interface PhotoSource extends PhotoRef { type: string; read(): Promise<Blob> }

// ---- What the engine draws from ----
export interface Palette { swatches: Colour[]; hues: number[]; pastel: Colour }
export interface Theme { ground: Colour; dark: boolean; palette: Palette; ink: Colour; accents: Colour[] }
export interface Patch extends Rect { photo: Photo }
export interface ResolvedSlide {
  index: number;
  W: number; H: number;
  B: number; // how far layers may cross a seam
  cast: Photo[]; patches: Patch[]; mixKey: string; lead: Photo; pool: Photo[];
  v: Values; a: Values; // what the collage and the abstract picture read
  fade: number[]; // seams to dissolve at: 1 left, 2 right
  att: Point; theme: Theme; seed: number; shape: string; composition: string; zoom: number;
  star: Star; stamp: number[]; caption: string; tone: boolean; duo: Duo | null;
  frame: { kind: string; size: number } | null;
  inks: number[]; palette: Palette; modules: ModuleState[];
}
export type ModuleContext = ReturnType<typeof createContext>;
export interface ModuleDef {
  label: string;
  mass?: boolean; // fills an area, as opposed to detail on top
  weight: number; // how often Mutate picks it
  variants: Labels;
  draw(M: ModuleContext): void;
}

/** A shape in a unit box around 0,0; pixel art also has its bits. */
export interface Shape { path: Path2D; rule?: CanvasFillRule; thin?: boolean; bits?: ArrayLike<number>; n?: number; key?: string }
export interface ShapeEnv { loops: Pair[][]; stamp: number[]; star: Star; contrastAt(x: number, y: number): number }

export interface LayerCanvas extends Canvas { used?: Set<Photo> }
export interface Layer { key: string; module: ModuleState; blend: string; canvas: LayerCanvas | null | undefined }
export interface SlideParts { slide: ResolvedSlide; layers: Layer[] }
export interface NamedBlob { name: string; blob: Blob }
