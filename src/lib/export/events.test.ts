import { describe, expect, it } from 'vitest';
import type { Hap } from '@strudel/web';
import { reverbKey, soundingHaps } from './events';

const hap = (begin: number | null, onset = true, value: unknown = {}): Hap => ({
  whole: begin === null ? undefined : { begin: { valueOf: () => begin } },
  part: { begin: { valueOf: () => begin ?? 0 } },
  value,
  duration: { valueOf: () => 1 },
  hasOnset: () => onset,
  ensureObjectValue: () => undefined,
});

describe('soundingHaps', () => {
  it('keeps events that start, in the order they start', () => {
    const late = hap(2);
    const early = hap(0.5);
    const first = hap(0);
    expect(soundingHaps([late, early, first])).toEqual([first, early, late]);
  });

  it('drops fragments without their start and continuous values', () => {
    const sounding = hap(1);
    expect(soundingHaps([hap(0, false), hap(null), sounding])).toEqual([
      sounding,
    ]);
  });
});

describe('reverbKey', () => {
  it('is null for an event without reverb', () => {
    expect(reverbKey({ s: 'bd' })).toBeNull();
    expect(reverbKey('bd')).toBeNull();
  });

  it('tells reverbs apart by orbit and room settings', () => {
    const a = reverbKey({ s: 'cp', room: 0.4, orbit: 4 });
    expect(a).not.toBeNull();
    expect(reverbKey({ s: 'sd', room: 0.9, orbit: 4 })).toBe(a);
    expect(reverbKey({ s: 'cp', room: 0.4, orbit: 5 })).not.toBe(a);
    expect(reverbKey({ s: 'cp', room: 0.4, orbit: 4, roomsize: 6 })).not.toBe(
      a,
    );
  });
});
