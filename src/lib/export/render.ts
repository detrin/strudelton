/**
 * Renders a song to WAV offline: every event of the first `cycles` is
 * scheduled into an offline audio context, which then computes the sound
 * as fast as the machine can. Nothing plays, so nothing can glitch: a song
 * too heavy to play live still comes out whole.
 *
 * Runs in the export frame only (render-page.ts): it turns the page's
 * Strudel into a renderer for good.
 */
import { evaluate, initStrudel } from '@strudel/web';
import '@/lib/strudel-scope';
import '@/lib/punchcards';
import {
  ensureWorklets,
  masterOutput,
  renderingContext,
  scheduleHap,
} from '@/lib/strudel-internals';
import { loadSamples } from '@/data/samples';
import { encodeWav } from '@/lib/recorder';
import { must } from '@/lib/must';
import type { RenderJob, RenderProgress } from './messages';
import { reverbKey, soundingHaps } from './events';

/** Seconds of the song handed to the renderer at a time. */
const WINDOW = 0.5;

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function renderSong(
  job: RenderJob,
  onProgress: (progress: RenderProgress) => void,
): Promise<ArrayBuffer> {
  const { cycles, cps, sampleRate } = job;
  if (!(cycles > 0) || !(cps > 0))
    throw new Error('Nothing to export: no bars, or no tempo.');
  const seconds = cycles / cps + job.tail;
  // Before Strudel starts: its sounds, effects and clock use this context.
  const context = renderingContext(seconds, sampleRate);
  onProgress({ phase: 'loading', done: 0 });
  const session = await initStrudel();
  await Promise.all([ensureWorklets(), loadSamples()]);
  await evaluate(job.code, false);
  if (session.state.evalError) throw session.state.evalError;
  const pattern = session.scheduler.pattern;
  if (!pattern) throw new Error('The song has nothing to play.');

  // In the order they start: `cut` and the like depend on what came before.
  const haps = soundingHaps(pattern.queryArc(0, cycles, { _cps: cps }));
  let next = 0;
  let failed = 0;
  let firstError: unknown;
  const reverbs = new Set<string>();
  /** Schedules the events starting before `until` (seconds). */
  const scheduleUntil = async (until: number) => {
    let newReverb = false;
    for (; next < haps.length; next++) {
      const hap = must(haps[next], 'event');
      const begin = hap.whole?.begin.valueOf() ?? 0;
      if (begin / cps >= until) break;
      try {
        await scheduleHap(
          hap,
          begin / cps,
          hap.duration.valueOf() / cps,
          cps,
          begin,
        );
        const key = reverbKey(hap.value);
        if (key && !reverbs.has(key)) {
          reverbs.add(key);
          newReverb = true;
        }
      } catch (error) {
        failed += 1;
        firstError ??= error;
      }
    }
    // A reverb builds its impulse response in the background: give it the
    // time it has when playing live, or its first notes come out dry.
    await pause(newReverb ? 250 : 0);
  };

  // As in live playback, events are handed over a little ahead of the
  // clock (at least one window: Strudel refuses a sound due right now),
  // the render pausing for each batch. With the whole song in the graph
  // at once, every sample would be computed through every note.
  for (let time = WINDOW; time < seconds; time += WINDOW) {
    const until = time + 2 * WINDOW;
    void context.suspend(time).then(async () => {
      await scheduleUntil(until);
      onProgress({ phase: 'rendering', done: Math.min(1, time / seconds) });
      await context.resume();
    });
  }
  await scheduleUntil(2 * WINDOW);
  if (haps.length && failed === haps.length)
    throw firstError instanceof Error
      ? firstError
      : new Error('No event of the song could be played.');
  // The same limiter the speakers get, so the file sounds like the app.
  masterOutput();

  onProgress({ phase: 'rendering', done: 0 });
  const buffer = await context.startRendering();
  if (haps.length && failed === haps.length)
    throw firstError instanceof Error
      ? firstError
      : new Error('No event of the song could be played.');
  return encodeWav(
    [buffer.getChannelData(0), buffer.getChannelData(1)],
    sampleRate,
  );
}
