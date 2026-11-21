/** Which of a pattern's events an export schedules, and what they need. */
import type { Hap } from '@strudel/web';

/** The events that sound (those holding their start), in the order they start. */
export function soundingHaps(haps: Hap[]) {
  const begin = (hap: Hap) => hap.whole?.begin.valueOf() ?? 0;
  return haps
    .filter((hap) => hap.whole && hap.hasOnset())
    .sort((a, b) => begin(a) - begin(b));
}

/** Which reverb an event sends to (its orbit and room settings), if any. */
export function reverbKey(value: unknown) {
  if (typeof value !== 'object' || value === null) return null;
  const controls = value as Record<string, unknown>;
  if (controls.room === undefined && controls.roomsize === undefined)
    return null;
  return ['orbit', 'roomsize', 'size', 'roomfade', 'roomlp', 'roomdim', 'ir']
    .map((name) => String(controls[name] ?? ''))
    .join('|');
}
