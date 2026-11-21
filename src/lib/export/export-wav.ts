/**
 * Export to WAV: the song rendered offline, from its first bar, in a
 * hidden frame (render-page.ts) while the app goes on as it is. Unlike a
 * recording it doesn't depend on the machine keeping up with the song.
 */
import { create } from 'zustand';
import { useAppStore } from '@/store/app-store';
import { programOf } from '@/lib/program';
import { emitProgram } from '@/lib/program/emit';
import {
  RENDER_SOURCE,
  type RenderJob,
  type RenderProgress,
  type RenderReply,
} from './messages';

type ExportState = {
  /** What the running export is doing, or null. */
  progress: RenderProgress | null;
  error: string | null;
};
export const useExport = create<ExportState>()(() => ({
  progress: null,
  error: null,
}));

const DEFAULT_BARS = 16;
/** Seconds of reverb and delay kept after the last bar. */
const DEFAULT_TAIL = 3;
const SAMPLE_RATE = 44100;
/** The frame has this long to load before the export gives up. */
const READY_MS = 30_000;

/**
 * How long the song is, in bars: its longest arrangement (the Arrange
 * nodes' bar rows); a song without one loops, and gets 16 bars.
 */
export function songBars(nodes: { type?: string; data: unknown }[]) {
  const rows = nodes
    .filter((node) => node.type === 'arrange-node')
    .map((node) => (node.data as { bars?: unknown }).bars)
    .filter((bars): bars is string => typeof bars === 'string');
  return Math.max(0, ...rows.map((bars) => bars.length)) || DEFAULT_BARS;
}

/** Cycles per second of a tempo in beats per minute. */
export function cpsOf(bpm: string, beatsPerCycle: string) {
  const cps = Number(bpm) / Number(beatsPerCycle) / 60;
  return Number.isFinite(cps) && cps > 0 ? cps : 0;
}

/** Renders `job` in a frame of its own; resolves with the WAV. */
function renderInFrame(
  job: RenderJob,
  onProgress: (progress: RenderProgress) => void,
) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const frame = document.createElement('iframe');
    // The app's own settings (which Library, no bridge in tests) carry over.
    frame.src = `${import.meta.env.BASE_URL}render.html${window.location.search}`;
    frame.hidden = true;
    frame.setAttribute('aria-hidden', 'true');
    frame.title = 'Export';

    const finish = (settle: () => void) => {
      clearTimeout(loading);
      window.removeEventListener('message', onMessage);
      frame.remove();
      settle();
    };
    const loading = setTimeout(
      () => finish(() => reject(new Error('The export did not start.'))),
      READY_MS,
    );
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const data = event.data as ({ source?: string } & RenderReply) | null;
      if (data?.source !== RENDER_SOURCE) return;
      if (data.type === 'ready') {
        clearTimeout(loading);
        frame.contentWindow?.postMessage(
          { type: 'render', job },
          window.location.origin,
        );
      } else if (data.type === 'progress') onProgress(data.progress);
      else if (data.type === 'done') finish(() => resolve(data.wav));
      else if (data.type === 'error')
        finish(() => reject(new Error(data.message)));
    };
    window.addEventListener('message', onMessage);
    document.body.append(frame);
  });
}

let running: Promise<Blob> | undefined;

/**
 * The open song's first `bars` bars as a WAV file (default: the whole
 * arrangement). One export at a time: a second call gets the running one.
 */
export function exportWav(options: { bars?: number; tail?: number } = {}) {
  if (running) return running;
  const state = useAppStore.getState();
  const bars = Math.round(options.bars ?? songBars(state.song.nodes));
  const cps = cpsOf(state.cpm, state.bpc);
  const start = async () => {
    if (!(bars > 0)) throw new Error('"bars" must be at least 1.');
    if (!cps) throw new Error('The song has no tempo.');
    const code = emitProgram(
      programOf({ ...state.song, tempoName: state.tempoName }),
    );
    useExport.setState({
      progress: { phase: 'loading', done: 0 },
      error: null,
    });
    const wav = await renderInFrame(
      {
        code,
        cycles: bars,
        cps,
        tail: options.tail ?? DEFAULT_TAIL,
        sampleRate: SAMPLE_RATE,
      },
      (progress) => useExport.setState({ progress }),
    );
    return new Blob([wav], { type: 'audio/wav' });
  };
  running = start().then(
    (blob) => {
      running = undefined;
      useExport.setState({ progress: null });
      return blob;
    },
    (error: unknown) => {
      running = undefined;
      useExport.setState({
        progress: null,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    },
  );
  return running;
}
