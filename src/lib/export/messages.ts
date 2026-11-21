/** What the app and its export frame (render-page.ts) say to each other. */
export type RenderJob = {
  /** The song, as it plays (Strudel code). */
  code: string;
  /** How many cycles (bars) from the start. */
  cycles: number;
  /** Cycles per second. */
  cps: number;
  /** Seconds after the last bar, for reverb and delay to ring out. */
  tail: number;
  sampleRate: number;
};
export type RenderProgress = {
  phase: 'loading' | 'rendering';
  /** 0…1 within the phase. */
  done: number;
};
export type RenderReply =
  | { type: 'ready' }
  | { type: 'progress'; progress: RenderProgress }
  | { type: 'done'; wav: ArrayBuffer }
  | { type: 'error'; message: string };
/** Marks the frame's messages among whatever else is posted to the app. */
export const RENDER_SOURCE = 'strudelton-render';
