/* dom.ts: typed access to the elements of index.html. tests/page.test.ts keeps the list true. */

export interface Elements {
  'project-new': HTMLButtonElement;
  'project-file': HTMLButtonElement;
  'slide-left': HTMLButtonElement;
  'slide-right': HTMLButtonElement;
  'photo-prev': HTMLButtonElement;
  'photo-next': HTMLButtonElement;
  'photo-smaller': HTMLButtonElement;
  'photo-bigger': HTMLButtonElement;
  'slide-fresh': HTMLButtonElement;
  'slide-copy': HTMLButtonElement;
  'slide-add': HTMLButtonElement;
  'slide-remove': HTMLButtonElement;
  'project-load': HTMLButtonElement;
  'feed-load': HTMLButtonElement;
  'project-files': HTMLInputElement;
  'feed-files': HTMLInputElement;
  'projects-open': HTMLButtonElement;
  'view-pano': HTMLButtonElement;
  'view-slide': HTMLButtonElement;
  'prev': HTMLButtonElement;
  'page': HTMLOutputElement;
  'next': HTMLButtonElement;
  'feed-open': HTMLButtonElement;
  'fit': HTMLButtonElement;
  'mutate': HTMLButtonElement;
  'reroll': HTMLButtonElement;
  'undo': HTMLButtonElement;
  'variants-open': HTMLButtonElement;
  'tab-slide': HTMLButtonElement;
  'tab-photos': HTMLButtonElement;
  'tab-canvas': HTMLButtonElement;
  'tab-shapes': HTMLButtonElement;
  'style-name': HTMLInputElement;
  'style-save': HTMLButtonElement;
  'mine': HTMLInputElement;
  'scope-all': HTMLButtonElement;
  'scope-one': HTMLButtonElement;
  'frame': HTMLSelectElement;
  'tune': HTMLDetailsElement;
  'tune-film': HTMLDetailsElement;
  'tune-form': HTMLDetailsElement;
  'tune-colour': HTMLDetailsElement;
  'inks': HTMLSelectElement;
  'this-slide': HTMLDetailsElement;
  'slide-mutate': HTMLButtonElement;
  'slide-lock': HTMLButtonElement;
  'inspector': HTMLFieldSetElement;
  'lead-prev': HTMLButtonElement;
  'lead-next': HTMLButtonElement;
  'lead-pin': HTMLButtonElement;
  'focus-reset': HTMLButtonElement;
  'shape': HTMLSelectElement;
  'composition': HTMLSelectElement;
  'add-module': HTMLSelectElement;
  'format': HTMLSelectElement;
  'fewer': HTMLButtonElement;
  'count': HTMLOutputElement;
  'more': HTMLButtonElement;
  'duo-on': HTMLInputElement;
  'duo-ink': HTMLInputElement;
  'duo-paper': HTMLInputElement;
  'tone': HTMLInputElement;
  'show-focus': HTMLInputElement;
  'caption': HTMLInputElement;
  'pad-mirror': HTMLButtonElement;
  'pad-random': HTMLButtonElement;
  'pad-clear': HTMLButtonElement;
  'pad-use': HTMLButtonElement;
  'star-points': HTMLInputElement;
  'star-inner': HTMLInputElement;
  'from-folder': HTMLButtonElement;
  'upload': HTMLButtonElement;
  'save-what': HTMLSelectElement;
  'save-type': HTMLSelectElement;
  'save': HTMLButtonElement;
  'copy': HTMLButtonElement;
  'reveal': HTMLButtonElement;
  'video-open': HTMLButtonElement;
  'hide': HTMLButtonElement;
  'show': HTMLButtonElement;
  'files': HTMLInputElement;
  'directory': HTMLInputElement;
  'folder': HTMLDialogElement;
  'folder-random': HTMLButtonElement;
  'folder-clear': HTMLButtonElement;
  'folder-cancel': HTMLButtonElement;
  'folder-add': HTMLButtonElement;
  'projects': HTMLDialogElement;
  'projects-close': HTMLButtonElement;
  'feed': HTMLDialogElement;
  'feed-add': HTMLButtonElement;
  'feed-close': HTMLButtonElement;
  'variants': HTMLDialogElement;
  'variants-more': HTMLButtonElement;
  'variants-close': HTMLButtonElement;
  'taste-clear': HTMLButtonElement;
  'video': HTMLDialogElement;
  'video-canvas': HTMLCanvasElement;
  'video-close': HTMLButtonElement;
  'video-options': HTMLFieldSetElement;
  'video-what': HTMLSelectElement;
  'video-size': HTMLSelectElement;
  'video-length': HTMLSelectElement;
  'video-force': HTMLInputElement;
  'video-save': HTMLButtonElement;
  'video-reveal': HTMLButtonElement;
}

/** An element of the page by its id. */
export function $<K extends keyof Elements>(id: K): Elements[K];
export function $(id: `v-${string}`): HTMLInputElement; // the sliders, made by buildSliders
export function $(id: string): HTMLElement;
export function $(id: string) {
  return document.getElementById(id) as HTMLElement;
}

/** The value shown next to a slider. */
export const outputOf = (input: HTMLInputElement) => input.nextElementSibling as HTMLOutputElement;

/** What went wrong, in words. */
export const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));
