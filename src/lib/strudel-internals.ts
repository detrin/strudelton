/**
 * Every use of Strudel's internals goes through here: things @strudel/web
 * exports but doesn't document, whose shape can change between versions
 * (superdough's audio controller and its master gain, the analysers by
 * id, the sound map, resetting the output). Its public API (`mini`,
 * `transpiler`, `stack`, `samples`, `noteToMidi`, patterns) is used
 * directly elsewhere.
 *
 * Checked against @strudel/web 1.3.0 (strudel-internals.test.ts fails on
 * another version, so an upgrade starts by checking this file).
 */
import {
  analysers,
  getAudioContext,
  getSuperdoughAudioController,
  resetGlobalEffects,
  setAudioContext,
  setSuperdoughAudioController,
  soundMap,
  superdough,
  type Hap,
} from '@strudel/web';
import * as strudel from '@strudel/web';
import { softClipCurve } from '@/lib/soft-clip';

// Exported by @strudel/web but missing from its types.
const { loadWorklets } = strudel as unknown as {
  loadWorklets: () => Promise<void> | undefined;
};

export const STRUDEL_VERSION = '1.3.0';

let worklets: Promise<void> | undefined;
/**
 * Strudel's audio-worklet effects (distort, crush and the like). Strudel
 * loads them on the first mousedown only, so a song started from the
 * keyboard or by Claude played those lines silently; the engine waits for
 * this before it evaluates. Loaded once a tab.
 */
export function ensureWorklets(): Promise<void> {
  worklets ??= Promise.resolve(loadWorklets()).then(
    () => undefined,
    (error: unknown) => {
      worklets = undefined;
      throw error;
    },
  );
  return worklets;
}

/** The audio context Strudel plays through. */
export const audioContext = (): AudioContext => getAudioContext();

/**
 * Strudel's master output (superdough's destination gain), once it exists
 * (after the first sound); rebuilt by `resetOutput`.
 */
export function masterGain(): GainNode | undefined {
  const controller = getSuperdoughAudioController() as {
    output?: { destinationGain?: GainNode | null };
  };
  return controller.output?.destinationGain ?? undefined;
}

const RATIO = 20;
/** Where the limiter starts, in dBFS, unless the song says otherwise. */
export const DEFAULT_CEILING = -3;

/**
 * The limiter's settings for a ceiling (dBFS, kept between -24 and -0.1):
 * the threshold, and the trim after it. The browser's compressor adds
 * make-up gain (Web Audio spec: 0.6 times the loss at full scale); the
 * trim takes that back out, so what is below the threshold comes out
 * exactly as it went in.
 */
export function limiterSettings(ceiling: number) {
  const threshold = Number.isFinite(ceiling)
    ? Math.min(-0.1, Math.max(-24, ceiling))
    : DEFAULT_CEILING;
  const makeupDb = 0.6 * -threshold * (1 - 1 / RATIO);
  return { threshold, trim: 10 ** (-makeupDb / 20) };
}

type Limiter = { limiter: DynamicsCompressorNode; level: GainNode };
const limiters = new WeakMap<GainNode, { out: GainNode } & Limiter>();
let ceiling = DEFAULT_CEILING;
let current: Limiter | undefined;

function apply({ limiter, level }: Limiter) {
  const { threshold, trim } = limiterSettings(ceiling);
  limiter.threshold.value = threshold;
  level.gain.value = trim;
}

/**
 * Moves the limiter's threshold (dBFS). Songs call it as `ceiling(-1)`;
 * every evaluation starts again from DEFAULT_CEILING, so it holds for the
 * song that asks for it only.
 */
export function setCeiling(db: number) {
  ceiling = limiterSettings(db).threshold;
  if (current) apply(current);
}

/** The ceiling in force (dBFS). */
export const currentCeiling = () => ceiling;

/**
 * What the speakers get: Strudel's master through a limiter, so a song
 * louder than full scale doesn't clip (fast, hard knee, 20:1 above the
 * ceiling, -3 dBFS unless the song sets it, then a soft clip from
 * -0.9 dBFS for the transients it lets through; below that it passes
 * unchanged). Put in on first use and again after Strudel rebuilds its
 * output; the recorder and the master meter listen here, so they hear
 * what you hear.
 */
export function masterOutput(): AudioNode | undefined {
  const gain = masterGain();
  if (!gain) return undefined;
  let chain = limiters.get(gain);
  if (!chain) {
    const limiter = new DynamicsCompressorNode(gain.context, {
      knee: 0,
      ratio: RATIO,
      attack: 0.001,
      release: 0.1,
    });
    const level = new GainNode(gain.context);
    // The compressor lets a millisecond of a sharp attack through: the
    // last stage rounds it under full scale.
    const out = new GainNode(gain.context);
    const clip = new WaveShaperNode(gain.context, {
      curve: softClipCurve(),
    });
    gain.disconnect();
    gain.connect(limiter);
    limiter.connect(level);
    level.connect(clip);
    clip.connect(out);
    out.connect(gain.context.destination);
    chain = { limiter, level, out };
    limiters.set(gain, chain);
  }
  if (current !== chain) {
    current = chain;
    apply(chain);
  }
  return chain.out;
}

/** The analyser Strudel feeds for `.analyze(id)`, once it has played. */
export const analyserById = (id: string | number) =>
  (analysers as Record<string, AnalyserNode | undefined>)[id];

/**
 * Rebuilds Strudel's output (every orbit, reverb and delay), dropping
 * whatever is still sounding.
 */
export const resetOutput = () => resetGlobalEffects();

export type SoundEntry = {
  data?: { type?: string; samples?: unknown; tag?: string } & Record<
    string,
    unknown
  >;
};
/** Every sound Strudel knows, by (lower-case) name. */
export const sounds = () =>
  soundMap.get() as Record<string, SoundEntry | undefined>;
/** Calls `listener` when sounds are added; returns a stop function. */
export const onSounds = (listener: () => void) => soundMap.listen(listener);

/** Plays one event now-ish (`time` in audio-context seconds). */
export const playEvent = (
  value: Record<string, unknown>,
  time: number,
  duration: number,
) => superdough(value, time, duration);

/**
 * Makes this page's Strudel render instead of play: every sound from now
 * on goes into an offline context of `seconds`, computed as fast as the
 * machine can by `startRendering()`. For a page that only renders (the
 * export frame, lib/export): call it before Strudel starts, and never in
 * the app's own page, whose nodes belong to the live context.
 */
export function renderingContext(seconds: number, sampleRate: number) {
  const context = new OfflineAudioContext(
    2,
    Math.ceil(seconds * sampleRate),
    sampleRate,
  );
  setAudioContext(context);
  // Strudel builds its output (orbits, effects, master) on first use, in
  // the context current then: forget any built before.
  setSuperdoughAudioController(null);
  return context;
}

/**
 * Schedules one event of a pattern at `time` (seconds on the audio
 * clock), as the scheduler would; resolves once its sound is loaded.
 */
export function scheduleHap(
  hap: Hap,
  time: number,
  duration: number,
  cps: number,
  cycle: number,
) {
  hap.ensureObjectValue();
  return superdough(
    hap.value as Record<string, unknown>,
    time,
    duration,
    cps,
    cycle,
  );
}
