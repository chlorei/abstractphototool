/* stage.ts: the canvas that fills the window and shows the artwork. */

/** @param draw paints one picture; called by `redraw`, after a resize too */
export function createStage(parent: HTMLElement, draw: () => void, onResize: () => void) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  parent.append(canvas);
  const stage = {
    canvas, ctx,
    width: 0, height: 0, // in CSS pixels, like everything drawn on it
    redraw: () => draw(),
    clear: () => ctx.clearRect(0, 0, stage.width, stage.height),
  };
  function fit() {
    const density = Math.min(2, window.devicePixelRatio || 1);
    stage.width = window.innerWidth;
    stage.height = window.innerHeight;
    canvas.width = Math.round(stage.width * density);
    canvas.height = Math.round(stage.height * density);
    canvas.style.width = `${stage.width}px`;
    canvas.style.height = `${stage.height}px`;
    ctx.scale(density, density);
  }
  fit();
  window.addEventListener('resize', () => { fit(); onResize(); });
  return stage;
}
export type Stage = ReturnType<typeof createStage>;
